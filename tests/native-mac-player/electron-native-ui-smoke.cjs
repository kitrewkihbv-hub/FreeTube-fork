// Exercise the actual Vue component against a synthetic bridge in Electron.
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const watchdog = setTimeout(() => { console.error('Native UI smoke timed out'); app.exit(1) }, 25000)
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: true, width: 640, height: 400, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  await win.loadURL('data:text/html,<div id="app"></div><style>.nativeSurface{width:320px;height:180px}</style>')
  const bundle = readFileSync(path.join(__dirname, '../../.cache/native-ui-smoke/renderer.js'), 'utf8')
  await win.webContents.executeJavaScript(bundle)
  await win.webContents.executeJavaScript(`(async () => {
    const wait = async (test, label) => { const end = Date.now()+5000; while (!test()) { if (Date.now()>end) throw Error(label); await new Promise(r=>setTimeout(r,25)) } };
    const s = window.nativeSmoke;
    await wait(() => s.events.some(e => e[0] === 'loaded'), 'loaded');
    if (s.calls.filter(c => c[0] === 'start').length !== 1) throw Error('source request count');
    if (!s.events.some(e => e[0] === 'metadata') || s.calls.some(c => c[0] === 'play')) throw Error('metadata or autoplay');
    if (!s.calls.some(c => c[0] === 'volume' && c[1] === 1) || !s.calls.some(c => c[0] === 'muted' && c[1] === false)) throw Error('initial sound settings');
    if (!s.calls.some(c => c[0] === 'seek' && c[1] === 6)) throw Error('initial seek');
    const buttons = document.querySelectorAll('button');
    buttons[0].click();
    await wait(() => s.calls.some(c => c[0] === 'play'), 'play');
    await wait(() => buttons[0].getAttribute('aria-label') === 'Pause', 'play state');
    buttons[0].click();
    await wait(() => s.calls.some(c => c[0] === 'pause'), 'pause');
    const ranges = document.querySelectorAll('input[type=range]');
    ranges[0].value = 12; ranges[0].dispatchEvent(new Event('input', { bubbles: true }));
    await wait(() => s.calls.some(c => c[0] === 'seek' && c[1] === 12), 'seek');
    ranges[1].value = 0.3; ranges[1].dispatchEvent(new Event('input', { bubbles: true }));
    await wait(() => s.calls.some(c => c[0] === 'volume' && c[1] === 0.3), 'volume');
    buttons[1].click();
    await wait(() => s.calls.some(c => c[0] === 'muted' && c[1] === true), 'mute');
    s.unmount();
    await wait(() => s.calls.filter(c => c[0] === 'stop').length === 1, 'stop');
    if (s.events.some(e => e[0] === 'error')) throw Error('unexpected error');
  })()`)
  win.destroy(); clearTimeout(watchdog)
  console.log('Native player Vue controls, autoplay setting, seek and teardown passed with synthetic bridge')
  app.exit(0)
}).catch(error => { console.error(`Native UI smoke failed: ${error.message}`); clearTimeout(watchdog); app.exit(1) })
