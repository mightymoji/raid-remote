// The app without a PC: answers come from worker.js, and the scanned account comes over once from the PC's app.
import { files } from './storage.js';

const $ = id => document.getElementById(id), pictureCache = 'raid-remote-pictures', plain = /^[\w-]+$/;
let worker = null, nextId = 1;
const waiting = new Map();

function ask(type, more = {}) {
  if (!worker) {
    worker = new Worker('worker.js', { type: 'module' });
    worker.onmessage = ({ data: { id, reply, tested } }) => {
      if (tested) { dispatchEvent(new CustomEvent('tested', { detail: tested })); return; }
      const w = waiting.get(id), r = JSON.parse(reply);
      waiting.delete(id);
      if (r.ok) w.resolve(r.result); else w.reject(new Error(r.error));
    };
    worker.onerror = e => {
      for (const w of waiting.values()) w.reject(new Error(`This browser can't run the build finder. Update it and try again. (${e.message ?? 'no details'})`));
      waiting.clear();
      worker = null;
    };
  }
  return new Promise((resolve, reject) => { const id = nextId++; waiting.set(id, { resolve, reject }); worker.postMessage({ id, message: { ...more, type } }); });
}

/** Unpacks the file from the PC and checks that it's ours. */
async function unpack(bytes) {
  let d;
  try { d = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json(); } catch { /* not ours */ }
  if (d?.app !== 'raid-remote' || typeof d.files?.account !== 'string') throw new Error("That isn't a Raid Remote file. Make a new one with your PC's app.");
  if (d.version !== 1) throw new Error('That file is from a newer version. Close this app, open it again and retry.');
  return d;
}

async function keep(d) {
  await files.replace(Object.entries(d.files).filter(([n, t]) => plain.test(n) && typeof t === 'string'));
  await caches.delete(pictureCache);
  const cache = await caches.open(pictureCache);
  for (const [name, data] of Object.entries(d.pictures ?? {})) {
    if (!plain.test(name)) continue;
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    await cache.put(new URL(`picture/${name}`, location.href), new Response(bytes, { headers: { 'Content-Type': 'image/png' } }));
  }
  await navigator.storage?.persist?.().catch(() => {}); // asks the browser not to clean it up
}

let offered = null;
async function offer(bytes, from) {
  $('bringError').textContent = '';
  try {
    offered = await unpack(bytes);
    const replaces = await files.has();
    $('bringText').textContent = `${offered.champions} champions, scanned ${new Date(offered.syncedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}, from ${from}.${replaces ? ' This replaces the scan, builds and teams saved on this phone.' : ''}`;
    $('bringReady').hidden = false;
    $('bringWait').hidden = true;
  } catch (e) { $('bringError').textContent = e.message; }
}
const restart = () => { history.replaceState(null, '', location.pathname); location.reload(); };
$('bringYes').onclick = async () => {
  $('bringYes').disabled = true;
  try { await keep(offered); restart(); }
  catch (e) { $('bringError').textContent = `Couldn't save it on this phone: ${e.message}`; $('bringYes').disabled = false; }
};
$('bringNo').onclick = async () => { offered = null; $('bringReady').hidden = true; if (await files.has()) restart(); };
$('bringFile').onchange = async () => { const f = $('bringFile').files[0]; if (f) await offer(await f.arrayBuffer(), 'a file'); $('bringFile').value = ''; };

/** Opened by the PC's app: it hands the data over once this page says it's ready. */
function listen() {
  const pc = window.opener;
  if (!pc) return;
  let got = false;
  addEventListener('message', e => {
    if (e.source !== pc || got || !(e.data?.raidRemote instanceof ArrayBuffer)) return;
    got = true;
    offer(e.data.raidRemote, `your PC (${new URL(e.origin).hostname})`);
  });
  $('bringWait').hidden = false;
  // Only says "ready", so it doesn't matter who hears it.
  const say = () => { if (!got) { pc.postMessage('raid-remote-ready', '*'); setTimeout(say, 500); } };
  say();
}

/** Starts a new version right after opening the app, or else once it's in the background, so it never gets in the way. */
function renew(registration) {
  const sw = navigator.serviceWorker, opened = performance.now();
  if (!sw.controller) return; // the first visit: nothing to renew
  let going = false;
  const start = next => {
    const go = () => {
      if (going || !document.hidden && (performance.now() - opened > 15000 || document.querySelector('dialog[open]') || location.hash === '#from-pc')) return;
      going = true;
      sw.addEventListener('controllerchange', () => location.reload(), { once: true });
      next.postMessage('take-over');
    };
    go();
    document.addEventListener('visibilitychange', go);
  };
  const watch = next => { if (next.state === 'installed') start(next); else next.addEventListener('statechange', () => { if (next.state === 'installed') start(next); }); };
  if (registration.waiting) start(registration.waiting);
  else if (registration.installing) watch(registration.installing);
  registration.addEventListener('updatefound', () => watch(registration.installing));
}

window.phone = {
  ask,
  /** True when there's data to work with. Otherwise the page shows how to bring it over. */
  async ready() {
    if ('serviceWorker' in navigator) {
      try {
        renew(await navigator.serviceWorker.register('sw.js'));
        // The pictures come from it, so wait until it's in charge. The app also works without.
        if (!navigator.serviceWorker.controller) await Promise.race([new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true })), new Promise(r => setTimeout(r, 4000))]);
      } catch { /* private browsing */ }
    }
    if (location.hash === '#from-pc') { listen(); return false; }
    return files.has();
  },
  async forget() { worker?.terminate(); worker = null; await files.clear(); await caches.delete(pictureCache); localStorage.clear(); restart(); },
};
dispatchEvent(new Event('phone-ready'));
