// Exercise the actual selection/403 diagnostic paths with secrets in inputs.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const local = fs.readFileSync('src/renderer/helpers/api/local.js', 'utf8')
const start = local.indexOf('export async function getLocalVideoInfo(')
const end = local.indexOf("  onProgress('web')", start)
assert.ok(start >= 0 && end > start)
const selection = local.slice(start, end).replace('export async function', 'async function') + '\n  return null\n}'
const logs = []
let tvResult, downgradedResult, directResult, tvFailure, directFailure
const calls = []
const ctx = vm.createContext({
  process: { env: { IS_ELECTRON: true } }, TV_REFRESH_STAGE: 100, TV_ANONYMOUS_STAGE: 101,
  console: { warn: msg => logs.push(msg) },
  getSmartTvDirectInfo: async (_id, refresh, _progress, allowAuthenticated) => { calls.push(['tv', refresh, allowAuthenticated]); if (tvFailure) throw Error('SECRET_TOKEN'); return tvResult },
  getSmartDowngradedTvDirectInfo: async (_id, _progress, allowAuthenticated) => { calls.push(['downgraded', allowAuthenticated]); return downgradedResult },
  getSmartTubeDirectInfo: async () => { if (directFailure) throw Error('SECRET_URL'); return directResult }
})
vm.runInContext(selection, ctx)
const run = async options => { logs.length = 0; await ctx.getLocalVideoInfo('SECRET_VIDEO', options); return logs.join('\n') }
;(async () => {
  tvResult = { selectedPlayer: 'tv-session' }
  assert.match(await run({ smartPlayback: true }), /attempt=initial[\s\S]*source=tv-session; selected/)
  assert.match(await run({ smartPlayback: true, playerFallbackStage: 100 }), /attempt=refresh/)
  calls.length = 0
  await run({ smartPlayback: true, playerFallbackStage: 101 })
  assert.deepEqual(calls, [['tv', true, false]], 'media rejection retries without credentials')
  tvResult = null; downgradedResult = { selectedPlayer: 'tv-downgraded' }
  calls.length = 0
  await run({ smartPlayback: true, playerFallbackStage: 101 })
  assert.deepEqual(calls, [['tv', true, false], ['downgraded', false]], 'all TV retries stay anonymous')
  assert.match(await run({ smartPlayback: true }), /source=tv-session; not-selected[\s\S]*source=tv-downgraded; selected/)
  downgradedResult = null; directResult = { selectedPlayer: 'ios' }
  assert.match(await run({ smartPlayback: true }), /source=tv-session; not-selected[\s\S]*source=ios; selected/)
  directResult = { selectedPlayer: 'SECRET_URL' }
  assert.match(await run({ smartPlayback: true }), /source=other; selected/)
  assert.doesNotMatch(logs.join('\n'), /SECRET/)
  tvFailure = directFailure = true
  assert.match(await run({ smartPlayback: true }), /source=direct-fallback; unavailable[\s\S]*source=web; fallback/)
  assert.doesNotMatch(logs.join('\n'), /SECRET/)
  assert.match(await run({ smartPlayback: false }), /source=direct; disabled[\s\S]*source=web; fallback/)
  const watch = fs.readFileSync('src/renderer/views/Watch/Watch.js', 'utf8')
  const a = watch.indexOf('    handlePlayerError: function (error) {')
  const b = watch.indexOf('\n    handleActiveFormatUnavailable:', a)
  assert.ok(a >= 0 && b > a)
  const handler = watch.slice(a, b).trim().replace(/,$/, '')
  const watchCtx = vm.createContext({ console: { warn: msg => logs.push(msg) }, shaka: { util: { Error: { Code: { HTTP_ERROR: 1, BAD_HTTP_STATUS: 2, VIDEO_ERROR: 3 } } } }, Date })
  const player = vm.runInContext(`({ ${handler} })`, watchCtx)
  Object.assign(player, { selectedPlayer: 'SECRET_URL', videoPlayerLoaded: false, isReloadingView: true, streamingDataExpiryDate: new Date(0), handleWatchProgressAutoSaveWhenProgressEnabled() {} })
  logs.length = 0
  player.handlePlayerError({ code: 2, data: ['SECRET_URL', 403, 'SECRET_TOKEN'] })
  assert.match(logs.join('\n'), /media=403; source=other; loaded=false/)
  assert.doesNotMatch(logs.join('\n'), /SECRET/)
  console.log('TV selection and media-403 diagnostics are bounded and redacted (synthetic)')
})().catch(error => { console.error(error); process.exitCode = 1 })
