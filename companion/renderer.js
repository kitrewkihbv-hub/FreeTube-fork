/* global shaka */
const $ = id => document.getElementById(id)
const status = $('status')
const video = $('video')
let generation = 0
let activeId = null
let nextIndex = 0
let player = null
let manifestUrl = null
let cleanupWork = Promise.resolve()
let busy = false
let startupTimer
function loadWithTimeout(promise) {
  let timer
  return Promise.race([promise, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('Playback load timed out')), 30000) })]).finally(() => clearTimeout(timer))
}
function requestWithTimeout(promise, ms, ticket) {
  let timer
  return Promise.race([
    promise.catch(() => ({ error: 'The request failed. Please try again.' })),
    new Promise(resolve => { timer = setTimeout(() => { if (ticket === generation) window.backup.cancel(); resolve({ error: 'The request timed out. Please try again.' }) }, ms) })
  ]).finally(() => clearTimeout(timer))
}
function say(message) { status.hidden = !message; status.textContent = message || '' }
function setBusy(value) { busy = value; $('next').disabled = value || nextIndex >= 5 }
function results(items) {
  const root = $('results'); root.replaceChildren()
  if (!items.length) {
    const note = document.createElement('p'); note.textContent = 'No videos found. Try another search.'; root.append(note); return
  }
  const grid = document.createElement('div'); grid.className = 'grid'
  for (const item of items) {
    const button = document.createElement('button'); button.className = 'card'; button.type = 'button'
    const img = document.createElement('img'); img.src = item.thumbnail; img.alt = ''; img.loading = 'lazy'
    const text = document.createElement('div'); text.className = 'text'
    const title = document.createElement('b'); title.textContent = item.title
    const meta = document.createElement('small'); meta.textContent = [item.author, item.duration].filter(Boolean).join(' · ')
    text.append(title, meta); button.append(img, text); button.addEventListener('click', () => play(item.id)); grid.append(button)
  }
  root.append(grid)
}
async function clearPlayer(ticket) {
  const oldPlayer = player
  const oldManifest = manifestUrl
  player = null
  manifestUrl = null
  cleanupWork = cleanupWork.then(async () => { if (oldPlayer) await oldPlayer.destroy().catch(() => {}) })
  await cleanupWork
  if (oldManifest) URL.revokeObjectURL(oldManifest)
  if (ticket === generation) { video.removeAttribute('src'); video.load() }
}
async function play(id, start = 0, resume = 0, shouldPlay = true) {
  const ticket = ++generation
  clearTimeout(startupTimer)
  activeId = id; nextIndex = start
  setBusy(true); say('Finding a video source…'); $('watch').hidden = false
  await clearPlayer(ticket)
  if (ticket !== generation) return
  const found = await requestWithTimeout(window.backup.resolve(id, start), 85000, ticket)
  if (ticket !== generation) return
  if (found.error) { setBusy(false); say(found.error); return }
  nextIndex = found.next
  $('title').textContent = found.title; $('author').textContent = found.author
  try {
    if (found.type === 'dash') {
      if (!window.shaka || !shaka.Player.isBrowserSupported()) throw new Error('DASH unsupported')
      const instance = new shaka.Player()
      player = instance
      await loadWithTimeout(instance.attach(video))
      if (ticket !== generation) return
      instance.addEventListener('error', () => {
        if (ticket !== generation || busy) return
        say('Playback failed. You can try the next source below.')
      })
      manifestUrl = URL.createObjectURL(new Blob([found.manifest], { type: 'application/dash+xml' }))
      await loadWithTimeout(instance.load(manifestUrl, resume || null, 'application/dash+xml'))
    } else {
      video.src = found.url
      if (resume) video.currentTime = resume
    }
    if (ticket !== generation) return
    setBusy(false); say(`Source: ${found.client} · If playback fails, try the next source.`)
    if (shouldPlay) {
      startupTimer = setTimeout(() => { if (ticket === generation && video.readyState < 3) say('Playback is taking too long. Try the next source below.') }, 30000)
      video.play().catch(() => { if (ticket === generation) say('Press play to start. If it fails, try the next source.') })
    }
    video.scrollIntoView({ behavior: 'smooth', block: 'start' })
  } catch {
    if (ticket !== generation) return
    setBusy(false); say('This source could not play. Try the next source below.')
  }
}
window.backup.onProgress(client => { if (busy) say(`Trying ${client}…`) })
$('next').addEventListener('click', () => { if (!busy && activeId && nextIndex < 5) play(activeId, nextIndex, video.currentTime || 0, !video.paused) })
video.addEventListener('playing', () => clearTimeout(startupTimer))
video.addEventListener('error', () => { if (!busy && activeId) say('Playback failed. You can try the next source below.') })
$('search').addEventListener('submit', async event => {
  event.preventDefault()
  const query = $('query').value.trim()
  if (!query) return
  const ticket = ++generation; setBusy(true); say('Searching…')
  const found = await requestWithTimeout(window.backup.search(query), 15000, ticket)
  if (ticket !== generation) return
  setBusy(false)
  if (found.error) { say(found.error); return }
  if (found.direct) { play(found.direct); return }
  say(''); results(found.items)
})
if (window.shaka) shaka.polyfill.installAll()
