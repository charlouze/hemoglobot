// La page de Leuko dans un vrai Chrome, publiée puis sous `hglob dev`, et son module WebAssembly sans page : `node --test engine/page/chrome_test.mjs`.
// Il faut node 22 au moins, blood et Chrome (`CHROME` donne son chemin s'il n'est pas `google-chrome`).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

const ROOT = resolve(import.meta.dirname, '../..');
const GAME = 'games/leuko';
const ONE = 65536;
let dir, hglob, site, server, url, chrome, send, settings;
const errors = [];

// Espionne les appels de la page à son module, pour rejouer ses actions avec `hglob run`.
const PROBE = `
const real = WebAssembly.instantiate;
WebAssembly.instantiate = async (...args) => {
  const game = (await real(...args)).instance.exports;
  // versions : les poignées des parties de versions encore là ; drawings et lastActions : le dernier dessin et la dernière action par poignée.
  const probe = window.probe = { starts: 0, frames: 0, versions: new Set(), drawings: new Map(), lastActions: new Map() };
  const hg = (op, h, a, b, data, length, out, size) => {
    const result = game.hg(op, h, a, b, data, length, out, size);
    if (op === 0) Object.assign(probe, { starts: probe.starts + 1, seed: a, handle: result, actions: [], hashes: [] });
    // La partie qui avance est celle que sondent hash et replay.
    if (op === 1) { probe.handle = h; probe.actions.push([a, b]); }
    if (op === 1 && location.search.includes('hashes')) probe.hashes.push(probe.hash());
    if (op === 2) probe.drawings.set(h, probe.drawing = JSON.parse(new TextDecoder().decode(new Uint8Array(game.memory.buffer, out, Number(result)))));
    if (op === 1) probe.lastActions.set(h, a + ' ' + b);
    if (op === 10) probe.versions.add(result);
    if (op === 11) probe.versions.delete(h);
    return result;
  };
  probe.hash = () => BigInt.asUintN(64, game.hg(3, probe.handle, 0, 0, 0, 0, 0, 0)).toString(16).padStart(16, '0');
  // L'opération WEB_REPLAY.
  probe.replay = () => {
    const size = 1 << 22, at = game.blood_alloc(size, 16) >>> 0;
    const length = Number(game.hg(6, probe.handle, 0, 0, 0, 0, at, size));
    const text = new TextDecoder().decode(new Uint8Array(game.memory.buffer, at, length));
    game.blood_free(at, size);
    return text;
  };
  const exports = { ...game, hg };
  return { instance: { exports } };
};
// Ce que la page peint et où elle place l'écran du jeu, pour voir les effets.
window.painted = { fills: new Set(), places: new Set(), texts: new Set() };
const { fill, fillText, translate } = CanvasRenderingContext2D.prototype;
CanvasRenderingContext2D.prototype.fill = function (...args) { painted.fills.add(this.fillStyle); return fill.apply(this, args); };
CanvasRenderingContext2D.prototype.fillText = function (text, ...args) { painted.texts.add(text); return fillText.call(this, text, ...args); };
CanvasRenderingContext2D.prototype.translate = function (x, y) { painted.places.add(x + ' ' + y); return translate.call(this, x, y); };
// Une machine lente : une image toutes les 200 ms.
if (location.search.includes('slow')) {
  window.requestAnimationFrame = (draw) => setTimeout(() => { if (window.probe) window.probe.frames += 1; draw(performance.now()); }, 200);
}`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));
  return result.value;
}
async function until(expression, ms = 15000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    if (await evaluate(expression)) return;
  }
  assert.fail(`jamais vrai : ${expression} ; erreurs : ${errors.join(' ; ')}`);
}
const player = () => evaluate('({ x: probe.drawing.player_x / 65536, y: probe.drawing.player_y / 65536 })');
async function open(query) {
  await send('Page.navigate', { url: `${url}/?${query}` });
  await until(`location.search === '?${query}' && window.probe?.drawing?.tick > 0`);
}
// Où se trouve à l'écran un point du jeu, donné en unités.
const onScreen = (x, y) => evaluate(`(() => {
  const s = Math.min(innerWidth / 360, innerHeight / 640);
  return { x: (innerWidth - 360 * s) / 2 + ${x} * s, y: (innerHeight - 640 * s) / 2 + ${y} * s, s };
})()`);
const key = (type, code, windowsVirtualKeyCode) => send('Input.dispatchKeyEvent', { type, code, key: code, windowsVirtualKeyCode });
const mouse = (type, { x, y }) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
const touch = (type, ...points) => send('Input.dispatchTouchEvent', { type, touchPoints: points });

// Rejoue avec `hglob run` ce que la page a joué, et compare les hash.
async function assertSameHash(cwd = ROOT, game = GAME) {
  const page = await evaluate('({ seed: probe.seed, actions: probe.actions, hash: probe.hash(), tick: probe.drawing.tick })');
  assert.equal(page.actions.length, page.tick, 'un tick par action, aucun sauté');
  const holds = [];
  for (const [x, y] of page.actions) {
    const last = holds.at(-1);
    if (last && last.x === x / ONE && last.y === y / ONE) last.ticks += 1;
    else holds.push({ ticks: 1, x: x / ONE, y: y / ONE });
  }
  const run = JSON.parse(execFileSync(hglob, ['run', game, '--seed', String(page.seed), '--ticks', String(page.tick),
    '--actions', JSON.stringify(holds), '--json'], { cwd, encoding: 'utf8' }));
  assert.equal(run.hash, page.hash);
}

