'use strict';
// The phone app. Talks to the PC over one WebSocket; the messages are in docs/phone-protocol.md.
// The app that works without the PC is this same file, with phone.js answering instead.

const $ = id => document.getElementById(id);
/** Makes an element. Text always goes in as text, never as HTML. */
const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children.filter(c => c || c === 0));
  return e;
};
// Raid's data still calls the Shadowkin Samurai.
const words = s => s === 'Samurai' ? 'Shadowkin' : s.replace(/([a-z])([A-Z])/g, '$1 $2');
const count = n => Number(n).toLocaleString('en-US');
const when = iso => new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const statNames = { Health: 'HP', Attack: 'ATK', Defense: 'DEF', Speed: 'SPD', CritRate: 'C.RATE', CritDamage: 'C.DMG', Resistance: 'RES', Accuracy: 'ACC' };

const saved = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const save = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private browsing */ } };

const statList = Object.keys(statNames);
const showStat = (s, v) => count(v) + (s.startsWith('Crit') ? '%' : '');
const toggle = (text, on, onclick) => { const b = el('button', { type: 'button', textContent: text, onclick }); b.setAttribute('aria-pressed', on); return b; };

let choices = { keepGear: [], borrow: false, mustHave: {}, sendToRaid: false, instant: false, setTeam: false, borrowAll: true }, areas = [], teams = [], teamBuilds = [], dungeonTeams = [], favoriteTeams = [], pvpTeams = [], vaultNotes = [];
let champions = [], goals = [], status = null, stars = saved('stars', 0), syncing = false;

// ---- Connection

const noPc = document.documentElement.dataset.on === 'phone';
let socket = null, nextId = 1, retry = 0, misses = 0, quiet = 0, known = 0, running = ''; // the version this page came with
const waiting = new Map();

function ask(type, more = {}) {
  if (noPc) return window.phone.ask(type, more);
  return new Promise((resolve, reject) => {
    if (socket?.readyState !== WebSocket.OPEN) { reject(new Error("Can't reach the PC.")); return; }
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    socket.send(JSON.stringify({ ...more, id, type }));
  });
}

// ---- How many builds a search has scored: live while it runs, and on the result

let tested = 0;
const big = n => n < 1e6 ? count(n) : n < 1e9 ? `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} million` : n < 1e12 ? `${(n / 1e9).toFixed(n < 1e10 ? 1 : 0)} billion` : `${(n / 1e12).toFixed(1)} trillion`;
const testedText = () => tested ? `${big(tested)} builds tested so far` : 'Getting your gear ready...';
function heardTested(n) { tested = n; for (const e of document.querySelectorAll('.tested span')) e.textContent = testedText(); }
addEventListener('tested', e => heardTested(e.detail)); // from the app without a PC
/** Nobody knows beforehand how many it takes, so the bar only says that it is working. */
const testedBox = () => el('div', { className: 'tested' }, el('i'), el('span', { textContent: testedText() }));
/** Shows it under a search button for as long as that search runs. */
function testing(button, busy) {
  const box = button.nextElementSibling?.classList.contains('tested') ? button.nextElementSibling : null;
  if (!busy) box?.remove();
  else if (!box) { tested = 0; button.after(testedBox()); }
}
const pickedFrom = n => n > 0 && el('p', { className: 'fine picked', textContent: `Picked from ${big(n)} builds.` });

async function connect() {
  if (noPc) return;
  clearTimeout(retry);
  if (socket && socket.readyState <= WebSocket.OPEN) return;
  // After sleeping, the browser first tries its old connections again, one by one, and each takes seconds to give up. A socket is always a new one, so it goes first.
  if (!known) try { if (!await greet()) { $('offline').hidden = true; show('pair'); return; } } catch { lost(); return; }
  if (socket && socket.readyState <= WebSocket.OPEN) return;
  const again = known > 0;
  known = Math.max(0, known - 1);
  const s = socket = new WebSocket(`ws://${location.host}/ws`);
  s.onopen = async () => {
    $('offline').hidden = true;
    quiet = misses = 0;
    known = 3;
    if (again) (async () => { for (let i = 0; i < 8; i++) try { await greet(); return; } catch { } })();
    try { await load(); } catch (e) { fail(e); }
  };
  quiet = 0;
  s.onmessage = m => {
    quiet = 0;
    const reply = JSON.parse(m.data), w = waiting.get(reply.id);
    if (reply.alive) return;
    if (reply.tested) { heardTested(reply.tested); return; }
    waiting.delete(reply.id);
    if (reply.ok) w?.resolve(reply.result); else w?.reject(new Error(reply.error));
  };
  s.onclose = () => {
    if (s !== socket) return;
    socket = null;
    for (const w of waiting.values()) w.reject(new Error('Lost the connection to the PC.'));
    waiting.clear();
    lost();
  };
}

/** Asks the PC if this device is paired, and which version runs there. */
async function greet() {
  const r = await fetch('paired', { cache: 'no-store', signal: AbortSignal.timeout(5000) });
  const { paired, version = '', light = false } = await r.json();
  document.documentElement.classList.toggle('light', light); // only ever on the PC itself, when that's a slow one
  if (running && version && version !== running) location.reload(); // the PC was updated while this page was open
  running ||= version;
  return paired;
}

function lost() {
  misses++;
  $('offline').textContent = misses < 5 ? "Can't reach the PC. Trying again..." : "Still can't reach the PC. Check that it's awake, that Raid Remote is running there, and that this phone is on the same Wi-Fi. If that's all fine, open Connect a phone on the PC and scan the code again: its address may have changed.";
  if (!document.hidden) $('offline').hidden = false;
  clearTimeout(retry);
  retry = setTimeout(connect, misses < 3 ? 1000 : 3000);
}
/** A connection can be dead and still look open, after the phone slept or changed Wi-Fi. The PC says something every 4 seconds, so silence means that. */
setInterval(() => {
  if (noPc || document.hidden || !socket || socket.readyState > WebSocket.OPEN || ++quiet < 5) return;
  const dead = socket;
  dead.onclose();
  dead.onopen = dead.onmessage = null;
  dead.close();
  connect();
}, 3000);
addEventListener('online', () => connect());
// iPhones cut the connection when the app is in the background.
document.addEventListener('visibilitychange', () => { if (!document.hidden) { quiet = Math.max(quiet, 2); connect(); } });

async function load() {
  const before = status?.key;
  status = await ask('status');
  // Another account: everything on this page belongs to the old one.
  if (before && status.key && before !== status.key) { location.hash = '#/'; location.reload(); return; }
  // All at once: waiting for each answer before the next question costs a phone on Wi-Fi a round trip every time.
  const some = status.champions > 0;
  [goals, champions, choices, { teams, builds: teamBuilds }, dungeonTeams, favoriteTeams, pvpTeams, vaultNotes, areas] = await Promise.all([ask('goals'), some ? ask('champions') : [], ask('choices'), ask('teams'),
    ask('dungeonTeams'), ask('favoriteTeams'), ask('pvpTeams'), some ? ask('vaultNotes').catch(() => []) : [], ask('stages').catch(() => [])]); // no stages before the first sync
  champions.sort((a, b) => b.rank - a.rank || b.level - a.level || a.name.localeCompare(b.name));
  route();
}

function fail(e) {
  if (!$('gear').hidden) { $('gearError').textContent = e.message; return; }
  if (!$('events').hidden) { $('eventsError').textContent = e.message; return; }
  if (!$('mercy').hidden) { $('mercyError').textContent = e.message; return; }
  if (!$('pvp').hidden) { $('pvpError').textContent = e.message; return; }
  if (!$('stages').hidden) { $('stageError').textContent = e.message; return; }
  $('empty').textContent = e.message;
  $('empty').hidden = false;
  if ($('list').hidden && $('champion').hidden) show('list');
}

// ---- Pages

