// Pure time math shared by the browser and the Node tests.

/** Monotonic epoch milliseconds: immune to wall-clock jumps during a session. */
export const monotonicNow = () => performance.timeOrigin + performance.now();

/** NTP-style estimate from client send (t0), server receive (t1), server send (t2), client receive (t3). */
export function ntpSample(t0, t1, t2, t3) {
  return { offset: ((t1 - t0) + (t2 - t3)) / 2, delay: (t3 - t0) - (t2 - t1) };
}

/** The sample with the lowest round-trip delay is the most trustworthy. */
export function bestOffset(samples) {
  if (!samples.length) return 0;
  return samples.reduce((a, b) => (b.delay < a.delay ? b : a)).offset;
}

export function createSharedClock(kind = 'timer', durationMs = 0) {
  return { kind, durationMs, running: false, anchor: 0, elapsedBefore: 0, laps: [] };
}

export function elapsedMs(clock, now) {
  return clock.elapsedBefore + (clock.running ? Math.max(0, now - clock.anchor) : 0);
}

/** Negative result means overtime. */
export const remainingMs = (clock, now) => clock.durationMs - elapsedMs(clock, now);

export function applyClockAction(clock, action, now, value) {
  const c = { ...clock, laps: [...(clock.laps || [])] };
  if (action === 'start' && !c.running) {
    c.running = true;
    c.anchor = now;
  } else if (action === 'pause' && c.running) {
    c.elapsedBefore = elapsedMs(c, now);
    c.running = false;
  } else if (action === 'reset') {
    c.running = false;
    c.elapsedBefore = 0;
    c.laps = [];
  } else if (action === 'set') {
    c.running = false;
    c.elapsedBefore = 0;
    c.laps = [];
    c.durationMs = Math.max(0, Number(value) || 0);
  } else if (action === 'lap' && c.running && c.laps.length < 500) {
    c.laps.push(elapsedMs(c, now));
  }
  return c;
}

export function formatDuration(ms, { showMs = false, forceHours = false } = {}) {
  const negative = ms < 0;
  const abs = Math.abs(ms);
  // Countdowns round up so "00:00" appears exactly when time is up.
  const total = showMs || negative ? Math.floor(abs / 1000) : Math.ceil(abs / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  let out = (h || forceHours ? `${pad(h)}:` : '') + `${pad(m)}:${pad(s)}`;
  if (showMs) out += `.${pad(Math.floor(abs % 1000), 3)}`;
  return (negative && total > 0 ? '+' : '') + out;
}

const partsCache = new Map();
/** Calendar parts of an instant in an IANA zone (DST aware). */
export function zonedParts(epochMs, timeZone) {
  const key = timeZone || '';
  let fmt = partsCache.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || undefined, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    partsCache.set(key, fmt);
  }
  const p = {};
  for (const { type, value } of fmt.formatToParts(epochMs)) p[type] = Number(value);
  const ms = ((epochMs % 1000) + 1000) % 1000;
  return {
    year: p.year, month: p.month, day: p.day, hour: p.hour % 24, minute: p.minute, second: p.second, ms: Math.floor(ms),
    weekday: new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay(),
  };
}

export function isoWeek(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - yearStart) / 86400000 + 1) / 7);
}

export const dayOfYear = (year, month, day) =>
  Math.round((Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 1)) / 86400000) + 1;

/** True when "HH:MM" falls inside [start, end), including windows that cross midnight. */
export function inWindow(hhmm, start, end) {
  if (start === end) return false;
  return start < end ? hhmm >= start && hhmm < end : hhmm >= start || hhmm < end;
}

export function lapStats(cumulative) {
  const splits = cumulative.map((t, i) => t - (i ? cumulative[i - 1] : 0));
  if (!splits.length) return { splits, fastest: -1, slowest: -1, average: 0 };
  return {
    splits,
    fastest: splits.indexOf(Math.min(...splits)),
    slowest: splits.indexOf(Math.max(...splits)),
    average: splits.reduce((a, b) => a + b, 0) / splits.length,
  };
}
