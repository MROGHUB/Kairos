// The connection to Chronos: pairing, the live WebSocket (protocol 1) and clock sync.
import { EventEmitter } from 'node:events';
import { ntpSample, bestOffset, monotonicNow } from '../public/js/time-engine.js';

export function normalizeUrl(value) {
  let text = String(value || '').trim();
  if (!text) return '';
  if (!/^[a-z]+:\/\//i.test(text)) text = `http://${text}`;
  const url = new URL(text);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Use an http or https address');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

const userError = (message, status = 400) => Object.assign(new Error(message), { status });

export function createUpstream({ storage, env = process.env, version, timing = {} }) {
  const { pollMs = 3000, syncMs = 10000, deadMs = 35000, maxRetryMs = 30000 } = timing;
  const events = new EventEmitter();
  events.setMaxListeners(100);

  const saved = storage.read('kairos.json', {});
  const lockedUrl = normalizeUrl(env.CHRONOS_URL);
  const lockedToken = (env.KAIROS_TOKEN || '').trim();
  let url = lockedUrl || saved.url || '';
  let token = lockedToken || saved.token || '';
  let config = token ? storage.read('config.json', null) : null;
  let status = 'unconfigured';
  let pairing = null;
  let problem = '';
  let offset = 0;
  let samples = [];
  let socket = null;
  let viewport = '';
  let retry = 1000;
  let generation = 0; // invalidates timers and callbacks from a previous connection
  const timers = new Set();

  const later = (fn, ms) => {
    const gen = generation;
    const t = setTimeout(() => {
      timers.delete(t);
      if (gen === generation) fn();
    }, ms);
    timers.add(t);
  };

  const snapshot = () => ({
    status, url, problem, config, offset, version,
    pairing: pairing && { code: pairing.code, qr: pairing.qr },
    locked: { url: Boolean(lockedUrl), token: Boolean(lockedToken) },
  });
  const publish = () => events.emit('state', snapshot());
  const set = (next, message = '') => {
    status = next;
    problem = message;
    publish();
  };

  const persist = () => storage.write('kairos.json', { url, token: lockedToken ? '' : token });

  async function call(path, body, auth) {
    let res;
    try {
      res = await fetch(`${url}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { ...(body && { 'content-type': 'application/json' }), ...(auth && { authorization: `Bearer ${auth}` }) },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      });
    } catch {
      throw userError(`Cannot reach Chronos at ${url}`, 502);
    }
    if (res.status === 401) throw userError('Chronos rejected the token', 401);
    if (!res.ok) throw userError(`Chronos answered ${res.status}`, 502);
    try {
      return await res.json();
    } catch {
      throw userError('That address is not a Chronos server', 502);
    }
  }

  function stop() {
    generation += 1;
    for (const t of timers) clearTimeout(t);
    timers.clear();
    pairing = null;
    const old = socket;
    socket = null;
    old?.close();
  }

  function forget(message) {
    stop();
    token = '';
    config = null;
    storage.remove('config.json');
    persist();
    set(url ? 'unpaired' : 'unconfigured', message);
  }

  const send = (msg) => { if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg)); };
  const hello = () => send({ type: 'hello', version, ...(viewport && { viewport }) });

  function connect() {
    stop();
    if (!url) return set('unconfigured');
    if (!token) return set('unpaired');
    const gen = generation;
    set(config ? 'offline' : 'connecting', problem);
    const target = new URL(`${url}/ws?client=kairos`);
    target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(target, [`chronos.token.${token}`]);
    socket = ws;
    let heard = Date.now();
    let finished = false;

    const ping = () => {
      if (Date.now() - heard > deadMs) return ended(1006);
      send({ type: 'time', t0: monotonicNow() });
      later(ping, syncMs);
    };

    async function ended(code) {
      if (finished || gen !== generation) return;
      finished = true;
      if (code === 4004) return forget('This client was deleted in Chronos');
      if (code === 4001) return forget('The token was replaced in Chronos');
      socket = null;
      ws.close();
      set('offline', `Waiting for Chronos at ${url}`);
      // A refused upgrade looks like a network error, so ask over HTTP whether the token still works.
      try {
        await call('/api/kairos/state', null, token);
      } catch (err) {
        if (gen !== generation) return;
        if (err.status === 401) return forget('Chronos no longer accepts this token');
      }
      if (gen !== generation) return;
      later(connect, retry + Math.random() * 500);
      retry = Math.min(retry * 2, maxRetryMs);
    }

    ws.addEventListener('open', () => {
      if (gen !== generation) return ws.close();
      retry = 1000;
      samples = [];
      hello();
      for (let i = 0; i < 4; i += 1) later(() => send({ type: 'time', t0: monotonicNow() }), i * 200);
      later(ping, syncMs);
      set('online');
    });
    ws.addEventListener('message', (event) => {
      if (gen !== generation) return;
      heard = Date.now();
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.type === 'time') {
        samples.push(ntpSample(msg.t0, msg.t1, msg.t2, monotonicNow()));
        samples = samples.slice(-12);
        const next = bestOffset(samples);
        if (Math.abs(next - offset) > 5) {
          offset = next;
          publish();
        }
      } else if (msg.type === 'config') {
        config = msg.config;
        storage.write('config.json', config);
        publish();
      } else if (['ring', 'identify', 'reload'].includes(msg.type)) events.emit('command', msg);
    });
    ws.addEventListener('close', (event) => ended(event.code));
    ws.addEventListener('error', () => ended(1006));
    // Covers a connection attempt that never completes.
    later(() => { if (ws.readyState !== WebSocket.OPEN) ended(1006); }, 10000);
  }

  function setUrl(value) {
    if (lockedUrl) throw userError('The address is set by CHRONOS_URL', 409);
    let next;
    try { next = normalizeUrl(value); } catch { throw userError('Enter a valid Chronos address'); }
    if (!next) throw userError('Enter the Chronos address');
    return next;
  }

  async function useAddress(value) {
    if (value === undefined || value === '' || lockedUrl) {
      if (!url) throw userError('Enter the Chronos address');
      return;
    }
    const previous = url;
    url = setUrl(value);
    try {
      await call('/api/meta');
    } catch (err) {
      url = previous;
      throw err;
    }
  }

  /** Method 1: show a 6-digit code and wait for an admin to claim it in Chronos. */
  async function startPairing(address) {
    if (token) throw userError('Already paired. Unpair first.', 409);
    await useAddress(address);
    stop();
    persist();
    const gen = generation;
    const request = await call('/api/pair/request', { client: 'kairos' });
    if (gen !== generation) return;
    pairing = request;
    set('pairing');
    const poll = async () => {
      try {
        const result = await call('/api/pair/status', { pairingId: request.pairingId, secret: request.secret });
        if (gen !== generation) return;
        if (result.status === 'claimed' && result.token) {
          token = result.token;
          persist();
          return connect();
        }
        if (result.status === 'expired') return startPairing().catch((err) => set('unpaired', err.message));
      } catch {
        // Keep polling through a Chronos restart.
      }
      later(poll, pollMs);
    };
    later(poll, pollMs);
  }

  /** Method 2: a token issued under Devices & Casts in Chronos. */
  async function useToken(value, address) {
    if (lockedToken) throw userError('The token is set by KAIROS_TOKEN', 409);
    const next = String(value || '').trim();
    if (!/^krs_[A-Za-z0-9_-]{20,}$/.test(next)) throw userError('Tokens start with krs_');
    await useAddress(address);
    const result = await call('/api/kairos/state', null, next);
    token = next;
    config = result.config;
    persist();
    storage.write('config.json', config);
    connect();
  }

  function unpair() {
    if (lockedToken) throw userError('Remove KAIROS_TOKEN to unpair', 409);
    forget('');
  }

  return {
    events, snapshot, startPairing, useToken, unpair,
    cancelPairing: () => { if (status === 'pairing') { stop(); set('unpaired'); } },
    start: connect,
    stop,
    setViewport: (value) => {
      if (/^\d{2,5}x\d{2,5}$/.test(value) && value !== viewport) {
        viewport = value;
        hello();
      }
    },
    assetUrl: (kind, name) => url && `${url}/assets/${kind}/${name}`,
  };
}
