// Test-only mount of the unshipped embed component. No live YouTube access.
import { createApp, h } from 'vue'
import Player from '../../src/renderer/components/FtNativeMacEmbedPlayer/FtNativeMacEmbedPlayer.vue'
const events = []
let app = null
function mount() {
  if (app) return
  app = createApp({
    render: () => h('div', { style: 'width:320px' }, [h(Player, {
      videoId: 'abcdefghijk',
      onSourceSet: () => events.push('source-set'),
      onError: () => events.push('error')
    })])
  })
  app.mount('#app')
}
function unmount() { if (app) { app.unmount(); app = null } }
mount()
window.nativeEmbedSmoke = { events, mount, unmount }
