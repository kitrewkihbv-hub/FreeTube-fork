// Test-only mount of the unshipped embed component. No live YouTube access.
import { createApp, h, ref } from 'vue'
import Player from '../../src/renderer/components/FtNativeMacEmbedPlayer/FtNativeMacEmbedPlayer.vue'
const events = []
const videoId = ref('abcdefghijk')
let app = null
function mount() {
  if (app) return
  app = createApp({
    render: () => h('div', { style: 'width:320px' }, [h(Player, {
      videoId: videoId.value,
      onSourceSet: () => events.push('source-set'),
      onError: code => events.push(`error:${code}`)
    })])
  })
  app.mount('#app')
}
function unmount() { if (app) { app.unmount(); app = null } }
mount()
window.nativeEmbedSmoke = { events, mount, unmount, setVideo: value => { videoId.value = value } }
