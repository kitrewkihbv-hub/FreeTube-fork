// Actual Vue component with a tightly scoped test preload; main process maps a
// synthetic resolver response to loopback HLS. No production server is used.
import { createApp, h } from 'vue'
import { createI18n } from 'vue-i18n'
import Player from '../../src/renderer/components/FtNativeMacVideoPlayer/FtNativeMacVideoPlayer.vue'
const events = []
const Root = {
  render: () => h(Player, {
    videoId: 'abcdefghijk',
    startTime: 6,
    autoplay: false,
    onMetadata: metadata => events.push(['metadata', metadata.title]),
    onLoaded: () => events.push(['loaded']),
    onError: () => events.push(['error'])
  })
}
const app = createApp(Root)
app.use(createI18n({ legacy: false, locale: 'en', messages: { en: { Music: { Play: 'Play', Pause: 'Pause', Seek: 'Seek' }, Video: { 'Native volume': 'Volume' }, KeyboardShortcutPrompt: { Mute: 'Mute' } } } }))
app.component('FontAwesomeIcon', { render: () => h('span') })
app.mount('#app')
window.nativeIntegratedSmoke = { events, unmount: () => app.unmount() }
