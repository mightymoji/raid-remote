// Keeps the app's own files on the phone, so it opens without internet. build-phone.ps1 fills in the list.
const version = '06dc37278a51', list = ['./', '_framework/dotnet.js', '_framework/dotnet.native.bbiwzaak48.js', '_framework/dotnet.native.brtyf2p7t5.wasm', '_framework/dotnet.runtime.l54crp4aof.js', '_framework/RaidHelper.Phone.wi7tbti2fx.wasm', '_framework/System.Collections.Concurrent.k7bxwt30ew.wasm', '_framework/System.Collections.xnlgz39ehq.wasm', '_framework/System.IO.Pipelines.vuwndiig77.wasm', '_framework/System.Linq.p3r7fcisu2.wasm', '_framework/System.Linq.Parallel.0v7p70cme1.wasm', '_framework/System.Memory.qqp7w9yadl.wasm', '_framework/System.Private.CoreLib.s9q6cknl6m.wasm', '_framework/System.Private.Uri.8udx5omnve.wasm', '_framework/System.Runtime.8e55k4n7jw.wasm', '_framework/System.Runtime.InteropServices.it63fnrz19.wasm', '_framework/System.Runtime.InteropServices.JavaScript.4enefvrymj.wasm', '_framework/System.Runtime.Intrinsics.mc0zpy8wep.wasm', '_framework/System.Security.Cryptography.v4sklm9inp.wasm', '_framework/System.Text.Encodings.Web.ar1odtdgv1.wasm', '_framework/System.Text.Json.x9wrd0ry5v.wasm', '_framework/System.Text.RegularExpressions.ywi5wispr6.wasm', '_framework/System.Threading.kbsfaelrgb.wasm', '_framework/System.Threading.Tasks.Parallel.eo2a9sif5b.wasm', 'app.css', 'app.js', 'app.webmanifest', 'icon.png', 'index.html', 'licenses.txt', 'phone.js', 'storage.js', 'worker.js'], app = `raid-remote-app-${version}`;

self.addEventListener('install', e => e.waitUntil(caches.open(app).then(c => c.addAll(list.map(f => new Request(f, { cache: 'reload' }))))));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('raid-remote-app-') && name !== app) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url), scope = self.registration.scope;
  if (e.request.method !== 'GET' || !url.href.startsWith(scope)) return;
  // Pictures only ever come from what the PC handed over. They're never asked for on the web.
  if (url.href.slice(scope.length).startsWith('picture/')) { e.respondWith(caches.open('raid-remote-pictures').then(c => c.match(url.href)).then(r => r ?? new Response(null, { status: 404 }))); return; }
  e.respondWith(caches.open(app).then(c => c.match(url.origin + url.pathname)).then(r => r ?? fetch(e.request)));
});
