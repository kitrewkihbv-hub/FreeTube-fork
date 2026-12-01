<template>
  <div
    ref="surface"
    style="inline-size: 100%; aspect-ratio: 16 / 9; background: #000"
  />
</template>

<script setup>
// Unshipped embed surface experiment. This component is not imported by the
// Watch page and its bridge methods exist only in the offline fixture preload.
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
    if (result.status !== 'ok' || result.phase === 'failed' || (result.phase !== 'loaded' && Date.now() - startedAt > 20000)) {
      await reset()
      if (active && current === generation) emit('error')
    }
  } catch {
    if (active && current === generation) { await reset(); if (active && current === generation) emit('error') }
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
    if (result.status !== 'source-set') { await reset(); if (active && current === generation) emit('error'); return }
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
    if (active && current === generation) { await reset(); if (active && current === generation) emit('error') }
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
