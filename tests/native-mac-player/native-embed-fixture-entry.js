// Test-only mount of the unshipped embed component. No live YouTube access.
import { createApp, h } from 'vue'
import Player from '../../src/renderer/components/FtNativeMacEmbedPlayer/FtNativeMacEmbedPlayer.vue'
const events = []
const app = createApp({
  render: () => h('div', { style: 'width:320px' }, [h(Player, {
    videoId: 'abcdefghijk',
    onSourceSet: () => events.push('source-set'),
    onError: () => events.push('error')
  })])
})
app.mount('#app')
window.nativeEmbedSmoke = { events, unmount: () => app.unmount() }
