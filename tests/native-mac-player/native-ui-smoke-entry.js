// Real Vue native-player component with a fully synthetic main-process bridge.
// This does not test the Watch page, native view composition or YouTube.
import { createApp, h, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import Player from '../../src/renderer/components/FtNativeMacVideoPlayer/FtNativeMacVideoPlayer.vue'

const calls = []
const state = { itemStatus: 1, seconds: 0, duration: 30, rate: 0, volume: 1, muted: false }
window.ftElectron = {
  getNativePlayerZoomFactor: () => 1,
  startNativePlayer: async (id, frame) => {
    calls.push(['start', id, frame])
    return { status: 'source-set', metadata: { title: 'Synthetic video', duration: 30 } }
  },
  stopNativePlayer: async () => { calls.push(['stop']); return { status: 'stopped' } },
  controlNativePlayer: async (command, value) => {
    calls.push([command, value])
    if (command === 'play') state.rate = 1
    if (command === 'pause') state.rate = 0
    if (command === 'seek') state.seconds = value
    if (command === 'volume') state.volume = value
    if (command === 'muted') state.muted = value
    return { status: 'ok' }
  },
  getNativePlayerSnapshot: async () => ({ status: 'ok', state: { ...state } })
}
const events = []
const Root = {
  setup() {
    const player = ref(null)
    window.nativeSmokePlayer = player
    return () => h(Player, {
      ref: player,
      videoId: 'abcdefghijk',
      startTime: 6,
      autoplay: false,
      onMetadata: metadata => events.push(['metadata', metadata.title]),
      onLoaded: () => events.push(['loaded']),
      onError: () => events.push(['error'])
    })
  }
}
const app = createApp(Root)
app.use(createI18n({ legacy: false, locale: 'en', messages: { en: { Music: { Play: 'Play', Pause: 'Pause', Seek: 'Seek' }, Video: { 'Native volume': 'Volume' }, KeyboardShortcutPrompt: { Mute: 'Mute' } } } }))
app.component('FontAwesomeIcon', { render: () => h('span') })
app.mount('#app')
window.nativeSmoke = { calls, events, state, unmount: () => app.unmount() }
