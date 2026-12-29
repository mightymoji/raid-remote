'use strict';
// How to add the app to the Home Screen, per device. Used by the page on the PC and by both apps. Words between stars are bold.

/** device: iphone, ipad, pixel, galaxy or android. app: 'pc' for the app from the PC, 'go' for the one without it. */
function homeSteps(device, app) {
  const name = app === 'go' ? 'Raid Go' : 'Raid Remote';
  // On Apple devices, the Home Screen app shares nothing with Safari.
  const again = app === 'go' ? `Open *${name}* from your Home Screen, then open the file you saved from the PC's app. It keeps its own data.`
    : `Open *${name}* from your Home Screen and type the *pairing code* the PC shows then. It connects separately from Safari.`;
  const add = 'Scroll down and tap *Add to Home Screen*. Leave *Open as Web App* on if you see it, then tap *Add*.';
  const chrome = 'In Chrome, tap the *three dots* at the top right, then *Add to Home screen*. If it asks, choose *Install* or *Create shortcut*.';
  const done = `Tap *Add*, then open *${name}* from your Home screen. ${app === 'go' ? 'An account you already brought over is there too.' : "There's no need to connect again."}`;
  const missing = "Don't see it there? Look in your list of all apps, and drag it to your Home screen.";
  return {
    iphone: ['In Safari, tap *Share*, the square with an arrow. If you don\'t see it, hold your finger on the *address bar*, or tap the *three dots* next to it, then choose *Share*.', add, again],
    ipad: ['In Safari, tap *Share* at the top right, the square with an arrow.', add, again],
    pixel: [chrome, done, missing],
    galaxy: ['In Samsung Internet, tap the *three lines* at the bottom right, then *Add page to*, then *Home screen*. In Chrome, tap the *three dots*, then *Add to Home screen*.', done, missing],
    android: [chrome, done, missing],
  }[device] ?? [];
}

function drawHomeSteps(list, device, app) {
  list.replaceChildren(...homeSteps(device, app).map(s => {
    const li = document.createElement('li');
    li.append(...s.split('*').map((t, i) => { if (i % 2 === 0) return t; const b = document.createElement('b'); b.textContent = t; return b; }));
    return li;
  }));
  let note = list.nextElementSibling;
  if (!note?.classList.contains('homeNote')) { note = document.createElement('p'); note.className = 'homeNote'; list.after(note); }
  note.textContent = "Use a normal tab. Private or incognito tabs may not let you add it, and they forget everything when you close them.";
}