// Rejoue le replay de la page avec `hglob run` et compare le hash de chaque tick.
async function assertSameReplay(cwd) {
  const page = await evaluate('({ replay: probe.replay(), hashes: probe.hashes, hash: probe.hash() })');
  const run = JSON.parse(execFileSync(hglob, ['run', GAME, '--replay', '--hashes', '--json'],
    { cwd, encoding: 'utf8', input: page.replay }));
  assert.ok(page.hashes.length > 0);
  assert.deepEqual(run.hashes, page.hashes);
  assert.equal(run.hash, page.hash);
  return JSON.parse(page.replay);
}

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hglob-chrome-'));
  hglob = join(dir, 'hglob');
  execFileSync('blood', ['build', 'hglob.main', '-o', hglob], { cwd: ROOT });
  site = JSON.parse(execFileSync(hglob, ['build', GAME, '--json'], { cwd: ROOT, encoding: 'utf8' })).site;
  // N'importe quel serveur de fichiers : il n'annonce que le type de la page, et sert sous un sous-dossier.
  server = createServer(async (request, response) => {
    const name = new URL(request.url, 'http://x').pathname.replace('/leuko/', '') || 'index.html';
    try {
      const body = name === 'reglages.toml' && settings ? settings : await readFile(join(ROOT, site, name));
      response.writeHead(200, name === 'index.html' ? { 'content-type': 'text/html' } : {}).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${server.address().port}/leuko`;

  chrome = spawn(process.env.CHROME ?? 'google-chrome', ['--headless=new', '--remote-debugging-port=0',
    `--user-data-dir=${join(dir, 'profile')}`, '--no-first-run', 'about:blank']);
  const host = await new Promise((done, fail) => {
    chrome.on('error', fail);
    let text = '';
    chrome.stderr.on('data', (chunk) => {
      const found = (text += chunk).match(/DevTools listening on ws:\/\/([^/]+)\//);
      if (found) done(found[1]);
    });
  });
  const targets = await (await fetch(`http://${host}/json`)).json();
  const socket = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((done) => socket.addEventListener('open', done));
  const pending = new Map();
  let id = 0;
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(message.params.exceptionDetails));
    pending.get(message.id)?.(message);
  });
  send = (method, params = {}) => new Promise((done, fail) => {
    pending.set(++id, ({ result, error }) => (error ? fail(new Error(error.message)) : done(result)));
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE });
});

