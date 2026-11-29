// Real Electron sandbox iframe with synthetic TV player input, no network.
// Exercises the actual solver and decipher frame, including consecutive calls.
const { app, BrowserWindow, session } = require('electron')
const { createHash } = require('node:crypto')
const frameScript = require('../src/renderer/sigFrameScript.js?tvSolverSource')
const meriyah = require('../src/renderer/helpers/player/tv-solver/meriyah-6.1.4.min.txt?tvSolverSource')
const astring = require('../src/renderer/helpers/player/tv-solver/astring-1.9.0.min.txt?tvSolverSource')
const core = require('../src/renderer/helpers/player/tv-solver/yt.solver.core.txt?tvSolverSource')
const timer = setTimeout(() => { console.error('TV solver frame smoke timed out'); app.exit(1) }, 60000)
app.whenReady().then(async () => {
  const isolated = session.fromPartition('tv-solver-smoke', { cache: false })
  const rejected = []
  isolated.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    const allow = details.url.startsWith('data:text/html,')
    if (!allow) rejected.push('network request')
    callback({ cancel: !allow })
  })
  const window = new BrowserWindow({ show: false, webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true } })
  const hash = createHash('sha512').update(frameScript).digest('base64')
  const csp = `default-src 'none'; script-src 'sha512-${hash}' 'unsafe-eval'`
  const frameUrl = `data:text/html,${encodeURIComponent(`<!doctype html><script>${frameScript}</script>`)}`
  const player = `(function(){function Box(url,s,sig){this.v={}} Box.prototype.set=function(k,v){this.v[k]=v};Box.prototype.get=function(k){return this.v[k]};Box.prototype.transform=function(){this.v.n=this.v.n.split('').reverse().join('')};function Factory(url,s,sig){var box=new Box();box.set("alr","yes");return box}var cfg={signatureTimestamp:12345001};}).call(this);`
  const input = { type: 'player', player, requests: [{ type: 'n', challenges: ['abcdef'] }] }
  const code = `${meriyah}\n${astring}\n${core}\nreturn jsc(${JSON.stringify(input)});`
  try {
    await window.loadURL('data:text/html,<!doctype html><html><body></body></html>')
    const result = await window.webContents.executeJavaScript(`(async () => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('csp', ${JSON.stringify(csp)});
      frame.src = ${JSON.stringify(frameUrl)};
      const loaded = new Promise((resolve, reject) => { frame.onload = resolve; setTimeout(() => reject(Error('frame load timeout')), 10000); });
      document.body.appendChild(frame);
      await loaded;
      const solve = id => new Promise((resolve, reject) => {
        const timeout = setTimeout(() => { window.removeEventListener('message', listener); reject(Error('frame reply timeout')); }, 10000);
        const listener = event => {
          if (event.source !== frame.contentWindow || typeof event.data !== 'string') return;
          const response = JSON.parse(event.data);
          if (response.id !== id) return;
          window.removeEventListener('message', listener); clearTimeout(timeout);
          if (response.error) reject(Error('solver failed'));
          else resolve(response.result?.responses?.[0]?.data?.abcdef);
        };
        window.addEventListener('message', listener);
        frame.contentWindow.postMessage(JSON.stringify({ id, code: ${JSON.stringify(code)} }), '*');
      });
      const first = await solve('first');
      await new Promise(resolve => setTimeout(resolve, 500));
      const second = await solve('second');
      return [first, second];
    })()`)
    if (!Array.isArray(result) || result[0] !== 'fedcba' || result[1] !== 'fedcba' || rejected.length) throw Error('solver frame mismatch or blocked navigation')
    console.log('Actual Electron sandbox TV solver frame passed twice (synthetic player; no YouTube playback).')
    clearTimeout(timer)
    window.destroy()
    app.exit(0)
  } catch (error) {
    console.error('TV solver frame smoke failed:', error.message)
    clearTimeout(timer)
    window.destroy()
    app.exit(1)
  }
}).catch(error => { console.error('TV solver frame smoke failed:', error.message); clearTimeout(timer); app.exit(1) })
