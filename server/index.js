import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createStorage } from './storage.js';
import { createUpstream } from './upstream.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public', import.meta.url));
const VERSION = createRequire(import.meta.url)('../package.json').version;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
};
const DEFAULT_DISPLAY = { scale: 1, margin: 0, offsetX: 0, offsetY: 0, muted: false };
const LIMITS = { scale: [0.5, 2], margin: [0, 10], offsetX: [-10, 10], offsetY: [-10, 10] };
const log = (level, msg, fields) => process.env.LOG_LEVEL !== 'silent'
  && process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields })}\n`);

export function createKairos({ dataDir = process.env.APPDATA_DIR || '/appdata', env = process.env, timing } = {}) {
  const storage = createStorage(dataDir);
  const upstream = createUpstream({ storage, env, version: VERSION, timing });
  let display = { ...DEFAULT_DISPLAY, ...storage.read('display.json', {}) };
  const streams = new Set();
  const pin = env.KAIROS_PIN || '';
  let failures = [];

  const state = () => ({ ...upstream.snapshot(), display, pinRequired: Boolean(pin), serverTime: Date.now() });
  const sse = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const broadcast = (event, data) => { for (const res of streams) sse(res, event, data); };
  upstream.events.on('state', () => broadcast('state', state()));
  upstream.events.on('command', (msg) => broadcast('command', msg));
  let last = '';
  upstream.events.on('state', (s) => {
    if (s.status !== last) log('info', 'status', { status: (last = s.status), problem: s.problem || undefined });
  });
  const keepAlive = setInterval(() => broadcast('ping', {}), 15000);
  keepAlive.unref();

  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const fail = (status, message) => Object.assign(new Error(message), { status });

  async function readBody(req) {
    // Requiring JSON forces a CORS preflight, which is never granted, so other sites cannot post here.
    if (!String(req.headers['content-type']).startsWith('application/json')) throw fail(415, 'JSON required');
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) throw fail(403, 'Cross-origin request blocked');
    let text = '';
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 4096) throw fail(413, 'Request too large');
    }
    try {
      const body = JSON.parse(text || '{}');
      if (body && typeof body === 'object') return body;
    } catch { /* handled below */ }
    throw fail(400, 'Invalid JSON');
  }

  /** Protects connection changes when KAIROS_PIN is set. */
  function checkPin(body) {
    if (!pin) return;
    failures = failures.filter((t) => t > Date.now() - 600000);
    if (failures.length >= 10) throw fail(429, 'Too many wrong PINs. Wait ten minutes.');
    const given = crypto.createHash('sha256').update(String(body.pin || '')).digest();
    if (!crypto.timingSafeEqual(given, crypto.createHash('sha256').update(pin).digest())) {
      failures.push(Date.now());
      throw fail(403, 'Wrong PIN');
    }
  }

  const actions = {
    pair: async (body) => { checkPin(body); await upstream.startPairing(body.url); },
    cancel: async () => upstream.cancelPairing(),
    token: async (body) => { checkPin(body); await upstream.useToken(body.token, body.url); },
    unpair: async (body) => { checkPin(body); upstream.unpair(); },
    viewport: async (body) => upstream.setViewport(String(body.viewport)),
    display: async (body) => {
      const next = { ...display };
      for (const [key, [min, max]] of Object.entries(LIMITS)) {
        if (Number.isFinite(body[key])) next[key] = Math.min(max, Math.max(min, body[key]));
      }
      if (typeof body.muted === 'boolean') next.muted = body.muted;
      display = next;
      storage.write('display.json', display);
      broadcast('state', state());
    },
  };

  /** Streams uploaded backgrounds, logos and chimes through, so the screen only talks to Kairos. */
  async function proxyAsset(res, kind, name) {
    const target = upstream.assetUrl(kind, name);
    const remote = target && await fetch(target, { signal: AbortSignal.timeout(10000), redirect: 'error' }).catch(() => null);
    if (!remote?.ok) return send(res, 404, { error: 'Not found' });
    const data = Buffer.from(await remote.arrayBuffer());
    res.writeHead(200, { 'content-type': remote.headers.get('content-type') || 'application/octet-stream', 'cache-control': 'max-age=86400' });
    res.end(data);
  }

  async function handle(req, res) {
    res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'");
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    const { pathname } = new URL(req.url, 'http://localhost');

    if (req.method === 'POST' && pathname.startsWith('/local/')) {
      const action = pathname.slice('/local/'.length);
      if (!Object.hasOwn(actions, action)) return send(res, 404, { error: 'Not found' });
      await actions[action](await readBody(req));
      return send(res, 200, state());
    }
    if (req.method !== 'GET') return send(res, 405, { error: 'Method not allowed' });
    if (pathname === '/healthz') {
      const ok = storage.healthy();
      return send(res, ok ? 200 : 503, { status: ok ? 'ok' : 'degraded', chronos: upstream.snapshot().status });
    }
    if (pathname === '/local/time') return send(res, 200, { t: Date.now() });
    if (pathname === '/local/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return sse(res, 'state', state());
    }
    const asset = /^\/assets\/(backgrounds|logos|chimes)\/([A-Za-z0-9_-]+\.[a-z0-9]{2,4})$/.exec(pathname);
    if (asset) return proxyAsset(res, asset[1], asset[2]);

    const file = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      return send(res, 404, { error: 'Not found' });
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!err.status) log('error', 'request failed', { error: err.message });
      if (!res.headersSent) send(res, err.status || 500, { error: err.status ? err.message : 'Internal error' });
      else res.end();
    });
  });

  async function close() {
    clearInterval(keepAlive);
    upstream.stop();
    for (const res of streams) res.end();
    if (server.listening) {
      const done = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await done;
    }
  }

  return { server, upstream, start: () => upstream.start(), close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT) || 8090;
  const kairos = createKairos();
  kairos.server.listen(port, () => {
    log('info', 'listening', { port, version: VERSION });
    kairos.start();
  });
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, async () => {
      await kairos.close();
      process.exit(0);
    });
  }
}