after(async () => {
  for (const child of devs) child.kill();
  server?.close();
  if (chrome && chrome.exitCode === null) {
    const exited = new Promise((done) => chrome.on('exit', done));
    chrome.kill();
    await exited;
  }
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('the keyboard leads Leuko, and the page plays the same playthrough as hglob run', async () => {
  await open('seed=1');
  const start = await player();
  await key('keyDown', 'ArrowLeft', 37);
  await sleep(300);
  await key('keyUp', 'ArrowLeft', 37);
  await key('keyDown', 'KeyW', 87);
  await sleep(300);
  await key('keyUp', 'KeyW', 87);
  await sleep(100);
  const end = await player();
  assert.ok(end.x < start.x - 20 && end.y < start.y - 20, JSON.stringify({ start, end }));
  await assertSameHash();
});

test('the mouse leads Leuko to where it points', async () => {
  await open('seed=2');
  await mouse('mouseMoved', await onScreen(80, 450));
  await until('Math.abs(probe.drawing.player_x / 65536 - 80) < 2 && Math.abs(probe.drawing.player_y / 65536 - 450) < 2');
  await assertSameHash();
});

// Avant les autres tests au doigt : après eux, Chrome sans tête ne livre plus les touchers simulés à ce test.
test('under hglob dev, a click or a finger designates an object of the paused playthrough', async () => {
  await mkdir(join(dir, 'config', 'hglob'), { recursive: true });
  await writeFile(join(dir, 'config', 'hglob', 'config.toml'), 'port = 47921\n');
  const server = await dev();
  await send('Page.navigate', { url: `${server.links[0]}?seed=1` });
  // Le premier microbe est alors bien visible.
  await until('window.probe?.drawing?.tick > 100');
  await press('KeyP', 80);
  const hash = await evaluate('probe.hash()');
  const leuko = await player();

  await click(await onScreen(leuko.x, leuko.y));
  assert.equal(await panel(), 'Leuko\nleuko.vitesse = 5\nleuko.cadence = 8\nleuko.vie = 3');
  // Un tir, petit, qui part du bord de Leuko et le recouvre en partie.
  const shots = await evaluate('probe.drawing.shapes.filter((s) => s.radius === 4 * 65536 && s.color === "#8fe3ff").map((s) => ({ x: s.x / 65536, y: s.y / 65536 }))');
  const shot = shots.sort((a, b) => Math.abs(a.y - leuko.y) - Math.abs(b.y - leuko.y))[0];
  await click(await onScreen(shot.x, shot.y));
  assert.equal(await panel(), 'tir\ntir.vitesse = 10');
  await click(await onScreen(5, 300));
  assert.equal(await panel(), null, 'un endroit vide');

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await sleep(100);
  const microbe = await evaluate('(({ x, y }) => ({ x: x / 65536, y: y / 65536 }))(probe.drawing.shapes.find((s) => s.color === "#7bc043"))');
  // À côté du microbe, à la portée d'un doigt.
  const near = await onScreen(microbe.x + 20, microbe.y);
  await touch('touchStart', { x: near.x, y: near.y });
  await touch('touchEnd');
  assert.match(await panel(), /^microbe\nmicrobe\.vitesse = 1\.5\n/);
  assert.equal(await evaluate('probe.hash()'), hash, 'désigner ne change pas la partie');

  // Un second doigt reprend et met en pause pendant que le premier reste posé.
  const button = await pauseButton();
  const first = { x: 100, y: 600, id: 1 };
  await touch('touchStart', first);
  await touch('touchStart', first, { ...button, id: 2 });
  await touch('touchEnd', { ...button, id: 2 });
  assert.equal(await paused(), false, 'le second doigt reprend');
  await touch('touchStart', first, { ...button, id: 3 });
  await touch('touchEnd', { ...button, id: 3 });
  assert.equal(await paused(), true);
  await touch('touchEnd');
  await press('Escape', 27);
  assert.equal(await panel(), null, 'reprendre efface la désignation');
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Emulation.clearDeviceMetricsOverride');
  await server.stop();
});

test('a finger drags Leuko by as much as it slides, from anywhere', async () => {
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await open('seed=3');
  const start = await player();
  const from = await onScreen(300, 200);
  await touch('touchStart', { x: from.x, y: from.y });
  await touch('touchMove', { x: from.x - 60 * from.s, y: from.y - 40 * from.s });
  await sleep(600);
  await touch('touchEnd');
  const end = await player();
  assert.ok(Math.abs(end.x - (start.x - 60)) < 2 && Math.abs(end.y - (start.y - 40)) < 2, JSON.stringify({ start, end }));
  await assertSameHash();
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Emulation.clearDeviceMetricsOverride');
});

test('at zero life the playthrough is over, and one gesture starts another', async () => {
  settings = (await readFile(join(ROOT, GAME, 'reglages.toml'), 'utf8')).replace(/^vie = 3 /m, 'vie = 1 ');
  await open('seed=1');
  await until('probe.drawing.over && !document.querySelector("div").hidden', 30000);
  const over = await evaluate('probe.actions.length');
  await sleep(300);
  assert.equal(await evaluate('probe.actions.length'), over, 'une partie finie n’avance plus');
  await key('keyDown', 'Space', 32);
  await key('keyUp', 'Space', 32);
  await until('probe.starts === 2 && !probe.drawing.over && document.querySelector("div").hidden');
  await until('probe.drawing.over', 30000);
  await mouse('mousePressed', { x: 10, y: 10 });
  await mouse('mouseReleased', { x: 10, y: 10 });
  await until('probe.starts === 3 && !probe.drawing.over');
  settings = undefined;
});

test('the finger that starts a new playthrough leads Leuko at once, and a second finger does not take over', async () => {
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  settings = (await readFile(join(ROOT, GAME, 'reglages.toml'), 'utf8')).replace(/^vie = 3 /m, 'vie = 1 ');
  await open('seed=1');
  await until('probe.drawing.over && !document.querySelector("div").hidden', 30000);
  const from = await onScreen(300, 300);
  const finger = { x: from.x, y: from.y, id: 1 };
  await touch('touchStart', finger);
  await until('probe.starts === 2');
  const start = await player();
  await touch('touchMove', { ...finger, x: from.x - 30 * from.s });
  const other = { x: 20, y: 200, id: 2 };
  await touch('touchStart', { ...finger, x: from.x - 30 * from.s }, other);
  // Chrome relâche les doigts nommés par `touchEnd`.
  await touch('touchEnd', other);
  await touch('touchMove', { ...finger, x: from.x - 60 * from.s });
  await sleep(500);
  const end = await player();
  await touch('touchEnd');
  assert.ok(Math.abs(end.x - (start.x - 60)) < 2, JSON.stringify({ start, end }));
  settings = undefined;
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Emulation.clearDeviceMetricsOverride');
});

test('hits flash, destructions explode and a hit on Leuko shakes the screen, unless motion is reduced', async () => {
  settings = (await readFile(join(ROOT, GAME, 'reglages.toml'), 'utf8'))
    .replace(/^vie = 3(?= .*tirs)/m, 'vie = 1').replace(/^intervalle = 60 /m, 'intervalle = 20 ');
  const copy = await copyWith('effects', settings);
  for (const motion of ['no-preference', 'reduce']) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: motion }] });
    await open('seed=1');
    await until('probe.drawing.over', 30000);
    await sleep(300);
    const { fills, places } = await evaluate('({ fills: [...painted.fills], places: painted.places.size })');
    assert.ok(fills.includes('#ffffff'), `flash : ${fills}`);
    assert.ok(fills.includes('#ffd27a'), `explosion : ${fills}`);
    if (motion === 'reduce') assert.equal(places, 1, 'l’écran ne tremble pas');
    else assert.ok(places > 1, 'l’écran tremble');
    // `hglob run` n'a pas d'effets : la partie est la même.
    await assertSameHash(copy);
  }
  await send('Emulation.setEmulatedMedia', { features: [] });
  settings = undefined;
});

test('a page that cannot load its game says so', async () => {
  await send('Page.navigate', { url: url.replace('/leuko', '/nowhere/') });
  await until('document.querySelector("div")?.hidden === false');
  errors.length = 0;
});

// `sim.web` sans page : le module WebAssembly du jeu publié, appelé d'ici.
async function loadWasm() {
  const game = (await WebAssembly.instantiate(await readFile(join(ROOT, site, 'jeu.wasm')), {})).instance.exports;
  game.__wasm_call_ctors?.();
  const size = 1 << 22, data = game.blood_alloc(size, 16) >>> 0, out = game.blood_alloc(size, 16) >>> 0;
  // Les opérations de `sim.web`, rendues en fonctions.
  const call = (op, h, a = 0, b = 0, text = '') => {
    const bytes = new TextEncoder().encode(text);
    new Uint8Array(game.memory.buffer, data, bytes.length).set(bytes);
    return game.hg(op, h, a, b, data, bytes.length, out, size);
  };
  return {
    start: (seed, settings) => call(0, 0n, seed, 0, settings),
    step: (h, x, y) => call(1, h, x, y),
    hash: (h) => BigInt.asUintN(64, call(3, h)).toString(16).padStart(16, '0'),
    settings: (h, settings) => call(4, h, 0, 0, settings),
    replay: (h) => { const length = Number(call(6, h)); return new TextDecoder().decode(new Uint8Array(game.memory.buffer, out, length)); },
    load: (h, replay) => call(7, h, -1, 0, replay),
  };
}

