// Runs the build finder beside the page, so the page never freezes. Keeps the data in this phone's browser and sends it nowhere.
import { dotnet } from './_framework/dotnet.js';
import { files } from './storage.js';

const start = (async () => {
  const { getAssemblyExports, getConfig, runMain } = await dotnet.create();
  const { Bridge } = await getAssemblyExports(getConfig().mainAssemblyName);
  await runMain();
  for (const [name, text] of await files.all()) Bridge.Put(name, text);
  return Bridge;
})();

let last = Promise.resolve(), asking = 0; // one message at a time
globalThis.tested = n => postMessage({ id: asking, tested: n });
onmessage = ({ data: { id, message } }) => {
  last = last.then(async () => {
    try {
      asking = id;
      const bridge = await start, reply = await bridge.Ask(JSON.stringify(message));
      const changed = bridge.Changed();
      if (changed.length) await files.put(changed.map(name => [name, bridge.Text(name)]));
      postMessage({ id, reply });
    } catch (e) { postMessage({ id, reply: JSON.stringify({ ok: false, error: `Something went wrong on this phone. (${e.message ?? e})` }) }); }
  });
};
