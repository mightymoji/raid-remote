// Keeps the app's own files on the phone, so it opens without internet. build-phone.ps1 fills in the list.
const version = 'ee1bcd326795', list = ['./', '_framework/dotnet.js', '_framework/dotnet.native.cge7wggzfv.js', '_framework/dotnet.native.ij4ctjjcx6.wasm', '_framework/dotnet.runtime.l54crp4aof.js', '_framework/RaidHelper.Phone.f001r3w8vi.wasm', '_framework/System.Collections.a3f6o7amyl.wasm', '_framework/System.Collections.Concurrent.lx02fo799m.wasm', '_framework/System.Console.lc6k1r7gkj.wasm', '_framework/System.IO.Pipelines.sfqwrtbp8m.wasm', '_framework/System.Linq.dqyng2ttbg.wasm', '_framework/System.Linq.Parallel.zme804mn3o.wasm', '_framework/System.Memory.xvhyq58dy5.wasm', '_framework/System.Numerics.Vectors.68v9lpvhym.wasm', '_framework/System.Private.CoreLib.gwl1tzgftt.wasm', '_framework/System.Private.Uri.r9jpyu0278.wasm', '_framework/System.Runtime.18n4ipl4zd.wasm', '_framework/System.Runtime.InteropServices.it63fnrz19.wasm', '_framework/System.Runtime.InteropServices.JavaScript.8jolq4025v.wasm', '_framework/System.Runtime.Intrinsics.mc0zpy8wep.wasm', '_framework/System.Security.Cryptography.xxze3fyfkn.wasm', '_framework/System.Text.Encodings.Web.eihnmamr16.wasm', '_framework/System.Text.Json.ixxeny7ws8.wasm', '_framework/System.Text.RegularExpressions.bhttiu047z.wasm', '_framework/System.Threading.cph7x6sk0m.wasm', '_framework/System.Threading.Tasks.Parallel.25k7fiap9q.wasm', '_framework/System.Threading.Thread.9rerbkcay9.wasm', 'app.css', 'app.js', 'app.webmanifest', 'home.js', 'icon.png', 'index.html', 'licenses.txt', 'phone.js', 'storage.js', 'worker.js'], app = `raid-remote-app-${version}`;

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
