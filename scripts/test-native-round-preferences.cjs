// Exercise the real Electron IPC load code through a fake pipe, never spawn a game.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const source = fs.readFileSync(path.join(__dirname, '../app/native-round.js'), 'utf8');

function fakeNative(t, platform) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openvaim-native-prefs-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const ipc = new EventEmitter();
  const handlers = new Map(), sent = [];
  ipc.handle = (channel, fn) => handlers.set(channel, fn);
  const win = { getNativeWindowHandle: () => Buffer.alloc(8), isDestroyed: () => false, show() {}, focus() {}, webContents: { send() {} } };
  const app = Object.assign(new EventEmitter(), { getPath: () => root, isPackaged: false });
  let connect, spawnedWith, socket;
  const createServer = cb => {
    connect = cb;
    return Object.assign(new EventEmitter(), { listen(name, fn) { fn(); }, close() {} });
  };
  const spawn = kind => (exe, args) => {
    spawnedWith = kind;
    const child = Object.assign(new EventEmitter(), { exitCode: null, kill() {} });
    socket = Object.assign(new EventEmitter(), { setEncoding() {}, write(data) { sent.push(JSON.parse(data)); } });
    connect(socket);
    socket.emit('data', '{"type":"hello"}\n');
    return child;
  };
  const deps = {
    electron: { app }, fs, path, net: { createServer },
    child_process: { spawn: spawn('win32') },
    './mac-engine': { createServer, available: () => true, spawnEngine: spawn('wine') },
    './run-look.js': require('../app/run-look.js'), './custom-skins.js': { current: () => ({ env: {} }) },
  };
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module, __dirname: root, require: key => deps[key],
    setTimeout: () => 1, clearTimeout() {},
    process: { platform, pid: 123, env: { AIM_NATIVE_EXE: process.execPath } },
  });
  const groups = [{ actors: ['bot1'], crouchable: true }, { actors: ['bot2'], keepLook: true }, null];
  const api = module.exports.register({
    app, ipcMain: ipc, getWindow: () => win, appId: 'test',
    itemFor: () => null,
    shuffleFor: code => code === 'fixture' ? { agentCount: 9, crouch: 1, groups } : undefined,
  });
  const event = { sender: win.webContents };
  return {
    load: (doc, storage, code = 'fixture') => handlers.get('aim:native:load')(event, doc, { shareCode: code }, storage),
    watch: w => api.watch(w),
    lastRun: code => api.lastRun(code),
    receive: msg => socket.emit('data', JSON.stringify(msg) + '\n'),
    replay: storage => ipc.emit('aim:native:cmd', event, 'replay', storage),
    prepare: () => handlers.get('aim:native:prepare-skin')(event, 'vandal', {'es-vandal-skin': 'prime-vandal'}),
    resume: storage => ipc.emit('aim:native:cmd', event, 'resume', storage),
    get last() { return sent.at(-1); },
    get backend() { return spawnedWith; },
  };
}

for (const platform of ['win32', 'darwin']) {
  test('Native host settings and appearance shuffle retain picks on ' + platform, async t => {
    const host = fakeNative(t, platform);
    const actors = [
      { id: 'bot1', body: { weapon: 'warden', look: 'jett', motion: 'crouch' } },
      { id: 'bot2', body: { weapon: 'bandit', look: 'chamber' } },
    ];
    const storage = { 'aim-agent': 'neon', 'aim-native-agent': 'smonk', 'al-audio-mix-v1': '{"world":40,"kill":70}' };
    assert.equal((await host.load({ actors, rules: {} }, storage)).ok, true);
    assert.equal(host.backend, platform === 'darwin' ? 'wine' : 'win32');
    assert.equal(host.last.storage['aim-agent'], 'smonk');
    assert.equal(host.last.storage['al-audio-mix-v1'], storage['al-audio-mix-v1']);
    assert.equal(storage['aim-agent'], 'neon'); // Web preference is never overwritten.
    const doc = host.last.drill.scene.doc;
    assert.deepEqual(doc.actors, actors); // already picked weapons/crouch remain intact
    assert.deepEqual(doc.aimShuffle, {
      agentCount: 8,
      groups: [
        { actors: ['bot1'], keepLook: false, keepWeapon: true },
        { actors: ['bot2'], keepLook: true, keepWeapon: true },
      ],
    });
    assert.equal((await host.load({ actors, rules: { lockAgent: 'chamber' } }, storage)).ok, true);
    assert.equal(host.last.storage['aim-agent'], 'chamber');
    host.resume(storage);
    assert.equal(host.last.storage['aim-agent'], 'chamber');
  });
}

