// Keeps the app's own files on the phone, so it opens without internet. build-phone.ps1 fills in the list.
const version = '8f841231c388', list = ['./', '_framework/dotnet.js', '_framework/dotnet.native.bc4wrwz2ly.js', '_framework/dotnet.native.fejk9btpay.wasm', '_framework/dotnet.runtime.l54crp4aof.js', '_framework/RaidHelper.Phone.6tpfbrxs86.wasm', '_framework/System.Collections.Concurrent.69szcille3.wasm', '_framework/System.Collections.eh94qwd36g.wasm', '_framework/System.IO.Pipelines.sfqwrtbp8m.wasm', '_framework/System.Linq.dchqa61ts7.wasm', '_framework/System.Linq.Parallel.zme804mn3o.wasm', '_framework/System.Memory.xvhyq58dy5.wasm', '_framework/System.Numerics.Vectors.68v9lpvhym.wasm', '_framework/System.Private.CoreLib.hb6ny6u3fy.wasm', '_framework/System.Private.Uri.r9jpyu0278.wasm', '_framework/System.Runtime.b51hp1zje1.wasm', '_framework/System.Runtime.InteropServices.it63fnrz19.wasm', '_framework/System.Runtime.InteropServices.JavaScript.jmp6pgt24h.wasm', '_framework/System.Runtime.Intrinsics.mc0zpy8wep.wasm', '_framework/System.Security.Cryptography.5hxzw6lav5.wasm', '_framework/System.Text.Encodings.Web.eihnmamr16.wasm', '_framework/System.Text.Json.strkqr2j6v.wasm', '_framework/System.Text.RegularExpressions.7oefj69pyg.wasm', '_framework/System.Threading.btsdcfkr8q.wasm', '_framework/System.Threading.Tasks.Parallel.25k7fiap9q.wasm', 'app.css', 'app.js', 'app.webmanifest', 'home.js', 'icon.png', 'index.html', 'licenses.txt', 'phone.js', 'storage.js', 'worker.js'], app = `raid-remote-app-${version}`;

self.addEventListener('install', e => e.waitUntil(caches.open(app).then(c => c.addAll(list.map(f => new Request(f, { cache: 'reload' }))))));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('raid-remote-app-') && name !== app) await caches.delete(name);
  await self.clients.claim();
})()));
self.addEventListener('message', e => { if (e.data === 'take-over') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url), scope = self.registration.scope;
  if (e.request.method !== 'GET' || !url.href.startsWith(scope)) return;
  // Pictures only ever come from what the PC handed over. They're never asked for on the web.
  if (url.href.slice(scope.length).startsWith('picture/')) { e.respondWith(caches.open('raid-remote-pictures').then(c => c.match(url.href.split('?')[0])).then(r => r ?? new Response(null, { status: 404 }))); return; }
  e.respondWith(caches.open(app).then(c => c.match(url.origin + url.pathname)).then(r => r ?? fetch(e.request)));
});