test('replays of many seeds give the same hash at every tick, natively and in WebAssembly', async () => {
  const wasm = await loadWasm();
  const settings = await readFile(join(ROOT, GAME, 'reglages.toml'), 'utf8');
  const changed = settings.replace(/^vitesse = 1\.5 /m, 'vitesse = 2.25 ');
  assert.notEqual(changed, settings);
  const native = join(ROOT, GAME, '.blood/hglob/jeu');
  let handle = 0n, loaded = 0n, changes = 0;
  for (let seed = 0; seed < 40; seed += 1) {
    handle = wasm.start(seed, settings);
    const hashes = [];
    // Un déplacement tiré de la graine et du tick, tenu dix ticks.
    for (let tick = 0; tick < 600; tick += 1) {
      if (tick === 200) wasm.settings(handle, changed);
      const turn = Math.imul(seed * 61 + Math.floor(tick / 10) + 1, 0x9e3779b1) >>> 0;
      wasm.step(handle, (turn % 11 - 5) * ONE, ((turn >>> 8) % 11 - 5) * ONE);
      // Une partie finie n’avance plus : son hash ne se répète pas dans le replay.
      const hash = wasm.hash(handle);
      if (hash !== hashes.at(-1)) hashes.push(hash);
    }
    const replay = wasm.replay(handle);
    changes += JSON.parse(replay).changes.length;
    const run = JSON.parse(execFileSync(native, ['--replay', '--hashes', '--json'], { input: replay, encoding: 'utf8', maxBuffer: 1 << 24 }));
    assert.deepEqual(run.hashes, hashes, `graine ${seed}`);
    loaded = wasm.load(loaded, replay);
    assert.equal(wasm.hash(loaded), run.hash, `graine ${seed}, rejouée dans la page`);
  }
  assert.ok(changes > 20, `des réglages changés en cours de partie : ${changes}`);
});

// Une copie du dépôt, pour que `hglob` y lise d'autres réglages.
async function copyWith(name, text) {
  const copy = join(dir, name);
  for (const part of ['workspace.blood', 'package.lock', 'engine', 'template', GAME]) await cp(join(ROOT, part), join(copy, part), { recursive: true });
  await writeFile(join(copy, GAME, 'reglages.toml'), text);
  return copy;
}

test('settings the Engine refuses make the build fail', async () => {
  const text = await readFile(join(ROOT, GAME, 'reglages.toml'), 'utf8');
  const copy = await copyWith('copy', text.replace(/^cadence = 8 /m, 'cadence = 0 '));
  assert.throws(() => execFileSync(hglob, ['build', GAME, '--json'], { cwd: copy, encoding: 'utf8' }), (failure) => {
    assert.equal(JSON.parse(failure.stdout).error.code, 'invalid_setting');
    return true;
  });
});

test('a slow machine slows the playthrough down and skips no tick', async () => {
  await open('seed=4&slow');
  await sleep(2000);
  const { ticks, frames } = await evaluate('({ ticks: probe.actions.length, frames: probe.frames })');
  // 5 images par seconde de 4 ticks au plus : bien moins que les 60 ticks par seconde du jeu.
  assert.ok(ticks <= 4 * frames && ticks < 60, JSON.stringify({ ticks, frames }));
  await assertSameHash();
  assert.deepEqual(errors, []);
});

const paused = () => evaluate('document.querySelector("button").textContent === "Reprendre"');
const panel = () => evaluate('(() => { const p = document.querySelector("aside"); return p && !p.hidden ? p.textContent : null; })()');
async function click(at) {
  await mouse('mousePressed', at);
  await mouse('mouseReleased', at);
}
const pauseButton = () => evaluate('(() => { const r = document.querySelector("button").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()');
async function press(code, keyCode) {
  await key('keyDown', code, keyCode);
  await key('keyUp', code, keyCode);
}

test('the published game pauses and resumes without touching the playthrough, and designates nothing', async () => {
  await open('seed=5');
  await click(await pauseButton());
  assert.equal(await paused(), true);
  const held = await evaluate('({ hash: probe.hash(), ticks: probe.actions.length })');
  await key('keyDown', 'ArrowLeft', 37);
  await sleep(300);
  await key('keyUp', 'ArrowLeft', 37);
  const leuko = await player();
  await click(await onScreen(leuko.x, leuko.y));
  assert.equal(await panel(), null);
  assert.deepEqual(await evaluate('({ hash: probe.hash(), ticks: probe.actions.length })'), held);
  await press('Escape', 27);
  await until(`probe.actions.length > ${held.ticks}`);
  await assertSameHash();
});

test('a playthrough pauses when its page leaves the screen, until the player resumes it', async () => {
  await open('seed=6');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  await until('document.hidden');
  await send('Target.closeTarget', { targetId });
  await send('Page.bringToFront');
  await until('!document.hidden');
  const ticks = await evaluate('probe.actions.length');
  await sleep(500);
  assert.equal(await paused(), true);
  assert.equal(await evaluate('probe.actions.length'), ticks);
  await click(await pauseButton());
  await until(`probe.actions.length > ${ticks}`);
});

