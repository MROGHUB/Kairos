import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { createKairos } from '../server/index.js';
import { normalizeUrl } from '../server/upstream.js';

process.env.LOG_LEVEL = 'silent';
const TOKEN = `krs_${'a'.repeat(43)}`;
const CONFIG = { name: 'Unit', profile: { mode: 'clock' } };
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'kairos-'));
const until = async (check) => {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('condition not met');
};

/** A minimal stand-in for Chronos, implementing protocol 1. */
async function fakeChronos(t) {
  const fake = { claimed: false, valid: true, hellos: [], sockets: new Set() };
  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/api/meta') return reply(200, { name: 'Chronos' });
    if (req.url === '/api/pair/request') return reply(201, { pairingId: 'p', secret: 's', code: '123456', qr: 'data:image/png;base64,AA==' });
    if (req.url === '/api/pair/status') return reply(200, fake.claimed ? { status: 'claimed', token: TOKEN } : { status: 'pending' });
    if (req.url === '/api/kairos/state') {
      return fake.valid && req.headers.authorization === `Bearer ${TOKEN}` ? reply(200, { config: CONFIG }) : reply(401, {});
    }
    reply(404, {});
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => {
    if (req.headers['sec-websocket-protocol'] !== `chronos.token.${TOKEN}` || !fake.valid) return ws.close(4001);
    fake.sockets.add(ws);
    ws.on('message', (data) => {
      const msg = JSON.parse(data);
      if (msg.type === 'hello') fake.hellos.push(msg);
      if (msg.type === 'time') ws.send(JSON.stringify({ type: 'time', t0: msg.t0, t1: Date.now() + 5000, t2: Date.now() + 5000 }));
    });
    ws.send(JSON.stringify({ type: 'config', config: CONFIG }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    for (const ws of wss.clients) ws.terminate();
    server.closeAllConnections();
    server.close();
  });
  fake.url = `http://127.0.0.1:${server.address().port}`;
  return fake;
}

async function start(t, { dataDir = tempDir(), env = {} } = {}) {
  const kairos = createKairos({ dataDir, env, timing: { pollMs: 30, syncMs: 100 } });
  await new Promise((r) => kairos.server.listen(0, '127.0.0.1', r));
  kairos.start();
  t.after(() => kairos.close());
  const base = `http://127.0.0.1:${kairos.server.address().port}`;
  const post = async (action, body = {}, headers = {}) => {
    const res = await fetch(`${base}/local/${action}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  return { ...kairos, base, post, dataDir, state: () => kairos.upstream.snapshot() };
}

test('address handling', () => {
  assert.equal(normalizeUrl('192.168.1.10:8080/'), 'http://192.168.1.10:8080');
  assert.equal(normalizeUrl(''), '');
  assert.throws(() => normalizeUrl('file:///etc/passwd'));
});

test('serves the screen and health, and refuses traversal and cross-site posts', async (t) => {
  const k = await start(t);
  assert.match(await (await fetch(k.base)).text(), /Kairos/);
  assert.equal((await (await fetch(`${k.base}/healthz`)).json()).status, 'ok');
  assert.equal((await fetch(`${k.base}/..%2fpackage.json`)).status, 404);
  assert.equal((await k.post('unpair', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(`${k.base}/local/unpair`, { method: 'POST', body: '{}' })).status, 415);
});

test('pairs by code, syncs time, survives restart and unpairs', async (t) => {
  const chronos = await fakeChronos(t);
  const k = await start(t);
  assert.equal(k.state().status, 'unconfigured');
  assert.equal((await k.post('pair', { url: chronos.url })).data.pairing.code, '123456');
  chronos.claimed = true;
  await until(() => k.state().status === 'online' && k.state().config);
  await until(() => Math.abs(k.state().offset - 5000) < 500);
  await k.post('viewport', { viewport: '1920x1080' });
  await until(() => chronos.hellos.some((h) => h.viewport === '1920x1080' && h.version === '1.0.0'));
  assert.doesNotMatch(await (await fetch(`${k.base}/local/time`)).text(), /krs_/);
  assert.equal(JSON.stringify(k.state()).includes(TOKEN), false);
  await k.close();

  const again = await start(t, { dataDir: k.dataDir });
  await until(() => again.state().status === 'online');
  assert.equal((await again.post('unpair')).data.status, 'unpaired');
});

test('connects with a token; deletion in Chronos returns to setup', async (t) => {
  const chronos = await fakeChronos(t);
  const k = await start(t);
  assert.equal((await k.post('token', { url: chronos.url, token: 'nope' })).status, 400);
  assert.equal((await k.post('token', { url: chronos.url, token: `krs_${'b'.repeat(43)}` })).status, 401);
  assert.equal((await k.post('token', { url: chronos.url, token: TOKEN })).status, 200);
  await until(() => k.state().status === 'online');
  for (const ws of chronos.sockets) ws.close(4004);
  await until(() => k.state().status === 'unpaired');
  assert.match(k.state().problem, /deleted/);
});

test('PIN protects connection changes; screen settings are clamped and saved', async (t) => {
  const chronos = await fakeChronos(t);
  const k = await start(t, { env: { KAIROS_PIN: '4321' } });
  assert.equal((await k.post('pair', { url: chronos.url, pin: '0000' })).status, 403);
  assert.equal((await k.post('pair', { url: chronos.url, pin: '4321' })).status, 200);
  assert.equal((await k.post('display', { scale: 9, margin: 2 })).data.display.scale, 2);
  assert.equal(JSON.parse(fs.readFileSync(path.join(k.dataDir, 'display.json'))).margin, 2);
});
