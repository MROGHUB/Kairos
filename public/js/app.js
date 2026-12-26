import { createFace } from './modules/clock.js';
import { ntpSample, bestOffset, monotonicNow, zonedParts, inWindow } from './time-engine.js';
import { playChime, unlockAudio, audioLocked } from './audio.js';
import { toast, guard } from './ui.js';

const $ = (id) => document.getElementById(id);
let state = null;
let face = null;
let shown = '';
let localOffset = 0; // this browser to the Kairos server
let offlineSince = null;
let wakeLock = null;
let identifyTimer;
let idleTimer;

/** Chronos server time. */
const now = () => monotonicNow() + localOffset + (state?.offset || 0);

async function syncTime() {
  const samples = [];
  for (let i = 0; i < 4; i += 1) {
    try {
      const t0 = monotonicNow();
      const { t } = await (await fetch('/local/time', { cache: 'no-store' })).json();
      samples.push(ntpSample(t0, t, t, monotonicNow()));
    } catch {
      return;
    }
  }
  localOffset = bestOffset(samples);
}

async function post(action, body = {}) {
  const res = await fetch(`/local/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

// ---- Rendering ----
function renderFace() {
  const config = state.config;
  const paired = Boolean(config) && ['online', 'offline', 'connecting'].includes(state.status);
  const next = paired ? JSON.stringify(config) : '';
  if (next === shown) return;
  shown = next;
  if (!paired) {
    face = null;
    $('screen').replaceChildren();
    return;
  }
  face = createFace($('screen'), config);
  face.update(now());
}

/** Rotation comes from Chronos; scale, margin and position are local to this screen. */
function layout() {
  const { display, config } = state;
  const rotation = face ? config.profile.rotation : 0;
  const stage = $('stage');
  stage.style.setProperty('--rotation', `${rotation}deg`);
  stage.classList.toggle('sideways', rotation === 90 || rotation === 270);
  const zoom = $('zoom');
  zoom.style.transform = `translate(${display.offsetX}vw, ${display.offsetY}vh) scale(${display.scale})`;
  zoom.style.padding = `${display.margin}vmin`;
  if (!face || !config.profile.pixelShift) $('shift').style.transform = '';
}

function renderSetup() {
  const { status } = state;
  const setup = ['unconfigured', 'unpaired', 'pairing'].includes(status) || (status === 'connecting' && !state.config);
  $('setup').hidden = !setup;
  $('setup-form').hidden = !['unconfigured', 'unpaired'].includes(status);
  $('pairing').hidden = status !== 'pairing';
  $('connecting').hidden = status !== 'connecting';
  $('setup-problem').hidden = !state.problem;
  $('setup-problem').textContent = state.problem;
  if (document.activeElement !== $('url')) $('url').value = state.url || $('url').value;
  $('url').disabled = state.locked.url;
  $('pin-field').hidden = !state.pinRequired;
  if (state.pairing) {
    $('pair-code').textContent = state.pairing.code;
    $('pair-qr').src = state.pairing.qr;
  }
}

function renderSettings() {
  const units = { scale: (v) => `${Math.round(v * 100)}%`, margin: (v) => `${v}`, offsetX: (v) => `${v}`, offsetY: (v) => `${v}` };
  for (const [key, format] of Object.entries(units)) {
    const input = $(`set-${key}`);
    if (document.activeElement !== input) input.value = state.display[key];
    $(`out-${key}`).textContent = format(state.display[key]);
  }
  $('set-muted').checked = state.display.muted;
  $('info').textContent = [state.config?.name, state.url, `Status: ${state.status}`, `Kairos ${state.version}`].filter(Boolean).join(' · ');
  const canUnpair = Boolean(state.config) && !state.locked.token;
  $('unpair-button').hidden = !canUnpair;
  $('unpair-pin-field').hidden = !canUnpair || !state.pinRequired;
}

function overlays() {
  if (!state) return;
  const config = face ? state.config : null;
  const at = now();
  const banner = config?.banner && config.banner.expiresAt > at ? config.banner.text : '';
  $('banner').hidden = !banner;
  $('banner').textContent = banner;
  $('blackout').hidden = !config?.blackout;

  let level = 0;
  if (config?.dim?.enabled) {
    const t = zonedParts(at, config.profile.timeZone || undefined);
    const hhmm = `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`;
    if (inWindow(hhmm, config.dim.start, config.dim.end)) level = config.dim.level;
  }
  $('dim').style.opacity = String(level);

  const down = Boolean(config) && offlineSince && Date.now() - offlineSince > 5000;
  const fallback = config?.profile.offlineFallback;
  const node = $('offline');
  node.hidden = !down;
  node.classList.toggle('full', Boolean(down) && fallback !== 'continue');
  node.textContent = fallback === 'black' && down ? '' : 'Reconnecting…';
  $('sound-unlock').hidden = !(config && !state.display.muted && ['device', 'both'].includes(config.profile.audio) && audioLocked());
}

async function requestWakeLock() {
  if (!state?.config?.profile.wakeLock) {
    await wakeLock?.release().catch(() => {});
    wakeLock = null;
  } else if (!wakeLock && navigator.wakeLock && document.visibilityState === 'visible') {
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch { /* needs HTTPS or localhost */ }
  }
}

function apply(next) {
  state = next;
  if (state.status === 'online') offlineSince = null;
  else offlineSince ||= Date.now();
  renderFace();
  layout();
  renderSetup();
  renderSettings();
  overlays();
  requestWakeLock();
}

function command(msg) {
  if (msg.type === 'reload') location.reload();
  else if (msg.type === 'ring' && msg.play && !state.display.muted) playChime(msg);
  else if (msg.type === 'identify') {
    $('identify').textContent = state.config?.name || 'Kairos';
    $('identify').hidden = false;
    clearTimeout(identifyTimer);
    identifyTimer = setTimeout(() => { $('identify').hidden = true; }, msg.seconds * 1000);
  }
}

// ---- Controls ----
const standalone = () => matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches;

function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => document.body.classList.add('idle'), 4000);
}

function updateFullscreenButtons() {
  $('fullscreen-button').hidden = Boolean(document.fullscreenElement) || !document.documentElement.requestFullscreen;
}

/** Leaves full screen first; a second press closes the app window where the browser allows it. */
async function close() {
  if (document.fullscreenElement) return document.exitFullscreen();
  window.close();
  setTimeout(() => toast(standalone() ? 'Close the app from the system menu.' : 'This browser does not let a page close itself. Press Ctrl+W or Alt+F4.'), 300);
}

function bindControls() {
  for (const event of ['pointermove', 'pointerdown', 'keydown']) document.addEventListener(event, wake);
  document.addEventListener('pointerdown', async () => {
    await unlockAudio().catch(() => {});
    overlays();
    requestWakeLock();
  });
  document.addEventListener('fullscreenchange', updateFullscreenButtons);
  document.addEventListener('visibilitychange', requestWakeLock);
  document.addEventListener('keydown', (e) => {
    if (e.target.closest?.('input')) return;
    if (e.key.toLowerCase() === 'f') $('fullscreen-button').click();
    if (e.key.toLowerCase() === 's' && !$('settings').open) $('settings').showModal();
  });
  $('fullscreen-button').addEventListener('click', guard(() => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())));
  $('close-button').addEventListener('click', guard(close));
  $('settings-button').addEventListener('click', () => $('settings').showModal());
  $('settings-close').addEventListener('click', () => $('settings').close());

  for (const key of ['scale', 'margin', 'offsetX', 'offsetY']) {
    $(`set-${key}`).addEventListener('input', guard(async (e) => {
      const value = Number(e.target.value);
      // Preview immediately, then save.
      state.display[key] = value;
      layout();
      renderSettings();
      await post('display', { [key]: value });
    }));
  }
  $('set-muted').addEventListener('change', guard((e) => post('display', { muted: e.target.checked })));
  $('reset-button').addEventListener('click', guard(() => post('display', { scale: 1, margin: 0, offsetX: 0, offsetY: 0, muted: false })));
  $('unpair-button').addEventListener('click', guard(async () => {
    if (!confirm('Unpair this screen from Chronos?')) return;
    await post('unpair', { pin: $('unpair-pin').value });
    $('unpair-pin').value = '';
    $('settings').close();
  }));

  $('setup-form').addEventListener('submit', guard(async () => {
    $('pair-button').disabled = true;
    try {
      await post('pair', { url: $('url').value, pin: $('pin').value });
    } finally {
      $('pair-button').disabled = false;
    }
  }));
  $('token-button').addEventListener('click', guard(async () => {
    await post('token', { url: $('url').value, pin: $('pin').value, token: $('token').value });
    $('token').value = '';
  }));
  $('cancel-button').addEventListener('click', guard(() => post('cancel')));
}

async function main() {
  bindControls();
  wake();
  updateFullscreenButtons();
  await syncTime();
  const stream = new EventSource('/local/events');
  stream.addEventListener('state', (e) => apply(JSON.parse(e.data)));
  stream.addEventListener('command', (e) => command(JSON.parse(e.data)));
  const viewport = () => post('viewport', { viewport: `${window.innerWidth}x${window.innerHeight}` }).catch(() => {});
  stream.addEventListener('open', () => { syncTime(); viewport(); });
  stream.addEventListener('error', () => {
    if (!state) return;
    offlineSince ||= Date.now();
    state.status = state.config ? 'offline' : state.status;
  });
  window.addEventListener('resize', viewport);

  const frame = () => {
    face?.update(now());
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  setInterval(overlays, 1000);
  setInterval(() => {
    if (!face || !state.config.profile.pixelShift) return;
    const step = Math.floor(Date.now() / 60000) % 8;
    const [x, y] = [[0, 0], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1]][step];
    $('shift').style.transform = `translate(${x * 6}px, ${y * 6}px)`;
  }, 15000);
  setInterval(syncTime, 5 * 60000);
}

main();