test('Watch applies the recorded loadout on load, resume and replay; new play restores the viewer', async t => {
  const h = fakeNative(t, 'win32');
  const code = 'aabbccddeeff1234', doc = { rules: {} };
  const storage = {'aim-agent': 'neon', 'aim-native-agent': 'smonk',
    'es-vandal-skin': 'prime-vandal', 'es-ghost-skin': 'smite-ghost',
    'es-prelude-chroma': 'white', 'es-skin-levels': '{"prime-vandal":4}', 'privacy': 'local'};
  h.watch({ code, file: 'watch.json', agent: 'jett', look: {
    skins: { vandal: 'prelude-vandal-blue', ghost: 'default', 'made-up': 'other', phantom: '../../bad' },
    levels: {'prelude-vandal': 2, 'evil/': 2, 'prime-vandal': -1},
  } });
  assert.equal((await h.load(doc, storage, code)).ok, true);
  function check() {
    assert.equal(h.last.storage['aim-agent'], 'jett');
    assert.equal(h.last.storage['es-vandal-skin'], 'prelude-vandal');
    assert.equal(h.last.storage['es-prelude-chroma'], 'blue');
    assert.equal(h.last.storage['es-ghost-skin'], 'default');
    assert.equal(h.last.storage['es-phantom-skin'], 'default');
    assert.equal(h.last.storage['es-made-up-skin'], undefined);
    assert.deepEqual(JSON.parse(h.last.storage['es-skin-levels']), {'prelude-vandal':2});
  }
  check();
  h.receive({ type:'paused', reason:'focus' });
  assert.equal(await h.prepare(), false);
  h.resume(storage); check();
  h.replay(storage); check();
  assert.equal(storage['es-vandal-skin'], 'prime-vandal');
  assert.equal((await h.load(doc, storage, code)).ok,true);
  assert.equal(h.last.storage['aim-agent'], 'smonk');
  assert.equal(h.last.storage['es-vandal-skin'], 'prime-vandal');
  assert.equal(h.last.storage['es-ghost-skin'], 'smite-ghost');
});

test('Run appearance contains only bounded cosmetic data; older Watch keeps viewer cosmetics and agent', async t => {
  const h = fakeNative(t, 'win32');
  const code = 'aabbccddeeff1234', doc = { rules: {} };
  const storage = {'aim-agent':'neon','es-vandal-skin':'prelude-vandal','es-prelude-chroma':'green',
    'es-ghost-skin':'default','es-skin-levels':'{"prelude-vandal":3,"bad":100}', 'privacy':'secret'};
  await h.load(doc, storage, code);
  const file = 'run-' + code + '-123.json';
  h.receive({type:'result',runFile:file});
  const run = h.lastRun(code);
  assert.equal(run.file, file);
  assert.deepEqual(JSON.parse(JSON.stringify(run.look)), {skins:{vandal:'prelude-vandal-green'},levels:{'prelude-vandal':3}});
  h.watch({code,file:'old-watch.json',agent:'jett'});
  await h.load(doc,storage,code);
  assert.equal(h.last.storage['es-vandal-skin'],'prelude-vandal');
  h.resume(storage);
  assert.equal(h.last.storage['aim-agent'],'jett');
  h.receive({type:'result',runFile:'run-'+code+'-456.json',watch:{verified:true}});
  assert.equal(h.lastRun(code).file,file);
});