const show = id => { 
  for (const p of ['pair', 'bring', 'list', 'champion', 'stages', 'teams', 'team', 'gear', 'pvp', 'events', 'mercy']) $(p).hidden = p !== id;
  $('nav').hidden = id === 'pair' || id === 'bring';
  const at = { list: 0, champion: 0, stages: 1, pvp: 2, teams: 3, team: 3, gear: 4, events: 5, mercy: 6 }[id];
  [...$('nav').children].forEach((a, i) => { if (i === at) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
};

let scroll = 0;
function route() {
  if (!status) return;
  const id = Number(location.hash.match(/^#\/champion\/(\d+)$/)?.[1]);
  const c = champions.find(x => x.id === id);
  if (!$('list').hidden) scroll = scrollY;
  const team = teams.find(t => `#/team/${t.id}` === location.hash);
  if (c) { show('champion'); openChampion(c); scrollTo(0, 0); }
  else if (location.hash === '#/stages') { show('stages'); drawStages(); scrollTo(0, 0); }
  else if (location.hash === '#/pvp') { show('pvp'); drawPvp(); scrollTo(0, 0); }
  else if (location.hash === '#/gear') { show('gear'); openCleanup(); scrollTo(0, 0); }
  else if (location.hash === '#/events') { show('events'); openEvents(); scrollTo(0, 0); }
  else if (location.hash === '#/mercy') { show('mercy'); openMercy(); scrollTo(0, 0); }
  else if (team) { show('team'); openTeam(team); scrollTo(0, 0); }
  else if (/^#\/teams?/.test(location.hash)) { show('teams'); drawTeams(); scrollTo(0, 0); }
  else { const back = $('list').hidden; show('list'); drawList(); if (back) scrollTo(0, scroll); }
}
addEventListener('hashchange', route);
$('back').onclick = () => { if (cameFrom) history.back(); else location.hash = '#/'; };
let cameFrom = false; // opened from inside the app, so Back can return there
const openPage = hash => { cameFrom = true; location.hash = hash; };

// ---- Pairing

/** The QR code on the PC carries the pairing code after the #, which browsers never send along. */
let picked = ''; // the kind of device chosen on the PC, because Android browsers don't tell
function takeCode() {
  const [, code, on] = location.hash.match(/^#pair=(\d{6})(?:&on=(\w+))?$/) ?? [];
  if (!code) return;
  picked = { pixel: 'Google Pixel', galaxy: 'Samsung Galaxy' }[on] ?? '';
  history.replaceState(null, '', '/');
  $('code').value = code;
  $('pairHow').textContent = 'The pairing code is filled in. Tap Connect.';
}
takeCode();
addEventListener('hashchange', takeCode);

/** 'iphone', 'ipad' or ''. Either one calls itself a Mac when it asks for desktop websites; then only the screen tells them apart. */
function appleKind() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iphone';
  if (/iPad/.test(ua)) return 'ipad';
  if (!/Mac/.test(ua) || navigator.maxTouchPoints < 2) return '';
  return Math.min(screen.width, screen.height) < 600 ? 'iphone' : 'ipad';
}

/** Steps for this phone, unless the app is already opened from the Home Screen. */
{
  const ua = navigator.userAgent, apple = appleKind();
  const kind = apple || (/Android/.test(ua) ? (/SamsungBrowser|SM-/.test(ua) || picked === 'Samsung Galaxy' ? 'galaxy' : 'android') : '');
  const open = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  for (const box of document.querySelectorAll('.addHome')) {
    box.hidden = !kind || open;
    drawHomeSteps(box.querySelector('.homeList'), kind, noPc ? 'go' : 'pc');
  }
  $('homeFirst').textContent = apple ? 'You can do this now, before you connect. The Home Screen app needs its own code.' : 'Connect first, then do this.';
}
$('pairForm').onsubmit = async e => {
  e.preventDefault();
  $('pairError').textContent = '';
  try {
    const device = { iphone: 'iPhone', ipad: 'iPad' }[appleKind()] ?? (/Android/.test(navigator.userAgent) ? picked || (/Mobile/.test(navigator.userAgent) ? 'Android phone' : 'Android tablet') : /Windows/.test(navigator.userAgent) ? 'Windows computer' : /Mac/.test(navigator.userAgent) ? 'Mac' : 'Browser');
    const r = await fetch('pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: $('code').value, device }) });
    if (!r.ok) throw new Error((await r.json()).error);
    $('code').value = '';
    connect();
  } catch (x) { $('pairError').textContent = x instanceof TypeError ? "Can't reach the PC." : x.message; }
};

// ---- Champion list

/** Only there with more than one account. Each has its own champions, teams, builds, mercy counters and choices. */
function drawAccounts() {
  const list = status.accounts ?? [], box = $('account');
  $('accountBox').hidden = list.length < 2;
  box.replaceChildren(...list.map(a => option(a.key, `${a.name || 'Account'} (${count(a.champions)} champions)`, a.key === status.key)));
  box.disabled = syncing;
}
$('account').onchange = async e => {
  e.target.disabled = true;
  $('accountError').textContent = '';
  try { await ask('useAccount', { key: e.target.value }); await load(); } catch (x) { $('accountError').textContent = x.message; drawAccounts(); }
};
function drawList() {
  drawAccounts();
  $('synced').textContent = status.syncedAt ? `Synced ${when(status.syncedAt)}${noPc ? '. Sync needs your PC' : status.syncTook ? `, took ${Math.max(1, Math.round(status.syncTook))} s` : ''}` : 'Not synced yet';
  $('ranks').replaceChildren(...[[0, 'All'], [6, '6 stars'], [5, '5 stars'], [4, '4 stars']].map(([n, text]) => {
    const b = el('button', { type: 'button', textContent: text, onclick: () => { stars = n; save('stars', n); drawList(); } });
    b.setAttribute('aria-pressed', stars === n);
    return b;
  }));
  drawVault();
  const found = matching();
  $('champions').replaceChildren(...found.map(c => el('li', {}, card(c, () => openPage(`#/champion/${c.id}`)))));
  const parts = [filter.sort && `${sortNames[filter.sort]} first`, ...Object.entries(filter.mins).map(([k, v]) => `${sortNames[k]} ${count(v)}+`), rarities.filter(x => filter.rarity.includes(x)).join(' or '), ...filter.effects].filter(Boolean);
  $('filtered').textContent = parts.length ? `${found.length} found: ${parts.join(', ')}` : '';
  $('filtered').hidden = !parts.length;
  $('filter').setAttribute('aria-pressed', parts.length > 0);
  $('empty').hidden = found.length > 0;
  $('empty').textContent = champions.length ? 'No champions match.' : 'No account data yet. Tap Sync, or use the button on the PC.';
}
$('search').oninput = drawList;

/** Champions in Raid's Reserve Vault that are used here, or are worth using. Raid takes all their gear off there. */
function drawVault() {
  const box = $('vaultNote'), n = vaultNotes.length, some = vaultNotes.slice(0, 4);
  box.hidden = !n && !(champions.length && status.vaultsKnown === false);
  if (box.hidden) return;
  if (!n) return box.replaceChildren(el('p', { textContent: 'Sync once, and the app tells you when a champion you use sits in your Reserve Vault.' }), syncButton());
  box.replaceChildren(...[el('b', { textContent: n === 1 ? `${vaultNotes[0].name} is in your Reserve Vault` : `${n} champions are in your Reserve Vault but probably shouldn't be` }),
    el('p', { textContent: "Raid takes all gear off champions in there. To use them, open Champion Vaults in Raid, tap them and press To Collection, then sync." }),
    el('ul', { className: 'vaulted' }, ...some.map(v => el('li', {}, ...[byId(v.championId) && tint(face(byId(v.championId)), byId(v.championId)), el('div', {}, el('b', { textContent: v.name }), el('span', { className: 'soft', textContent: v.why })),
      el('button', { type: 'button', textContent: 'Leave there', ariaLabel: `Leave ${v.name} in reserve`, onclick: () => leaveInVault([v.championId]) })].filter(Boolean)))),
    n > some.length && el('button', { type: 'button', textContent: `Leave all ${n} there`, onclick: () => leaveInVault(vaultNotes.map(v => v.championId)) })].filter(Boolean));
}
async function leaveInVault(ids) {
  try { choices = await ask('saveChoices', { choices: { fineInReserve: [...new Set([...choices.fineInReserve ?? [], ...ids])] } }); vaultNotes = await ask('vaultNotes'); drawVault(); }
  catch (e) { $('vaultNote').append(el('p', { className: 'error', textContent: e.message })); }
}
/** What to know before giving somebody in a vault new gear. */
const vaultFlag = list => {
  const there = list.filter(c => c?.vault), named = v => there.filter(c => c.vault === v).map(c => c.name).join(', ');
  return there.length ? el('p', { className: 'flag', textContent: `${['Master', 'Reserve'].filter(named).map(v => `In your ${v} Vault: ${named(v)}.`).join(' ')} Raid only changes gear of champions in your collection, so move ${there.length === 1 ? 'this one' : 'them'} there first.${named('Reserve') ? ' In the Reserve Vault all gear comes off.' : ''}` }) : null;
};

const card = (c, onclick) => tint(el('button', { type: 'button', className: 'card', onclick }, face(c, filter.sort), el('b', { textContent: c.name })), c);

// Filters stay as you left them.
const sortNames = { damage: 'Damage', ...statNames };
const rarities = ['Mythical', 'Legendary', 'Epic', 'Rare', 'Uncommon', 'Common'];
const filter = { sort: '', mins: {}, effects: [], rarity: [], ...saved('filter', {}) };
const valueOf = (c, key) => key === 'damage' ? c.damage : c.stats[key];

/** Champions that fit the search, stars and filters. */
function matching(q = $('search').value) {
  const name = q.trim().toLowerCase();
  const found = champions.filter(c => (!stars || c.rank === stars) && c.name.toLowerCase().includes(name)
    && Object.entries(filter.mins).every(([k, v]) => valueOf(c, k) >= v) && filter.effects.every(e => c.effects.some(x => x.name === e))
    && (!filter.rarity.length || filter.rarity.includes(c.rarity)));
  return filter.sort ? found.sort((a, b) => valueOf(b, filter.sort) - valueOf(a, filter.sort)) : found;
}

function drawFilter() {
  $('rarities').replaceChildren(...rarities.map(x => {
    const on = filter.rarity.includes(x), b = toggle(`${x} (${champions.filter(c => c.rarity === x).length})`, on, () => { filter.rarity = on ? filter.rarity.filter(y => y !== x) : [...filter.rarity, x]; drawFilter(); });
    b.classList.add('rare');
    return tint(b, { rarity: x });
  }));
  $('sorts').replaceChildren(...['', ...Object.keys(sortNames)].map(k => toggle(k ? sortNames[k] : 'Stars', filter.sort === k, () => { filter.sort = k; drawFilter(); })));
  const kinds = { Debuff: 'Debuffs', Buff: 'Buffs', Bad: 'Other effects on enemies', Good: 'Other effects for your team' };
  const number = new Map();
  for (const c of champions) for (const e of c.effects) number.set(`${e.kind}:${e.name}`, (number.get(`${e.kind}:${e.name}`) ?? 0) + 1);
  const icon = name => picture(`effect-${name.replace(/[^A-Za-z]/g, '')}`), missing = saved('showMissing', false);
  const none = kind => (status?.effects ?? []).filter(e => e.kind === kind && !number.has(`${kind}:${e.name}`)).map(e => e.name).sort((a, b) => a.localeCompare(b));
  const missingBox = kind => {
    const list = none(kind), what = kind.toLowerCase();
    return !list.length ? [el('p', { className: 'fine', textContent: `Your champions bring every ${what} there is.` })] : [
      el('p', { className: 'fine missingTitle', textContent: `You're missing ${list.length}. None of your champions bring ${list.length === 1 ? 'this' : 'these'}:` }),
      el('ul', { className: 'missing' }, ...list.map(name => el('li', {}, icon(name), name)))];
  };
  const look = champions.length > 0 && toggle('Show missing effects', missing, () => { save('showMissing', !missing); drawFilter(); $('missingToggle').focus(); });
  if (look) look.id = 'missingToggle';
  $('effects').replaceChildren(...look ? [el('div', { className: 'chips small missingRow' }, look)] : [], ...Object.entries(kinds).flatMap(([kind, title]) => {
    const list = [...number].filter(([k]) => k.startsWith(`${kind}:`)).map(([k, n]) => [k.slice(kind.length + 1), n]).sort((a, b) => a[0].localeCompare(b[0]));
    const real = kind === 'Buff' || kind === 'Debuff'; // Raid has no icons for the others
    const gaps = missing && real && champions.length ? missingBox(kind) : [];
    return list.length || gaps.length ? [el('h3', { textContent: title }), el('div', { className: 'chips small' }, ...list.map(([name, n]) => {
      const b = toggle(`${name} (${n})`, filter.effects.includes(name), () => {
        filter.effects = filter.effects.includes(name) ? filter.effects.filter(e => e !== name) : [...filter.effects, name];
        drawFilter();
      });
      if (real) b.prepend(icon(name));
      return b;
    })), ...gaps] : [];
  }));
  countFilter();
}
function countFilter() {
  save('filter', filter);
  const n = matching().length;
  $('filterDone').textContent = `Show ${n} ${n === 1 ? 'champion' : 'champions'}`;
}
function drawMins() {
  $('mins').replaceChildren(...Object.entries(sortNames).map(([k, name]) => el('label', {}, name,
    el('input', { type: 'number', inputMode: 'numeric', min: 0, placeholder: 'Any', value: filter.mins[k] ?? '', oninput: e => {
      const v = Number(e.target.value);
      if (v > 0) filter.mins[k] = v; else delete filter.mins[k];
      countFilter();
    } }))));
}
$('filter').onclick = () => { drawFilter(); drawMins(); $('filterDialog').showModal(); };
$('filterClear').onclick = () => { Object.assign(filter, { sort: '', mins: {}, effects: [], rarity: [] }); drawFilter(); drawMins(); };
$('filterDone').onclick = () => $('filterDialog').close();
$('filterDialog').addEventListener('close', drawList);

// ---- Pictures and frames

const slots = ['Weapon', 'Helmet', 'Shield', 'Gloves', 'Chest', 'Boots', 'Ring', 'Amulet', 'Banner'];
const starsOf = n => el('span', { className: 'stars', textContent: '\u2605'.repeat(n), ariaLabel: `${n} stars` });
/** A game picture. Tries a few times; a piece without one shows its slot in words. Raise the number when a picture was wrong: browsers keep them for a week. */
function picture(name) {
  if (!name) return name;
  const src = `picture/${encodeURIComponent(name)}?2`;
  let tries = 0;
  // The PC may still be copying it, or the connection dropped for a moment.
  const again = img => { img.loading = 'eager'; img.src = `${src}&try=${++tries}`; };
  return el('img', { src, alt: '', loading: 'lazy', onload: e => {
    e.target.style.visibility = e.target.style.display = '';
    e.target.parentElement?.classList.remove('noPicture');
  }, onerror: e => {
    const img = e.target, wait = [2, 8, 32][tries];
    img.style.visibility = 'hidden';
    if (wait) { setTimeout(() => { if (img.isConnected) again(img); }, wait * 1000); return; }
    img.style.display = 'none';
    img.parentElement?.classList.add('noPicture');
    lostPictures.set(img, again);
  } });
}
/** Pictures that never came. They get another try every minute, and when you come back to the page. */
const lostPictures = new Map();
function findPictures() {
  if (document.hidden) return;
  const all = [...lostPictures];
  lostPictures.clear();
  for (const [img, again] of all) if (img.isConnected) again(img);
}
setInterval(findPictures, 60000);
document.addEventListener('visibilitychange', findPictures);
addEventListener('online', findPictures);
/** Colors the frame by rarity and affinity. */
function tint(e, x) {
  if (/^\w+$/.test(x.rarity ?? '')) e.style.setProperty('--rarity', `var(--${x.rarity})`);
  if (/^\w+$/.test(x.affinity ?? '')) e.style.setProperty('--affinity', `var(--${x.affinity})`);
  return e;
}
/** A drawing's part. */
const make = (tag, props) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in props) e.setAttribute(k, props[k]); return e; };
/** A lock on the picture of a champion set to Keep gear. It's always there and hidden for the others, so one tap changes every picture of them at once. */
function lockOf(c) {
  const lock = make('svg', { viewBox: '0 0 24 24', class: 'keepLock', role: 'img', 'aria-label': 'Keeps their gear' });
  lock.append(make('path', { d: 'M7.500 11V8a4.500 4.500 0 0 1 9 0v3', class: 'bow' }), make('rect', { x: 5, y: 10.5, width: 14, height: 10.5, rx: 2.5 }));
  lock.dataset.champion = c.id;
  lock.classList.toggle('off', !choices.keepGear.includes(c.id));
  return lock;
}
function drawLocks() { for (const x of document.querySelectorAll('svg.keepLock')) x.classList.toggle('off', !choices.keepGear.includes(+x.dataset.champion)); }
const face = (c, value = '') => el('span', { className: 'face' }, picture(c.picture), starsOf(c.rank), lockOf(c),
  ...value ? [el('i', { textContent: showStat(value, valueOf(c, value)) })]
    : [c.affinity && el('span', { className: 'gem', title: c.affinity }), el('span', { className: 'level', textContent: c.level })]);

function tile(g, { fresh = false, open = null } = {}) {
  const t = tint(el(open ? 'button' : 'div', { className: 'tile' }, picture(g.picture), starsOf(g.rank),
    el('span', { className: 'level', textContent: `+${g.level}` }), fresh && el('span', { className: 'new', textContent: 'New' })), g);
  t.dataset.slot = g.slot;
  if (open) { t.type = 'button'; t.onclick = open; t.ariaLabel = `${g.slot}: ${setName(g)}, level ${g.level}${fresh ? ', new' : ''}`; }
  return t;
}
/** The complete sets, and what their effects add that the stats don't show. */
const setsText = b => (b.sets.length ? `Sets: ${b.sets.join(', ')}.` : 'No complete sets') + (b.setDamage >= 0.01 ? ` They add about ${Math.round(b.setDamage * 100)}% damage on top of the stats: ${b.setWords.join(', ')}.` : '') + (b.setHelp >= 0.01 ? ` With them its heals, buffs or debuffs come about ${Math.round(b.setHelp * 100)}% more often.` : '') + ((b.setWhy ?? []).length ? ` ${b.setWhy.join(' ')}` : '') + (b.forDebuffs ? ` Aims for ${count(b.forDebuffs)} accuracy, so its debuffs land in the hardest main dungeon stage you've beaten.` : '') + (b.setNote ? ` ${b.setNote}` : '');
const setName = g => g.set === 'None' ? 'No set' : g.set;

function item(g) {
  const [main, ...subs] = g.stats;
  return tint(el('div', { className: 'item' }, tile(g), el('div', {},
    el('b', { textContent: `${g.slot}: ${setName(g)} +${g.level}` }),
    el('span', { className: 'rarity', textContent: `${g.rank} stars, ${g.rarity}` }),
    main && el('strong', { textContent: main }), subs.length > 0 && el('span', { textContent: subs.join(', ') }),
    g.fromChampion && el('span', { className: 'flag', textContent: `${subs.length ? '. ' : ''}Worn by ${g.fromChampion}${choices.keepGear.includes(g.fromId) ? ', set to Keep gear' : ''}` }),
    g.upgrade && el('span', { className: 'upgrade', textContent: `Upgrade to +${g.upgrade.level}: ${g.upgrade.main}${g.upgrade.silver != null ? `, about ${silver(g.upgrade.silver)} silver` : ''}` }))), g);
}

// ---- Picking a stage

let stageAt = saved('stage', 0);
const select = (label, options, onchange) => el('label', {}, label, el('select', { onchange: e => onchange(e.target.value) }, ...options));
const option = (value, text, selected) => el('option', { value, textContent: text, selected });
const stagesOf = () => areas.flatMap(a => a.places.flatMap(p => p.levels.flatMap(l => l.stages.map(s => ({ ...s, area: a.area, place: p, level: l })))));

// The campaign has a stage of its own, so farming it doesn't change the dungeon somebody is working on.
let farmAt = saved('farmStage', 0);
const chapterOf = s => Math.floor(s.id / 10000) % 100;
/** 12-3 pays the most silver, so that on the hardest difficulty they have beaten. */
function farmStart(all) {
  const beaten = all.filter(s => s.beaten), favorite = s => chapterOf(s) === 12 && s.name === '3';
  return beaten.findLast(favorite) ?? beaten.at(-1) ?? all.find(favorite) ?? all[0];
}

/** Three lists: place, difficulty, stage. */
function stagePicker(onpick, farm = false) {
  const all = stagesOf().filter(s => !farm || s.area === 'Campaign');
  if (!all.length) return el('div', { className: 'info' }, el('b', { textContent: 'One sync and this is ready' }), el('p', { textContent: 'The stages come from Raid during a sync.' }), syncButton(true));
  const at = all.find(s => s.id === (farm ? farmAt : stageAt)) ?? (farm ? farmStart(all) : all.find(s => s.place.place === "Dragon's Lair") ?? all[0]);
  if (farm) farmAt = at.id; else stageAt = at.id;
  const pick = id => { if (farm) { farmAt = id; save('farmStage', id); } else { stageAt = id; save('stage', id); } onpick(); };
  const places = farm ? areas.filter(a => a.area === 'Campaign') : areas;
  // Keep the same stage number when the place or difficulty changes, where there is one.
  const near = list => (list.find(s => s.name === at.name) ?? list[0]).id;
  return el('div', { className: 'picks' },
    select(farm ? 'Chapter' : 'Place', places.map(a => { const g = el('optgroup', { label: a.area }, ...a.places.map(p => option(p.place, a.area === 'Campaign' ? `${chapterOf(p.levels[0].stages[0])}. ${p.place}` : p.place, p === at.place))); return g; }), name => {
      const p = places.flatMap(a => a.places).find(x => x.place === name);
      pick(near((p.levels.find(l => l.difficulty === at.level.difficulty) ?? p.levels[0]).stages));
    }),
    select('Difficulty', at.place.levels.map(l => option(l.difficulty, l.difficulty || 'Normal', l === at.level)), d => pick(near(at.place.levels.find(l => l.difficulty === d).stages))),
    at.level.stages.length > 1 && select('Stage', at.level.stages.map(s => option(s.id, s.name, s.id === at.id)), id => pick(Number(id))));
}

const verdicts = { Likely: 'Likely', Maybe: 'Maybe', NotYet: 'Not yet', CantEnter: "Can't enter" };
const verdict = r => el('span', { className: `verdict ${r.verdict}`, textContent: verdicts[r.verdict] });
function soloText(r) {
  if (r.verdict === 'CantEnter') return "This champion's faction can't enter.";
  if (r.verdict !== 'NotYet') return `${r.turns} turns, ${Math.round(r.healthLeft * 100)}% HP left`;
  const more = [r.moreDamage != null && `${Math.max(1, Math.round(r.moreDamage * 100))}% more damage`, r.moreHealth != null && `${Math.max(1, Math.round(r.moreHealth * 100))}% more HP`].filter(Boolean);
  return more.length ? `Needs about ${more.join(', or ')}` : r.moreDamage === undefined && r.moreHealth === undefined ? r.turns > 250 ? 'Too little damage to finish' : `Falls after ${r.turns} ${r.turns === 1 ? 'turn' : 'turns'}` : 'Far too strong for now';
}

// ---- Stages page

let stageView = null, stageMode = saved('stageMode', 'team'), bestBusy = 0;
async function drawStages() {
  const campaign = stageMode === 'campaign';
  $('stagePick').replaceChildren(stagePicker(drawStages, campaign));
  $('stageMode').replaceChildren(...!areas.length ? [] : [['team', 'Best team'], ['solo', 'Alone'], ['campaign', 'Campaign'], ['proven', 'Solo farmers'], ['factions', 'Faction Wars'], ['turns', 'Turn Attack']].map(([m, text]) => toggle(text, stageMode === m, () => { stageMode = m; save('stageMode', m); drawStages(); })));
  $('stageError').textContent = '';
  const proven = stageMode === 'proven', factions = stageMode === 'factions', turns = stageMode === 'turns';
  $('stagePick').hidden = $('stageInfo').hidden = proven || factions || turns;
  $('turnPick').hidden = !turns;
  $('crypts').hidden = !factions;
  $('proven').hidden = !proven;
  if (proven) {
    for (const id of ['stagePool', 'farmers', 'stageBest', 'bestFind', 'bestTeam']) $(id).hidden = true;
    return areas.length ? checkProven() : undefined;
  }
  drawPools();
  $('stagePool').hidden = !areas.length;
  if (factions) {
    for (const id of ['farmers', 'stageBest', 'bestFind', 'bestTeam']) $(id).hidden = true;
    return drawCrypts();
  }
  if (turns) {
    for (const id of ['farmers', 'stageBest']) $(id).hidden = true;
    return drawTurns();
  }
  const id = campaign ? farmAt : stageAt;
  if (stageView?.id !== id) { stageView = null; $('stageInfo').replaceChildren(); $('farmers').replaceChildren(); $('stageBest').hidden = true; }
  if (!id || !areas.length) return;
  try {
    if (!stageView) {
      const info = await ask('stage', { stage: id });
      if ((stageMode === 'campaign' ? farmAt : stageAt) !== id) return;
      stageView = { id, info, list: null, best: new Map(), running: false };
    }
    showStage();
    if (stageMode === 'team') return; // a team is only searched for when somebody presses the button
    const view = stageView;
    if (!view.list) { view.list = await ask('farmers', { stage: id }); if (stageView === view) showStage(); }
  } catch (e) { $('stageError').textContent = e.message; }
}

const better = (a, b) => ['Likely', 'Maybe', 'NotYet'].indexOf(a.verdict) - ['Likely', 'Maybe', 'NotYet'].indexOf(b.verdict) || (a.verdict === 'NotYet' ? 0 : a.turns - b.turns);
function showStage() {
  const { info, list, best, running } = stageView, farm = stageMode === 'campaign', alone = farm || stageMode === 'solo';
  drawBest();
  $('farmers').hidden = !alone;
  $('stageInfo').replaceChildren(el('div', { className: 'info' },
    ...withMore(el('b', { textContent: `${info.enemy}, ${info.affinity}` }), [alone && "Results here are estimates: a few rare passives of champions aren't counted.", farm && 'The fewest turns come first. The champions you take along to level up are not counted.']),
    el('div', { className: 'facts' }, ...['Health', 'Attack', 'Defense', 'Speed', 'Resistance'].map(s => el('span', {}, el('small', { textContent: `${statNames[s]} ` }), count(info.stats[s])))),
    el('p', { className: 'fine', textContent: `For debuffs to land, aim for about ${count(info.stats.Resistance)} ACC.` })));
  const rows = (list ?? []).map(x => ({ c: champions.find(c => c.id === x.champion), now: x.now, best: best.get(x.champion) })).filter(x => x.c)
    .sort((a, b) => better(a.best ?? a.now, b.best ?? b.now) || b.c.damage - a.c.damage).slice(0, 40);
  $('farmers').replaceChildren(...rows.map(x => el('li', {}, tint(el('button', { type: 'button', className: 'person', onclick: () => { tab = farm ? '#farm' : '#stage'; if (!farm) stageKind = 'solo'; keepTab = true; openPage(`#/champion/${x.c.id}`); } },
    face(x.c), el('span', {}, el('b', { textContent: x.c.name }),
      el('span', {}, 'Now: ', verdict(x.now), `. ${soloText(x.now)}`),
      x.best && el('span', {}, 'Best gear: ', verdict(x.best), `. ${soloText(x.best)}`))), x.c))));
  $('stageBest').hidden = !alone || !rows.length;
  $('stageBest').disabled = running;
  $('stageBest').textContent = running ? `Checking... ${best.size} done` : 'Check the top 10 with their best gear';
}

$('stageBest').onclick = async () => {
  const view = stageView;
  const top = view.list.map(x => ({ c: champions.find(c => c.id === x.champion), now: x.now })).filter(x => x.c && !view.best.has(x.c.id))
    .sort((a, b) => better(a.now, b.now) || b.c.damage - a.c.damage).slice(0, 10);
  view.running = true;
  showStage();
  try {
    for (const { c } of top) {
      const r = await ask('solo', { champion: c.id, stage: view.id });
      if (r.best) view.best.set(c.id, r.best);
      if (stageView !== view) return;
      showStage();
    }
  } catch (e) { if (stageView === view) $('stageError').textContent = e.message; }
  view.running = false;
  if (stageView === view) showStage();
};

// ---- Solo farmers: champions on this account that guides name for farming a stage alone

const farmStates = { Ready: ['Likely', 'Ready now'], HaveGear: ['Likely', 'You have the gear'], Upgrade: ['Maybe', 'Upgrade first'], Missing: ['NotYet', 'Not enough yet'] };
let farmGear = { worn: saved('farmGear', {}).worn ?? true }, proven = null;
const farmPlans = new Map(), farmKey = f => JSON.stringify([status.syncedAt, f.farmer, farmGear.worn, pool() === 'all', choices.keepGear, choices.minStats, choices.ownMins]);

/** Checks them one after another, for the switches as they are now. */
async function checkProven() {
  const mine = proven = { at: status.syncedAt, list: proven?.at === status.syncedAt ? proven.list : null, error: '' };
  drawProven();
  try {
    mine.list ??= await ask('provenFarmers');
    for (const f of mine.list) {
      if (proven !== mine || stageMode !== 'proven' || $('stages').hidden) return;
      drawProven();
      const key = farmKey(f);
      if (!farmPlans.has(key)) tested = 0;
      if (!farmPlans.has(key)) farmPlans.set(key, await ask('provenFarmer', { farmer: f.farmer, ...farmGear }));
    }
  } catch (e) { mine.error = e.message; }
  if (proven === mine) drawProven();
}
function farmSwitch(name, text, disabled) {
  const box = el('input', { type: 'checkbox', checked: farmGear[name] && !disabled, disabled, onchange: () => { farmGear = { ...farmGear, [name]: box.checked }; save('farmGear', farmGear); checkProven(); } });
  return el('label', { className: 'switch' }, box, el('span', { textContent: text }));
}
/** What still has to happen, in one line. */
function farmText(p, c) {
  if (p.state === 'Ready') return 'What it wears now looks strong enough.';
  if (p.state === 'HaveGear') return 'Put this build on and it looks strong enough.';
  const short = p.targets.filter(t => t.best < t.need).map(t => `${statNames[t.stat]} ${count(t.best)} of ${count(t.need)}`);
  const low = c.rank < 6 || c.level < 60;
  if (p.state === 'Upgrade') return `Your gear can do it after you ${[p.grow && 'raise the champion to 6 stars, level 60', p.gearLevel > 0 && `upgrade this build to +${p.gearLevel}`].filter(Boolean).join(' and ')}.`;
  return short.length ? `Your best gear for it gives ${short.join(', ')}.` : `Your gear reaches the guide's stats, but the fight still looks too hard${low ? ', even at 6 stars, level 60' : `. ${soloText(p.best)}`}.`;
}
function drawProven() {
  const { list, error } = proven, plan = f => farmPlans.get(farmKey(f)), next = list?.find(f => !plan(f)), rank = f => plan(f) ? Object.keys(farmStates).indexOf(plan(f).state) : 9;
  $('proven').replaceChildren(...[
    ...withMore(el('p', { className: 'soft', textContent: 'Your champions that public guides name for farming a stage alone.' }), ["Stat targets are the guides' own minimums. Sets from a guide are only used when your gear is better off with them.", "Whether it's strong enough is this app's estimate: a few rare passives of champions aren't counted. Try it once before you rely on it."]),
    el('div', { className: 'farmGear' }, farmSwitch('worn', 'Use gear other champions are wearing', false), el('p', { className: 'fine', textContent: keptText() })),
    quickNote(),
    error && el('p', { className: 'error', textContent: error }),
    !list && !error && el('p', { className: 'soft', textContent: 'Looking through your champions...' }),
    next && !error && el('p', { className: 'soft', role: 'status', textContent: `Checking ${byId(next.champion)?.name ?? ''}...` }),
    next && !error && testedBox(),
    list && !list.length && el('div', { className: 'info' }, el('b', { textContent: 'None of them yet' }), el('p', { textContent: 'No champion on this account is on the list. Farm it alone can still show who comes closest in any stage.' })),
    el('ul', { className: 'people' }, ...[...list ?? []].sort((a, b) => rank(a) - rank(b)).map(f => [f, byId(f.champion)]).filter(([, c]) => c).map(([f, c]) => {
      const p = plan(f), [look, word] = p ? farmStates[p.state] : [];
      return el('li', {}, tint(el('div', { className: 'info farmer' }, ...[
        el('div', { className: 'farmHead' }, face(c), el('div', {}, el('h3', { textContent: c.name }), el('p', { className: 'soft', textContent: `${f.name} \u00b7 ${c.rank} stars, level ${c.level}` })), p && el('span', { className: `verdict ${look}`, textContent: word })),
        p && el('p', { textContent: farmText(p, c) }),
        Object.keys(f.targets).length > 0 && el('div', { className: 'stats farmStats' }, el('div', {}, ...['Guide asks', 'Now', 'With build'].flatMap((t, i) => i ? [el('small', { textContent: t })] : [el('span'), el('small', { textContent: t })])),
          ...Object.entries(f.targets).map(([s, need]) => { const t = p?.targets.find(x => x.stat === s), cell = v => el('span', { className: v == null ? '' : v >= need ? 'up' : 'down', textContent: v == null ? '\u2013' : count(v) });
            return el('div', {}, el('b', { textContent: statNames[s] }), el('span', { textContent: count(need) }), cell(t?.now), cell(t?.best)); })),
        f.sets.length > 0 && el('p', { className: 'fine', textContent: `Sets the guide suggests: ${f.sets.join(', ')}.` }),
        f.note && el('p', { className: 'fine', textContent: f.note }),
        el('div', { className: 'farmFoot' }, el('a', { href: f.link, target: '_blank', rel: 'noopener noreferrer', textContent: `Guide: ${f.source}` }), p && el('button', { type: 'button', textContent: 'Show the build', onclick: () => openBuild([p.build], c.id, `Alone in ${f.name}`, {}) })),
      ].filter(Boolean)), c));
    })),

  ].filter(Boolean));
}

// ---- Faction Wars: the best team for every crypt

const inCrypt = stage => Math.floor(stage / 1e6) === 5;
const cryptGoals = { next: 'Next unbeaten stage', '|7': 'Stage 7', '|14': 'Stage 14', '|21': 'Stage 21', 'Hard|7': 'Hard, stage 7', 'Hard|14': 'Hard, stage 14', 'Hard|21': 'Hard, stage 21' };
let cryptGoal = saved('cryptGoal', 'next'), cryptRun = null, cryptErrors = new Map();
if (!cryptGoals[cryptGoal]) cryptGoal = 'next';
/** Which stage of a crypt a team is wanted for. Normal comes before Hard. */
function cryptStage(p) {
  const all = [...p.levels].sort((a, b) => !!a.difficulty - !!b.difficulty).flatMap(l => l.stages.map(s => ({ ...s, difficulty: l.difficulty })));
  if (cryptGoal === 'next') return all[Math.min(all.findLastIndex(s => s.beaten) + 1, all.length - 1)];
  const [d, n] = cryptGoal.split('|');
  return all.find(s => (s.difficulty || '') === d && s.name === n) ?? all.at(-1);
}
const crypts = () => (areas.find(a => a.area === 'Faction Wars')?.places ?? []).map(p => ({ p, stage: cryptStage(p), own: new Set(champions.filter(c => c.faction === p.faction).map(c => c.picture || c.id)).size }));
/** One after another. Leaving the page doesn't stop it, the Stop button does. */
async function findCrypts(list) {
  if (bestBusy || cryptRun) return;
  const run = cryptRun = { left: list.map(x => x.stage.id), all: list.length, now: 0, stop: false };
  for (const { stage } of list) cryptErrors.delete(stage.id);
  while (run.left.length && !run.stop) {
    const id = bestBusy = run.now = run.left.shift();
    tested = 0;
    showCrypts();
    try { const t = await ask('bestTeam', { stage: id }); dungeonTeams = [...dungeonTeams.filter(x => x.stage !== id), t]; } catch (e) {
      cryptErrors.set(id, e.message);
      if (!noPc && socket?.readyState !== WebSocket.OPEN) run.stop = true;
    }
  }
  bestBusy = 0;
  cryptRun = null;
  showCrypts();
  if ((stageView || stageMode === 'turns') && !$('stages').hidden) drawBest();
}
const showCrypts = () => { if (stageMode === 'factions' && !$('stages').hidden) drawCrypts(); };
function drawCrypts() {
  if (!areas.length) return void $('crypts').replaceChildren(el('div', { className: 'info' }, el('b', { textContent: 'One sync and this is ready' }), el('p', { textContent: 'The crypts come from Raid during a sync.' }), syncButton(true)));
  const list = crypts(), can = list.filter(x => x.own), run = cryptRun, teamOf = x => dungeonTeams.find(t => t.stage === x.stage.id), missing = can.filter(x => !teamOf(x));
  const find = el('button', { type: 'button', className: missing.length ? 'main' : '', disabled: !!bestBusy || !can.length, textContent: run ? `Finding teams... ${run.all - run.left.length} of ${run.all}` : missing.length === can.length ? 'Find best teams' : missing.length ? `Find the other ${missing.length}` : 'Find all again', onclick: () => findCrypts(missing.length ? missing : can) });
  $('crypts').replaceChildren(...[
    ...withMore(el('p', { className: 'soft', textContent: 'Your best team for every faction. Tap a team for its gear.' }), ['Teams may share gear, because you play one crypt at a time.', 'A team also shows who should lead and what to upgrade first.', "Whether it's strong enough is an estimate, and Faction Wars hasn't been compared with enough real fights yet."]),
    select('Stage to find teams for', Object.entries(cryptGoals).map(([v, text]) => option(v, text, v === cryptGoal)), v => { cryptGoal = v; save('cryptGoal', v); drawCrypts(); }),
    quickNote(),
    el('div', { className: 'cryptBar' }, find, run && el('button', { type: 'button', disabled: run.stop, textContent: run.stop ? 'Stopping after this one...' : 'Stop', onclick: () => { run.stop = true; drawCrypts(); } })),
    run && testedBox(),
    el('ul', { className: 'people saved crypts' }, ...list.map(x => {
      const t = teamOf(x), id = x.stage.id, r = t?.ready, busy = run?.now === id, error = cryptErrors.get(id), stage = `Stage ${x.stage.name}${x.stage.difficulty ? `, ${x.stage.difficulty}` : ''}`;
      const who = (t?.members ?? []).map(m => byId(m.championId)).filter(Boolean), old = t && status.syncedAt && new Date(t.gearFrom) < new Date(status.syncedAt);
      const text = error ?? (busy ? 'Looking for the best team...' : !x.own ? 'You have no champions of this faction yet.' : !t ? run?.left.includes(id) ? 'Waiting...' : `You have ${x.own} different ${x.own === 1 ? 'champion' : 'champions'} for it.` : [x.own < 5 && `Only ${x.own} of 5 champions.`, old && 'Made before your last sync.', r?.unsure && 'Not compared with enough real wins yet.' /* cryptPick */, poolChanged(t.members[0].build) && 'You changed which gear to use since.'].filter(Boolean).join(' '));
      const open = el('button', { type: 'button', className: 'person wideFaces', disabled: !t, onclick: () => { stageAt = id; save('stage', id); stageMode = 'team'; save('stageMode', stageMode); drawStages(); scrollTo(0, 0); } }, el('span', {}, ...[
        el('b', { textContent: x.p.place }), el('span', { className: 'soft' }, stage, r && ' ', r && el('span', { className: `verdict ${r.beaten && r.now !== 'NotYet' ? 'Likely' : r.now}`, textContent: r.beaten && r.now !== 'NotYet' ? 'Beaten' : verdicts[r.now] })),
        who.length > 0 && el('span', { className: 'faces' }, ...who.map(c => tint(face(c), c))), text && el('span', { className: error ? 'error' : 'fine', textContent: text })].filter(Boolean)));
      open.setAttribute('aria-label', `Show the team for ${x.p.place}, ${stage}`);
      const again = el('button', { type: 'button', disabled: !!bestBusy || !x.own, textContent: t ? 'Again' : 'Find', onclick: () => findCrypts([x]) });
      again.setAttribute('aria-label', `${t ? 'Find again' : 'Find a team'} for ${x.p.place}`);
      return el('li', {}, open, el('div', { className: 'savedTools' }, again));
    })),

  ].filter(Boolean));
}

// ---- Turn Attack: win a dungeon stage in few turns, sometimes with certain champions only

const turnPart = 1e7, turnStart = 1e8, isTurns = id => id >= turnStart, turnKey = (limit, stage) => turnStart + limit * turnPart + stage, limitIn = key => Math.floor((key - turnStart) / turnPart), kindOf = id => isTurns(id) ? 2 : inCrypt(id) ? 1 : 0;
const factionIds = ['', 'BannerLords', 'HighElves', 'SacredOrder', '', 'OgrynTribes', 'LizardMen', 'Skinwalkers', 'Orcs', 'Demonspawn', 'UndeadHordes', 'DarkElves', 'KnightsRevenant', 'Barbarians', 'SylvanWatchers', 'Samurai', 'Dwarves', 'Olympians'];
const alliances = ['Telerian League', 'Gaellen Pact', 'The Corrupted', 'Nyresan Union'];
let turnWish = saved('turnWish', null), turnInfo = null, turnInfoAt = '';
/** One number for who may take part, as the program has it: rarity * 23 + side + 1. */
const limitOf = w => 1 + w.rarity * 23 + w.side;
/** The team to show: for the chosen stage, or the newest one when the app picks the stage. */
const turnTeam = () => turnWish && (turnWish.stage > 0 ? dungeonTeams.find(t => t.stage === turnKey(limitOf(turnWish), turnWish.stage))
  : dungeonTeams.findLast(t => isTurns(t.stage) && limitIn(t.stage) === limitOf(turnWish) && Math.floor(t.stage % turnPart / 1e4) === turnWish.place));
/** What the team on the Dungeons page is saved by. 0 for a Turn Attack without one. */
const teamAt = () => stageMode !== 'turns' ? stageAt : turnTeam()?.stage ?? (turnWish?.stage > 0 ? turnKey(limitOf(turnWish), turnWish.stage) : 0);
const wishFrom = e => ({ place: e.place, rarity: Math.floor((e.limit - 1) / 23), side: (e.limit - 1) % 23, stage: 0, event: e.id });
function setTurns(change) { turnWish = { ...turnWish, ...change }; save('turnWish', turnWish); $('stageError').textContent = ''; drawTurns(); }
async function drawTurns() {
  if (!areas.length) { $('bestFind').hidden = $('bestTeam').hidden = true; return void $('turnPick').replaceChildren(el('div', { className: 'info' }, el('b', { textContent: 'One sync and this is ready' }), el('p', { textContent: 'The stages and events come from Raid during a sync.' }), syncButton(true))); }
  if (!turnInfo || turnInfoAt !== status.syncedAt) {
    try { turnInfo = await ask('turnAttacks'); turnInfoAt = status.syncedAt; } catch (e) { $('stageError').textContent = e.message; return; }
    if (stageMode !== 'turns') return;
  }
  const { places, events } = turnInfo, running = e => new Date(e.start) <= new Date();
  if (!places.length) return void $('turnPick').replaceChildren(el('p', { className: 'soft', textContent: 'No dungeon with Turn Attacks was read at your last sync.' }));
  // Starts with the event that's on, or the next one. Once that one is over, with the one after it.
  if (!turnWish || turnWish.event && !events.some(e => e.id === turnWish.event) && events.length) { turnWish = events.length ? wishFrom(events.find(running) ?? events[0]) : { place: places[0].id, rarity: 0, side: 0, stage: 0 }; save('turnWish', turnWish); }
  const place = places.find(p => p.id === turnWish.place) ?? places[0], own = change => setTurns({ ...change, event: 0 });
  if (turnWish.stage > 0 && !place.stages.some(s => s.id === turnWish.stage)) turnWish.stage = 0;
  const side = (value, text) => option(value, text, turnWish.side === value), group = (label, list) => { const g = el('optgroup', { label }, ...list); return g; };
  $('turnPick').replaceChildren(...[
    ...withMore(el('p', { className: 'soft', textContent: 'Points for winning a dungeon stage in few turns.' }), ['Pick an event, or set the dungeon and the rules yourself.', 'Best value looks for the most points for your energy among battles of about 10 turns or fewer. That can be a higher stage.']),
    ...events.map(e => { const on = turnWish.event === e.id, b = el('button', { type: 'button', className: 'turnEvent', onclick: () => setTurns(wishFrom(e)) }, el('b', { textContent: e.title }), el('span', { textContent: [!e.known ? 'Sync to see who may take part' : e.text || 'All champions', running(e) ? `ends in ${until(e.end)}` : `starts ${when(e.start)}`].join(' \u00b7 ') })); b.setAttribute('aria-pressed', on); return b; }),
    !events.length && el('p', { className: 'fine', textContent: 'Raid had no Turn Attack announced at your last sync. The points below are the usual ones.' }),
    el('div', { className: 'picks two' },
      select('Dungeon', places.map(p => option(p.id, p.place, p === place)), v => own({ place: Number(v), stage: 0 })),
      select('Stage', [option(0, 'Best value in a few turns', !turnWish.stage), option(-1, 'Most points per energy, any length', turnWish.stage === -1), ...place.stages.map(s => option(s.id, `${s.name}: ${s.least} to ${s.most} points, ${s.energy} energy`, s.id === turnWish.stage))], v => setTurns({ stage: Number(v) })),
      select('Rarity', ['All', 'Common only', 'Uncommon only', 'Rare only', 'Epic only', 'Legendary only', 'Mythical only'].map((text, i) => option(i, text, turnWish.rarity === i)), v => own({ rarity: Number(v) })),
      select('Faction', [side(0, 'All'), side(22, 'Any one faction'), group('Alliance', alliances.map((text, i) => side(18 + i, text))), group('Faction', factionIds.map((f, i) => f && side(i, words(f))).filter(Boolean))], v => own({ side: Number(v) })))].filter(Boolean));
  drawBest();
}
/** Turns and points of the team, and what it would do in the other stages. */
function turnBox(t) {
  const r = t.turns, each = x => x.turns ? x.points / x.energy : 0, here = { stage: t.stage, name: turnName(t.stage), now: t.ready?.now ?? 'Maybe', turns: r.turns, points: r.points, energy: r.energy };
  const hard = x => Math.floor(x.stage / 1000) % 10 === 2, rows = [here, ...r.others].sort((a, b) => hard(a) - hard(b) || a.stage - b.stage), sure = rows.filter(x => x.now === 'Likely' && x.turns), top = sure.length ? sure.reduce((a, b) => each(b) > each(a) ? b : a) : null;
  return el('div', { className: 'info gauge turnBox' }, ...[
    ...withMore(el('b', { textContent: r.turns ? `About ${r.turns} turns, ${r.points} points` : 'No win expected here' }), ['Every row is this same team.', `${r.fromEvent ? "The points are the event's own" : 'The points are those of earlier events'}: more for a higher stage, and a little less with every turn.`, "The turns are an estimate of the whole battle, the enemies' turns too. If Raid only counts yours, you get more points."]),
    el('p', { textContent: `A win here gives ${r.least} to ${r.most} points for ${r.energy} energy.${r.turns ? ` That makes ${each(here).toFixed(1)} points per energy.` : ''}` }),
    el('ul', {}, ...rows.map(x => el('li', { className: x === here ? 'here' : '' }, el('span', {}, el('b', { textContent: `Stage ${x.name}` }), x === top && el('small', { className: 'gain', textContent: ' Most per energy' })),
      el('span', {}, ...x.now === 'NotYet' || !x.turns ? [el('span', { className: 'verdict NotYet', textContent: 'Not yet' })] : [x.now === 'Maybe' && el('span', { className: 'verdict Maybe', textContent: 'Maybe ' }), `${x.turns} turns, ${x.points} points`, el('small', { textContent: `, ${each(x).toFixed(1)} per energy` })].filter(Boolean))))),
    el('p', { className: 'fine', textContent: "An estimate. Which turns Raid counts isn't confirmed yet." })].filter(Boolean));
}
const turnName = key => { const s = stagesOf().find(x => x.id === key % turnPart); return s ? `${s.level.difficulty && s.level.difficulty !== 'Normal' ? `${s.level.difficulty} ` : ''}${s.name}` : ''; };

// ---- Best team for a dungeon

/** The app without the PC says that it looks a little less far. */
const quickNote = () => noPc && el('p', { className: 'tip' }, el('b', { textContent: 'Quick search. ' }), "To stay fast on your phone, this app checks fewer gear combinations. The PC app's deep search can sometimes find a slightly better build.");
/** Compares the gear itself, so it stays right when another dungeon's team changes. */
function sourceTag(m) {
  if (m.source === 'Worn') return el('span', { className: 'tag Worn', textContent: 'Gear on' });
  const gear = x => x.build.gear.map(g => g.gearId).sort((a, b) => a - b).join();
  const twin = dungeonTeams.find(t => t.stage !== teamAt() && t.members.some(x => x.championId === m.championId && gear(x) === gear(m)));
  return twin ? el('span', { className: 'tag Shared', textContent: `Same preset as ${twin.name}` })
    : el('span', { className: 'tag Preset', textContent: `Preset: swap ${m.build.gear.filter(g => !g.alreadyOn).length}` });
}
const crown = (c, l) => l?.championId === c.id && el('span', { className: 'lead', textContent: 'Leader' });
const allPlaces = 8;

const gearKey = t => t.members.map(m => `${m.championId}:${m.build.gear.map(g => g.gearId).sort((a, b) => a - b).join()}`).sort().join(';');
const favoriteOf = stage => favoriteTeams.find(t => t.stage === stage);
/** The star: keeps the team a stage has now, or lets go of the favorite. */
function starButton(stage, name, on, label = '') {
  const b = el('button', { type: 'button', className: 'star', textContent: `${on ? '\u2605' : '\u2606'}${label && ` ${label}`}`, onclick: () => teamAction(async () => { favoriteTeams = await ask(on ? 'deleteFavorite' : 'saveFavorite', { stage }); }) });
  b.setAttribute('aria-pressed', on);
  b.setAttribute('aria-label', `Favorite team for ${name}`);
  return b;
}
/** Asks once more on the button itself, so one wrong tap loses nothing. */
function sureButton(label, question, work) {
  const b = el('button', { type: 'button', textContent: label, onclick: () => {
    if (question && !b.dataset.sure) {
      b.dataset.sure = '1';
      b.textContent = question;
      b.classList.add('sure');
      setTimeout(() => { delete b.dataset.sure; b.textContent = label; b.classList.remove('sure'); }, 4000);
      return;
    }
    teamAction(work);
  } });
  return b;
}
/** The team shown, in the gear its champions wear, becomes the favorite. */
function equippedButton(t) {
  const favorite = favoriteOf(t.stage), b = sureButton('Favorite equipped', favorite && 'Replace favorite?', async () => {
    const worn = await ask('favoriteEquipped', { stage: t.stage });
    dungeonTeams = [...dungeonTeams.filter(x => x.stage !== t.stage), worn];
    favoriteTeams = await ask('favoriteTeams');
    [equippedAt, keptFavorite] = [t.stage, 0];
  });
  b.title = 'Makes the team you have selected in Raid for this dungeon your favorite, in the gear they had on at your last sync';
  return b;
}
function deleteButton(stage, name) {
  const b = sureButton('Delete', 'Really?', async () => { dungeonTeams = await ask('deleteDungeonTeam', { stage }); favoriteTeams = favoriteTeams.filter(t => t.stage !== stage); });
  b.setAttribute('aria-label', `Delete the team for ${name}`);
  return b;
}
async function teamAction(work) {
  $('stageError').textContent = '';
  try { await work(); } catch (e) { $('stageError').textContent = e.message; $('stageError').scrollIntoView({ block: 'center' }); }
  if (stageView || stageMode === 'turns') drawBest();
}
/** What this stage asks of each champion, next to what they have. */
function targetBox(t) {
  const rows = t.members.map(m => [byId(m.championId), Object.entries(m.build.wanted ?? {}).filter(([, v]) => v > 0), m.build.stats]).filter(([c, wanted]) => c && wanted.length);
  if (!rows.length) return null;
  return el('div', { className: 'info targets' }, el('b', { textContent: 'Stats to aim for in this stage' }),
    el('ul', {}, ...rows.map(([c, wanted, stats]) => el('li', {}, el('span', { textContent: c.name }), el('span', { className: 'goals' }, ...wanted.map(([k, v]) => {
      const ok = Math.round(stats[k]) >= v;
      return el('span', { className: ok ? 'ok' : 'low', textContent: `${statNames[k]} ${Math.round(stats[k])} / ${Math.round(v)}${ok ? '' : ' (low)'}` });
    }))))));
}
let equippedAt = 0; // the stage whose favorite was just made from equipped gear
let keptFavorite = 0; // the stage where the last search found nothing stronger than the favorite
/** How the team shown compares to the favorite, and the way back to it. */
function favoriteNote(t) {
  const favorite = favoriteOf(t.stage);
  if (!favorite) return null;
  if (gearKey(favorite) === gearKey(t)) return el('p', { className: 'soft', textContent: equippedAt === t.stage ? 'Your favorite is now the team and gear you had in Raid at your last sync. Changed something since then? Sync, then tap Favorite equipped again.' : keptFavorite === t.stage ? 'Nothing clearly stronger found, so your favorite stays.' : 'Your favorite. It stays, unless a search finds a team that looks clearly stronger.' });
  if (t.favoriteGone) return el('p', { className: 'flag', textContent: "Your favorite can't be used any more, because a champion or some of its gear is gone, or somebody keeps that gear now. This is a new suggestion." });
  const much = t.overFavorite >= 1 ? 'more than twice as strong as' : `about ${Math.round(t.overFavorite * 100)}% stronger than`;
  return el('div', { className: 'info' }, el('b', { textContent: t.overFavorite && t.turns ? 'Looks better here than your favorite' : t.overFavorite ? `Looks ${much} your favorite` : 'Not your favorite team' }),
    el('p', { textContent: t.overFavorite ? "By this app's estimate. Star it to make it your new favorite, or go back." : 'Star it to make it your new favorite, or go back.' }),
    el('button', { type: 'button', textContent: 'Back to favorite', onclick: () => teamAction(async () => { const back = await ask('useFavorite', { stage: t.stage }); dungeonTeams = [...dungeonTeams.filter(x => x.stage !== t.stage), back]; }) }));
}

/** How the team shown compares to the one selected in Raid for this dungeon. */
function whyThisTeam(t, names) {
  // Saved before 0.36.0: those were picked for hitting hard, whether anybody survived or not.
  if (t.ready && t.ready.bossTurns == null && (x => x === 4019 || x >= 8000 && x < 9000 || x >= 13000 && x < 14000)(Math.floor(t.stage / 1000))) return el('p', { className: 'flag', textContent: 'Found by an older version, which did not count how long a team survives here. Find again for a better one.' });
  if (t.turns) return el('p', { className: 'why' }, el('b', { textContent: t.members.every(m => m.source === 'Worn') ? 'Fewest turns, in the gear they wear now' : 'Fewest turns, with gear for it' }), 'The team wins safely first, and then in as few turns as possible.');
  const mine = t.raidTeam, now = t.members.map(m => m.championId), worn = t.members.every(m => m.source === 'Worn'), more = `about ${Math.round(t.overWorn * 100)}% ${t.ready?.damage ? 'better, by the damage dealt,' : 'stronger'}`;
  if (!mine) return el('p', { className: 'soft', textContent: t.overWorn ? `Looks ${more} here than your best team in the gear you have on.` : worn ? 'The strongest team it found, in the gear you have on now. No change looks clearly better.' : '' });
  const out = mine.filter(id => !now.includes(id)), add = now.filter(id => !mine.includes(id));
  const [title, text] = !out.length && !add.length
    ? worn ? ['Your team in Raid', 'This is the team you have selected in Raid for this dungeon, in the gear they wear now.' + (t.overWorn ? '' : ' No change looks clearly better.')] : ['Your team in Raid, with better gear', t.overWorn ? `Looks ${more} than in the gear they wear now.` : 'The same champions you have selected in Raid for this dungeon.']
    : ['Different from your team in Raid', `${add.length ? `Adds ${names(add)}` : ''}${out.length ? `${add.length ? ' for' : 'Leaves out'} ${names(out)}` : ''}.${t.overWorn ? ` Looks ${more} than your team as it is now.` : ''}`];
  return el('p', { className: 'why' }, el('b', { textContent: title }), text);
}

function drawBest() {
  const id = teamAt(), t = dungeonTeams.find(x => x.stage === id), turns = stageMode === 'turns', here = turns || stageMode === 'team';
  $('bestFind').hidden = $('bestTeam').hidden = !here;
  testing($('bestFind'), here && bestBusy);
  if (!here) return;
  $('bestFind').disabled = !!bestBusy;
  $('bestFind').classList.toggle('main', !t); // one main action at a time: with a team, that's putting it in Raid
  $('bestFind').textContent = bestBusy ? 'Finding your best team...' : t ? 'Find again' : 'Find best team';
  const names = ids => ids.map(byId).filter(Boolean).map(c => c.name).join(', ');
  // One row per stage, favorites first, then the newest.
  const others = [...dungeonTeams, ...favoriteTeams.filter(f => !dungeonTeams.some(x => x.stage === f.stage))].filter(x => x.stage !== id && kindOf(x.stage) === (turns ? 2 : kindOf(id))).toReversed().map(x => favoriteOf(x.stage) ?? x).sort((a, b) => !!favoriteOf(b.stage) - !!favoriteOf(a.stage));
  const starred = t && favoriteOf(id) && gearKey(favoriteOf(id)) === gearKey(t);
  $('bestTeam').replaceChildren(...[
    ...!t && turns ? [el('p', { className: 'soft', textContent: turnWish?.stage > 0 ? 'Looks for the team that wins this stage safely in the fewest turns, with gear for it.' : turnWish?.stage ? 'Looks for the team and the stage with the most points for your energy, even when the battle takes long.' : 'Looks for the team and the stage with the best value in about 10 turns or fewer.' })] : !t ? [...withMore(el('p', { className: 'soft', textContent: 'Starts from the team you have selected in Raid for this dungeon.' }), ['Better gear or other champions are only suggested when that looks clearly stronger.', 'After a fight, use Report result under the team to compare it with the estimate.']), el('div', { className: 'teamBar' }, equippedButton({ stage: id }))] : [
      status.syncedAt && new Date(t.gearFrom) < new Date(status.syncedAt) && el('p', { className: 'flag', textContent: 'Made before your last sync. Find again to update it.' }),
      pickedFrom(t.tested),
      quickNote(),
      favoriteNote(t),
      teamMins(t.members.map(m => m.build)),
      poolFlag(t.members.map(m => m.build)),
      vaultFlag(t.members.map(m => byId(m.championId))),
      whyThisTeam(t, names),
      el('div', { className: 'members' }, ...t.members.map(m => [m, byId(m.championId)]).filter(([, c]) => c).map(([m, c]) => el('div', { className: 'member' }, crown(c, t.leaders?.[0]), card(c, () => openBuild(t.members.map(x => x.build), m.championId, t.name, { dungeon: id }, t.leaders?.[0])), sourceTag(m)))),
      el('div', { className: 'teamBar' }, starButton(id, t.name, !!starred, 'Favorite'), equippedButton(t), deleteButton(id, t.name)),
      fightBox(t),
      // Side by side on a wide screen: can it win, and what does it need.
      el('div', { className: 'columns' },
        el('div', {}, ...[
          el('p', { className: 'soft', textContent: 'Tap a champion to see their gear, or to choose the stats you want for them.' }),
          setButton(t.members.map(m => m.championId), t.members.filter(m => m.source !== 'Worn').map(m => m.championId)),
          t.turns && turnBox(t),
          readyBox(t)].filter(Boolean)),
        el('div', {}, ...[
          targetBox(t),
          !t.turns && gaugeBox(t.members.map(m => m.championId), t.members.map(m => m.build), t.place),
          t.leaders && el('p', { className: 'leadText' }, ...t.leaders.length ? [el('b', { textContent: `Leader: ${byId(t.leaders[0].championId)?.name ?? '?'}` }), el('br'), `Aura: ${t.leaders[0].aura}`] : ['Nobody on this team has an aura that works here, so anyone can lead.'])].filter(Boolean))),
      ...!t.members.some(m => m.source !== 'Worn') ? [] : withMore(el('p', { className: 'soft', textContent: 'Gold and blue: different gear than they wear now.' }), ['Save it as a preset in Raid, so you can switch back later. Tap a champion for a name to use.', 'Blue presets work for both dungeons.']),
      whyBox(t, { stage: id }),
      ...withMore(el('h2', { textContent: 'What this team brings' }), ['Chosen by skills, damage, toughness and level. It is a suggestion, not a promise that the team wins.']),
      el('ul', { className: 'covers' }, ...t.covers.map(c => el('li', {}, el('b', { textContent: c.effect }), ` ${names(c.champions)}`))),
      t.missing.length > 0 && el('p', { className: 'flag', textContent: `Nobody brings ${t.missing.join(', ')}. Champions with that would help here.` })],
    ...others.length ? [...withMore(el('h2', { textContent: turns ? 'Your other Turn Attack teams' : inCrypt(id) ? 'Your other Faction Wars teams' : 'Your other dungeon teams' }), ['Star the ones that worked. A search only replaces a favorite with a team that looks clearly stronger.']),
      el('ul', { className: 'people saved' }, ...others.map(x => el('li', {}, el('button', { type: 'button', className: 'person wideFaces', onclick: () => {
        if (isTurns(x.stage)) turnWish = { ...wishFrom({ place: Math.floor(x.stage % turnPart / 1e4), limit: limitIn(x.stage) }), stage: x.stage % turnPart, event: 0 }, save('turnWish', turnWish); else { stageAt = x.stage; save('stage', stageAt); }
        drawStages(); scrollTo(0, 0); } },
        el('span', {}, el('b', { textContent: x.name }), el('span', { className: 'faces' }, ...x.members.map(m => byId(m.championId)).filter(Boolean).map(c => tint(face(c), c))))),
        el('div', { className: 'savedTools' }, starButton(x.stage, x.name, !!favoriteOf(x.stage)), deleteButton(x.stage, x.name)))))] : [],
  ].filter(Boolean));
}

/** Why these champions: works for teams found before too, so it's asked for when the team is shown. */
const reasons = new Map();
function whyBox(t, ask_) {
  const box = el('div', { className: 'info whyThem' }), key = JSON.stringify([ask_, t.gearFrom, gearKey(t)]);
  const fill = r => box.replaceChildren(...[el('b', { textContent: 'Why these champions' }), r.oldSync && el('p', { className: 'soft', textContent: 'Sync once, and fights count everything your champions and the bosses do, with all their passives. Until then some teams look weaker or stronger than they are.' }), r.oldSync && syncButton(), r.place && el('p', { className: 'soft', textContent: r.place }),
    el('ul', {}, ...r.members.map(m => [m, byId(m.championId)]).filter(([, c]) => c).map(([m, c]) => el('li', {}, tint(face(c), c), el('div', {}, ...[el('b', { textContent: c.name }), el('p', { textContent: m.why.join(' ') }),
      m.nextText && el('p', { className: 'next' }, el('span', { textContent: 'Why not someone else? ' }), m.nextText)].filter(Boolean)))))].filter(Boolean));
  if (reasons.has(key)) fill(reasons.get(key));
  else {
    box.hidden = true;
    ask('whyTeam', ask_).then(r => { reasons.set(key, r); fill(r); box.hidden = false; }, () => {}); // the team works without it
  }
  return box;
}

// ---- PvP: a team for the classic Arena, one for attack and one for defense

const pvpJobs = { Speed: ['Goes first', 'Speed above everything'], Support: ['Support', 'Speed, HP, defense and resistance'], Control: ['Debuffs', 'Accuracy, then speed'], Damage: ['Damage', 'Crit rate, crit damage and its damage stat'] };
let pvpDefense = saved('pvpDefense', false), pvpWish = saved('pvpWish', { enemyResistance: 200, enemyAccuracy: 200, champions: [] }), pvpBusy = false;
function wishPvp(change) { pvpWish = { ...pvpWish, ...change }; save('pvpWish', pvpWish); drawPvp(); }
function drawPvp() {
  drawPools();
  const t = pvpTeams.find(x => x.defense === pvpDefense), ready = status.syncedAt && champions.length > 0;
  $('pvpSide').replaceChildren(...[[false, 'Attack'], [true, 'Defense']].map(([d, text]) => toggle(text, pvpDefense === d, () => { pvpDefense = d; save('pvpDefense', d); $('pvpError').textContent = ''; drawPvp(); })));
  $('pvpFind').hidden = !ready;
  $('pvpFind').disabled = pvpBusy;
  testing($('pvpFind'), pvpBusy);
  $('pvpFind').classList.toggle('main', !t);
  $('pvpFind').textContent = pvpBusy ? 'Finding your PvP team...' : t ? 'Find again' : `Find best ${pvpDefense ? 'defense' : 'attack'} team`;
  if (!ready) { $('pvpWish').replaceChildren(el('p', { className: 'soft', textContent: 'Sync your account first. Then the app can pick a team from your champions.' }), syncButton()); $('pvpTeam').replaceChildren(); return; }
  const levels = [0, 50, 100, 150, 200, 250, 300, 350, 400, 500], chosen = pvpWish.champions.map(byId).filter(Boolean);
  const level = (label, key) => select(label, levels.map(v => option(v, v ? count(v) : "Doesn't matter", pvpWish[key] === v)), v => wishPvp({ [key]: Number(v) }));
  $('pvpWish').replaceChildren(
    ...withMore(el('p', { className: 'soft', textContent: pvpDefense ? 'Your defense in the classic Arena: harder to kill and harder to debuff.' : 'For attacking in the classic Arena: go first, weaken them, then hit hard.' }), ["The app can't see your opponents. If your debuffs get resisted a lot, choose a higher number."]),
    el('div', { className: 'picks two' }, ...[level('Enemy resistance to beat', 'enemyResistance'), pvpDefense && level('Enemy accuracy to resist', 'enemyAccuracy')].filter(Boolean)),

    el('div', { className: 'mustPlay' }, el('b', { textContent: 'Must be on the team' }), el('div', { className: 'chips' },
      ...chosen.map(c => { const b = toggle(`${c.name} \u00d7`, true, () => wishPvp({ champions: pvpWish.champions.filter(id => id !== c.id) })); b.setAttribute('aria-label', `Take ${c.name} off the list`); return b; }),
      ...chosen.length < 4 ? [el('button', { type: 'button', textContent: chosen.length ? 'Add another' : 'Choose a champion', onclick: () => pickChampion(pvpWish.champions, c => wishPvp({ champions: [...chosen.map(x => x.id), c.id] })) })] : [])));
  $('pvpTeam').replaceChildren(...!t ? [] : pvpResult(t));
}
function pvpResult(t) {
  const rows = t.members.map(m => [m, byId(m.championId)]).filter(([, c]) => c), leader = t.leaders[0], place = { pvpDefense: t.defense }, nameOf = id => byId(id)?.name ?? '?';
  const asked = JSON.stringify([t.wish.enemyResistance, t.defense && t.wish.enemyAccuracy, [...t.wish.champions].sort()]) !== JSON.stringify([pvpWish.enemyResistance, t.defense && pvpWish.enemyAccuracy, pvpWish.champions.filter(byId).sort()]);
  const last = t.turns.at(-1);
  // Raid's gear screen leaves the aura out, so its share stands apart.
  const speedOf = x => {
    const own = Math.round(t.members.find(m => m.championId === x.championId)?.build.stats.Speed ?? x.speed), aura = Math.round(x.speed) - own;
    return `${count(x.speed)} speed${aura > 0 ? ` (${count(own)} + ${count(aura)} aura)` : ''}`;
  };
  return [
    stale(t.gearFrom) && el('p', { className: 'flag', textContent: 'Made before your last sync. Find again to update it.' }),
    asked && el('p', { className: 'flag', textContent: 'You changed what you want. Find again to use it.' }),
    pickedFrom(t.tested),
    quickNote(),
    teamMins(t.members.map(m => m.build)),
    poolFlag(t.members.map(m => m.build)),
    el('div', { className: 'members four' }, ...rows.map(([m, c]) => el('div', { className: 'member' }, crown(c, leader), card(c, () => openBuild(t.members.map(x => x.build), c.id, t.defense ? 'PvP defense' : 'PvP attack', place, leader)), el('span', { className: `tag ${m.build.gear.every(g => g.alreadyOn) ? 'Worn' : 'Preset'}`, textContent: pvpJobs[m.role][0] })))),
    el('p', { className: 'soft', textContent: 'Tap a champion for their gear, to send it to Raid, or to choose sets and stats.' }),
    // A defense team is saved on another screen in Raid.
    !t.defense && setButton(rows.map(([, c]) => c.id).sort((a, b) => (b === leader?.championId) - (a === leader?.championId)), rows.filter(([m]) => !m.build.gear.every(g => g.alreadyOn)).map(([, c]) => c.id), true),
    el('div', { className: 'columns' },
      el('div', { className: 'info' }, ...[...withMore(el('b', { textContent: 'Who acts when' }), ["Raid's gear screen shows speed without the leader's aura.", 'The order also counts Turn Meter fills and speed buffs of your own team. Enemies that fill their own Turn Meter can still cut in.']),
        el('ol', { className: 'turns' }, ...t.turns.map(x => el('li', {}, el('span', { textContent: nameOf(x.championId) }), el('span', { textContent: speedOf(x) })))),
        !t.inOrder && el('p', { className: 'flag', textContent: "That isn't the best order: buffs and debuffs should come before the damage. Your gear doesn't allow it yet. Raise the speed of whoever is too late, or lower the speed of whoever is too early." }),
        last && el('p', { textContent: last.outruns === t.turns[0].outruns ? `Your whole team acts before enemies slower than ${count(last.outruns)} speed.` : `Your first champion acts before enemies slower than ${count(t.turns[0].outruns)} speed, and your whole team before those slower than ${count(last.outruns)}.` })].filter(Boolean)),
      el('div', { className: 'info targets' }, ...withMore(el('b', { textContent: 'Jobs and stats' }), ["Chosen by what their skills do, speed, damage and level. Most passives and masteries aren't counted, and it's no promise that the team wins."]), el('ul', {}, ...rows.map(([m, c]) => el('li', {}, el('span', {}, el('b', { textContent: c.name }), el('br'), el('small', { textContent: `${pvpJobs[m.role][1]}${m.brings.length ? `. Brings ${m.brings.join(', ')}` : ''}.` })), el('span', { className: 'goals' }, ...pvpStats(t, m))))))),
    el('p', { className: 'leadText' }, ...leader ? [el('b', { textContent: `Leader: ${nameOf(leader.championId)}` }), el('br'), `Aura: ${leader.aura}`] : ['Nobody on this team has an aura that works in the Arena, so anyone can lead.']),
    whyBox(t, { defense: t.defense })].filter(Boolean);
}
/** The stats that matter for a job, with what was asked for. */
function pvpStats(t, m) {
  const s = m.build.stats, crit = { Speed: null, CritRate: null, CritDamage: null }, show = { Speed: { Speed: null }, Support: { Speed: null, Health: null, Resistance: t.defense ? t.wish.enemyAccuracy : null }, Control: { Speed: null, Accuracy: t.wish.enemyResistance }, Damage: crit }[m.role];
  return Object.entries(show).map(([k, need]) => {
    const now = Math.round(s[k]), low = need && now < need, unit = /^Crit/.test(k) ? '%' : '';
    return el('span', { className: low ? 'low' : need ? 'ok' : '', textContent: `${statNames[k]} ${count(now)}${unit}${need ? ` / ${need}${low ? ' (low)' : ''}` : ''}` });
  });
}
$('pvpFind').onclick = async () => {
  const defense = pvpDefense;
  pvpBusy = true;
  $('pvpError').textContent = '';
  drawPvp();
  try {
    await ask('pvpTeam', { defense, wish: { ...pvpWish, champions: pvpWish.champions.filter(byId) } });
    pvpTeams = await ask('pvpTeams');
  } catch (e) { $('pvpError').textContent = e.message; }
  pvpBusy = false;
  drawPvp();
};

/** Upgrading costs a lot of silver, and events reward it. Says when one is on, or worth waiting for. */
const silver = n => n >= 1e6 ? `${(n / 1e6).toFixed(1)} million` : n >= 1000 ? `${count(Math.round(n / 1000))}k` : count(n);
/** What a list of upgrades costs together. Nothing when a price is missing, as with builds from before prices were read. */
function silverNote(upgrades) {
  if (!upgrades.length || upgrades.some(x => x.silver == null)) return false;
  return el('p', { className: 'silver' }, el('b', { textContent: `About ${silver(upgrades.reduce((a, x) => a + x.silver, 0))} silver` }), `${upgrades.length > 1 ? ' for all of these upgrades' : ' for this upgrade'}, with average luck. Failed tries can make it a lot more, or less.`);
}
function eventTip() {
  const e = (status.upgradeEvents ?? []).find(x => new Date(x.end) > new Date()), box = (title, text) => el('div', { className: 'info event' }, el('b', { textContent: title }), el('p', { textContent: text }));
  if (e && new Date(e.start) <= new Date()) return box('Upgrade now', `An event that rewards gear upgrades is on until ${when(e.end)}.`);
  if (e) return box('Wait to upgrade', `An event that rewards gear upgrades starts ${when(e.start)} and ends ${when(e.end)}. The same upgrades earn you rewards then.`);
  return box('Can it wait?', 'Raid often has events that reward gear upgrades. None was announced at your last sync, so save your silver for one if you can.');
}

/** Is the team strong enough, and what to raise first. */
function readyBox(t) {
  const r = t.ready;
  if (!r) return false;
  // Under a million in thousands, or a weak team would read "0.0 million".
  const tiny = Math.max(r.high ?? 0, r.damage ?? 0) < 1e6, unit = tiny ? 'thousand' : 'million', millions = n => tiny ? String(Math.round(n / 1e3)) : (n / 1e6).toFixed(n < 1e7 ? 1 : 0), range = r.high > 0 && millions(r.low) !== millions(r.high);
  // Saved before 0.37.1: without the range, so it's asked for once.
  if (r.damage && r.high == null && !t.asked) { t.asked = true; ask('teamReady', { stage: t.stage }).then(x => { if (x?.high) { t.ready = x; if (stageView || stageMode === 'turns') drawBest(); } }, () => {}); }
  const none = r.damage != null && Math.max(r.high ?? 0, r.damage) < 500;
  if (none) return el('div', { className: 'info ready' }, el('b', { textContent: 'Hardly any damage' }), el('p', { textContent: 'The estimate sees this team fall before it can deal damage worth counting. An easier difficulty is a better start.' }));
  if (r.damage) return el('div', { className: 'info ready' },
    ...withMore(el('b', { textContent: range ? `About ${millions(r.low)} to ${millions(r.high)} ${unit} damage` : `About ${millions(r.damage)} ${unit} damage` }), [
      range && 'The low number is with bad luck, the high one with good luck, each the average of several fights. A very lucky or unlucky fight can still land outside.',
      'Teams are compared by the damage with average luck here, because damage is what counts and nobody has to win.',
      Math.floor(t.stage / 1e6) === 8 && 'The estimate attacks a head that has devoured a champion first, then an Exposed Neck, then the weakest head.',
      Math.floor(t.stage / 1e6) === 13 && 'Completed Trials make its Ultimate Form stronger, and the estimate counts that. The damage multiplier for Trials in Chimera Clash isn\u0027t included.',
      'If your own team really does more than this, keep it: star it with Favorite equipped.']),
    range && el('p', { textContent: `Around ${millions(r.damage)} ${unit} with average luck.` }),
    el('p', { textContent: `${Math.floor(t.stage / 1e6) === 8 ? `The team lasts for about ${r.bossTurns} turns of the heads together.` : Math.floor(t.stage / 1e6) === 13 && r.bossTurns >= 65 ? 'The team lasts until the battle ends after 65 turns of the boss.' : `The team lasts until about the boss\u0027s turn ${r.bossTurns}.`}` }),
    el('p', { className: 'fine', textContent: 'An estimate, not compared with enough real fights yet.' }),
    r.first.length > 0 && el('h3', { textContent: 'Upgrade these first' }),
    r.first.length > 0 && el('ol', {}, ...r.first.map(x => el('li', {}, el('b', { textContent: `${byId(x.championId)?.name ?? '?'}: ${x.slot}` }), ` +${x.from} to +${x.to.level} (${x.to.main})`))));
  const names = r.grow.map(byId).filter(Boolean).map(c => c.name), small = t.members.map(m => byId(m.championId)).filter(c => c && (c.rank < 6 || c.level < 60));
  const won = !t.turns && r.beaten && r.now !== 'NotYet';
  const paper = r.unsure && r.now === 'Maybe' && r.gearLevel == null && !r.outOfReach;
  const advice = r.now === 'Likely' || paper ? '' : won ? 'This looks like a close fight here. The upgrades below would make it safer and faster.' : r.outOfReach ? `Even with all of this gear at +16${small.length ? ' and everyone at 6 stars, level 60' : ''}, it probably isn't enough.`
    : names.length ? `Gear alone won't be enough. Raise ${names.join(', ')} to 6 stars, level 60, and upgrade the gear to +${r.gearLevel}.` : `Upgrade all of this gear to +${r.gearLevel}, and it should be enough.`;
  return el('div', { className: 'info ready' },
    r.beaten && !won && el('p', { textContent: 'You have beaten this stage before.' }),
    ...withMore(el('b', { className: `verdict ${won ? 'Likely' : r.now}`, textContent: won ? 'You have beaten this stage' : { Likely: 'Looks strong enough', Maybe: 'Could go either way', NotYet: 'Not strong enough yet' }[r.now] ?? '' }), [
      "An estimate from your stats and the enemies' own. It can't count a few rare passives of champions.",
      r.unsure && "This boss has rules of its own, and the estimate hasn't been compared with enough real wins.",
      r.shaky && !won && 'A few points of speed more or less turn the estimate around. If you lose, try a small speed change before you spend a lot on upgrades.']),
    r.unsure && el('p', { textContent: `${paper ? 'Strong enough on paper, but a' : 'A'} win can't be predicted here until you've beaten this stage.` }),
    r.shaky && !won && el('p', { textContent: 'Turn order can decide this one.' }),
    advice && el('p', { textContent: advice }),
    r.tryStage && el('button', { type: 'button', textContent: `Try ${r.tryName} first`, onclick: () => { if (isTurns(r.tryStage)) return setTurns({ stage: r.tryStage % turnPart }), scrollTo(0, 0); stageAt = r.tryStage; save('stage', stageAt); drawStages(); scrollTo(0, 0); } }),
    r.now !== 'Likely' && !paper && r.first.length > 0 && eventTip(),
    r.now !== 'Likely' && !paper && r.first.length > 0 && el('h3', { textContent: 'Upgrade these first' }),
    r.now !== 'Likely' && !paper && r.first.length > 0 && el('ol', {}, ...r.first.map(x => el('li', {}, el('b', { textContent: `${byId(x.championId)?.name ?? '?'}: ${x.slot}` }), ` +${x.from} to +${x.to.level} (${x.to.main})`, x.to.silver != null && el('small', { textContent: `About ${silver(x.to.silver)} silver` })))),
    r.now !== 'Likely' && !paper && silverNote(r.first.map(x => x.to)));
}

/** A report of a real fight, as text to compare with the estimate. Only when the player taps the button, and nothing leaves the device by itself. */
const toldFights = saved('toldFights', {}), openFights = {};
function fightBox(t) {
  if (!t.ready) return false;
  const key = `${t.stage}|${gearKey(t)}`, byDamage = !!t.ready.damage, now = openFights[key];
  const again = () => { if (stageView || stageMode === 'turns') drawBest(); };
  // Only a button, never a question that pops up.
  if (!now) return el('button', { type: 'button', className: 'fightOpen', textContent: toldFights[key] ? 'Show report' : 'Report result', onclick: () => { openFights[key] = { ...toldFights[key] }; if (toldFights[key]) make(); else again(); } });
  async function make() {
    const f = openFights[key];
    f.error = '';
    try { f.text = await ask('fightReport', { stage: t.stage, version: `${noPc ? 'Raid Remote Go' : 'Raid Remote'} ${running}`.trim(), fight: { won: f.won ?? null, turns: f.turns || null, points: f.points || null, damage: f.damage ? f.damage * 1e6 : null } }); }
    catch (e) { f.error = e.message; }
    again();
  }
  const number = (label, name, hint) => el('label', {}, label, el('input', { type: 'number', inputMode: 'decimal', min: 0, step: 'any', placeholder: hint, value: now[name] ?? '', oninput: e => { now[name] = e.target.valueAsNumber || null; } }));
  const cancel = el('button', { type: 'button', textContent: 'Cancel', onclick: () => { delete openFights[key]; again(); } });
  if (!byDamage && now.won == null) return el('div', { className: 'info fight' }, el('b', { textContent: 'Did this team win?' }),
    el('p', { textContent: 'Results are used to improve the estimates.' }),
    el('div', { className: 'teamBar' }, ...[['It won', true], ['It lost', false]].map(([text, won]) => el('button', { type: 'button', textContent: text, onclick: () => { now.won = won; again(); } })), cancel));
  if (!now.text) return el('div', { className: 'info fight' }, el('b', { textContent: byDamage ? 'How much damage did it do?' : now.won ? 'Won: battle details' : 'Lost: battle details' }),
    el('div', { className: 'fightNumbers' }, number(byDamage ? 'Damage, in millions' : 'Damage, in millions (optional)', 'damage', '12.5'), number('Turns (optional)', 'turns', '130'), t.turns && number('Points (optional)', 'points', '38')),
    now.error && el('p', { className: 'flag', textContent: now.error }),
    el('div', { className: 'teamBar' }, el('button', { type: 'button', className: 'main', textContent: 'Create report', onclick: make }), cancel));
  const done = () => { toldFights[key] = { won: now.won, turns: now.turns, points: now.points, damage: now.damage }; const all = Object.keys(toldFights); while (all.length > 60) delete toldFights[all.shift()]; save('toldFights', toldFights); };
  // GitHub answers a long address with an error page, so the report goes along on the clipboard.
  const title = `Fight: ${t.name}, ${byDamage ? `${now.damage} million` : now.won ? 'won' : 'lost'}`, link = `https://github.com/mightymoji/raid-remote/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent('Paste the report here.')}`;
  return el('div', { className: 'info fight' }, el('b', { textContent: 'Report ready' }),
    el('p', { textContent: "Nothing is sent automatically. Post on GitHub copies the report and opens a new issue: paste the report there. It needs a free account, and the report will be public." }),
    el('div', { className: 'teamBar' }, el('a', { className: 'button main', href: link, target: '_blank', rel: 'noopener noreferrer', textContent: 'Post on GitHub', onclick: e => { done(); copyText(e.currentTarget, now.text, 'Post on GitHub'); } }),
      el('button', { type: 'button', textContent: 'Copy report', onclick: e => { done(); copyText(e.currentTarget, now.text, 'Copy report'); } }),
      navigator.share && el('button', { type: 'button', textContent: 'Share', onclick: () => { done(); navigator.share({ title, text: now.text }).catch(() => {}); } }),
      el('button', { type: 'button', textContent: 'Close', onclick: () => { delete openFights[key]; again(); } })),
    el('details', {}, el('summary', { textContent: "What's in it" }), el('p', { className: 'fine', textContent: `This team's champions with their stats, sets, skills and masteries, what the app expected${noPc ? '' : ', and the last problems from the log'}. Not your name, your account or your other champions.` }), el('pre', { textContent: now.text })));
}

/** Old, or from before leaders were read. */
const stale = from => status.syncedAt && new Date(from) < new Date(status.syncedAt);

$('bestFind').onclick = () => findBest();
async function findBest() {
  const turns = stageMode === 'turns' && { ...turnWish }, id = turns ? 0 : stageAt;
  bestBusy = id || 1;
  $('stageError').textContent = '';
  drawBest();
  let problem = '';
  try { const t = await ask(...turns ? ['turnTeam', { place: turns.place, limit: limitOf(turns), stage: turns.stage }] : ['bestTeam', { stage: id }]); dungeonTeams = [...dungeonTeams.filter(x => x.stage !== t.stage), t]; equippedAt = 0; keptFavorite = favoriteOf(t.stage) && gearKey(favoriteOf(t.stage)) === gearKey(t) ? t.stage : 0; } catch (e) { problem = e.message; }
  bestBusy = 0;
  if (stageView || stageMode === 'turns') drawBest();
  if (turns ? stageMode === 'turns' : stageAt === id) $('stageError').textContent = problem;
}

// ---- Champion and builds

let current = null, worn = null, builds = [], tab = '', busy = '', keepTab = false;
let stageKind = 'team', solo = null; // the Dungeon tab: a build for a team, or for farming alone
const special = { '#custom': 'Custom', '#stage': 'Dungeon', '#farm': 'Campaign' };
const alone = () => tab === '#farm' || tab === '#stage' && stageKind === 'solo', tabStage = () => tab === '#farm' ? farmAt : stageAt;

async function openChampion(c) {
  if (current?.id !== c.id && !keepTab) tab = '';
  if (current?.id !== c.id) solo = null;
  keepTab = false;
  [current, worn, builds] = [c, null, []];
  $('name').textContent = c.name;
  $('about').textContent = [c.rarity, c.affinity, words(c.faction), c.role].filter(Boolean).join(', ');
  $('findError').textContent = '';
  loadCustom();
  drawSetup();
  drawChampion();
  loadSets(c);
  try {
    const w = await ask('wearing', { champion: c.id }), b = await ask('builds', { champion: c.id });
    if (current !== c) return;
    [worn, builds] = [w, b];
  } catch (e) { $('findError').textContent = e.message; }
  drawChampion();
  suggestBuild();
}

// Which blessing and relic suit a champion. Only advice: nothing is chosen in Raid.
let charmsKnown = { at: null };
function charmBox(c) {
  const box = el('div', { className: 'info charms' }, el('p', { className: 'soft', textContent: 'Looking at what suits them...' }));
  if (charmsKnown.at !== status.syncedAt) charmsKnown = { at: status.syncedAt, of: new Map() };
  const link = (href, textContent) => el('a', { href, textContent, target: '_blank', rel: 'noopener noreferrer' });
  const pick = (p, mine, relic) => el('div', { className: 'charm' },
    el('b', { textContent: p.name }), el('span', { className: 'soft', textContent: [p.rarity, mine && `rank ${p.rank}, level ${p.level}`, p.tier && `guides rate it ${p.tier}`, relic && !mine && p.place !== 'Bosses and Arena' && `for ${p.place === 'Bosses' ? 'dungeons and bosses' : 'the Arena'}`].filter(Boolean).join(', ') }),
    el('p', { textContent: `${p.why}.${p.wornBy ? ` ${p.wornBy} wears it now.` : ''}` }), el('details', {}, el('summary', { textContent: 'What it does' }), el('p', { className: 'fine', textContent: p.text })));
  const part = (title, list, none, mine, relic) => [el('h3', { textContent: title }), ...list.length ? list.map(p => pick(p, mine, relic)) : [el('p', { className: 'soft', textContent: none })]];
  const fill = a => box.replaceChildren(...!a.ready ? [el('p', { textContent: 'Sync once, and this shows which blessing and relic suit them.' }), syncButton()] : [
    ...withMore(el('p', { textContent: `Now: ${a.blessing ?? 'no blessing'}, ${a.relic ?? 'no relic'}. Awakening: ${a.awakening} of 6 stars.` }), [
      el('p', {}, 'Advice only: you choose in Raid. It goes by their skills, stats, role and awakening, and by the ratings of ', link('https://ayumilove.net/raid-shadow-legends-champion-blessings-guide/', 'Ayumilove'), ' and ', link('https://www.inteleria.com/raid-shadow-legends-relic-tier-list/', 'InTeleria'), '.'),
      'The app\'s fights don\'t count what blessings and relics do.']),
    ...a.notes.map(textContent => el('p', { className: 'soft', textContent })),
    ...part('Blessing for dungeons and bosses', a.bosses, 'Nothing stands out for them.'), ...part('Blessing for the Arena', a.arena, 'Nothing stands out for them.'),
    ...part('Best relics you have', a.mine, 'None of your relics suits them.', true, true), ...part('Relics to aim for', a.best, 'Nothing stands out for them.', false, true)]);
  const known = charmsKnown.of.get(c.id);
  if (known) fill(known);
  else ask('charms', { champion: c.id }).then(a => { charmsKnown.of?.set(c.id, a); fill(a); }, e => box.replaceChildren(el('p', { className: 'error', textContent: e.message })));
  return box;
}

const sharedGoals = () => goals.filter(g => g.champion == null);
const stageNow = () => stagesOf().find(s => s.id === stageAt);
function buildShown() {
  if (tab === '#custom') return builds.find(b => b.goal === 'Custom');
  if (tab === '#stage' || tab === '#farm') return builds.findLast(b => b.stage === tabStage() && b.goal.startsWith('Solo ') === alone());
  return builds.find(b => b.goal === tab && b.stage == null);
}

function drawChampion() {
  if (tab && !special[tab] && !sharedGoals().some(g => g.name === tab)) tab = '';
  $('tabs').replaceChildren(...['', '#stage', '#farm', '#custom', ...sharedGoals().map(g => g.name)].map(name => {
    const b = el('button', { type: 'button', textContent: special[name] ?? (name || 'Wearing now'), onclick: () => { tab = name; $('findError').textContent = ''; drawSetup(); drawChampion(); suggestBuild(); } });
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', tab === name);
    return b;
  }));
  $('tabs').querySelector('[aria-selected=true]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const kept = choices.keepGear.includes(current.id);
  $('keep').textContent = kept ? 'Gear kept' : 'Keep gear';
  $('keep').className = kept ? 'main' : '';
  $('keep').setAttribute('aria-pressed', kept);
  drawLocks();
  drawPools();

  const build = tab ? buildShown() : null;
  const shown = tab ? build : worn;
  drawBoard(shown?.gear ?? [], !!build);
  $('sets').textContent = shown ? setsText(shown) : '';

  $('find').disabled = !!busy || /^#(stage|farm)$/.test(tab) && !areas.length;
  testing($('find'), busy);
  $('find').textContent = busy ? `Searching: ${busy}...` : !tab ? 'Find all builds' : tab === '#farm' ? 'Find the fastest build' : tab === '#stage' ? (stageKind === 'solo' ? 'Check solo farming' : 'Find dungeon build')
    : build ? 'Search again' : `Find ${special[tab] ?? tab} build`;

  $('flags').replaceChildren(...[vaultFlag([current]), ...build ? [...flagsOf(build), pickedFrom(build.tested || build.combinations)] : []].filter(Boolean));
  const result = alone() && solo?.stage === tabStage() ? solo : null;
  $('solo').replaceChildren(...!result ? [] : [el('div', { className: 'info' },
    ...withMore(el('p', {}, el('b', { textContent: 'Now: ' }), verdict(result.now), `. ${soloText(result.now)}`), ["An estimate with average luck. A few rare passives of champions aren't counted."]),
    result.best && (result.best.verdict === 'NotYet' && build?.gear.length && build.gear.every(g => g.alreadyOn) ? el('p', { textContent: "None of your gear gets closer without giving something up, so this is what's on now." })
      : el('p', {}, el('b', { textContent: 'With this gear: ' }), verdict(result.best), `. ${soloText(result.best)}`)),
    result.now.bossRules?.length > 0 && el('p', { className: 'fine', textContent: `The boss has rules this can't count (${result.now.bossRules.join(', ')}), so it never says Likely here.` }),

    result.oldSync && el('p', { className: 'fine', textContent: 'Sync once to count all passives and masteries, also the bosses\'. Until then this can be off.' }), result.oldSync && syncButton())]);

  const place = build && { goal: build.goal }, c = current, done = b => { builds = builds.map(x => x.goal === b.goal ? b : x); if (current === c) drawChampion(); };
  const stats = build ? statsTable(build.now, build.stats, raisable(build) ? s => openTrial(c, place, build, s, done) : null, undefined, locksOf(c, build)) : worn && !tab ? statsTable(worn.stats) : null;
  $('statsTitle').hidden = $('stats').hidden = !stats;
  if (stats) { $('stats').className = stats.className; $('stats').replaceChildren(...stats.childNodes); }
  $('swaps').replaceChildren(...build ? [raisable(build) && raiseHint(c, place, build, done), yourVersion(c, place, build, done), damageBox(c, build), presetBox(c, build), ...swapList(build), sendNeedsPc(build)].filter(Boolean) : []);
  $('sendSpot').replaceChildren(...[build && sendButton(c, build, null, () => sendShown(c, build))].filter(Boolean));
  $('skills').replaceChildren(...tab ? [] : [el('h2', { textContent: 'Blessing and relic' }), charmBox(c), el('h2', { textContent: 'Skills' }), el('div', { className: 'info' }, ...current.skills.map(k => el('div', { className: 'skill' },
    el('b', { textContent: k.cooldown ? `${k.name} (${k.cooldown}-turn cooldown)` : k.name }), k.text)),
    ...(current.auras ?? []).map(a => el('div', { className: 'skill' }, el('b', { textContent: 'Aura, when leading' }), a)))]);
  $('fine').textContent = build ? searchNote(build) : '';
}

const wantedText = b => Object.entries(b.wanted ?? {}).map(([s, v]) => `${statNames[s]} ${count(v)}`).join(', ');
function flagsOf(build) {
  const lenders = [...new Set(build.gear.map(g => g.fromChampion).filter(Boolean))];
  return [
    status.syncedAt && new Date(build.gearFrom) < new Date(status.syncedAt) && 'Made before your last sync. Search again to update it.',
    !build.meetsMinimums && `Your gear can't reach ${wantedText(build) || 'the minimums'}${build.mustHave?.length ? ' together with the set you chose' : ''}. This is the closest.`,
    minFlag(build),
    build.borrows && `Takes gear from ${lenders.join(', ')}. Without it this build would be worse.`,
  ].filter(Boolean).map(text => el('p', { className: 'flag', textContent: text }));
}
function swapList(build) {
  const swap = build.gear.filter(g => !g.alreadyOn), raise = build.gear.filter(g => g.alreadyOn && g.upgrade);
  return [el('h2', { textContent: swap.length ? `Put on ${swap.length} ${swap.length === 1 ? 'piece' : 'pieces'}` : 'Already wearing this build' }),
    el('ul', { className: 'swaps' }, ...swap.map(g => el('li', {}, item(g)))),
    ...raise.length ? [el('h2', { textContent: `Upgrade ${raise.length} ${raise.length === 1 ? 'piece' : 'pieces'} you're wearing` }), eventTip(), el('ul', { className: 'swaps' }, ...raise.map(g => el('li', {}, item(g))))] : [], silverNote(build.gear.map(g => g.upgrade).filter(Boolean))].filter(Boolean);
}
const searchNote = b => [`${b.checkedEveryMix ? 'Tested every useful mix of your gear' : 'Tested mixes of your most promising gear'}${noPc && !b.checkedEveryMix ? ' with the quick search. The PC app looks deeper' : ''}.`, b.meetsMinimums && wantedText(b) && `Has at least ${wantedText(b)}.`, ...b.notes].filter(Boolean).join(' ');

const drawBoard = (gear, isBuild) => $('board').replaceChildren(...boardOf(current, gear, isBuild, () => worn));

/** A champion's portrait with a tile per gear slot. */
function boardOf(c, gear, isBuild, wearing) {
  const portrait = tint(el('div', { className: 'portrait' }, picture(c.picture), starsOf(c.rank), lockOf(c), el('span', { className: 'level', textContent: `Level ${c.level}` })), c);
  return [portrait, ...slots.map((slot, i) => {
    const g = gear.find(x => x.slot === slot);
    const t = g ? tile(g, { fresh: isBuild && !g.alreadyOn, open: () => openPiece(g, isBuild, wearing()) }) : el('div', { className: 'tile empty', textContent: slot });
    if (!g) t.style.cssText = 'display:grid;place-items:center';
    t.style.gridArea = 'abcdefghi'[i];
    return t;
  })];
}

/** What each skill hits for, now and with the build. Comes a moment later, from the program's own damage math. */
const damages = new Map();
function damageBox(c, build) {
  const box = el('div', { className: 'info gauge damage', hidden: true }), key = JSON.stringify([status.syncedAt, c.id, build.now, build.stats]);
  const fill = rows => {
    box.hidden = !rows.length;
    box.replaceChildren(...withMore(el('b', { textContent: 'Damage per skill' }), ["An estimate: all hits on one enemy with average crits, before its defense. Buffs, passives and poison aren't counted."]), el('ul', {}, ...rows.map(d => {
      const change = d.before ? Math.round((d.after / d.before - 1) * 100) : 0, same = d.before == null || d.before === d.after;
      return el('li', {}, el('span', { textContent: d.name + (d.plusEnemyHealth ? ' *' : '') }), el('span', {}, same ? '' : `${count(d.before)} \u2192 `, el('b', { textContent: count(d.after) }),
        same || !d.before ? '' : el('span', { className: change > 0 ? 'up' : change < 0 ? 'down' : 'soft', textContent: ` ${change > 0 ? '+' : change < 0 ? '\u2212' : ''}${Math.abs(change)}%` })));
    })), ...[rows.some(d => d.plusEnemyHealth) && el('p', { className: 'fine', textContent: "* Also hits for part of the enemy's HP, which isn't in the number." })].filter(Boolean));
  };
  if (damages.has(key)) fill(damages.get(key));
  else ask('skillDamage', { champion: c.id, before: build.now, after: build.stats }).then(rows => { damages.set(key, rows); fill(rows); }).catch(() => {}); // the build works without it
  return box;
}

// A team member's suggested gear, over the team. Previous and Next go through the team.
let sheet = null;
function openBuild(builds, id, title, place, leader) {
  sheet = { builds: builds.filter(b => byId(b.championId)), at: 0, title, leader, place };
  sheet.at = Math.max(0, sheet.builds.findIndex(b => b.championId === id));
  drawBuild();
  $('buildDialog').showModal();
}
async function drawBuild() {
  const mine = sheet, { builds, at, title, leader, place } = sheet, build = builds[at], c = byId(build.championId), swaps = build.gear.filter(g => !g.alreadyOn).length;
  let wearing = null;
  const done = async b => {
    mine.builds[at] = b;
    if (sheet === mine) drawBuild();
    try {
      if (place.dungeon) { dungeonTeams = await ask('dungeonTeams'); if (stageView || stageMode === 'turns') drawBest(); }
      else if (place.pvpDefense != null) { pvpTeams = await ask('pvpTeams'); if (!$('pvp').hidden) drawPvp(); }
      else { ({ teams, builds: teamBuilds } = await ask('teams')); if (team) drawTeam(); }
    } catch { /* the next load has it */ }
  };
  $('buildSheet').replaceChildren(
    el('div', { className: 'buildHead' }, ...[el('h2', { id: 'buildName', textContent: c.name }), sendButton(c, build, place)].filter(Boolean)),
    el('p', { className: 'soft', textContent: `${title}${leader?.championId === c.id ? ', Leader' : ''}. ${swaps ? `Swap ${swaps} of ${build.gear.length} pieces.` : 'Already wearing this gear.'}` }),
    ...flagsOf(build),
    el('div', { className: 'board' }, ...boardOf(c, build.gear, true, () => wearing)),
    el('p', { className: 'sets', textContent: setsText(build) }),
    ...[raisable(build) && mustBox(c, place, done), statsTable(build.now, build.stats, raisable(build) ? s => openTrial(c, place, build, s, done) : null, undefined, locksOf(c, build)), raisable(build) && raiseHint(c, place, build, done), yourVersion(c, place, build, done), damageBox(c, build), presetBox(c, build, place), ...swapList(build), sendNeedsPc(build)].filter(Boolean),
    el('button', { type: 'button', className: 'wide', textContent: `Open ${c.name}'s page`, onclick: () => { $('buildDialog').close(); openPage(`#/champion/${c.id}`); } }));
  $('buildDialog').scrollTop = 0;
  $('buildPrev').disabled = at === 0;
  $('buildNext').disabled = at === builds.length - 1;
  try { wearing = await ask('wearing', { champion: c.id }); } catch { /* the sheet works without it */ }
}
$('buildPrev').onclick = () => { sheet.at--; drawBuild(); };
$('buildNext').onclick = () => { sheet.at++; drawBuild(); };
$('buildClose').onclick = () => $('buildDialog').close();

// A name for a preset in Raid, so a build doesn't have to be permanent. Raid takes 1 to 15 characters.
const presetMax = 15;
/** Keeps the end (a stage number) and as many whole words before it as fit. */
function shortName(text, end = '') {
  const room = presetMax - (end && end.length + 1), words = text.trim().replace(/^the\s+(?=\S)/i, '').split(/\s+/);
  while (words.length > 1 && (words.join(' ').length > room || /^(of|the|and)$/i.test(words.at(-1)))) words.pop();
  return [words.join(' ').slice(0, room), end].filter(Boolean).join(' ');
}
/** "Dragon's Lair", Hard 10 is "Dragon 10H". */
function stagePreset(id, solo) {
  if (isTurns(id)) return shortName(`TA ${stagePreset(id % turnPart).replace(/ \S+$/, '')}`, turnName(id).replace(/^Hard (\d+)$/, '$1H'));
  const s = stagesOf().find(x => x.id === id);
  if (!s) return '';
  // "Iron Twins Fortress (Void)" 15 is "Iron Twins 15V": each kind needs its own gear.
  const [, full, version = ''] = s.place.place.match(/^(.*?)\s*(?:\((.*)\))?$/), hard = s.level.difficulty;
  const letters = (version[0] ?? '') + (hard && hard !== 'Normal' ? hard[0] : '');
  return shortName((solo ? 'Solo ' : '') + full.replace(/['\u2019]s\b.*$/, '').replace(/ rotation (\d+)$/, ' R$1'), s.name + (letters && !/\d$/.test(s.name) ? ' ' : '') + letters);
}
/** The name for a build, and the other dungeons that need exactly the same gear. */
function presetFor(build, place) {
  if (place?.pvpDefense != null) return { name: place.pvpDefense ? 'PvP defense' : 'PvP attack', same: [] };
  if (!place?.dungeon) return { name: place?.team ? shortName(teams.find(t => t.id === place.team)?.name || 'Team') : build.stage != null ? stagePreset(build.stage, build.goal.startsWith('Solo ')) || 'Dungeon' : shortName(build.goal), same: [] };
  const gear = b => b.gear.map(g => g.gearId).sort((a, b) => a - b).join();
  const ids = [place.dungeon, ...dungeonTeams.filter(t => t.members.some(m => m.championId === build.championId && gear(m.build) === gear(build))).map(t => t.stage)];
  const names = [...new Set(ids.sort((a, b) => a - b).map(id => stagePreset(id)).filter(Boolean))];
  return { name: names[0] ?? 'Dungeon', same: names.slice(1) };
}
async function copyText(button, text, name = 'Copy name') {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { /* only allowed on https */
    const box = el('textarea', { value: text, readOnly: true, className: 'copyBox' });
    button.after(box);
    box.select();
    try { ok = document.execCommand('copy'); } catch { /* the name is still there to read */ }
    box.remove();
    button.focus();
  }
  button.textContent = ok ? 'Copied' : "Can't copy here";
  setTimeout(() => { button.textContent = name; }, 2000);
}
function presetBox(c, build, place) {
  if (!swapsAny(build)) return null;
  const { name, same } = presetFor(build, place), accessories = build.gear.some(g => !g.alreadyOn && ['Ring', 'Amulet', 'Banner'].includes(g.slot));
  return el('div', { className: 'info preset' }, ...[
    el('b', { textContent: "Don't want it to be permanent?" }),
    el('p', { textContent: 'Save it in Raid as a preset with this name, then switch whenever you like.' }),
    el('div', { className: 'presetName' }, el('strong', { textContent: name }), el('button', { type: 'button', textContent: 'Copy name', onclick: e => copyText(e.currentTarget, name) })),
    same.length > 0 && el('p', { textContent: `It's the same gear as for ${same.join(', ')}, so one preset is enough.` }),
    el('p', { className: 'fine', textContent: `To switch back later, also save what ${c.name} wears now, for example as "Everyday".${accessories ? ' Raid saves accessories as a preset of their own. You can use the same name.' : ''}` })].filter(Boolean));
}

// Send to Raid: the PC puts a build in Raid's Fitting Room, as a preview only. Off until you turn it on.
let sending = null;
/** A button only the PC can answer, greyed out in the app without it. */
const pcButton = text => el('div', { className: 'needsPc' }, el('button', { type: 'button', className: 'wide', textContent: text, disabled: true }),
  el('p', { className: 'soft', textContent: 'Needs your PC. Use the app from your PC on home Wi-Fi for this.' }));
const swapsAny = build => build.gear.some(g => !g.alreadyOn);
/** Top right, so there's no need to scroll for it. */
const sendButton = (c, build, place, send = () => openSend(c, build, presetFor(build, place).name)) => !noPc && swapsAny(build) && el('button', { type: 'button', className: 'main', textContent: 'Send to Raid', onclick: send });
const sendNeedsPc = build => noPc && swapsAny(build) && pcButton('Send to Raid');
function openSend(c, build, preset) {
  sending = { c, build, preset, state: 'ask' };
  $('instant').checked = choices.instant;
  drawSend();
  $('sendDialog').showModal();
}
/** One piece, opened in Raid. Asks first only while Send to Raid is off. */
function openInRaid(x) {
  sending = { piece: x, state: 'ask' };
  drawSend();
  $('sendDialog').showModal();
  if (choices.sendToRaid) send();
}
/** Checks these in Raid's Sell mode. Always asks first, and never presses Sell. */
function openSell(list) {
  sending = { sell: list, state: 'ask' };
  drawSend();
  $('sendDialog').showModal();
}
function drawSend(status) {
  if (sending.sell) return drawSell(status);
  const { c, piece, state } = sending, off = !choices.sendToRaid, say = (...lines) => $('sendBody').replaceChildren(...lines.map(textContent => el('p', { textContent })));
  $('sendTitle').textContent = piece ? 'Open in Raid' : 'Send to Raid';
  if (state === 'ask') say(piece ? 'Your PC taps through Raid and opens this piece, where its Equip and Upgrade buttons are. It never presses those, and never sells.' : `Your PC taps through Raid and puts this gear on ${c.name} in the Fitting Room, as a preview. It never saves, equips or sells. You decide that in Raid.`,
    ...off ? ["Plarium's rules don't allow using the game by other means than normal play, and Plarium decides what counts. This could get your account banned, so only turn it on if you accept that."] : [],
    'Open the Champions screen in Raid on the PC first, and leave the mouse alone while it works. Moving the mouse makes it wait, and a click stops it.');
  else say(status?.text ?? 'Starting', ...status?.skipped ?? [], ...state === 'done' && !piece ? [`Don't want it to be permanent? Save it there as a preset, for example "${sending.preset}". To switch back later, save what ${c.name} wears now too.`] : []);
  $('instantRow').hidden = state !== 'ask' || !!piece;
  $('instantNote').hidden = state !== 'ask' || !!piece || !$('instant').checked;
  $('sendBar').hidden = state !== 'busy';
  if (status?.steps) { $('sendBar').max = status.steps; $('sendBar').value = status.step; } else $('sendBar').removeAttribute('value');
  $('sendNo').hidden = state === 'busy';
  $('sendNo').textContent = state === 'ask' ? 'Cancel' : 'Close';
  $('sendYes').hidden = state === 'done';
  $('sendYes').textContent = state === 'ask' ? off ? (piece ? 'Turn on and open' : 'Turn on and send') : 'Send' : state === 'busy' ? 'Stop' : 'Try again';
  $('sendOff').hidden = off || state === 'busy';
}
function drawSell(status) {
  const { sell, state } = sending, off = !choices.sendToRaid, worth = sell.reduce((a, x) => a + (x.silver ?? 0), 0);
  $('sendTitle').textContent = 'Select in Raid';
  $('sendBody').replaceChildren(...(state === 'ask' ? [`Your PC opens Sell in Raid and checks ${sell.length === 1 ? 'this piece' : `these ${pieces(sell.length)}`}${worth ? `, worth about ${silver(worth)} silver` : ''}. Pieces you chose to keep are left out.${sell.length > 100 ? ' It does up to 100 at a time: sell those, then press the button again for the rest.' : ''}`,
    "It never presses Sell. You look them over in Raid, tap any you want to keep, and press Sell yourself. Selling can't be undone.",
    ...off ? ["Plarium's rules don't allow using the game by other means than normal play, and Plarium decides what counts. This could get your account banned, so only turn it on if you accept that."] : [],
    'Open the Champions screen in Raid on the PC first, and leave the mouse alone while it works. Moving the mouse makes it wait, and a click stops it.']
    : [status?.text ?? 'Starting', ...status?.skipped ?? [], ...state === 'done' ? ['After selling, sync so this page is up to date.'] : []]).map(textContent => el('p', { textContent })));
  $('instantRow').hidden = $('instantNote').hidden = true;
  $('sendBar').hidden = state !== 'busy';
  if (status?.steps) { $('sendBar').max = status.steps; $('sendBar').value = status.step; } else $('sendBar').removeAttribute('value');
  $('sendNo').hidden = state === 'busy';
  $('sendNo').textContent = state === 'ask' ? 'Cancel' : 'Close';
  $('sendYes').hidden = state === 'done';
  $('sendYes').textContent = state === 'ask' ? off ? 'Turn on and select' : 'Select them' : state === 'busy' ? 'Stop' : 'Try again';
  $('sendOff').hidden = off || state === 'busy';
}
async function send() {
  const job = sending;
  job.state = 'busy';
  drawSend();
  let status;
  try {
    const instant = job.piece || job.sell ? choices.instant : $('instant').checked;
    if (!choices.sendToRaid || choices.instant !== instant) choices = await ask('saveChoices', { choices: { sendToRaid: true, instant } });
    status = job.sell ? await ask('selectToSell', { gear: job.sell.map(x => x.gear.gearId) }) : job.piece ? await ask('showPiece', { gear: job.piece.gear.gearId }) : await ask('sendGear', { champion: job.c.id, gear: job.build.gear.map(g => g.gearId) });
    while (status.running) {
      if (sending === job) drawSend(status);
      await new Promise(r => setTimeout(r, 400));
      status = await ask('sendStatus');
    }
  } catch (e) { status = { text: e.message }; }
  if (sending !== job) return;
  job.state = status.ok ? 'done' : 'failed';
  drawSend(status);
}
$('sendYes').onclick = () => { if (sending.state === 'busy') ask('stopSend').catch(() => {}); else send(); };
$('instant').onchange = () => drawSend();
$('sendNo').onclick = () => $('sendDialog').close();
$('sendOff').onclick = async () => {
  try { choices = await ask('saveChoices', { choices: { sendToRaid: false, instant: false } }); $('sendDialog').close(); } catch (e) { $('sendBody').replaceChildren(el('p', { className: 'error', textContent: e.message })); }
};

// ---- Settings, and setting a team in Raid
function drawSettings() {
  $('optSend').checked = choices.sendToRaid;
  $('optInstant').checked = choices.instant && choices.sendToRaid;
  $('optInstant').disabled = !choices.sendToRaid;
  $('optTeam').checked = choices.setTeam;
  if (!noPc) { takeAlong(); return; }
  for (const id of ['optSend', 'optInstant', 'optTeam']) $(id).disabled = true;
  for (const p of document.querySelectorAll('.risk')) p.hidden = true; // nothing here can touch Raid
  $('pcOnly').hidden = $('onPhone').hidden = false;
  $('onPhoneText').textContent = `${status.champions} champions, scanned ${when(status.syncedAt)}. Only on this phone, never uploaded.`;
}
/** Offers the app without the PC, and gets the data ready so the tap can open it right away. */
let packed = null, phoneApp = '';
async function takeAlong() {
  try {
    phoneApp = (await ask('phoneApp')).address;
    const can = phoneApp && status.champions > 0;
    $('takeAlong').hidden = !can;
    if (!can) return;
    const r = await fetch('handover');
    if (!r.ok) throw new Error(`The PC couldn't pack your account. (${r.status})`);
    packed = await r.arrayBuffer();
  } catch (e) { $('settingsError').textContent = e.message; }
}
$('takeOpen').onclick = () => {
  const page = window.open(phoneApp + '#from-pc', '_blank');
  if (!page) { $('settingsError').textContent = 'Your browser blocked it. Use Save as a file instead.'; return; }
  const answer = e => {
    if (e.source !== page || e.origin !== new URL(phoneApp).origin || e.data !== 'raid-remote-ready' || !packed) return;
    removeEventListener('message', answer);
    page.postMessage({ raidRemote: packed }, e.origin);
  };
  addEventListener('message', answer);
};
$('bringAgain').onclick = () => { $('settingsDialog').close(); show('bring'); };
$('forget').onclick = () => {
  if ($('forget').dataset.sure) { window.phone.forget(); return; }
  $('forget').dataset.sure = '1';
  $('forget').textContent = 'Tap again to delete the scan, builds and teams here';
};
async function setOption(change) {
  $('settingsError').textContent = '';
  try { choices = await ask('saveChoices', { choices: change }); } catch (e) { $('settingsError').textContent = e.message; }
  drawSettings();
}
// A background for the search bar once it's stuck to the top.
new IntersectionObserver(([e]) => document.querySelector('.tools').classList.toggle('stuck', !e.isIntersecting && e.boundingClientRect.height > 0)).observe(document.querySelector('#list > .top'));
/** Minimums for everybody. Saved as they're chosen; the page behind follows when Settings closes. */
let minsWere = '';
function drawEveryone() {
  const mins = { ...choices.minStats };
  minsWere = minsKey(mins);
  $('everyone').querySelector('summary').textContent = minsText(mins) ? `Minimum stats for everyone: ${minsText(mins)}` : 'Minimum stats for everyone';
  const rows = el('div', { onchange: () => setOption({ minStats: mins }) }, ...statSliders(mins));
  $('minAll').replaceChildren(rows);
}
$('settingsDialog').addEventListener('close', () => {
  if (minsKey(choices.minStats) === minsWere) return;
  if (current && !$('champion').hidden) { drawMust(); drawChampion(); suggestBuild(); }
  if (!$('stages').hidden) drawStages();
  if (!$('pvp').hidden) drawPvp();
  if (team && !$('team').hidden) drawTeam();
});
$('settings').onclick = () => { $('settingsError').textContent = ''; drawSettings(); drawEveryone(); $('settingsDialog').showModal(); };
$('settingsClose').onclick = () => $('settingsDialog').close();
$('optSend').onchange = () => setOption({ sendToRaid: $('optSend').checked, ...!$('optSend').checked && { instant: false } });
$('optInstant').onchange = () => setOption({ instant: $('optInstant').checked });
$('optTeam').onchange = () => setOption({ setTeam: $('optTeam').checked });

let setting = null;
/** ids: the leader first. swaps: who still needs suggested gear. */
const setButton = (ids, swaps, arena = false) => noPc ? pcButton('Set team in Raid') : el('button', { type: 'button', className: 'main wide', textContent: 'Set team in Raid', onclick: () => {
  setting = { ids, swaps, arena, state: 'ask' };
  $('setDialog').showModal();
  if (choices.setTeam) setTeam(); else drawSet();
} });
function drawSet(text = '') {
  const { state, swaps, arena } = setting, names = swaps.map(byId).filter(Boolean).map(c => c.name).join(', ');
  $('setBody').replaceChildren(...(state === 'ask' ? [`${arena ? 'Choose an opponent in the classic Arena in Raid on the PC' : 'Open a stage in Raid on the PC'}, so you see your team and the Start button. Your PC then fills in this team, leader first. It never starts the battle.`,
    "Ban risk: this runs its own code inside the game, which Plarium hasn't approved. A game update can also make it fail or crash Raid. Only use it on an account you can afford to lose."]
    : state === 'busy' ? ['Setting your team...'] : [text, ...state === 'done' && names ? [`Not in their suggested gear yet: ${names}. Tap a champion here to send it.`] : []]).map(textContent => el('p', { textContent })));
  $('setNo').textContent = state === 'ask' ? 'Cancel' : 'Close';
  $('setYes').textContent = state === 'ask' ? 'Turn on and set' : 'Try again';
  $('setYes').hidden = state === 'busy' || state === 'done';
}
async function setTeam() {
  const job = setting;
  job.state = 'busy';
  drawSet();
  let text;
  try {
    if (!choices.setTeam) choices = await ask('saveChoices', { choices: { setTeam: true } });
    text = await ask('setTeam', { champions: job.ids });
    job.state = 'done';
  } catch (e) { text = e.message; job.state = 'failed'; }
  if (setting === job) drawSet(text);
}
$('setYes').onclick = setTeam;
$('setNo').onclick = () => $('setDialog').close();

/** How far a team gets in every dungeon. Fills in once the PC has worked it out. */
const gauges = new Map();
function gaugeBox(ids, builds, first = '') {
  const gear = builds && Object.fromEntries(builds.map(b => [b.championId, b.gear.map(g => g.gearId)])), key = JSON.stringify([status.syncedAt, ids, gear]);
  const box = el('div', { className: 'info gauge' }, el('b', { textContent: 'How far this team gets' }), el('p', { className: 'soft', textContent: 'Working it out...' }));
  if (!gauges.has(key)) gauges.set(key, ask('gauge', { champions: ids, ...gear && { gear } }));
  const far = r => r.likely ? `Stage ${r.likely}` : 'None yet', name = x => x.place + (x.difficulty && x.difficulty !== 'Normal' ? `, ${x.difficulty}` : '');
  gauges.get(key).then(list => {
    const both = list.some(x => x.geared), can = list.filter(x => x.now.likely || x.geared?.likely), none = list.filter(x => !can.includes(x));
    // The dungeon you're looking at first, then the ones with the most stages: those drop gear.
    can.sort((a, b) => (b.place === first) - (a.place === first) || b.last - a.last);
    box.replaceChildren(...withMore(el('b', { textContent: 'How far this team gets' }), [both ? 'The hardest stage they likely beat now, and with the suggested gear on.' : 'The hardest stage they likely beat with the gear they wear now.', "An estimate. It can't count a few rare passives of champions, so go up one stage at a time."]),
      el('ul', {}, ...can.map(x => el('li', {}, el('span', { textContent: name(x) }),
        el('span', {}, el('b', { textContent: far(x.now) }), x.now.maybe > (x.now.likely ?? 0) && el('small', { textContent: `, maybe ${x.now.maybe}` }), x.geared && x.geared.likely !== x.now.likely && el('span', { className: 'gain', textContent: ` \u2192 ${far(x.geared)}` }))))),
      none.length > 0 && el('p', { className: 'soft', textContent: `Not yet: ${none.map(name).join('; ')}.` }));
  }).catch(e => { gauges.delete(key); box.replaceChildren(el('p', { className: 'error', textContent: e.message })); });
  return box;
}

/** A heading with a small "i" button that shows and hides the details under what always shows, so they don't fill the screen. */
const moreOpen = new Set(); // by heading, so a page that draws itself again doesn't close what somebody is reading
function withMore(head, lines, ...shown) {
  lines = (lines ?? []).filter(Boolean);
  shown = shown.filter(Boolean);
  if (!lines.length) return [head, ...shown];
  const key = head.textContent, box = el('div', { className: 'moreText', hidden: !moreOpen.has(key) }, ...lines.map(t => typeof t === 'string' ? el('p', { textContent: t }) : t));
  const button = el('button', { type: 'button', className: 'moreButton', ariaLabel: 'More details', ariaExpanded: String(!box.hidden), textContent: 'i', onclick: () => {
    box.hidden = !box.hidden;
    button.ariaExpanded = String(!box.hidden);
    if (box.hidden) moreOpen.delete(key); else moreOpen.add(key);
  } });
  return [el('div', { className: 'moreHead' }, head, button), ...shown, box];
}

/** Substats to look for on a piece, filled in once they're known. */
function substats(g) {
  const box = el('div', { className: 'subs' });
  const row = (name, list) => list.length > 0 && el('div', {}, el('span', { textContent: name }), el('ul', {}, ...list.map(x => el('li', { className: x.has ? 'has' : '', ariaLabel: x.has ? `${x.name}, on this piece` : x.name, textContent: x.name }))));
  ask('substats', { gear: g.gearId }).then(({ advice }) => {
    if (!advice) return;
    box.replaceChildren(...[el('h3', { textContent: `Substats for ${advice.for}` }), row('Recommended', advice.best), row('Acceptable', advice.fine)].filter(Boolean));
  }).catch(() => {});
  return box;
}

function openPiece(g, isBuild, wearing) {
  const now = wearing?.gear.find(x => x.slot === g.slot);
  const swap = isBuild && !g.alreadyOn;
  $('piece').replaceChildren(el('h2', { textContent: swap ? 'Put on' : 'Wearing now' }), item(g), substats(g),
    ...swap ? [el('h2', { textContent: 'Wearing now' }), now ? item(now) : el('p', { textContent: `Nothing in the ${g.slot.toLowerCase()} slot.` })] : []);
  $('pieceDialog').showModal();
}
$('pieceClose').onclick = () => $('pieceDialog').close();
for (const d of document.querySelectorAll('dialog')) d.addEventListener('click', e => { if (e.target === d) d.close(); });

// ---- Raising a stat: try it, see what it costs, then keep it or go back
const steps = { Health: v => v * 0.1, Attack: v => v * 0.1, Defense: v => v * 0.1, Speed: () => 10, CritRate: () => 10, CritDamage: () => 20, Resistance: () => 20, Accuracy: () => 20 };
const raisable = b => b && !b.goal.startsWith('Solo ') && !(status.syncedAt && new Date(b.gearFrom) < new Date(status.syncedAt));
/** Under a suggested build's stats. */
const raiseHint = (c, place, build, done) => el('div', { className: 'raiseHint' }, el('button', { type: 'button', className: 'wide', textContent: 'Choose stats', onclick: () => openTrial(c, place, build, null, done) }),
  ...withMore(el('p', { className: 'soft', textContent: 'Or tap + to raise one stat, or a stat\'s name to lock it.' }), ['A locked stat won\'t be lowered by a change. Nothing changes until you keep it.']));
/** Locked stats: asking for more of another stat may not cost these. They belong to one suggestion, and are forgotten when the app closes. */
const locks = new Map();
function locksOf(c, build) {
  const key = JSON.stringify([c.id, (build.suggested ?? build).gear.map(g => g.gearId)]);
  if (!locks.has(key)) locks.set(key, {});
  return locks.get(key);
}
const lockIcon = on => {
  const s = make('svg', { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': 'true' });
  s.append(make('path', { d: on ? 'M5 7V5a3 3 0 0 1 6 0v2' : 'M5 7V4.500a3 3 0 0 1 5.800-1', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.800 }), make('rect', { x: 3, y: 7, width: 10, height: 7.500, rx: 1.500, fill: 'currentColor' }));
  return s;
};
/** The stat's name, as a button that locks it at what it is now. */
function lockButton(s, value, mine) {
  const b = el('button', { type: 'button', className: 'lock', onclick: () => { if (s in mine) delete mine[s]; else mine[s] = Math.floor(value); draw(); } });
  const draw = () => { b.setAttribute('aria-pressed', s in mine); b.setAttribute('aria-label', `Lock ${statNames[s]}`); b.replaceChildren(lockIcon(s in mine), statNames[s]); };
  b.redraw = draw;
  draw();
  return b;
}
// Locks changed while trying show on the page behind it too.
$('tryDialog').addEventListener('close', () => { for (const b of document.querySelectorAll('.lock')) b.redraw(); });
const lockedText = mine => Object.entries(mine).map(([s, v]) => `${statNames[s]} ${showStat(s, v)}`).join(', ');
/** Which locked stats had to give a little. */
function slipped(mine, build) {
  const less = Object.entries(mine).filter(([s, v]) => Math.floor(build.stats[s]) < v).map(([s, v]) => `${statNames[s]} ${showStat(s, Math.floor(build.stats[s]))} (was ${showStat(s, v)})`);
  return less.length ? `Locked, but had to drop a bit: ${less.join(', ')}.` : '';
}
let trial = null;
/** place: where the build is shown. done: called with the build after keeping one or going back. */
function openTrial(c, place, build, stat, done) {
  trial = { c, place, done, saved: build, base: build.suggested ?? build, shown: build, raised: { ...build.raised }, wanted: { ...build.raised }, anyone: !!choices.borrowAll, choosing: !stat, busy: false, note: '', error: '', locked: locksOf(c, build) };
  const job = trial;
  job.must = mustBox(c, place, build => {
    // The suggestion itself has the set from now on, and what was asked for is looked for again from there.
    const targets = job.choosing ? null : job.met === undefined ? job.raised : job.wanted;
    Object.assign(job, { saved: build, base: build, shown: build, raised: {}, met: undefined, stat: null, error: '', note: build.setNote ?? '' });
    done(build);
    if (trial !== job) return;
    if (targets && Object.keys(targets).length) { job.wanted = targets; findWanted(); } else drawTrial();
  }, on => { job.busy = job.fitting = on; if (trial === job) drawTrial(); }, false); // this window has minimums of its own, for this build
  $('tryDialog').showModal();
  if (stat) raise(stat); else drawTrial();
}
/** Is it the gear, or can nobody get there? tops: what perfect gear gives. Glyphs aren't in that, so it gets some room. */
function outlook(name, wanted, tops = {}, anyone = false) {
  const over = Object.entries(wanted).filter(([s, v]) => tops[s] && v > tops[s] * 1.1), close = Object.entries(wanted).filter(([s, v]) => tops[s] && v > tops[s] * 0.85);
  const top = list => list.map(([s]) => `${statNames[s]} ${showStat(s, tops[s])}`).join(', ');
  if (over.length) return { never: true, text: `No gear in the game gets there: perfect gear gives ${name} about ${top(over)}.` };
  if (close.length) return { text: `Only near-perfect gear gets there. The best possible for ${name} is about ${top(close)}.` };
  return { text: `More gear or upgrades may be required. That's normal while an account is still growing.${anyone ? '' : ' You can also allow gear that other champions are wearing.'}` };
}
/** Looks for gear that gives every stat the player chose. */
async function findWanted() {
  const job = trial, short = (s, v) => `${statNames[s]} ${showStat(s, v)}`;
  tested = 0;
  Object.assign(job, { busy: true, stat: null, note: '', error: '' });
  drawTrial();
  try {
    const { build, met, certain, limits: most, ceilings } = await ask('raiseStat', { champion: job.c.id, place: job.place, raised: job.wanted, anyone: job.anyone, locked: job.locked });
    const missed = Object.entries(job.wanted).filter(([s, v]) => build.stats[s] < v), alone = Object.entries(most ?? {});
    Object.assign(job, { shown: build, raised: { ...build.raised }, choosing: false, met, certain, outlook: met ? null : outlook(job.c.name, job.wanted, ceilings, job.anyone), note: met ? slipped(job.locked, build) : (alone.length ? `The most your gear can give is ${alone.map(([s, v]) => short(s, v)).join(' and ')}, even without the other stats.` : 'Your gear can reach each of these alone, but no combination has all of them.')
      + (missed.length ? ` This is the closest: ${missed.map(([s, v]) => `${short(s, Math.round(build.stats[s]))} instead of ${showStat(s, v)}`).join(', ')}.` : ' This is the closest.') + ` ${slipped(job.locked, build)}`.trimEnd() });
  } catch (e) { job.error = e.message; }
  job.busy = false;
  if (trial === job) drawTrial();
}
async function raise(stat) {
  const job = trial, v = job.shown.stats[stat], raised = { ...job.raised, [stat]: Math.floor(v + Math.max(1, steps[stat](v))) };
  if (stat === 'CritRate') raised[stat] = Math.min(100, raised[stat]);
  tested = 0;
  Object.assign(job, { busy: true, stat, note: '', error: '', met: undefined });
  drawTrial();
  try {
    const { build, most, ceilings } = await ask('raiseStat', { champion: job.c.id, place: job.place, raised, stat, anyone: job.anyone, locked: job.locked });
    if (build) { job.shown = build; job.raised = { ...build.raised }; }
    if (most != null) job.note = build ? `${statNames[stat]} ${showStat(stat, most)} is the most your gear allows here.` : `Your gear can't raise ${statNames[stat]} any further without losing what this build needs${Object.keys(job.locked).length ? ' or what you locked' : ''}.`;
    if (most != null) job.note += ' ' + outlook(job.c.name, { [stat]: raised[stat] }, ceilings, true).text;
    if (build) job.note = [job.note, slipped(job.locked, build)].filter(Boolean).join(' ');
  } catch (e) { job.error = e.message; }
  job.busy = false;
  if (trial === job) drawTrial();
}
function drawTrial() {
  const { c, base, shown, saved, busy, note, error, stat } = trial, changed = shown !== base, diff = statList.map(s => [s, Math.round(shown.stats[s] - base.stats[s])]).filter(([, d]) => d);
  const list = (up) => diff.filter(([, d]) => up ? d > 0 : d < 0).map(([s, d]) => `${statNames[s]} ${up ? '+' : '\u2212'}${showStat(s, Math.abs(d))}`).join(', '), had = new Set(base.gear.map(g => g.gearId)), other = shown.gear.filter(g => !had.has(g.gearId));
  const top = $('tryDialog').scrollTop;
  $('tryTitle').textContent = trial.choosing ? 'Choose the stats you want' : trial.met === undefined ? 'Raise a stat' : 'Your stats';
  $('tryYes').textContent = trial.choosing ? (busy ? 'Searching...' : 'Find gear') : 'Keep this version';
  if (trial.choosing) {
    const anyone = el('input', { type: 'checkbox', checked: trial.anyone, onchange: () => { trial.anyone = anyone.checked; } });
    $('tryBody').replaceChildren(...[el('p', { className: 'soft', textContent: `The least ${c.name} should have. Leave the rest on Any. The small numbers are what this build gives.` }), trial.must, ...statSliders(trial.wanted, saved.stats), note && el('p', { className: 'flag', textContent: note }),
      Object.keys(trial.locked).length > 0 && el('p', { className: 'flag', textContent: `Locked: ${lockedText(trial.locked)}. These stay the same, or within 5% if there's no other way.` }),
      el('label', { className: 'switch' }, anyone, el('span', { textContent: 'Also use gear other champions are wearing' })), el('p', { className: 'fine', textContent: keptText() }), el('p', { className: 'error', textContent: error })].filter(Boolean));
    if (busy) $('tryBody').append(testedBox());
    $('tryNo').textContent = 'Close';
    $('tryNo').disabled = $('tryYes').disabled = busy;
    return;
  }
  $('tryBody').replaceChildren(...[
    el('p', { className: 'soft', textContent: `${c.name}, compared with the suggested build.` }),
    !busy && trial.met !== undefined && el('p', { className: `verdict ${trial.met ? 'Likely' : 'NotYet'}`, textContent: trial.met ? 'Possible! This gear reaches everything you asked for.' : trial.outlook.never ? 'Impossible combo.' : trial.certain ? 'Not possible with your gear yet.' : 'No combination found. Only the most promising gear was checked.' }),
    !busy && trial.met === false && el('p', { className: 'info', textContent: trial.outlook.text }),
    trial.must,
    busy && testedBox(),
    busy ? el('p', { textContent: trial.fitting || !stat ? 'Looking for gear...' : `Looking for gear with more ${statNames[stat]}...` }) : changed && el('div', { className: 'info trade' },
      el('p', {}, el('b', { className: 'up', textContent: 'You gain: ' }), list(true) || 'nothing'), el('p', {}, el('b', { className: 'down', textContent: 'You give up: ' }), list(false) || 'nothing')),
    !busy && !noPc && changed && swapsAny(shown) && el('button', { type: 'button', className: 'wide', textContent: 'Keep and send to Raid', onclick: sendTrial }),
    !busy && note && !stat && el('p', { className: 'flag', textContent: note }), error && !stat && el('p', { className: 'error', textContent: error }),
    el('button', { type: 'button', className: 'wide', textContent: 'Choose other stats', disabled: busy, onclick: () => { trial.choosing = true; trial.wanted = { ...trial.wanted, ...trial.met === undefined && trial.raised }; $('tryDialog').scrollTop = 0; drawTrial(); } }),
    statsTable(base.stats, shown.stats, raise, ['Suggested', 'Yours'], trial.locked, { busy, stat, text: !busy && (error || note) }),
    other.length > 0 && el('h3', { textContent: `Uses ${other.length} other ${other.length === 1 ? 'piece' : 'pieces'}` }),
    other.length > 0 && el('ul', { className: 'swaps' }, ...other.map(g => el('li', {}, item(g))))].filter(Boolean));
  $('tryDialog').scrollTop = top;
  $('tryBody').querySelector('.looking, .answer')?.scrollIntoView({ block: 'nearest' });
  $('tryNo').textContent = changed || saved.suggested ? 'Back to suggested' : 'Close';
  $('tryYes').disabled = busy || shown === saved || !changed;
  $('tryNo').disabled = busy;
}
async function endTrial(type) {
  const job = trial;
  try { const build = await ask(type, { champion: job.c.id, place: job.place }); job.done(build); $('tryDialog').close(); return build; } catch (e) { job.error = e.message; drawTrial(); }
}
/** The version on screen goes to Raid, and is kept first. */
async function sendTrial() {
  const { c, place, shown, saved } = trial, build = shown === saved ? shown : await endTrial('keepRaised');
  if (!build) return;
  $('tryDialog').close();
  openSend(c, build, presetFor(build, place).name);
}
const unkept = () => trial.shown !== trial.saved && trial.shown !== trial.base && trial.met !== false;
// Closing with Esc or a phone's back button isn't a no: the version found stays. "Back to suggested" is.
$('tryDialog').addEventListener('cancel', e => { if (trial.busy) e.preventDefault(); else if (unkept()) { e.preventDefault(); endTrial('keepRaised'); } });
$('tryYes').onclick = () => { if (trial.choosing) findWanted(); else endTrial('keepRaised'); };
$('tryNo').onclick = () => { if (trial.choosing && unkept()) endTrial('keepRaised'); else if (trial.saved.suggested && !trial.choosing) endTrial('backToSuggested'); else $('tryDialog').close(); };
/** Shown on a build you changed. */
function yourVersion(c, place, build, done) {
  const error = el('p', { className: 'error' });
  return build.suggested && el('div', { className: 'info event' }, el('b', { textContent: 'Your version' }), el('p', { textContent: `You asked for at least ${Object.entries(build.raised).map(([s, v]) => `${statNames[s]} ${showStat(s, v)}`).join(', ')}.` }),
    el('button', { type: 'button', textContent: 'Back to suggested', onclick: async () => { try { done(await ask('backToSuggested', { champion: c.id, place })); } catch (e) { error.textContent = e.message; } } }), error);
}

/** Stats now, or now against a build. With raise, every stat gets a + that calls it, and a name that locks it in mine. */
function statsTable(now, after = null, raise = null, titles = ['Now', 'Build'], mine = null, tried = {}) {
  const cell = (text, className = '') => el('span', { textContent: text, className });
  const rows = Object.entries(now).flatMap(([s, before]) => {
    if (!after) return el('div', {}, cell(statNames[s] ?? s), cell(showStat(s, before), 'value'));
    const d = after[s] - before;
    return [el('div', {}, raise && mine ? lockButton(s, after[s], mine) : cell(statNames[s] ?? s), cell(showStat(s, before)), cell(showStat(s, after[s]), 'value'),
      cell(d === 0 ? 'same' : `${d > 0 ? '+' : '\u2212'}${showStat(s, Math.abs(d))}`, d > 0 ? 'up' : d < 0 ? 'down' : 'soft'),
      raise && el('button', { type: 'button', className: tried.busy && tried.stat === s ? 'looking' : '', textContent: tried.busy && tried.stat === s ? '\u2026' : '+', ariaLabel: `Raise ${statNames[s] ?? s}`, disabled: !!tried.busy || s === 'CritRate' && after[s] >= 100, onclick: () => raise(s) })),
      // The answer belongs next to the button: at the top of the window nobody sees it.
      ...tried.stat === s && tried.text ? [el('p', { className: 'flag answer', role: 'status', textContent: tried.text })] : []];
  });
  if (after) rows.unshift(el('div', { className: 'head' }, cell(''), cell(titles[0]), cell(titles[1]), cell('Change'), raise && cell('')));
  return el('div', { className: after ? (raise ? 'stats raise' : 'stats') : 'stats plain' }, ...rows);
}

// Custom: the lowest you'd accept for each stat, and what to push after that.
const limits = { Health: [100000, 500], Attack: [8000, 25], Defense: [8000, 25], Speed: [400, 1], CritRate: [100, 1], CritDamage: [400, 1], Resistance: [800, 5], Accuracy: [800, 5] };
const aims = { Damage: { damage: 1 }, Survival: { survival: 1 }, Both: { damage: 0.5, survival: 0.5 }, Speed: { weights: { Speed: 10 } } };
let custom = { aim: 'Both', mins: {} };
const customKey = x => JSON.stringify([x.aim, Object.entries(x.mins).sort()]);
function savedCustom() {
  const g = goals.find(x => x.name === 'Custom' && x.champion === current.id);
  return { aim: !g ? 'Both' : g.weights?.Speed >= 10 ? 'Speed' : g.damage && g.survival ? 'Both' : g.damage ? 'Damage' : 'Survival', mins: { ...g?.minimums } };
}
const loadCustom = () => { custom = savedCustom(); };
// Sets the player wants on a champion in every build, whatever scores better.
let setOptions = null;
const setsAsked = c => choices.mustHave?.[c.id] ?? [], setsKey = l => JSON.stringify((l ?? []).map(s => [s.set, s.pieces]));
/** The least a champion should have: its own numbers, and for the other stats those for everybody. */
const minsOf = c => ({ ...Object.fromEntries(Object.entries(choices.minStats ?? {}).filter(([s, v]) => v > 0 && (s !== 'Accuracy' || c.usesAccuracy))), ...choices.ownMins?.[c.id] });
const minsKey = m => JSON.stringify(Object.entries(m ?? {}).sort()), minsText = m => statList.filter(s => m[s]).map(s => `${statNames[s]} ${showStat(s, m[s])}`).join(', ');
const pool = () => choices.borrowAll ? choices.evenKept ? 'all' : 'anyone' : choices.borrow ? 'weaker' : 'free';
/** Whether a build was found while other gear was allowed. Builds from before this was saved count as made with free gear. */
const poolChanged = b => (b.pool ?? 'free') !== pool();
const poolFlag = found => {
  const old = found.filter(b => poolChanged(b) && b.gear.some(g => !g.alreadyOn));
  return old.length > 0 && el('p', { className: 'flag', textContent: old.some(b => b.pool) ? 'You changed which gear to use. Find again to use it.' : 'Found before gear on other champions counted. Find again to include it.' });
};
const setsChanged = b => poolChanged(b) || setsKey(b.setsAsked) !== setsKey(setsAsked(current)) || minsKey(b.minStats) !== minsKey(minsOf(current));
const shortOf = (c, b) => Object.entries(minsOf(c)).filter(([s, v]) => b.stats[s] + 0.01 < v);
/** Says which of the player's minimums a build misses, and if a search could help. */
function minFlag(b) {
  const c = byId(b.championId), short = c ? shortOf(c, b) : [];
  if (!short.length) return '';
  const list = short.map(([s, v]) => `${statNames[s]} ${showStat(s, Math.floor(b.stats[s]))} of ${showStat(s, v)}`).join(', ');
  return minsKey(b.minStats) === minsKey(minsOf(c)) ? `Below your minimum: ${list}. This is the closest it found with your gear.` : `Below your minimum: ${list}. Search again to use it.`;
}
/** The same for a whole team, in one line. */
function teamMins(found) {
  const low = found.filter(b => byId(b.championId) && shortOf(byId(b.championId), b).length);
  if (!low.length) return null;
  const old = low.some(b => minsKey(b.minStats) !== minsKey(minsOf(byId(b.championId))));
  return el('p', { className: 'flag', textContent: `${low.map(b => byId(b.championId).name).join(', ')}: below your minimum stats. ${old ? 'Search again to use them.' : `Your gear doesn't get there yet. Tap a champion to see what's missing.`}` });
}
/** The least this champion should have, folded away. choose: called with the new numbers. */
function minBox(c, choose, off = false) {
  const draft = { ...choices.ownMins?.[c.id] }, all = minsOf({ ...c, id: 0 }), now = minsText(minsOf(c));
  return el('details', { className: 'minStats' }, el('summary', { textContent: now ? `Minimum stats: ${now}` : 'Minimum stats' }), el('div', {},
    el('p', { className: 'soft', textContent: `The least ${c.name} should have, in every build.${Object.keys(all).length ? ' Grey numbers are your minimums for everyone, from Settings. A number here replaces them.' : ' For all champions at once, go to Settings.'}` }),
    ...statSliders(draft, null, all),
    el('button', { type: 'button', className: 'wide', disabled: off, textContent: 'Use these', onclick: () => choose(draft) })));
}
async function loadSets(c) {
  if (setOptions?.champion !== c.id) { setOptions = null; drawMust(); }
  try { const list = await ask('setOptions', { champion: c.id }); if (current === c) { setOptions = { champion: c.id, list }; drawMust(); } } catch { /* without the list there is nothing to choose */ }
}
function drawMust() {
  $('must').hidden = !setOptions;
  if (setOptions) $('must').replaceChildren(...mustPicks(current, setOptions.list, next => saveChoice({ mustHave: { ...choices.mustHave, [current.id]: next } }, 'chooseSets', { champion: current.id, sets: next })),
    minBox(current, mins => saveChoice({ ownMins: { ...choices.ownMins, [current.id]: mins } }, 'chooseMins', { champion: current.id, mins })));
}
/** One or two boxes to choose the sets a champion must have. choose: called with the new list. */
function mustPicks(c, list, choose, off = false) {
  const asked = setsAsked(c);
  const pick = (at, none) => {
    const now = asked[at], other = asked[1 - at], box = el('select', { disabled: off, onchange: e => {
      const [set, n] = e.target.value.split('|'), next = [...asked];
      if (set) next[at] = { set, pieces: Number(n) }; else next.splice(at, 1);
      choose(next);
    } }, el('option', { value: '', textContent: none }));
    for (const s of list.filter(s => s.id !== other?.set)) for (const n of s.counts) {
      const mine = now?.set === s.id && now.pieces === n, able = s.slots >= n && n + (other?.pieces ?? 0) <= 9;
      if (able || mine || n === s.counts[0]) box.append(el('option', { value: `${s.id}|${n}`, selected: mine, disabled: !able && !mine, textContent: able ? `${s.name}, ${pieces(n)}` : `${s.name}: you have ${Math.min(s.slots, n)} of ${n}` }));
    }
    if (now && !box.value) box.append(el('option', { value: `${now.set}|${now.pieces}`, selected: true, textContent: `${now.set}, ${pieces(now.pieces)}` }));
    return box;
  };
  return [el('label', {}, 'Must have set', pick(0, 'Whatever is best')), ...asked.length ? [el('label', {}, 'And also', pick(1, 'Nothing else'))] : []];
}
/** The same boxes on a build in a team or while adjusting it. A change finds new gear for this champion only. found: called with that build. */
function mustBox(c, place, found, busy = () => {}, mins = true) {
  const box = el('div', { className: 'must', hidden: true }), error = el('p', { className: 'error' });
  let list = [];
  const draw = off => { box.hidden = !list.length; box.replaceChildren(...mustPicks(c, list, sets => choose('mustHave', 'chooseSets', { champion: c.id, sets }, { champion: c.id, sets: setsAsked(c) }), off), ...mins ? [minBox(c, mins => choose('ownMins', 'chooseMins', { champion: c.id, mins }, { champion: c.id, mins: choices.ownMins?.[c.id] ?? {} }), off)] : [], ...off ? [el('p', { className: 'soft', textContent: `Finding new gear for ${c.name}...` })] : [], error); };
  const choose = async (name, type, next, before) => {
    error.textContent = '';
    choices = { ...choices, [name]: { ...choices[name], [c.id]: next.sets ?? next.mins } };
    draw(true);
    busy(true);
    try {
      choices = await ask(type, next);
      const build = await ask('newGear', { champion: c.id, place });
      busy(false);
      found(build);
      if (current?.id === c.id) drawMust();
    } catch (e) {
      // Without new gear the choice doesn't count either, or the page would show something that isn't so.
      try { choices = await ask(type, before); } catch { /* the message below says enough */ }
      busy(false);
      error.textContent = e.message;
    }
    draw(false);
  };
  ask('setOptions', { champion: c.id }).then(l => { list = l; draw(false); }, () => {}); // without the list there is nothing to choose
  return box;
}
/** Send on the champion page. Stats chosen since the last search count: it looks for those first. */
async function sendShown(c, build) {
  if (tab === '#custom' && customKey(custom) !== customKey(savedCustom()) || setsChanged(build)) {
    if (busy) return;
    await findBuild();
    if (current !== c || $('findError').textContent || !(build = buildShown())) return;
  }
  openSend(c, build, presetFor(build).name);
}

/** A slider and a box per stat, for the lowest the player wants. now: what the build has, shown as a hint. */
const statSliders = (mins, now = null, others = {}) => statList.map(s => {
  const [max, step] = limits[s];
  const range = el('input', { type: 'range', min: 0, max, step, ariaLabel: `${statNames[s]} minimum` }), box = el('input', { type: 'number', inputMode: 'numeric', min: 0, max, placeholder: others[s] || 'Any', ariaLabel: `${statNames[s]} minimum, typed` });
  range.value = mins[s] ?? others[s] ?? 0;
  box.value = mins[s] || '';
  const put = v => { v = Math.min(max, Math.max(0, Number(v) || 0)); if (v) mins[s] = v; else delete mins[s]; return v; };
  range.oninput = () => { box.value = put(range.value) || ''; };
  box.oninput = () => { range.value = put(box.value) || others[s] || 0; };
  return el('div', { className: 'slider' }, el('b', { textContent: statNames[s] }, now && el('small', { textContent: showStat(s, Math.round(now[s])) })), range, box);
});

function drawSetup() {
  if (tab === '#custom') {
    $('setup').replaceChildren(el('h3', { textContent: 'At least this much' }), ...statSliders(custom.mins), el('h3', { textContent: 'Then as much as possible of' }), el('div', { className: 'chips' }, ...Object.keys(aims).map(a => toggle(a === 'Both' ? 'Damage and survival' : a, custom.aim === a, () => { custom.aim = a; drawSetup(); }))));
  } else if (tab === '#farm') {
    $('setup').replaceChildren(stagePicker(() => { drawSetup(); drawChampion(); suggestBuild(); }, true),
      el('p', { className: 'soft', textContent: `Finds the gear that lets ${current.name} clear it alone in the fewest turns, with winning safely first.` }),
      el('button', { type: 'button', className: 'wide', textContent: 'Who farms this fastest?', onclick: () => { stageMode = 'campaign'; save('stageMode', stageMode); openPage('#/stages'); } }));
  } else if (tab === '#stage') {
    $('setup').replaceChildren(stagePicker(() => { drawSetup(); drawChampion(); suggestBuild(); }), el('div', { className: 'chips kinds' },
      toggle('Part of a team', stageKind === 'team', () => { stageKind = 'team'; drawSetup(); drawChampion(); suggestBuild(); }),
      toggle('Farm it alone', stageKind === 'solo', () => { stageKind = 'solo'; drawSetup(); drawChampion(); suggestBuild(); })));
  } else $('setup').replaceChildren();
}

/** Shows a choice about gear at once and saves it. What was suggested before may not be allowed any more, so that's read again too. */
async function saveChoice(guess, type, data) {
  const [before, c] = [choices, current];
  choices = { ...choices, ...guess };
  drawMust();
  drawChampion();
  try {
    choices = await ask(type, data);
    const found = await ask('builds', { champion: c.id });
    if (current === c) [builds, solo] = [found, null];
    ({ teams, builds: teamBuilds } = await ask('teams'));
    dungeonTeams = await ask('dungeonTeams');
  } catch (e) { choices = before; $('findError').textContent = e.message; }
  if (current !== c) return;
  drawMust();
  drawChampion();
  if (!/^choose/.test(type)) loadSets(c);
  suggestBuild();
}
$('keep').onclick = () => {
  const [{ id }, others] = [current, choices.keepGear.filter(id => id !== current.id)], keep = others.length === choices.keepGear.length;
  saveChoice({ keepGear: keep ? [...others, id] : others }, 'keepChampion', { champion: id, keep });
};
/** Whose gear searches may use, on every page that searches. */
const keptText = () => pool() === 'all' ? 'Keep gear is ignored now, as chosen under Gear to use.' : 'Champions set to Keep gear always keep theirs.';
const poolNames = { anyone: 'From everyone, except Keep gear', all: "Everyone's gear, even Keep gear champions", weaker: 'Free gear, and from weaker champions with the same role', free: 'Only gear nobody wears' };
function drawPools() {
  for (const box of document.querySelectorAll('.pool')) box.replaceChildren(select('Gear to use', Object.entries(poolNames).map(([v, text]) => option(v, text, v === pool())), choosePool), ...pool() === 'all' ? [el('p', { className: 'fine', textContent: 'Keep gear is ignored while this is on. Pieces from those champions say so.' })] : []);
}
async function choosePool(v) {
  const change = { borrow: v === 'weaker', borrowAll: v === 'anyone' || v === 'all', evenKept: v === 'all' };
  if (!$('champion').hidden) return saveChoice(change, 'saveChoices', { choices: change });
  choices = { ...choices, ...change };
  try { choices = await ask('saveChoices', { choices: change }); } catch (e) { for (const id of ['stageError', 'pvpError', 'teamError']) $(id).textContent = e.message; }
  drawPools();
  stageView = null; // those were checked with other gear
  if (!$('stages').hidden) drawStages();
  if (!$('pvp').hidden) drawPvp();
  if (team && !$('team').hidden) suggestGear();
}

/** Goals and dungeon builds are found on their own when you open their tab. Custom waits until you're done choosing. */
let buildAt = 0;
function suggestBuild() {
  clearTimeout(buildAt);
  if (!tab || tab === '#custom' && !(buildShown() && setsChanged(buildShown())) || /^#(stage|farm)$/.test(tab) && !areas.length) return;
  const [c, t, stage, kind] = [current, tab, tabStage(), alone()], same = () => current === c && tab === t && tabStage() === stage && alone() === kind && !$('champion').hidden;
  buildAt = setTimeout(() => {
    if (!same()) return;
    if (busy) return suggestBuild();
    const b = buildShown();
    if (!b || stale(b.gearFrom) || setsChanged(b) || kind && solo?.stage !== stage) findBuild();
  }, 250);
}

$('find').onclick = () => findBuild();
async function findBuild() {
  const c = current, wanted = tab, stage = tabStage(), kind = alone();
  busy = special[wanted] ?? (wanted || 'all goals');
  $('findError').textContent = '';
  drawChampion();
  let problem = '';
  try {
    if (wanted === '#custom') {
      const { weights = {}, damage = 0, survival = 0 } = aims[custom.aim];
      goals = await ask('saveGoal', { goal: { name: 'Custom', champion: c.id, minimums: custom.mins, weights, damage, survival } });
      await ask('optimize', { champion: c.id, goals: ['Custom'] });
    } else if (kind) {
      const r = await ask('solo', { champion: c.id, stage });
      if (current === c) solo = { stage, ...r };
    } else if (wanted === '#stage') await ask('stageBuild', { champion: c.id, stage });
    // Without goal names, the PC searches the first five.
    else await ask('optimize', { champion: c.id, ...wanted && { goals: [wanted] } });
    const found = await ask('builds', { champion: c.id });
    if (current === c) { builds = found; if (tab === wanted) tab = wanted || sharedGoals()[0]?.name || ''; }
  } catch (e) { problem = e.message; }
  busy = '';
  if (current) drawChampion();
  if (current === c) $('findError').textContent = problem;
}

// ---- Gear cleanup: what to sell or roll, as a grid like Raid's own inventory. Advice only.

let cleanup = null, cleanSlot = '', cleanTab = 'sell', spareAt = null;
async function openCleanup() {
  $('gearError').textContent = '';
  if (cleanup) drawCleanup();
  try { cleanup = await ask('cleanup'); } catch (e) { $('gearError').textContent = e.message; return; }
  drawCleanup();
}
addEventListener('scroll', () => $('gearTools').classList.toggle('over', $('gearTools').getBoundingClientRect().top <= 0), { passive: true });
/** The pieces of a list for the chosen slot, sets together: by name to sell, and the set with the best piece first to roll. */
function forSlot(list) {
  const some = list.filter(x => !cleanSlot || x.gear.slot === cleanSlot), sets = [...new Set(some.map(x => x.gear.set))];
  if (cleanTab === 'sell') { sets.sort((a, b) => (a === 'None') - (b === 'None') || a.localeCompare(b)); some.sort((a, b) => slots.indexOf(a.gear.slot) - slots.indexOf(b.gear.slot)); }
  return sets.flatMap(s => some.filter(x => x.gear.set === s));
}
const farNames = { Early: 'Early game', Middle: 'Mid game', Late: 'Late game' }, farText = {
  Early: 'Keeps more: 4-star pieces with fitting stats still help you a lot.', Middle: 'Keeps good 5 and 6 star pieces, and 4-star ones with strong stats.', Late: 'Keeps less: most 4-star pieces go, and 5-star ones need strong stats.' };
/** How far the player is decides what's worth keeping. Found from the account, and theirs to change. */
function farBox(plan) {
  return el('div', { className: 'info farBox' }, select('Judge my gear for', [option('', `Automatic: ${farNames[plan.found]}`, !choices.cleanFor), ...Object.entries(farNames).map(([v, text]) => option(v, text, choices.cleanFor === v))], async v => {
    $('gearError').textContent = '';
    try { choices = await ask('saveChoices', { choices: { cleanFor: v || null } }); cleanup = await ask('cleanup'); drawCleanup(); } catch (e) { $('gearError').textContent = e.message; }
  }), ...withMore(el('p', { className: 'fine', textContent: farText[plan.for] }), ['Automatic goes by the highest stages you have beaten in the four gear dungeons and your level 60 champions.']), neverBox(plan));
}
let neverOpen = false;
/** Gear the player never wants on the sell list, whatever its stats: rare sets, sets of their choice, or everything from a rarity on. */
function neverBox(plan) {
  const mine = choices.keepSets ?? [], from = choices.keepRarity ?? '', rare = !!choices.keepRareSets;
  const change = async c => {
    $('gearError').textContent = '';
    try { choices = await ask('saveChoices', { choices: c }); cleanup = await ask('cleanup'); drawCleanup(); } catch (e) { $('gearError').textContent = e.message; }
  };
  const said = [rare && 'rare sets', mine.length > 0 && `${mine.length} ${mine.length === 1 ? 'set' : 'sets'} you chose`, from && `${from}${from === 'Mythical' ? '' : ' and better'}`].filter(Boolean);
  const box = el('details', { className: 'never', open: neverOpen }, el('summary', { textContent: `Never sell: ${said.join(', ') || 'nothing chosen'}` }), el('div', {},
    ...plan.rareKnown ? withMore(el('div', { className: 'chips' }, toggle('Keep rare sets', rare, () => change({ keepRareSets: !rare }))), ['Rare sets are the ones no campaign or dungeon stage drops, by the game\u0027s own data. They come from places such as the Forge, clan bosses and events.',
      `Yours: ${plan.sets.filter(x => x.rare).map(x => x.name).join(', ') || 'none yet'}.`]) : [el('p', { className: 'fine', textContent: 'Sync once to tell which sets are rare.' }), syncButton()],
    select('Keep by rarity', [['', 'Off'], ['Epic', 'Epic and better'], ['Legendary', 'Legendary and better'], ['Mythical', 'Mythical']].map(([v, text]) => option(v, text, v === from)), v => change({ keepRarity: v || null })),
    el('h3', { textContent: 'Keep these sets' }),
    el('div', { className: 'chips small', role: 'group', ariaLabel: 'Keep these sets' }, ...plan.sets.map(x => toggle(`${x.name} (${x.pieces})`, mine.includes(x.id) || rare && x.rare, () => change({ keepSets: mine.includes(x.id) ? mine.filter(id => id !== x.id) : [...mine, x.id] }))).map((b, i) => { if (rare && plan.sets[i].rare) b.disabled = true; return b; }))));
  box.ontoggle = () => { neverOpen = box.open; };
  return plan.spared > 0 ? el('div', {}, box, el('p', { className: 'fine', textContent: `${pieces(plan.spared)} left off the sell list because of this.` })) : box;
}
const pieces = n => `${count(n)} ${n === 1 ? 'piece' : 'pieces'}`;
function drawCleanup() {
  const { ready, total, inUse, keep, roll, sell, kept } = cleanup;
  $('gearTools').hidden = !ready;
  $('gearTotal').hidden = !total;
  $('gearTotal').replaceChildren(...[['Total gear', total], ...ready ? [['In use', inUse], ['Worth keeping', keep]] : []].map(([name, n]) => el('span', {}, el('small', { textContent: name }), count(n))));
  if (!ready) {
    $('gearPlan').replaceChildren(el('div', { className: 'info' }, el('b', { textContent: 'One sync and this is ready' }), el('p', { textContent: "Your last sync is from before this page existed. It needs to know which gear is in your presets in Raid, so it never suggests selling that." }), syncButton(true)));
    return;
  }
  const selling = cleanTab === 'sell', all = selling ? sell : roll, found = slots.filter(s => all.some(x => x.gear.slot === s));
  if (!found.includes(cleanSlot)) cleanSlot = '';
  const list = forSlot(all), sum = l => l.reduce((a, x) => a + (x.silver ?? 0), 0), worth = sum(list);
  const go = change => () => { change(); drawCleanup(); const top = $('gearPlan').offsetTop - $('gearTools').offsetHeight - 14; if (scrollY > top) scrollTo(0, top); };
  const along = $('gearTools').querySelector('.cleanSlots')?.scrollLeft ?? 0; // keep the row where it was
  const bar = el('div', { className: 'chips cleanSlots', role: 'group', ariaLabel: 'Slot' }, ...['', ...found].map(s => toggle(s || 'All', cleanSlot === s, go(() => { cleanSlot = s; }))));
  $('gearTools').replaceChildren(el('div', { className: 'halves', role: 'group', ariaLabel: 'What to do' },
    toggle(`Sell (${sell.length})`, selling, go(() => { cleanTab = 'sell'; cleanSlot = ''; })), toggle(`Roll first (${roll.length})`, !selling, go(() => { cleanTab = 'roll'; cleanSlot = ''; }))), ...found.length > 1 ? [bar] : []);
  bar.scrollLeft = along;
  const grid = l => el('div', { className: 'spares' }, ...l.map(x => { const t = tile(x.gear, { open: () => openSpare(x) }); t.dataset.slot = x.gear.slot; return t; }));
  $('gearPlan').replaceChildren(...[
    farBox(cleanup),
    list.length > 0 && el('p', { className: 'cleanSum' }, el('b', { textContent: pieces(list.length) }), worth > 0 && ` ${selling ? 'worth' : 'to try, for'} about ${silver(worth)} silver`),
    el('p', { className: 'soft', textContent: !all.length ? selling ? 'Nothing to sell right now. Your spare gear is worth keeping.' : 'Nothing worth rolling right now.'
      : selling ? 'Tap a piece to see why, or to keep it. You press Sell in Raid yourself.' : 'The set with your best piece comes first. Upgrade one to +8 in Raid, then sync to see if it was worth it.' }),
    selling && list.length > 0 && (noPc ? pcButton('Select these in Raid') : el('button', { type: 'button', className: 'wide main', textContent: `Select ${list.length === 1 ? 'it' : `these ${list.length}`} in Raid`, onclick: () => openSell(list) })),
    !selling && roll.length > 0 && eventTip(),
    !selling && roll.length > 0 && !noPc && el('div', { className: 'info keptNote' }, el('span', { textContent: 'Upgraded something?' }), syncButton()),
    ...[...new Set(list.map(x => x.gear.set))].map(s => { const l = list.filter(x => x.gear.set === s); return el('section', {}, el('h2', { className: 'cleanHead' }, setName(l[0].gear), el('small', { textContent: ` ${l.length}` })), grid(l)); }),
    kept.length > 0 && el('div', { className: 'info keptNote' }, el('span', { textContent: `You chose to keep ${pieces(kept.length)}.` }), el('button', { type: 'button', textContent: 'Judge them again', onclick: async () => {
      $('gearError').textContent = '';
      try { cleanup = await ask('forgetKept'); drawCleanup(); } catch (e) { $('gearError').textContent = e.message; }
    } })),
    el('details', { className: 'cleanHow' }, el('summary', { textContent: 'How this works' }),
      el('p', { textContent: `You have ${pieces(total)}: ${count(inUse)} in use, ${count(keep)} worth keeping, ${roll.length} to roll first and ${sell.length} you could sell.` }),
      el('p', { textContent: 'In use means worn, in a preset in Raid, or in a build, team or favorite saved here. Those are never suggested, and neither are your best spare pieces for each kind of champion. Of every set you have enough pieces to complete, the best spare one for each slot stays too, so a sale never breaks up a set.' }),
      el('p', { textContent: "Every set is judged for the champions it helps: Savage for damage, Curing for healers, Accuracy for champions with debuffs, attackers included. The rest is this app's own judgement of how well the stats fit that. How much is worth keeping also depends on how far you are. It doesn't know what you're planning." })),
  ].filter(Boolean));
}
/** One piece in a sheet, with the ones around it a tap away. */
function openSpare(x, error = '') {
  spareAt = x.gear.gearId;
  const selling = cleanTab === 'sell', list = forSlot(selling ? cleanup.sell : cleanup.roll), i = list.findIndex(y => y.gear.gearId === spareAt);
  const step = (text, to) => el('button', { type: 'button', textContent: text, disabled: !list[to], onclick: () => openSpare(list[to]) });
  $('spareSheet').replaceChildren(...[
    el('div', { className: 'spareTop' }, el('span', { className: 'soft', textContent: `${i + 1} of ${list.length}` }), el('button', { type: 'button', textContent: 'Close', onclick: () => $('spareDialog').close() })),
    item(x.gear), substats(x.gear),
    ...withMore(el('h3', { textContent: selling ? 'Why sell it' : 'Why roll it' }), x.more, el('p', { textContent: x.why })),
    selling && x.silver != null && el('p', { className: 'soft', textContent: `Sells for ${count(x.silver)} silver. Selling can't be undone.` }),
    noPc ? pcButton('Open in Raid') : el('button', { type: 'button', className: 'wide main', textContent: 'Open in Raid', onclick: () => openInRaid(x) }),
    selling && el('button', { type: 'button', className: 'wide', textContent: 'Keep this piece', onclick: async e => {
      e.target.disabled = true;
      try { cleanup = await ask('keepPiece', { gear: x.gear.gearId, keep: true }); } catch (err) { if ($('spareDialog').open && spareAt === x.gear.gearId) openSpare(x, err.message); return; }
      drawCleanup();
      if (!$('spareDialog').open || spareAt !== x.gear.gearId) return;
      const left = forSlot(cleanup.sell), next = left[Math.min(i, left.length - 1)];
      if (next) openSpare(next); else $('spareDialog').close();
    } }),
    error && el('p', { className: 'error', role: 'alert', textContent: error }),
    el('div', { className: 'row stick spareSteps' }, step('Previous', i - 1), step('Next', i + 1)),
  ].filter(Boolean));
  if (!$('spareDialog').open) $('spareDialog').showModal();
}
// ---- Events: how far a fusion is, and what an event's points cost

let events = null;
const eventGoals = {}; // which milestone the player looks at, by event
async function openEvents() {
  $('eventsError').textContent = '';
  if (events) drawEvents();
  try { events = await ask('events'); } catch (e) { $('eventsError').textContent = e.message; if (!events) $('eventsPage').replaceChildren(syncButton(true)); return; }
  drawEvents();
}
const live = e => !e.end || new Date(e.end) > new Date();
const started = e => !e.start || new Date(e.start) <= new Date();
/** "2 days", "5 hours": how long until then. */
function until(iso) {
  const h = (new Date(iso) - new Date()) / 36e5, say = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
  return h >= 48 ? say(Math.floor(h / 24), 'day') : h >= 1 ? say(Math.floor(h), 'hour') : 'less than an hour';
}
const rewardText = r => `${count(r.count)} ${r.name ? `${r.name}${r.kind === 'Fragments' ? ' fragments' : ''}` : r.kind === 'Item' ? (r.count === 1 ? 'other item' : 'other items') : 'of another resource'}`;
const rewardsText = g => g.rewards.map(rewardText).join(' + ') || 'Reward';
const bar = (part, label) => { const p = el('progress', { max: 1, value: Math.min(1, part) }); p.setAttribute('aria-label', label); return p; };
const amount = (label, value, note) => el('div', {}, el('small', { textContent: label }), value, note && el('small', { className: note.low ? 'low' : '', textContent: note.text }));
/** What the player has of it, next to what it takes. */
const own = (need, have) => need > have ? { low: true, text: `You have ${silver(have)}` } : { text: 'You have enough' };

function drawEvents() {
  const page = events.page;
  if (!page) {
    $('eventsPage').replaceChildren(el('div', { className: 'info' }, el('b', { textContent: 'One sync and this is ready' }), el('p', { textContent: 'Your last sync is from before this page existed. It reads the fusions, the events and your points from Raid.' }), syncButton(true)));
    return;
  }
  const limited = page.fusions.filter(f => f.to), always = page.fusions.filter(f => !f.to), now = page.events.filter(v => live(v.event) && started(v.event)), next = page.events.filter(v => !started(v.event)), over = page.events.filter(v => !live(v.event));
  const fold = (key, title, list) => { if (!list.length) return false; const d = el('details', { className: 'eventFold', open: saved(key, false), ontoggle: () => save(key, d.open) }, el('summary', { textContent: title }), ...list); return d; };
  $('eventsPage').replaceChildren(...[
    el('div', { className: 'info keptNote eventSync' }, el('span', { textContent: `Your points and champions from ${when(page.syncedAt)}.` }), syncButton()),
    ...timelineBox(page),
    el('h2', { textContent: 'Fusions' }),
    ...limited.map(f => fusionBox(f, page)),
    !limited.length && el('p', { className: 'soft', textContent: 'No limited-time fusion was in Raid at your last sync. Sync again when a new one starts.' }),
    ...page.fragments.map(fragmentBox),
    el('p', { className: 'soft' }, 'Mercy counters for your shards are on their own page. ', el('a', { href: '#/mercy', textContent: 'Open Mercy' })),
    fold('foldAlways', `Always available (${always.length})`, always.map(f => fusionBox(f, page))),
    now.length > 0 && el('h2', { textContent: 'On now' }), now.length > 0 && el('div', { className: 'eventGrid' }, ...now.map(v => eventBox(v, page))),
    next.length > 0 && el('h2', { textContent: 'Coming up' }), next.length > 0 && el('div', { className: 'eventGrid' }, ...next.map(v => eventBox(v, page))),
    !now.length && !next.length && el('p', { className: 'soft', textContent: 'No events that are still on. Sync to read the new ones.' }),
    fold('foldOver', `Ended (${over.length})`, over.map(v => eventBox(v, page))),
    el('details', { className: 'cleanHow' }, el('summary', { textContent: 'How this works' }),
      el('p', { textContent: "Champions, prices, points and drop chances are Raid's own. What it all costs is worked out from those with average luck, so your runs and upgrades will come out higher or lower." }),
      el('p', { textContent: `Energy for levels is counted ${page.levelStage ? `at ${page.levelStage}, the best XP for its energy you've beaten,` : 'once you have beaten a campaign stage,'} with three champions to level up and no XP boost. Champions you feed to rank others up aren't counted.` }),
      el('p', { textContent: page.timeline?.full ? "The timeline's dates come from Plarium's public fusion calendar. Your points on it come from Raid at your last sync." : 'Raid announces events a few days ahead at most, so more of them may still come for a fusion.' }))].filter(Boolean));
}
// The timeline: a row for each event, over the days of the fusion. Swipe sideways, tap one to open it.

const dayMs = 864e5;
const shortDay = d => new Date(d).toLocaleDateString([], { month: 'short', day: 'numeric' });
const giftText = g => `${count(g.count)} ${g.name}${g.fragments ? ' fragments' : ''}`;
const barText = b => b.state === 'reached' ? 'Reached' : b.state === 'missed' ? 'Missed' : b.state === 'over' ? 'Ended' : b.state === 'soon' ? `Starts ${shortDay(b.start)}` : b.goal ? `${count(b.points)} of ${count(b.goal)}` : `Ends in ${until(b.end)}`;
/** The one line people look for: how far the fusion is, and whether it can still be done. */
function countLine(f) {
  const unit = f.unit || 'fragments', spare = f.have + f.left - f.need, rest = f.left > 0 ? `The events left can give ${count(f.left)} more.` : 'No events are left.';
  const [word, say] = {
    done: ['Likely', 'You have all you need.'],
    possible: ['Maybe', `Still possible. ${rest} ${spare > 0 ? `You can miss ${count(spare)}.` : 'You need every one.'}`],
    short: ['NotYet', `Out of reach with the events alone. ${rest}`],
    sync: ['Maybe', 'Events ended since your last sync. Take your rewards in Raid, then sync to see if it still works out.'],
    unknown: ['Maybe', f.have == null ? 'Sync to see how far you are.' : `${rest} More may still come.`],
  }[f.state];
  return el('div', {}, el('b', { textContent: f.name }), el('p', { className: 'countLine' }, el('span', { className: `verdict ${word}`, textContent: f.have == null ? `${count(f.need)} needed` : `${count(f.have)} of ${count(f.need)}` }), ` \u00b7 ${unit}`), el('p', { className: 'soft', textContent: `${say} Ends ${shortDay(f.end)}.` }));
}
function timelineBox(page) {
  const t = page.timeline;
  if (!t) return [];
  const first = new Date(Math.min(new Date(t.from), ...t.bars.map(b => new Date(b.start)))), last = new Date(Math.max(new Date(t.to), ...t.bars.map(b => new Date(b.end))));
  first.setHours(0, 0, 0, 0);
  const days = Math.min(70, Math.ceil((last - first) / dayMs)), at = d => Math.max(0, Math.min(days, (new Date(d) - first) / dayMs)), now = new Date(), place = (node, from, to) => { node.style.setProperty('--at', from); node.style.setProperty('--long', to - from); return node; };
  const today = Math.floor(at(now)), date = i => new Date(first.getFullYear(), first.getMonth(), first.getDate() + i);
  const open = b => {
    const card = b.event != null && $(`event${b.event}`);
    said.textContent = [`${b.title}: ${shortDay(b.start)} to ${shortDay(b.end)}.`, b.gifts.length && `Gives ${b.gifts.map(giftText).join(' and ')}.`, `${barText(b)}${b.state === 'missed' && b.goal ? ` with ${count(b.points)} of ${count(b.goal)} points` : ''}.`, !card && b.state === 'soon' && 'Its points show here once Raid has it and you sync.'].filter(Boolean).join(' ');
    if (!card) return;
    const fold = card.closest('details.eventFold');
    if (fold) fold.open = true;
    card.scrollIntoView({ block: 'center' });
    card.classList.add('shown');
    setTimeout(() => card.classList.remove('shown'), 1600);
  };
  const row = (title, list) => {
    if (!list.length) return false;
    const lanes = [];
    for (const b of list) { const free = lanes.find(l => new Date(l.at(-1).end) <= new Date(b.start)); if (free) free.push(b); else lanes.push([b]); }
    return el('div', { className: 'lanes' }, el('h3', { textContent: title }), ...lanes.map(l => el('div', { className: 'lane' }, ...l.map(b => {
      const face = b.gifts.find(g => g.champion), node = el('button', { type: 'button', className: `when ${b.state}${b.gifts.length ? ' gives' : ''}`, onclick: () => open(b) }, ...[
        face ? el('span', { className: 'face' }, picture(`champion-${face.champion}`)) : false, el('span', {}, el('b', { textContent: b.title }), el('small', { textContent: `${barText(b)}${b.gifts.some(g => g.count > 1) ? ` \u00b7 ${b.gifts.map(g => `${count(g.count)}x`).join(' ')}` : ''}` }))].filter(Boolean));
      node.setAttribute('aria-label', `${b.title}, ${shortDay(b.start)} to ${shortDay(b.end)}, ${barText(b)}${b.gifts.length ? `, gives ${b.gifts.map(giftText).join(' and ')}` : ''}`);
      return place(node, at(b.start), at(b.end));
    }))));
  };
  const said = el('p', { className: 'soft said', textContent: 'Tap an event to see more.' }); said.setAttribute('aria-live', 'polite');
  const board = el('div', { className: 'days' }, ...[
    el('div', { className: 'dayRow' }, ...Array.from({ length: days }, (_, i) => el('span', { className: i === today && now >= first ? 'today' : '' }, el('small', { textContent: date(i).toLocaleDateString([], { weekday: 'short' }) }), date(i).getDate() === 1 || i === 0 ? shortDay(date(i)) : String(date(i).getDate())))),
    row('Tournaments', t.bars.filter(b => b.tournament)), row('Events', t.bars.filter(b => !b.tournament)), now >= first && now <= last && place(el('i', { className: 'nowLine' }), at(now), at(now))].filter(Boolean));
  board.style.setProperty('--days', days);
  const scroll = el('div', { className: 'timeline', tabIndex: 0 }, board);
  scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', 'Timeline, swipe sideways');
  requestAnimationFrame(() => { scroll.scrollLeft = timelineAt ?? Math.max(0, (at(now) - 1.5) * board.offsetWidth / days); scroll.onscroll = () => { timelineAt = scroll.scrollLeft; }; });
  const f = t.fusion, fused = f && page.fusions.find(x => x.champion === f.champion);
  return [el('h2', { textContent: 'Timeline' }), el('div', { className: 'info fusion' }, ...[
    f && el('div', { className: 'fusionTop' }, ...[f.champion && tint(el('span', { className: 'face' }, picture(`champion-${f.champion}`)), fused ?? page.fragments.find(x => x.champion === f.champion) ?? {}), countLine(f)].filter(Boolean)),
    f?.have != null && bar(f.have / f.need, `${f.name}: ${f.have} of ${f.need}`), scroll, said,
    !t.full && el('p', { className: 'fine', textContent: "This only has the events Raid showed at your syncs. The full calendar from Plarium isn't there right now." })].filter(Boolean))];
}
let timelineAt = null; // where the player left it

/** How many shards since the last one of a rarity. Raid doesn't show it, so the app counts from sync to sync. */
async function openMercy() {
  $('mercyError').textContent = '';
  if (events) drawMercy();
  try { events = await ask('events'); } catch (e) { $('mercyError').textContent = e.message; if (!events) $('mercyPage').replaceChildren(syncButton(true)); return; }
  drawMercy();
}
function drawMercy() { $('mercyPage').replaceChildren(...mercyBox(events.page)); }
function mercyBox(page) {
  if (!page?.mercy) return [el('div', { className: 'info' }, el('p', { textContent: 'Sync once and the app starts counting your mercy for every kind of shard.' }), syncButton())];
  const shards = x => x.exact ? count(x.since ?? x.needed) : x.guess != null ? `about ${count(x.guess)}` : `at least ${count(x.since ?? x.needed)}`;
  const many = n => `${count(n)} ${n === 1 ? 'shard' : 'shards'}`;
  const line = (s, m) => {
    const name = rarities.at(-m.rarity), left = m.after - m.since, li = el('li', {});
    const edit = () => {
      const box = el('input', { type: 'number', min: 0, max: s.opened, inputMode: 'numeric', value: m.since });
      box.setAttribute('aria-label', `Shards since your last ${name}`);
      const keep = async e => { e.preventDefault(); try { events = await ask('setMercy', { shard: s.type, rarity: m.rarity, since: Number(box.value) }); $('mercyError').textContent = ''; drawMercy(); } catch (x) { li.append(el('p', { className: 'error', textContent: x.message })); } };
      li.replaceChildren(el('form', { onsubmit: keep }, el('label', {}, `Shards since your last ${name}`, box), el('button', { className: 'main', textContent: 'Save' })));
      box.focus(); box.select();
    };
    const unknown = !m.exact && m.guess == null && m.since === 0, none = m.exact && m.since === s.opened;
    li.append(el('span', {}, el('b', { textContent: name }),
        el('small', { textContent: left > 0 ? `Mercy starts ${m.exact ? 'in' : 'within'} ${many(left)}` : 'Mercy is on: the chance goes up with every shard' }),
        el('small', { textContent: `Chance on your next shard: ${+(m.next * 100).toFixed(1)}%${m.exact ? '' : ' or higher'}` })),
      Object.assign(el('button', { type: 'button', className: 'mercyCount', onclick: edit }, el('b', { textContent: unknown ? '?' : shards(m) }), el('small', { textContent: unknown ? 'not known yet' : none ? 'none so far' : 'since last one' })), { ariaLabel: `${name}: ${unknown ? 'not known yet' : `${shards(m)} shards, ${none ? 'none so far' : 'since the last one'}`}. Change it` }));
    return li;
  };
  const pull = ({ number, pull: p }) => {
    const rarity = rarities.at(-p.rarity), who = p.champion, name = who?.name ?? (p.maybe.length ? `Which ${rarity} was it?` : `${rarity} you no longer have`);
    return tint(el('li', { className: 'pull' }, who ? el('span', { className: 'face' }, picture(`champion-${who.picture}`)) : el('span', { className: 'face unknown', textContent: '?' }),
      el('span', {}, el('b', { textContent: name }), el('small', { textContent: `${rarity} \u00b7 ${new Date(p.at).toLocaleDateString([], { dateStyle: 'medium' })}` }), p.start && el('small', { className: 'start', textContent: 'Exact count starts here' }),
        !who && p.maybe.length > 0 && el('small', { textContent: 'Tap the one this shard gave you:' }),
        !who && p.maybe.length > 0 && el('span', { className: 'chips small' }, ...p.maybe.map(c => el('button', { type: 'button', textContent: c.name, onclick: async () => {
          try { events = await ask('choosePull', { pull: number, champion: c.picture }); $('mercyError').textContent = ''; drawMercy(); } catch (x) { $('mercyError').textContent = x.message; }
        } })))),
      el('span', { className: 'needed' }, el('small', { textContent: 'took' }), el('b', { textContent: shards(p) }), el('small', { textContent: p.exact && p.needed === 1 ? 'shard' : 'shards' }))), { rarity });
  };
  const history = s => {
    if (!s.pulls.length) return [el('p', { className: 'fine', textContent: `Your next ${s.lines.map(m => rarities.at(-m.rarity)).join(' or ')} from this shard shows here, with how many shards it took.` })];
    const list = s.pulls.map(pull), rest = list.splice(5);
    return [el('ul', { className: 'pulls' }, ...list), rest.length > 0 && el('details', {}, el('summary', { textContent: `Older ones (${rest.length})` }), el('ul', { className: 'pulls' }, ...rest))];
  };
  return [...withMore(el('p', { className: 'soft', textContent: 'How many shards you opened since your last champion of each rarity. Know the real number? Tap it to change it.' }), [
      'What mercy is: after a certain number of shards without a rarity, your chance goes up with every shard. When you get one, the count starts over.',
      'Raid doesn\u0027t show this count, so the app works it out at every sync. Sync right after opening shards, before you use the new champions as food.',
      '"?", "at least" and "about" mean the exact number isn\u0027t known. Your next champion of that rarity starts the count over.']),
    el('div', { className: 'eventGrid' }, ...page.mercy.map(s => el('div', { className: 'info' }, el('b', { textContent: s.name }), el('p', { className: 'soft', textContent: `${count(s.have)} left to open \u00b7 ${count(s.opened)} opened so far` }), el('ul', { className: 'rules mercy' }, ...s.lines.map(m => line(s, m))),
      el('h3', { textContent: 'Your pulls' }), ...history(s))))];
}
function fragmentBox(f) {
  return el('div', { className: 'info fusion' }, el('div', { className: 'fusionTop' }, tint(el('span', { className: 'face' }, picture(`champion-${f.champion}`)), f), el('div', {}, el('b', { textContent: f.name }), el('p', { className: 'soft', textContent: `${count(f.have)} of ${count(f.need)} fragments` }))), bar(f.have / f.need, `${f.name}: ${f.have} of ${f.need} fragments`));
}
function fusionBox(f, page) {
  const percent = Math.round(f.progress * 100);
  return el('div', { className: 'info fusion' }, ...[
    el('div', { className: 'fusionTop' }, tint(el('span', { className: 'face' }, picture(`champion-${f.champion}`)), f), el('div', {}, el('b', { textContent: f.name }),
      el('p', { className: 'soft', textContent: [f.rarity, f.to && `ends in ${until(f.to)}`, f.finished ? 'you have fused it' : f.owned && 'you have one'].filter(Boolean).join(' \u00b7 ') }))),
    bar(f.progress, `${f.name}: ${percent}% done`),
    el('div', { className: 'facts' }, amount('Done', `${percent}%`), amount('Silver left', silver(f.silver), own(f.silver, page.silver)), f.energy > 0 && amount('Energy for levels', `about ${count(Math.ceil(f.energy))}`, own(f.energy, page.energy))),
    el('h3', { textContent: 'Champions needed' }),
    el('ul', { className: 'parts' }, ...f.parts.map(p => partRow(p, page)))].filter(Boolean));
}
function partRow(p, page) {
  const left = p.need - p.have, raise = p.have - p.ready, part = p.part;
  const from = p.sources.map(s => [s, page.events.find(v => v.event.id === s.event)?.event]).filter(([, e]) => e);
  return el('li', {}, ...[
    el('div', { className: 'part' }, tint(el('span', { className: 'face' }, picture(`champion-${part.type}`)), part), el('div', {}, el('b', { textContent: `${part.name} ` }), el('span', { className: `verdict ${p.ready >= p.need ? 'Likely' : p.have ? 'Maybe' : 'NotYet'}`, textContent: `${p.ready} of ${p.need} ready` }),
      p.ready < p.need && el('small', { textContent: `Needs ${part.stars} stars, level ${part.level}, ascended ${part.ascension} times` }),
      el('small', { textContent: [raise > 0 && `${raise} to raise`, left > 0 && (p.made ? `${left} to fuse` : `${left} to get`)].filter(Boolean).join(', ') }))),
    ...from.filter(([, e]) => live(e)).map(([s, e]) => el('p', { className: 'source', textContent: `${s.count > 1 ? `${s.count} from` : 'From'} ${e.title} at ${count(s.points)} points. ${e.points >= s.points ? 'You reached it: take it if you haven\'t.' : started(e) ? `You have ${count(e.points)}, ends in ${until(e.end)}.${oddsOf(page, s)}` : `Starts ${when(e.start)}.`}` })),
    left > 0 && from.some(([, e]) => !live(e)) && el('p', { className: 'source gone', textContent: `Already ended: ${from.filter(([, e]) => !live(e)).map(([, e]) => e.title).join(', ')}.` }),
    p.made && el('div', { className: 'made' }, el('p', { textContent: `Fuse ${part.name}${left > 1 ? ` ${left} times` : ''}: ${silver(p.made.fusePrice)} silver${left > 1 ? ' each' : ''}` }), el('ul', { className: 'parts' }, ...p.made.parts.map(x => partRow(x, page))))].filter(Boolean));
}
/** "Your shards: 40%" for a fusion's champion that comes from an event for new champions. */
function oddsOf(page, s) {
  const v = page.events.find(x => x.event.id === s.event), i = v.event.goals.findIndex(g => g.points === s.points);
  return v.odds ? ` Chance with your shards: ${chance(v.odds.chances[i])}.` : '';
}
function eventBox(v, page) {
  const e = v.event, wanted = e.goals.find(g => g.rewards.some(r => r.kind === 'Champion' || r.kind === 'Fragments')), last = e.goals.at(-1);
  const goal = e.goals.find(g => g.points === eventGoals[e.id]) ?? wanted ?? last, left = goal ? Math.max(0, goal.points - e.points) : 0;
  const box = el('div', { className: 'info eventCard', id: `event${e.id}` }, ...[
    el('b', { textContent: e.title }),
    el('p', { className: 'soft', textContent: `${!live(e) ? `Ended ${when(e.end)}` : started(e) ? `Ends in ${until(e.end)}` : `Starts ${when(e.start)}`}${e.tournament ? ' \u00b7 Tournament' : ''}${e.joinBy && !e.joined && started(e) && new Date(e.joinBy) > new Date() ? ` \u00b7 join by ${when(e.joinBy)}` : ''}` }),
    live(e) && e.rules.some(r => r.mostPoints && r.place) && el('button', { type: 'button', textContent: 'Find a team for it', onclick: () => { turnWish = null; turnInfo = null; save('turnWish', wishFrom({ id: e.id, place: e.rules.find(r => r.place).place, limit: e.only?.code ?? 1 })); turnWish = saved('turnWish', null); stageMode = 'turns'; save('stageMode', stageMode); location.hash = '#/stages'; } }),
    goal && bar(e.points / goal.points, `${count(e.points)} of ${count(goal.points)} points`),
    goal && el('p', { className: 'points' }, el('b', { textContent: count(e.points) }), ` of ${count(goal.points)} points`),
    goal && live(e) && select('Count up to', e.goals.map(g => option(g.points, `${count(g.points)}: ${rewardsText(g)}`, g === goal)), x => { eventGoals[e.id] = Number(x); box.replaceWith(eventBox(v, page)); }),
    !goal && live(e) && e.summonPrice == null && el('p', { className: 'soft', textContent: started(e) ? "Raid didn't give its rewards at your last sync. Open the event in Raid, then sync." : "Raid gives its rewards once it starts. Sync then." }),
    !goal && live(e) && e.summonPrice == null && v.ways.length > 0 && costs(v, 1000, page, true),
    goal && live(e) && (left ? costs(v, left, page) : el('p', { className: 'up', textContent: 'You have the points for this. Take it in Raid if you haven\'t.' })),
    e.summonPrice != null && el('p', { textContent: `One summon takes ${count(e.summonPrice)} ${e.rules[0]?.name ?? 'of its item'}. You have ${count(page.items[e.rules[0]?.item] ?? 0)}.` }),
    v.itemFrom.length > 0 && el('p', { className: 'soft', textContent: `You get ${e.rules.find(r => r.item)?.name || 'them'} from: ${v.itemFrom.map(id => page.events.find(x => x.event.id === id)?.event.title).filter(Boolean).join(', ')}.` }),
    e.rules.length > 0 && e.summonPrice == null && el('details', {}, el('summary', { textContent: 'What gives points' }), e.rules.some(r => r.stars && !r.rarity && r.action !== 22) && e.rules.some(r => r.rarity && !r.stars) && el('p', { className: 'fine', textContent: 'Each piece gives the points for its stars and for its rarity together.' }), el('ul', { className: 'rules' }, ...rulesOf(e).map(([text, points]) => el('li', {}, el('span', { textContent: text }), el('b', { textContent: points })))))].filter(Boolean));
  return box;
}
/** What the missing points cost, one line for each way to get them. */
function costs(v, left, page, sample = false) {
  if (v.odds) return oddsBox(v, left);
  if (v.event.rules.some(r => r.action === 5) && !page.knowsShards) return el('div', {}, el('p', { textContent: 'Sync once to see your chances: the app then reads your shards from Raid.' }), syncButton());
  if (v.event.rules.some(r => r.resource) && !page.knowsDrops) return el('div', {}, el('p', { textContent: 'Sync once to see what this costs: the app then reads which oils each stage gives.' }), syncButton());
  if (!v.ways.length) return el('p', { className: 'soft', textContent: v.event.rules.some(r => [1, 2, 21, 22, 53, 55].includes(r.action)) ? 'Beat a stage that counts for this, then sync, and the cost shows here.' : `${count(left)} points to go. There's no fair estimate for these tasks: see what gives points below.` });
  const times = (w, each) => Math.ceil(left / each), line = w => {
    const n = times(w, w.points), most = w.least ? times(w, w.least) : n, span = f => most > n ? `${count(f(n))} to ${count(f(most))}` : count(f(n));
    const some = `${count(w.points)} points each`, all = w.have && n > w.have;
    if (w.champions) return el('li', {}, el('span', {}, w.name, el('small', { textContent: `${count(n)} ${n === 1 ? 'champion' : 'champions'}, ${some}${w.silver ? `, and ${silver(n * w.silver)} silver` : ''}` })), el('b', { textContent: `${count(Math.ceil(left / w.points * w.energy))} energy` }));
    if (all) return el('li', {}, el('span', {}, w.name, el('small', { textContent: `${w.have === 1 ? 'The one you have gives' : `All ${count(w.have)} you have give`} ${count(w.have * w.points)} points` })), el('b', { textContent: `${silver(w.have * w.silver)} silver` }));
    if (w.silver) return el('li', {}, el('span', {}, w.name, el('small', { textContent: `${count(n)} ${n === 1 ? 'piece' : 'pieces'}, ${count(w.points)} points each` })), el('b', { textContent: `${silver(left / w.points * w.silver)} silver` }));
    if (w.energy) return el('li', {}, el('span', {}, w.name, el('small', { textContent: `${span(x => x)} runs${w.least ? ', depending on your turns' : ''}` })), el('b', { textContent: `${span(x => x * w.energy)} energy` }));
    return el('li', {}, el('span', {}, w.name, el('small', { textContent: `${count(w.points)} ${w.points === 1 ? 'point' : 'points'} each in your league` })), el('b', { textContent: `${count(n)} ${n === 1 ? 'win' : 'wins'}` }));
  };
  const has = v.ways[0].champions ? `Energy is for the levels, in ${page.levelStage}. Ranking up also takes other champions as food. You have ${count(page.energy)} energy.` : v.ways[0].silver ? `You have ${silver(page.silver)} silver.` : v.ways[0].energy ? `You have ${count(page.energy)} energy.` : '';
  return el('div', { className: 'costs' }, el('p', {}, el('b', { textContent: sample ? `What ${count(left)} points take` : `About ${count(left)} points to go` }), v.ways.length > 1 && '. Any one of these:'), el('ul', { className: 'rules' }, ...v.ways.map(line)), has && el('p', { className: 'fine', textContent: has }));
}
const chance = x => x >= 0.995 ? 'sure' : x <= 0.005 ? 'under 1%' : `${Math.round(x * 100)}%`;
const chanceClass = x => x >= 0.75 ? 'Likely' : x >= 0.3 ? 'Maybe' : 'NotYet';
/** The chances in an event for new champions, with the shards the player wants to open. */
function oddsBox(v, left) {
  const e = v.event, o = v.odds, at = e.goals.findIndex(g => g.points - e.points === left), mine = o.shards.filter(s => s.have > 0);
  const box = el('div', { className: 'costs' });
  const use = async type => {
    const chosen = o.used.includes(type) ? o.used.filter(x => x !== type) : [...o.used, type];
    for (const b of box.querySelectorAll('.chips button')) b.disabled = true;
    try { v.odds = await ask('shardOdds', { event: e.id, use: chosen }); box.replaceWith(oddsBox(v, left)); } catch (x) { $('eventsError').textContent = x.message; }
  };
  const needed = o.shards.map(s => [s, s.needed[at]]).filter(([, n]) => n != null);
  box.append(...[
    ...withMore(el('p', {}, 'Your chance to get there: ', el('b', { className: `verdict ${chanceClass(o.chances[at])}`, textContent: chance(o.chances[at]) })), ["From Raid's own summoning chances and your mercy counters on the Mercy page. Where a counter says at least, your real chance is the same or better. 2x events aren't counted."]),
    mine.length ? el('p', { className: 'soft', textContent: `Counts opening these shards:` }) : el('p', { className: 'soft', textContent: 'You have no shards to open right now.' }),
    mine.length > 0 && el('div', { className: 'chips small' }, ...mine.map(s => toggle(`${s.name} (${count(s.have)})`, o.used.includes(s.type), () => use(s.type)))),
    o.high > 0 && el('p', {}, 'That gives about ', el('b', { textContent: `${count(o.average)} points` }), o.high > o.low ? `, mostly ${count(o.low)} to ${count(o.high)}` : '', o.sure > 0 && `, with ${count(o.sure)} from fusions you can do now`, '.'),
    needed.length > 0 && el('h3', { textContent: 'To be fairly sure, you need one of these' }),
    needed.length > 0 && el('ul', { className: 'rules' }, ...needed.map(([s, n]) => el('li', {}, el('span', {}, s.name, el('small', { textContent: `You have ${count(s.have)}, ${count(s.each)} points each on average` })), el('b', { textContent: `about ${count(n)}` })))),
    o.fusions.length > 0 && el('h3', { textContent: 'Fusions that give points' }),
    o.fusions.length > 0 && el('ul', { className: 'rules' }, ...o.fusions.map(f => el('li', {}, el('span', {}, f.name, el('small', { textContent: f.ready ? 'You can fuse it now. Already counted.' : `${Math.round(f.progress * 100)}% done, ${silver(f.silver)} silver to go` })), el('b', { textContent: `+${count(f.points)}` })))),
    el('details', {}, el('summary', { textContent: 'Chance for every reward' }), el('ul', { className: 'rules' }, ...e.goals.map((g, i) => el('li', {}, el('span', {}, `${count(g.points)} points`, el('small', { textContent: rewardsText(g) })), el('b', { className: `verdict ${chanceClass(o.chances[i])}`, textContent: chance(o.chances[i]) })))))].filter(Boolean));
  return box;
}
/** What gives points, in words. Tasks that give the same are one line. */
function rulesOf(e) {
  const starsText = n => `${n}-star`, place = id => areas.flatMap(a => a.places).find(p => p.levels.some(l => l.stages.some(s => Math.floor(s.id / 10000) === id)))?.place ?? 'a dungeon';
  const doing = { 1: 'Level up', 2: 'Rank up', 3: 'Ascend', 4: 'Upgrade a skill of', 5: 'summon', 6: 'fuse', 7: 'receive', 8: 'put together', 21: 'Get', 22: 'Upgrade' }, groups = new Map();
  for (const r of e.rules) { const { action, ...rest } = r, key = JSON.stringify([rest, action > 4 && action < 9 ? 5 : action]); if (!groups.has(key)) groups.set(key, [r, []]); groups.get(key)[1].push(action); }
  return [...groups.values()].map(([r, actions]) => {
    const kind = [r.stars && starsText(r.stars), r.rarity && rarities.at(-r.rarity), r.affinities?.length && r.affinities.map(a => ['', 'Magic', 'Force', 'Spirit', 'Void'][a]).join('/')].filter(Boolean).join(' ');
    const one = kind ? `${/^[AEIOU]/.test(kind) ? 'an' : 'a'} ${kind}` : 'a';
    const stages = r.firstStage ? ` stage ${r.firstStage}${r.lastStage > r.firstStage ? ` to ${r.lastStage}` : ''}` : '', points = r.mostPoints ? `${r.points} to ${r.mostPoints}` : count(r.points), a = r.action;
    const text = a <= 4 ? `${doing[a]} ${one} champion${r.level ? ` to level ${r.level}` : ''}` : a <= 8 ? `Get ${one} champion (${actions.map(x => doing[x]).join(', ')})` : r.resource ? `Get ascension oil, kind ${r.resource % 10}`
      : a === 22 ? `${kind} gear reaches +${r.level}` : a === 21 ? `Get ${kind} gear` : a === 53 ? `Get ${kind} gear in ${place(r.place)}` : a === 55 ? `Win ${place(r.place)}${r.difficulty === 2 ? ' Hard' : ''}${stages}, more for fewer turns`
      : a === 52 ? `Win in the classic Arena, league ${r.league}` : a === 71 ? `Get ${one} soul` : a === 61 ? `Get ${r.name || 'an event item'}` : `Another task${kind ? ` (${kind})` : ''}`;
    return [text, points];
  });
}

// ---- Teams

const byId = id => champions.find(c => c.id === id);
let team = null, teamBusy = false;

function drawTeams() {
  $('teamsEmpty').hidden = teams.length > 0;
  $('teamList').replaceChildren(...teams.map(t => el('li', {}, el('button', { type: 'button', className: 'person wideFaces', onclick: () => { location.hash = `#/team/${t.id}`; } },
    el('span', {}, el('b', { textContent: t.name }), el('span', { className: 'faces' }, ...t.champions.map(byId).filter(Boolean).map(c => tint(face(c), c))))))));
}
$('teamNew').onclick = () => {
  $('teamsError').textContent = '';
  pickChampion([], async c => {
    const t = { id: `t${Date.now().toString(36)}`, name: `Team ${teams.length + 1}`, champions: [c.id], orders: {} };
    try { ({ teams, builds: teamBuilds } = await ask('saveTeam', { team: t })); location.hash = `#/team/${t.id}`; } catch (e) { $('teamsError').textContent = e.message; }
  });
};
$('teamBack').onclick = () => { location.hash = '#/teams'; };

let pickDone = null, pickWithout = [];
function pickChampion(without, done) {
  [pickWithout, pickDone] = [without, done];
  $('pickSearch').value = '';
  drawPick();
  $('pickDialog').showModal();
}
function drawPick() {
  const q = $('pickSearch').value.trim().toLowerCase();
  $('pickList').replaceChildren(...champions.filter(c => !pickWithout.includes(c.id) && c.name.toLowerCase().includes(q)).slice(0, 60)
    .map(c => el('li', {}, card(c, () => { $('pickDialog').close(); pickDone(c); }))));
}
$('pickSearch').oninput = drawPick;
$('pickClose').onclick = () => $('pickDialog').close();

function openTeam(t) {
  if (team?.id !== t.id) $('teamError').textContent = '';
  team = structuredClone(t);
  $('teamName').value = team.name;
  drawTeam();
  if (!teamBuilds.some(b => b.teamId === team.id && b.leaders && !stale(b.gearFrom))) suggestGear();
}

let saving = Promise.resolve();
/** Saves after every change, one at a time and in order. */
function changeTeam(change) {
  Object.assign(team, change);
  const t = structuredClone(team);
  drawTeam(true);
  saving = saving.then(async () => {
    try { ({ teams, builds: teamBuilds } = await ask('saveTeam', { team: t })); $('teamError').textContent = ''; } catch (e) { $('teamError').textContent = e.message; }
    if (team?.id === t.id) { drawTeam(); suggestGear(); }
  });
}
$('teamName').onchange = () => changeTeam({ name: $('teamName').value.trim() || 'Team' });
$('teamDelete').onclick = async () => {
  if (!confirm(`Delete ${team.name}?`)) return;
  try { ({ teams, builds: teamBuilds } = await ask('deleteTeam', { team: team.id })); location.hash = '#/teams'; } catch (e) { $('teamError').textContent = e.message; }
};

function drawTeam(changing = false) {
  drawPools();
  const members = team.champions.map(byId).filter(Boolean);
  const without = id => ({ champions: team.champions.filter(x => x !== id), orders: Object.fromEntries(Object.entries(team.orders).map(([s, o]) => [s, o.filter(x => x !== id)])) });
  $('members').replaceChildren(...members.map(c => el('div', { className: 'member' }, card(c, () => openPage(`#/champion/${c.id}`)),
    members.length > 1 && el('button', { type: 'button', className: 'off', textContent: '\u00d7', ariaLabel: `Remove ${c.name}`, onclick: () => changeTeam(without(c.id)) }))),
    ...members.length < 5 ? [el('div', { className: 'member empty' }, el('button', { type: 'button', textContent: '+', ariaLabel: 'Add a champion', onclick: () => pickChampion(team.champions, c =>
      changeTeam({ champions: [...team.champions, c.id], orders: Object.fromEntries(Object.entries(team.orders).map(([s, o]) => [s, [...o, c.id]])) })) }))] : []);
  $('orderStats').replaceChildren(...statList.map(s => toggle(statNames[s], !!team.orders[s], () => {
    const orders = { ...team.orders };
    // Start from how they compare now.
    if (orders[s]) delete orders[s]; else orders[s] = members.toSorted((a, b) => b.stats[s] - a.stats[s]).map(c => c.id);
    changeTeam({ orders });
  })));
  const move = (s, i, by) => { const o = [...team.orders[s]]; [o[i], o[i + by]] = [o[i + by], o[i]]; changeTeam({ orders: { ...team.orders, [s]: o } }); };
  $('orders').replaceChildren(...statList.filter(s => team.orders[s]).map(s => el('section', {}, el('h3', { textContent: `${statNames[s]} order` }),
    el('ol', { className: 'order' }, ...team.orders[s].map(byId).filter(Boolean).map((c, i, list) => el('li', {}, el('span', { className: 'rank', textContent: i + 1 }), face(c),
      el('span', {}, el('b', { textContent: c.name }), el('br'), el('span', { className: 'soft', textContent: `${showStat(s, c.stats[s])} now` })),
      el('button', { type: 'button', textContent: '\u2191', ariaLabel: `Move ${c.name} up`, disabled: i === 0, onclick: () => move(s, i, -1) }),
      el('button', { type: 'button', textContent: '\u2193', ariaLabel: `Move ${c.name} down`, disabled: i === list.length - 1, onclick: () => move(s, i, 1) })))))));
  $('teamFind').disabled = teamBusy;
  testing($('teamFind'), teamBusy);
  $('teamFind').textContent = teamBusy ? 'Finding gear...' : 'Find gear for the team';
  const result = changing ? null : teamBuilds.find(b => b.teamId === team.id), lead = result?.leaders?.find(l => l.areas.includes('Dungeons'))?.championId ?? result?.leaders?.[0]?.championId;
  $('teamResult').replaceChildren(...!result ? [] : [el('h2', { textContent: 'Result' }), pickedFrom(result.tested),
    result.leaders && el('div', { className: 'info' }, el('b', { textContent: 'Who should lead' }), ...result.leaders.length ? result.leaders.map(l =>
      el('p', {}, el('b', { textContent: byId(l.championId)?.name ?? '?' }), ` ${l.areas.length === allPlaces ? 'everywhere' : `in ${l.areas.join(', ')}`}. Aura: ${l.aura}`)) : [el('p', { textContent: 'Nobody on this team has an aura, so anyone can lead.' })],
      result.leaders.length > 0 && el('p', { className: 'fine', textContent: "The stats below don't include the aura." })),
    status.syncedAt && new Date(result.gearFrom) < new Date(status.syncedAt) && el('p', { className: 'flag', textContent: 'Made before your last sync. Search again to update it.' }),
    vaultFlag(members),
    teamMins(result.builds),
    ...result.orders.map(o => el('p', {}, el('b', { textContent: `${statNames[o.stat]}: ` }), o.champions.map((id, i) => `${byId(id)?.name ?? '?'} ${showStat(o.stat, o.values[i])}`).join(', then '), ' ',
      el('span', { className: `verdict ${o.met ? 'Likely' : 'NotYet'}`, textContent: o.met ? 'In order' : "Your gear can't reach this order" }))),
    el('h2', { textContent: 'Gear' }), el('p', { className: 'soft', textContent: 'Tap a champion to see their gear, or to choose the stats you want for them.' }),
    el('div', { className: 'members' }, ...result.builds.filter(b => byId(b.championId)).map(b => { const c = byId(b.championId), n = b.gear.filter(g => !g.alreadyOn).length;
      return el('div', { className: 'member' }, card(c, () => openBuild(result.builds, c.id, team.name, { team: team.id })), el('span', { className: `tag ${n ? 'Preset' : 'Worn'}`, textContent: n ? `Swap ${n}` : 'Gear on' })); })),
    setButton([...team.champions].sort((a, b) => (b === lead) - (a === lead)), result.builds.filter(b => b.gear.some(g => !g.alreadyOn)).map(b => b.championId)),
    gaugeBox(team.champions, result.builds)].filter(Boolean));
}

/** Gears the team again after a change, once you pause. */
let gearAt = 0;
function suggestGear() {
  clearTimeout(gearAt);
  const id = team.id;
  gearAt = setTimeout(() => { if (team?.id === id && !$('team').hidden) { if (teamBusy) suggestGear(); else findTeam(); } }, 700);
}

$('teamFind').onclick = () => findTeam();
async function findTeam() {
  const id = team.id;
  teamBusy = true;
  $('teamError').textContent = '';
  drawTeam();
  let problem = '';
  try {
    await saving;
    const b = await ask('teamBuild', { team: id });
    teamBuilds = [...teamBuilds.filter(x => x.teamId !== id), b];
  } catch (e) { problem = e.message; }
  teamBusy = false;
  if (team?.id === id) { drawTeam(); $('teamError').textContent = problem; }
}
// ---- Sync

const drawSync = () => {
  $('sync').disabled = syncing || noPc;
  $('sync').textContent = syncing ? 'Syncing...' : 'Sync';
  for (const b of document.querySelectorAll('.syncNow')) { b.disabled = syncing; b.textContent = syncing ? 'Syncing...' : 'Sync now'; }
};
/** Sync right where it's needed, so nobody has to go looking for it. The page shows the new data by itself. */
const syncButton = (main = false) => noPc ? pcButton('Sync now') : el('button', { type: 'button', className: `wide syncNow${main ? ' main' : ''}`, disabled: syncing, textContent: syncing ? 'Syncing...' : 'Sync now', onclick: askSync });

$('sync').onclick = askSync;
async function askSync() {
  try {
    const r = await ask('sync');
    $('syncText').textContent = r.warning;
    $('syncDialog').showModal();
  } catch (e) { fail(e); }
}
$('syncNo').onclick = () => $('syncDialog').close();
$('syncYes').onclick = async () => {
  $('syncDialog').close();
  syncing = true;
  drawSync();
  try {
    await ask('sync', { confirm: true });
    await load();
  } catch (e) { fail(e); }
  syncing = false;
  drawSync();
};

if (noPc) addEventListener('phone-ready', async () => {
  drawSync();
  try {
    if (!await window.phone.ready()) { show('bring'); return; }
    $('empty').textContent = 'Loading your account...';
    $('empty').hidden = false;
    show('list');
    await load();
  } catch (e) { fail(e); }
}); else connect();
