// Keeps the app's own files on the phone, so it opens without internet. build-phone.ps1 fills in the list.
const version = '98b31c1e9af9', list = ['./', '_framework/dotnet.js', '_framework/dotnet.native.g760ilxprv.wasm', '_framework/dotnet.native.uhyv06tokl.js', '_framework/dotnet.runtime.l54crp4aof.js', '_framework/RaidHelper.Phone.39lym3apbq.wasm', '_framework/System.Collections.Concurrent.nbefn1pw0t.wasm', '_framework/System.Collections.xw5ww36j0i.wasm', '_framework/System.IO.Pipelines.sfqwrtbp8m.wasm', '_framework/System.Linq.e2vpw8jk2k.wasm', '_framework/System.Linq.Parallel.sc9ugljynp.wasm', '_framework/System.Memory.xvhyq58dy5.wasm', '_framework/System.Private.CoreLib.1sgbs1faga.wasm', '_framework/System.Private.Uri.r9jpyu0278.wasm', '_framework/System.Runtime.23vm1h4zhm.wasm', '_framework/System.Runtime.InteropServices.it63fnrz19.wasm', '_framework/System.Runtime.InteropServices.JavaScript.jmp6pgt24h.wasm', '_framework/System.Runtime.Intrinsics.mc0zpy8wep.wasm', '_framework/System.Security.Cryptography.5hxzw6lav5.wasm', '_framework/System.Text.Encodings.Web.eihnmamr16.wasm', '_framework/System.Text.Json.qrhkso2nim.wasm', '_framework/System.Text.RegularExpressions.2rdof5dvwl.wasm', '_framework/System.Threading.btsdcfkr8q.wasm', '_framework/System.Threading.Tasks.Parallel.l4c03z025y.wasm', 'app.css', 'app.js', 'app.webmanifest', 'home.js', 'icon.png', 'index.html', 'licenses.txt', 'phone.js', 'storage.js', 'worker.js'], app = `raid-remote-app-${version}`;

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