// `hglob dev` avec la configuration de machine de `dir`, jamais celle de l'humain.
const devs = new Set();
async function dev(cwd = ROOT, config = 'config', game = GAME) {
  const child = spawn(hglob, ['dev', game, '--json'], { cwd, env: { ...process.env, XDG_CONFIG_HOME: join(dir, config) } });
  devs.add(child);
  const exited = new Promise((done) => child.on('exit', done));
  let out = '';
  const line = await new Promise((done) => {
    child.stdout.on('data', (chunk) => { if ((out += chunk).includes('\n')) done(out); });
    exited.then(() => done(out));
  });
  const stop = async () => { child.kill(); await exited; devs.delete(child); };
  return { ...JSON.parse(line), exited, stop };
}
const status = async (link) => (await fetch(link)).status;
async function freePort() {
  const free = createServer();
  await new Promise((done) => free.listen(0, '0.0.0.0', done));
  const { port } = free.address();
  await new Promise((done) => free.close(done));
  return port;
}

test('hglob dev serves the game under one lasting link, and nothing without its secret', async () => {
  const file = join(dir, 'config', 'hglob', 'config.toml');
  const port = await freePort();
  await mkdir(join(dir, 'config', 'hglob'), { recursive: true });
  await writeFile(file, `port = ${port}\n`, { mode: 0o644 });
  const outside = Object.values(networkInterfaces()).flat().filter((at) => at.family === 'IPv4' && !at.internal).map((at) => at.address);

  let server = await dev();
  const [link] = server.links;
  assert.equal((await stat(file)).mode & 0o777, 0o600, 'le secret reste à son propriétaire');
  assert.deepEqual(server.links, [link]);
  assert.match(link, new RegExp(`^http://127\\.0\\.0\\.1:${port}/[0-9a-f]{32}/$`));
  for (const address of outside) await assert.rejects(fetch(link.replace('127.0.0.1', address)), 'fermé aux réseaux');
  await send('Page.navigate', { url: `${link}?seed=1` });
  await until('location.port !== "" && window.probe?.drawing?.tick > 0');
  await assertSameHash();
  for (const path of ['', 'jeu.wasm', 'reglages.toml']) {
    assert.equal(await status(link + path), 200, path);
    assert.equal(await status(new URL(`/${path}`, link)), 403, path);
  }

  const second = await dev();
  assert.equal(second.error.code, 'port_taken');
  assert.equal(await second.exited, 1);

  await server.stop();
  server = await dev();
  assert.deepEqual(server.links, [link], JSON.stringify(server.error));
  assert.equal(await status(link), 200);
  await server.stop();

  const opened = (await readFile(file, 'utf8')) + 'reseaux = true\n';
  await writeFile(file, opened);
  server = await dev();
  const secret = new URL(link).pathname;
  // Node tait les interfaces sans porteuse, comme un pont Docker vide, que `hglob dev` liste aussi.
  const hosts = server.links.map((at) => new URL(at).hostname);
  for (const address of ['127.0.0.1', ...outside]) assert.ok(hosts.includes(address), `${address} sans lien : ${hosts}`);
  for (const at of server.links) {
    assert.equal(new URL(at).pathname, secret);
    assert.equal(await status(at), 200, at);
    assert.equal(await status(new URL('/', at)), 403, at);
  }
  await server.stop();

  await writeFile(file, (await readFile(file, 'utf8')).replace(/^secret = .*$/m, 'secret = ""'));
  server = await dev();
  assert.notEqual(new URL(server.links[0]).pathname, secret);
  assert.equal(await status(server.links[0]), 200);
  assert.equal(await status(link), 403);
  await server.stop();
});

// La vitesse, en unités par tick, d'un microbe déjà à l'écran.
const microbeSpeed = () => evaluate(`(async () => {
  const seen = () => ({ tick: probe.drawing.tick, all: probe.drawing.shapes.filter((shape) => shape.color === '#7bc043') });
  const before = seen();
  await new Promise((done) => setTimeout(done, 200));
  const after = seen();
  const microbe = before.all[0];
  const later = after.all.find((shape) => shape.object_id === microbe?.object_id);
  return later && (later.y - microbe.y) / 65536 / (after.tick - before.tick);
})()`);

