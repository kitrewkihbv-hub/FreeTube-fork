<template>
  <div class="nativePlayer">
    <div
      ref="surface"
      class="nativeSurface"
      aria-hidden="true"
    />
    <div class="nativeControls">
      <button
        type="button"
        :disabled="!hasLoaded"
        :aria-label="playing ? t('Music.Pause') : t('Music.Play')"
        @click="togglePlayback"
      >
        <font-awesome-icon :icon="['fas', playing ? 'pause' : 'play']" />
      </button>
      <span>{{ formattedTime(currentTime) }}</span>
      <input
        type="range"
        min="0"
        :max="Math.max(duration, 0)"
        step="0.1"
        :value="currentTime"
        :disabled="!hasLoaded || !duration"
        :aria-label="t('Music.Seek')"
        @input="seekFromInput"
      >
      <span>{{ formattedTime(duration) }}</span>
      <button
        type="button"
        :disabled="!hasLoaded"
        :aria-label="t('KeyboardShortcutPrompt.Mute')"
        @click="toggleMuted"
      >
        <font-awesome-icon :icon="['fas', muted || volume === 0 ? 'volume-mute' : 'volume-up']" />
      </button>
      <input
        class="nativeVolume"
        type="range"
        min="0"
        max="1"
        step="0.01"
        :value="volume"
        :disabled="!hasLoaded"
        :aria-label="t('Video.Native volume')"
        @input="setVolumeFromInput"
      >
    </div>
  </div>
</template>

