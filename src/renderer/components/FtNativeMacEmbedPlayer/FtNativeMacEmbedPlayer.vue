<template>
  <div
    ref="surface"
    style="inline-size: 100%; aspect-ratio: 16 / 9; background: #000"
  />
</template>

<script setup>
// Embed surface for the separately marked test app and offline fixture only.
// Playback controls belong to the embedded player, not this component. Starting
// the native view does not mean that its remote media has loaded or is playing.
import { nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'

const props = defineProps({ videoId: { type: String, required: true } })
const emit = defineEmits(['source-set', 'error'])
const surface = useTemplateRef('surface')
let active = true
let mounted = false
let generation = 0
let startRequested = false
let lease = null
let ready = false
let stopPromise = Promise.resolve()
let observer = null
let frameRequest = null
let timer = null
let polling = false
let startedAt = 0

function getFrame() {
  const bounds = surface.value.getBoundingClientRect()
  const zoom = window.ftElectron.getNativePlayerZoomFactor()
  return { x: bounds.x * zoom, y: bounds.y * zoom, width: bounds.width * zoom, height: bounds.height * zoom }
}
function queueFrame() {
  if (!active || !ready || !surface.value || frameRequest !== null) return
  frameRequest = requestAnimationFrame(() => {
    frameRequest = null
    if (!active || !ready || !surface.value) return
    const frame = getFrame()
    if (document.hidden) frame.x = -1
    window.ftElectron.setNativeEmbedFrame(lease, frame).catch(() => {})
  })
}
function reset() {
  ready = false
  clearInterval(timer)
  timer = null
  if (frameRequest !== null) cancelAnimationFrame(frameRequest)
  frameRequest = null
  observer?.disconnect()
  observer = null
  window.removeEventListener('resize', queueFrame)
  window.removeEventListener('scroll', queueFrame, true)
  document.removeEventListener('visibilitychange', queueFrame)
  if (startRequested) {
    const oldLease = lease
    startRequested = false
    lease = null
    stopPromise = stopPromise.then(() => window.ftElectron.stopNativeEmbed(oldLease)).catch(() => {})
  }
  return stopPromise
}
async function poll(current) {
  if (!active || !ready || current !== generation || polling) return
  polling = true
  try {
    const result = await window.ftElectron.getNativeEmbedSnapshot(lease)
    if (!active || current !== generation) return
    let code = null
    if (result.status !== 'ok') code = 'embed-snapshot'
    else if (result.phase === 'failed') code = 'embed-webkit-failed'
    else if (result.phase !== 'loaded' && Date.now() - startedAt > 20000) code = 'embed-load-timeout'
    if (code) {
      await reset()
      if (active && current === generation) emit('error', code)
    }
  } catch {
    if (active && current === generation) { await reset(); if (active && current === generation) emit('error', 'embed-snapshot') }
  } finally { polling = false }
}
async function start() {
  const current = ++generation
  await reset()
  if (!active || current !== generation || !surface.value) return
  try {
    const bytes = new Uint8Array(16)
    window.crypto.getRandomValues(bytes)
    lease = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('')
    startRequested = true
    const result = await window.ftElectron.startNativeEmbed(props.videoId, getFrame(), lease)
    if (!active || current !== generation) return
    if (result.status !== 'source-set') {
      const reasons = ['embed-wrapper-create', 'embed-wrapper-open', 'embed-wrapper-timeout', 'embed-wrapper-invalid', 'embed-attach', 'embed-geometry', 'embed-source']
      const statusCodes = { 'invalid-input': 'embed-start-invalid', denied: 'embed-start-denied', busy: 'embed-start-busy', cancelled: 'embed-start-cancelled' }
      const code = reasons.includes(result.reason) ? result.reason : Object.hasOwn(statusCodes, result.status) ? statusCodes[result.status] : 'embed-start'
      await reset()
      if (active && current === generation) emit('error', code)
      return
    }
    ready = true
    observer = new ResizeObserver(queueFrame)
    observer.observe(surface.value)
    window.addEventListener('resize', queueFrame)
    window.addEventListener('scroll', queueFrame, true)
    document.addEventListener('visibilitychange', queueFrame)
    queueFrame()
    startedAt = Date.now()
    timer = setInterval(() => poll(current), 500)
    emit('source-set')
  } catch {
    if (active && current === generation) { await reset(); if (active && current === generation) emit('error', 'embed-component') }
  }
}
onMounted(async () => {
  await nextTick()
  if (!active || !surface.value) return
  mounted = true
  await start()
})
watch(() => props.videoId, () => { if (mounted && active) start() })
async function destroyPlayer() {
  active = false
  generation++
  await reset()
  return { startNextVideoInFullscreen: false, startNextVideoInFullwindow: false, startNextVideoInPip: false }
}
// The embed owns playback controls; native time, history and caption shortcuts
// are deliberately not claimed to work in this experimental route.
defineExpose({ destroyPlayer, hasLoaded: false, isPaused: () => true, togglePlayback: () => {}, pause: () => {}, setCurrentTime: () => {}, toggleCaptions: () => false, getCurrentTime: () => 0 })
onBeforeUnmount(() => { destroyPlayer() })
</script>
