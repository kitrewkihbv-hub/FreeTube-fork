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
import { nextTick, onBeforeUnmount, onMounted, useTemplateRef } from 'vue'

const props = defineProps({ videoId: { type: String, required: true } })
const emit = defineEmits(['source-set', 'error'])
const surface = useTemplateRef('surface')
let active = true
let startRequested = false
let ready = false
let stopped = false
let observer = null
let frameRequest = null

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
    window.ftElectron.setNativeEmbedFrame(frame).catch(() => {})
  })
}
function stop() {
  active = false
  ready = false
  if (frameRequest !== null) cancelAnimationFrame(frameRequest)
  observer?.disconnect()
  window.removeEventListener('resize', queueFrame)
  window.removeEventListener('scroll', queueFrame, true)
  document.removeEventListener('visibilitychange', queueFrame)
  if (startRequested && !stopped) {
    stopped = true
    window.ftElectron.stopNativeEmbed().catch(() => {})
  }
}
onMounted(async () => {
  await nextTick()
  if (!active || !surface.value) return
  try {
    startRequested = true
    const result = await window.ftElectron.startNativeEmbed(props.videoId, getFrame())
    if (!active) return
    if (result.status !== 'source-set') { stop(); emit('error'); return }
    ready = true
    observer = new ResizeObserver(queueFrame)
    observer.observe(surface.value)
    window.addEventListener('resize', queueFrame)
    window.addEventListener('scroll', queueFrame, true)
    document.addEventListener('visibilitychange', queueFrame)
    queueFrame()
    emit('source-set')
  } catch {
    if (active) { stop(); emit('error') }
  }
})
onBeforeUnmount(stop)
</script>