<script setup>
// Experimental: these basic controls are not a replacement for all Shaka UI
// features yet. No source URL or native handle is exposed to this component.
import { nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps({
  videoId: { type: String, required: true },
  autoplay: { type: Boolean, default: false },
  startTime: { type: Number, default: null }
})
const emit = defineEmits(['metadata', 'loaded', 'error', 'timeupdate', 'ended', 'playback-state-changed'])
const { t } = useI18n()
const surface = useTemplateRef('surface')
const hasLoaded = ref(false)
const playing = ref(false)
const currentTime = ref(0)
const duration = ref(0)
const volume = ref(1)
const muted = ref(false)
let active = true
let ready = false
let initialSeekDone = false
let ended = false
let startedAt = 0
let timer = null
let resizeObserver = null
let frameRequest = null
let polling = false
let stopPromise = null

function rect() {
  const bounds = surface.value.getBoundingClientRect()
  const zoom = window.ftElectron.getNativePlayerZoomFactor()
  return { x: bounds.x * zoom, y: bounds.y * zoom, width: bounds.width * zoom, height: bounds.height * zoom }
}
function queueFrame() {
  if (!ready || !active || !surface.value || frameRequest !== null) return
  frameRequest = requestAnimationFrame(() => {
    frameRequest = null
    if (!active || !ready || !surface.value) return
    const frame = rect()
    // Hide the native view when the page is not visible. The addon also hides
    // any frame that would extend outside the Electron content bounds.
    if (document.hidden) frame.x = -1
    window.ftElectron.controlNativePlayer('frame', frame).catch(() => {})
  })
}
async function stop() {
  active = false
  ready = false
  clearInterval(timer)
  if (frameRequest !== null) cancelAnimationFrame(frameRequest)
  resizeObserver?.disconnect()
  window.removeEventListener('resize', queueFrame)
  window.removeEventListener('scroll', queueFrame, true)
  document.removeEventListener('visibilitychange', queueFrame)
  if (!stopPromise) stopPromise = window.ftElectron.stopNativePlayer().catch(() => {})
  await stopPromise
}
async function fail(code) {
  if (!active) return
  await stop()
  emit('error', code)
}
function formattedTime(value) {
  const seconds = Math.max(0, Math.floor(value || 0))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const remainder = String(seconds % 60).padStart(2, '0')
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${remainder}` : `${minutes}:${remainder}`
}
async function poll() {
  if (!active || !ready || polling) return
  polling = true
  try {
    const result = await window.ftElectron.getNativePlayerSnapshot()
    if (!active) return
    if (result.status !== 'ok') { await fail('snapshot-failed'); return }
    if (result.state.itemStatus === 2) { await fail('item-failed'); return }
    if (!hasLoaded.value && Date.now() - startedAt > 15000) { await fail('ready-timeout'); return }
    const state = result.state
    currentTime.value = state.seconds
    duration.value = state.duration
    volume.value = state.volume
    muted.value = state.muted
    const nowPlaying = state.rate > 0
    if (playing.value !== nowPlaying) {
      playing.value = nowPlaying
      emit('playback-state-changed', nowPlaying)
    }
    if (state.itemStatus === 1 && !hasLoaded.value) {
      hasLoaded.value = true
      if (!initialSeekDone && props.startTime > 0) {
        initialSeekDone = true
        await window.ftElectron.controlNativePlayer('seek', props.startTime)
      }
      if (props.autoplay) await window.ftElectron.controlNativePlayer('play')
      emit('loaded')
    }
    emit('timeupdate', state.seconds)
    if (hasLoaded.value && state.duration > 0 && state.seconds >= state.duration - 0.1 && state.rate === 0 && !ended) {
      ended = true
      emit('ended')
    } else if (state.seconds < state.duration - 1) ended = false
  } catch { await fail() } finally { polling = false }
}
function togglePlayback() {
  if (!hasLoaded.value) return
  window.ftElectron.controlNativePlayer(playing.value ? 'pause' : 'play').catch(() => {})
}
function pause() { window.ftElectron.controlNativePlayer('pause').catch(() => {}) }
function setCurrentTime(value) {
  if (Number.isFinite(value) && value >= 0) window.ftElectron.controlNativePlayer('seek', value).catch(() => {})
}
function seekFromInput(event) { setCurrentTime(Number(event.target.value)) }
function storeSetting(key, value) {
  try { sessionStorage.setItem(key, String(value)) } catch { /* storage can be unavailable */ }
}
function initialSound() {
  try {
    const stored = sessionStorage.getItem('volume') ?? sessionStorage.getItem('defaultVolume')
    const value = stored === null ? 1 : Number(stored)
    return { volume: Number.isFinite(value) && value >= 0 && value <= 1 ? value : 1, muted: sessionStorage.getItem('muted') === 'true' }
  } catch { return { volume: 1, muted: false } }
}
function toggleMuted() {
  const value = !muted.value
  muted.value = value
  storeSetting('muted', value)
  window.ftElectron.controlNativePlayer('muted', value).catch(() => {})
}
function setVolumeFromInput(event) {
  const value = Number(event.target.value)
  if (!Number.isFinite(value) || value < 0 || value > 1) return
  volume.value = value
  storeSetting('volume', value)
  window.ftElectron.controlNativePlayer('volume', value).catch(() => {})
}
async function destroyPlayer() {
  await stop()
  return { startNextVideoInFullscreen: false, startNextVideoInFullwindow: false, startNextVideoInPip: false }
}
defineExpose({
  hasLoaded,
  togglePlayback,
  pause,
  setCurrentTime,
  destroyPlayer,
  toggleCaptions: () => false,
  isPaused: () => !playing.value,
  getCurrentTime: () => currentTime.value
})
onMounted(async () => {
  await nextTick()
  if (!active || !surface.value) return
  try {
    const result = await window.ftElectron.startNativePlayer(props.videoId, rect())
    if (!active) return
    if (result.status !== 'source-set') { await fail(result.code); return }
    if (result.metadata) emit('metadata', result.metadata)
    const sound = initialSound()
    const volumeResult = await window.ftElectron.controlNativePlayer('volume', sound.volume)
    const muteResult = await window.ftElectron.controlNativePlayer('muted', sound.muted)
    if (!active) return
    if (volumeResult.status !== 'ok' || muteResult.status !== 'ok') { await fail(); return }
    ready = true
    startedAt = Date.now()
    resizeObserver = new ResizeObserver(queueFrame)
    resizeObserver.observe(surface.value)
    window.addEventListener('resize', queueFrame)
    window.addEventListener('scroll', queueFrame, true)
    document.addEventListener('visibilitychange', queueFrame)
    queueFrame()
    timer = setInterval(poll, 250)
    await poll()
  } catch { await fail() }
})
onBeforeUnmount(() => { stop() })
</script>

<style scoped>
.nativePlayer {
  background: #000;
  color: #fff;
}

.nativeSurface {
  aspect-ratio: 16 / 9;
  inline-size: 100%;
}

.nativeControls {
  align-items: center;
  display: flex;
  gap: 8px;
  padding: 8px;
}

.nativeControls input[type='range'] {
  flex: 1;
  min-inline-size: 0;
}

.nativeControls .nativeVolume {
  flex: 0 1 90px;
}

.nativeControls button {
  background: transparent;
  border: 0;
  color: inherit;
  cursor: pointer;
}
</style>