test('under hglob dev, the running playthrough follows the settings, and the page a relaunch', async () => {
  assert.doesNotMatch(await readFile(join(ROOT, site, 'index.html'), 'utf8'), /EventSource|window\.applySettings/, 'rien de tel dans le jeu publié');
  const original = (await readFile(join(ROOT, GAME, 'reglages.toml'), 'utf8')).replace(/^vie = 3 +#.*$/m, 'vie = 100');
  const copy = await copyWith('live', original);
  const file = join(copy, GAME, 'reglages.toml');
  const withSpeed = (speed) => writeFile(file, original.replace(/^vitesse = 1\.5 /m, `vitesse = ${speed} `));
  await withSpeed('1.5');
  await mkdir(join(dir, 'live-config', 'hglob'), { recursive: true });
  await writeFile(join(dir, 'live-config', 'hglob', 'config.toml'), `port = ${await freePort()}\n`);
  let server = await dev(copy, 'live-config');
  const [link] = server.links;
  await send('Page.navigate', { url: `${link}?seed=1&hashes` });
  await until('window.probe?.drawing?.shapes.some((shape) => shape.color === "#7bc043")');
  assert.equal(await microbeSpeed(), 1.5);

  await withSpeed('0.5');
  await sleep(1000);
  assert.equal(await microbeSpeed(), 0.5, 'un microbe déjà là suit le réglage');

  await withSpeed('999');
  await until('document.querySelector("pre")?.hidden === false');
  assert.match(await evaluate('document.querySelector("pre").textContent'), /microbe\.vitesse : valeur refusée/);
  assert.equal(await microbeSpeed(), 0.5, 'la partie garde ses derniers réglages valides');
  assert.match(await (await fetch(`${link}reglages.toml`)).text(), /^vitesse = 0\.5 /m);

  await withSpeed('2.0');
  await until('document.querySelector("pre").hidden');
  await sleep(100);
  assert.equal(await microbeSpeed(), 2);
  assert.equal(await evaluate('probe.starts'), 1, 'sans relancer la partie');
  const replay = await assertSameReplay(copy);
  assert.equal(replay.changes.length, 2, 'le réglage refusé n’y est pas');

  // Le panneau d'un objet désigné suit aussi, la partie restant en pause.
  await press('KeyP', 80);
  const microbe = await evaluate('(({ x, y }) => ({ x: x / 65536, y: y / 65536 }))(probe.drawing.shapes.find((s) => s.color === "#7bc043" && s.y > 0))');
  await click(await onScreen(microbe.x, microbe.y));
  assert.match(await panel(), /microbe\.vitesse = 2\n/);
  await withSpeed('3.5');
  await until('document.querySelector("aside").textContent.includes("microbe.vitesse = 3.5")');
  await press('KeyP', 80);

  await evaluate('window.before = true');
  await server.stop();
  server = await dev(copy, 'live-config');
  await until('!window.before && window.probe?.drawing?.tick > 0', 30000);
  assert.equal(await evaluate('probe.starts'), 1);
  await server.stop();
  assert.deepEqual(errors, []);
});

test('a game hglob new creates runs, builds and plays as it is', async () => {
  const copy = await copyWith('new', await readFile(join(ROOT, GAME, 'reglages.toml'), 'utf8'));
  const json = (...args) => JSON.parse(execFileSync(hglob, [...args, '--json'], { cwd: copy, encoding: 'utf8' }));
  assert.deepEqual(json('new', 'essai'), { game: 'games/essai' });
  assert.equal(json('run', 'games/essai', '--seed', '1', '--ticks', '60').ticks, 60);
  assert.ok((await stat(join(copy, json('build', 'games/essai').site, 'jeu.wasm'))).size > 0);

  await mkdir(join(dir, 'new-config', 'hglob'), { recursive: true });
  await writeFile(join(dir, 'new-config', 'hglob', 'config.toml'), `port = ${await freePort()}\n`);
  const server = await dev(copy, 'new-config', 'games/essai');
  await send('Page.navigate', { url: `${server.links[0]}?seed=5` });
  await until('location.search === "?seed=5" && window.probe?.drawing?.tick > 0');
  // Mener le pion sur la cible la ramasse : une autre arrive.
  const target = await evaluate('probe.drawing.shapes[0]');
  await mouse('mouseMoved', await onScreen(target.x / ONE, target.y / ONE));
  await until(`probe.drawing.shapes[0].object_id !== ${target.object_id}`);
  await assertSameHash(copy, 'games/essai');
  await server.stop();
  assert.deepEqual(errors, []);
});

// `hglob wait` ou `hglob send`, lancés à côté de la page comme par un agent.
function agent(cwd, config, ...args) {
  const child = spawn(hglob, [...args, '--json'], { cwd, env: { ...process.env, XDG_CONFIG_HOME: join(dir, config) } });
  devs.add(child);
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  const done = new Promise((resolve) => child.on('close', (code) => { devs.delete(child); resolve({ code, out: JSON.parse(out) }); }));
  return { done, stop: () => child.kill() };
}
const box = (selector = '') => `document.querySelector("form${selector}")`;
const shown = () => evaluate(`!${box()}.offsetHeight ? null : ${box(' [role=status]')}?.textContent ?? ''`);
const saysBox = (text) => until(`${box(' [role=status]')}?.textContent.includes(${JSON.stringify(text)})`);
async function pressBox(label) {
  const at = await evaluate(`(() => { const b = [...document.querySelectorAll("form button")].find((b) => b.textContent === ${JSON.stringify(label)});
    const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  await click(at);
}
// Met en pause, désigne Leuko et dit `phrase`.
async function say(phrase) {
  await press('KeyP', 80);
  const leuko = await player();
  await click(await onScreen(leuko.x, leuko.y));
  await click(await evaluate(`(() => { const r = ${box(' input')}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`));
  await send('Input.insertText', { text: phrase });
  await pressBox('Envoyer');
}
const state = () => evaluate('({ hash: probe.hash(), tick: probe.drawing.tick })');

test('the whole loop: a request, versions played from the same moment, then one kept', async () => {
  assert.doesNotMatch(await readFile(join(ROOT, site, 'index.html'), 'utf8'), /demandes|createElement\('form'\)/, 'rien de la boucle dans le jeu publié');
  const original = (await readFile(join(ROOT, GAME, 'reglages.toml'), 'utf8')).replace(/^vie = 3(?= .*tirs)/m, 'vie = 1').replace(/^vie = 3 +#.*$/m, 'vie = 100');
  const copy = await copyWith('loop', original);
  const file = join(copy, GAME, 'reglages.toml');
  await mkdir(join(dir, 'loop-config', 'hglob'), { recursive: true });
  await writeFile(join(dir, 'loop-config', 'hglob', 'config.toml'), `port = ${await freePort()}\n`);

  // Avant tout lancement.
  for (const args of [['wait'], ['send', '1', '[]']]) {
    const absent = await agent(copy, 'loop-config', ...args).done;
    assert.equal(absent.out.error.code, 'dev_not_running', args[0]);
    assert.equal(absent.code, 1);
  }
  const server = await dev(copy, 'loop-config');
  await send('Page.navigate', { url: `${server.links[0]}?seed=1` });
  await until('window.probe?.drawing?.tick > 200');

  // Sans agent à l'écoute, puis abandon : la partie reprend où elle était.
  await say('trop mou');
  await saysBox('Aucun agent n’est à l’écoute');
  const stopped = await state();
  await writeFile(file, original.replace(/^cadence = 8 /m, 'cadence = 9 '));
  await sleep(600);
  assert.deepEqual(await state(), stopped, 'le changement du fichier attend la reprise');
  await pressBox('Abandonner');
  await until(`probe.drawing.tick > ${stopped.tick}`);
  assert.equal(await shown(), null);
  await writeFile(file, original);
  await sleep(500);

  // La demande attend le premier agent qui écoute ; un autre n'en reçoit rien.
  await say('trop lent');
  const pause = await state();
  const first = agent(copy, 'loop-config', 'wait');
  const delivered = await first.done;
  assert.equal(delivered.code, 0);
  const request = delivered.out;
  assert.equal(request.phrase, 'trop lent');
  assert.equal(request.object.name, 'Leuko');
  assert.deepEqual(request.object.settings.map((setting) => setting.path), ['leuko.vitesse', 'leuko.cadence', 'leuko.vie']);
  assert.equal(request.history[0].object_id, request.object.object_id);
  const run = JSON.parse(execFileSync(hglob, ['run', GAME, '--replay', '--json'], { cwd: copy, encoding: 'utf8', input: JSON.stringify(request.replay) }));
  assert.deepEqual({ hash: run.hash, tick: run.ticks }, pause, 'le replay va jusqu’à la pause');
  await saysBox('Un agent a reçu la demande');
  const second = agent(copy, 'loop-config', 'wait');
  await sleep(1200);

  // Une version invalide les refuse toutes.
  const answer = (versions, id = request.id) => agent(copy, 'loop-config', 'send', String(id), JSON.stringify(versions)).done;
  const versions = [{ name: 'Vif', settings: { 'leuko.vitesse': 9 } }, { name: 'Posé', settings: { 'leuko.vitesse': 2.5 } }];
  const refused = await answer([versions[0], { name: 'Cassé', settings: { 'leuko.vitesse': 999 } }]);
  assert.equal(refused.out.error.code, 'invalid_versions');
  assert.match(refused.out.error.message, /Cassé : leuko\.vitesse : valeur refusée/);
  assert.equal((await answer(versions, 99)).out.error.code, 'unknown_request');
  assert.match(await shown(), /Un agent a reçu/, 'rien n’est arrivé à la page');
  const sent = await answer(versions);
  assert.deepEqual(sent.out, { id: request.id, versions: 2 });
  assert.equal((await answer(versions)).out.error.code, 'request_answered');

  // Chaque version part du même moment, 2,5 secondes avant la pause, et attend qu'on la lance.
  await until(`[...document.querySelectorAll("form button")].some((b) => b.textContent === "Posé") && probe.drawing.tick === ${pause.tick - 150}`);
  const moment = await state();
  await sleep(300);
  assert.deepEqual(await state(), moment);
  assert.ok(await evaluate(`document.querySelector("canvas").getBoundingClientRect().bottom <= ${box()}.getBoundingClientRect().top`), 'la boîte ne cache rien du jeu');
  await click(await pauseButton());
  await until(`probe.drawing.tick > ${moment.tick + 30}`);
  await pressBox('Posé');
  await until(`probe.drawing.tick < ${moment.tick + 30}`);
  await pressBox('Rejouer');
  await until(`probe.drawing.tick < ${moment.tick + 30}`);
  // Une version finie repart d'elle-même du moment.
  await until('probe.drawing.over', 30000);
  await until(`!probe.drawing.over && probe.drawing.tick < ${moment.tick + 60}`);
  assert.equal(await readFile(file, 'utf8'), original, 'rien n’est écrit avant le choix');

  // Une écriture impossible laisse le choix ouvert.
  await chmod(join(copy, GAME), 0o555);
  await pressBox('Garder');
  await saysBox('Version non gardée');
  await chmod(join(copy, GAME), 0o755);
  const before = await state();
  await pressBox('Garder');
  await until(`!${box()}.offsetHeight && probe.drawing.tick > ${before.tick + 5}`);
  const kept = await readFile(file, 'utf8');
  assert.equal(kept, original.replace(/^vitesse = 5\.0 /m, 'vitesse = 2.5 '), 'seule la valeur change');
  await sleep(500);
  // La partie continue depuis le point joué : son replay se rejoue à l'identique.
  await press('KeyP', 80);
  const replay = await evaluate('({ replay: probe.replay(), hash: probe.hash() })');
  const rerun = JSON.parse(execFileSync(hglob, ['run', GAME, '--replay', '--json'], { cwd: copy, encoding: 'utf8', input: replay.replay }));
  assert.equal(rerun.hash, replay.hash);
  assert.ok(JSON.parse(replay.replay).changes.some((change) => change.tick === moment.tick), 'les réglages de la version, depuis le moment');
  await press('KeyP', 80);
  assert.equal((await answer(versions)).out.error.code, 'request_closed');

  // L'agent déjà à l'écoute reçoit la demande suivante ; abandonner après les versions rend la partie.
  await say('encore');
  const next = await second.done;
  assert.equal(next.out.phrase, 'encore');
  const again = await state();
  await answer(versions, next.out.id);
  await until(`probe.drawing.tick === ${Math.max(0, again.tick - 150)}`);
  await click(await pauseButton());
  await sleep(300);
  await pressBox('Abandonner');
  await until(`!${box()}.offsetHeight && probe.drawing.tick > ${again.tick}`);
  assert.equal(await readFile(file, 'utf8'), kept);
  await server.stop();
  assert.equal((await agent(copy, 'loop-config', 'wait').done).out.error.code, 'dev_not_running');
  assert.deepEqual(errors, []);
});

// Les versions à l'écran : leur tick, la position de Leuko et l'action reçue.
const versionsShown = () => evaluate(`[...probe.versions].map((h) => {
  const { tick, player_x, player_y } = probe.drawings.get(h);
  return { tick, x: player_x / 65536, y: player_y / 65536, action: probe.lastActions.get(h) };
})`);

test('the versions play all at once with the same actions, or one alone, and either way one can be kept', async () => {
  const original = (await readFile(join(ROOT, GAME, 'reglages.toml'), 'utf8')).replace(/^vie = 3 +#.*$/m, 'vie = 100');
  const copy = await copyWith('together', original);
  const file = join(copy, GAME, 'reglages.toml');
  await mkdir(join(dir, 'together-config', 'hglob'), { recursive: true });
  await writeFile(join(dir, 'together-config', 'hglob', 'config.toml'), `port = ${await freePort()}\n`);
  const server = await dev(copy, 'together-config');
  // Un écran d'ordinateur : après les tests au doigt, la fenêtre sans tête compterait pour un téléphone.
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${server.links[0]}?seed=1` });
  await until('window.probe?.drawing?.tick > 200');

  const answered = async (versions, before = async () => {}) => {
    await say('à comparer');
    await before();
    const { out } = await agent(copy, 'together-config', 'wait').done;
    assert.equal((await agent(copy, 'together-config', 'send', String(out.id), JSON.stringify(versions)).done).code, 0);
    await until(`[...document.querySelectorAll("form button")].some((b) => b.textContent === ${JSON.stringify(versions[0].name)})`);
    await sleep(200);
  };
  await answered([
    { name: 'Frêle', settings: { 'leuko.vitesse': 9, 'leuko.vie': 1 } },
    { name: 'Posé', settings: { 'leuko.vitesse': 2.5 } },
  ]);
  const start = await versionsShown();
  assert.equal(start.length, 2, 'toutes à la fois sur ordinateur');
  assert.equal(start[0].tick, start[1].tick);
  assert.deepEqual(await evaluate('[...painted.texts]'), ['Frêle', 'Posé'], 'chacune avec son nom');

  await click(await pauseButton());
  await key('keyDown', 'ArrowLeft', 37);
  await sleep(300);
  let [frail, calm] = await versionsShown();
  assert.equal(frail.action, calm.action, 'la même action');
  assert.ok(frail.x < calm.x - 20, `chacune à sa vitesse : ${frail.x}, ${calm.x}`);
  await key('keyUp', 'ArrowLeft', 37);

  // La version qui finit repart du moment, l'autre continue.
  await until(`[...probe.versions].some((h) => probe.drawings.get(h).over)`, 30000);
  const ended = (await versionsShown())[1].tick;
  await until(`(() => { const [a, b] = [...probe.versions].map((h) => probe.drawings.get(h)); return a.tick !== b.tick && [a, b].some((d) => d.tick < ${start[0].tick + 30}); })()`);
  assert.ok((await versionsShown()).some((version) => version.tick > ended), 'l’autre ne s’arrête pas');

  // Une seule en grand, puis toutes : chaque fois depuis le moment.
  await sleep(500);
  await pressBox('Posé');
  await until(`probe.versions.size === 1 && probe.drawing.tick < ${start[0].tick + 30}`);
  await until(`probe.drawing.tick > ${start[0].tick + 30}`);
  await pressBox('Toutes');
  await until(`probe.versions.size === 2 && [...probe.versions].every((h) => probe.drawings.get(h).tick < ${start[0].tick + 30})`);

  // Finie pendant que la page est cachée, une version repart en pause.
  await pressBox('Frêle');
  await until('probe.versions.size === 1 && probe.drawing.over', 30000);
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  await until('document.hidden');
  await sleep(1500);
  await send('Target.closeTarget', { targetId });
  await send('Page.bringToFront');
  await until('!document.hidden');
  await sleep(500);
  assert.equal(await paused(), true);
  await pressBox('Toutes');

  // La souris mène dans la colonne qu'elle survole : le même point du jeu, quelle que soit la colonne.
  const column = (index) => evaluate(`(() => {
    const c = document.querySelector("canvas").getBoundingClientRect(), w = c.width / 2, s = Math.min(w / 360, c.height / 640);
    return { x: ${index} * w + (w - 360 * s) / 2 + 100 * s, y: (c.height - 640 * s) / 2 + 500 * s };
  })()`);
  await mouse('mouseMoved', await column(1));
  await until(`[...probe.versions].some((h) => Math.abs(probe.drawings.get(h).player_x / 65536 - 100) < 2)`);

  // Garder depuis les deux à la fois : la partie continue du point où cette version a été jouée.
  await pressBox('Garder Posé');
  await until(`!${box()}.offsetHeight && probe.versions.size === 1`);
  const kept = await evaluate('probe.drawing.tick');
  await until(`probe.drawing.tick > ${kept + 5}`);
  assert.equal(await readFile(file, 'utf8'), original.replace(/^vitesse = 5\.0 /m, 'vitesse = 2.5 '));
  assert.equal(await evaluate('probe.replay().includes("vitesse = 2.5")'), true);

  // Sur téléphone, une seule d'abord.
  await answered([{ name: 'Un', settings: { 'leuko.vitesse': 4 } }, { name: 'Deux', settings: { 'leuko.vitesse': 6 } }], async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true });
    // La version gardée est devenue la partie en cours.
    await evaluate('probe.versions.clear()');
  });
  assert.equal((await versionsShown()).length, 1);
  await pressBox('Toutes');
  await until('probe.versions.size === 2');
  await pressBox('Abandonner');
  await until(`!${box()}.offsetHeight && probe.versions.size === 0`);
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Emulation.clearDeviceMetricsOverride');
  await server.stop();
  assert.deepEqual(errors, []);
});
