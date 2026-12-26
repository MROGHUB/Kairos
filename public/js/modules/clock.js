// The single renderer used by the main app, admin preview cards, PiP windows and displays.
import { h, s } from '../ui.js';
import { zonedParts, isoWeek, dayOfYear, formatDuration, elapsedMs, remainingMs } from '../time-engine.js';

const pad = (n, w = 2) => String(n).padStart(w, '0');
const ROMAN = ['XII', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];

export function timeText(parts, p) {
  const hour = p.hour12 ? parts.hour % 12 || 12 : parts.hour;
  let text = `${p.hour12 ? hour : pad(hour)}:${pad(parts.minute)}`;
  if (p.showSeconds) text += `:${pad(parts.second)}`;
  if (p.showMs) text += `.${pad(parts.ms, 3)}`;
  return text;
}
const meridiem = (parts, p) => (p.hour12 ? (parts.hour < 12 ? 'AM' : 'PM') : '');
export const zoneLabel = (zone) => (zone || 'Local').split('/').at(-1).replace(/_/g, ' ');
const safeZone = (zone) => {
  if (!zone) return undefined;
  try { zonedParts(0, zone); return zone; } catch { return undefined; }
};

function polar(angle, radius) {
  const rad = ((angle - 90) * Math.PI) / 180;
  return [100 + radius * Math.cos(rad), 100 + radius * Math.sin(rad)];
}

function analogDial(face) {
  const svg = s('svg', { viewBox: '0 0 200 200', class: `analog analog-${face}`, role: 'img' });
  if (face !== 'bauhaus') svg.append(s('circle', { class: 'dial', cx: 100, cy: 100, r: 96, 'stroke-width': face === 'railway' ? 6 : 2 }));
  const count = face === 'minimalist' || face === 'bauhaus' ? 12 : 60;
  for (let i = 0; i < count; i += 1) {
    const major = count === 12 || i % 5 === 0;
    const angle = (i * 360) / count;
    const [x1, y1] = polar(angle, face === 'railway' ? (major ? 70 : 82) : major ? 82 : 88);
    const [x2, y2] = polar(angle, 90);
    svg.append(s('line', { class: 'tick', x1, y1, x2, y2, 'stroke-width': major ? (face === 'railway' ? 6 : 3) : 1.2 }));
  }
  if (face === 'roman' || face === 'chronometer') {
    for (let i = 0; i < 12; i += 1) {
      const [x, y] = polar(i * 30, 68);
      svg.append(s('text', { x, y, text: face === 'roman' ? ROMAN[i] : String(i * 5 || 60) }));
    }
  }
  const hand = (cls, length, width) => s('line', { class: `hand ${cls}`, x1: 100, y1: face === 'railway' ? 112 : 100, x2: 100, y2: 100 - length, 'stroke-width': width });
  const hands = {
    hour: hand('hour', 46, face === 'railway' ? 10 : face === 'bauhaus' ? 9 : 5),
    minute: hand('minute', 70, face === 'railway' ? 7 : face === 'bauhaus' ? 6 : 3.5),
    second: hand('second', 78, 1.6),
  };
  svg.append(hands.hour, hands.minute, hands.second);
  if (face === 'railway') {
    hands.lollipop = s('circle', { class: 'second', cx: 100, cy: 38, r: 7 });
    svg.append(hands.lollipop);
  }
  svg.append(s('circle', { class: 'second', cx: 100, cy: 100, r: 3.5 }));
  return { svg, hands };
}

function setAnalog({ svg, hands }, parts, p) {
  const sweep = p.sweep && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const second = parts.second + (sweep ? parts.ms / 1000 : 0);
  const minute = parts.minute + parts.second / 60;
  const rotate = (node, deg) => node?.setAttribute('transform', `rotate(${deg} 100 100)`);
  rotate(hands.hour, ((parts.hour % 12) + minute / 60) * 30);
  rotate(hands.minute, minute * 6);
  rotate(hands.second, second * 6);
  rotate(hands.lollipop, second * 6);
  hands.second.style.display = p.showSeconds ? '' : 'none';
  if (hands.lollipop) hands.lollipop.style.display = p.showSeconds ? '' : 'none';
  svg.setAttribute('aria-label', `${pad(parts.hour)}:${pad(parts.minute)}`);
}

function flipBoard() {
  const root = h('div', { class: 'flip', role: 'img' });
  let previous = '';
  return {
    root,
    set(text) {
      if (text === previous) return;
      if (text.length !== previous.length) {
        root.replaceChildren(...[...text].map((c) => h('span', { class: /\d/.test(c) ? 'flip-card' : 'flip-sep', text: c })));
      } else {
        [...text].forEach((c, i) => {
          const card = root.children[i];
          if (card.textContent === c) return;
          card.textContent = c;
          card.classList.remove('turn');
          void card.offsetWidth; // restart the animation
          card.classList.add('turn');
        });
      }
      root.setAttribute('aria-label', text);
      previous = text;
    },
  };
}

/** Which mode a slideshow shows at a given server time, so every screen switches together. */
export function slideAt(playlist, now) {
  const items = playlist?.items?.length ? playlist.items : [{ mode: 'clock', seconds: 15 }, { mode: 'world', seconds: 15 }];
  const total = items.reduce((sum, i) => sum + i.seconds, 0);
  let t = (now / 1000) % total;
  for (const item of items) {
    if (t < item.seconds) return item.mode;
    t -= item.seconds;
  }
  return items[0].mode;
}

export function applyTheme(node, p, scaleNode = node) {
  node.style.setProperty('--face-fg', p.color);
  node.style.setProperty('--face-bg', p.gradient ? `linear-gradient(135deg, ${p.background}, ${p.background2})` : p.background);
  scaleNode.style.setProperty('--face-scale', p.scale || 1);
}

/**
 * config: {profile, clocks, playlist, branding, name}. Call update(serverNowMs) on each frame or tick.
 */
export function createFace(container, config) {
  const p = config.profile;
  const bg = h('div', { class: 'face-bg' });
  const body = h('div', { class: 'face-body' });
  const root = h('div', { class: `face${p.visual === 'ambient' ? ' face-ambient' : ''}` }, bg, body);
  applyTheme(root, p);
  if (config.branding?.accent) root.style.borderTop = `0.6vmin solid ${config.branding.accent}`;
  if (p.backgroundImage) {
    bg.style.backgroundImage = `url("/assets/backgrounds/${encodeURIComponent(p.backgroundImage)}")`;
    bg.style.filter = p.blur ? `blur(${p.blur}px)` : '';
  }
  container.replaceChildren(root);

  let mode = null;
  let paint = () => {};

  const brand = () => {
    const b = config.branding;
    if (!b?.name && !b?.logo) return null;
    return h('div', { class: 'face-brand' }, b.logo && h('img', { src: `/assets/logos/${encodeURIComponent(b.logo)}`, alt: '' }), b.name && h('span', { text: b.name }));
  };

  function dateLine(parts, now) {
    const bits = [];
    if (p.showDate) bits.push(new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: safeZone(p.timeZone) }).format(now));
    if (p.showWeek) bits.push(`Week ${isoWeek(parts.year, parts.month, parts.day)} · Day ${dayOfYear(parts.year, parts.month, parts.day)}`);
    if (p.showUnix) bits.push(`Unix ${Math.floor(now / 1000)} · ${new Date(now).toISOString().slice(11, 19)} UTC`);
    return bits.join('  ·  ');
  }

  function large(sub) {
    const time = h('div', { class: 'face-time' });
    const caption = h('div', { class: 'face-sub', text: sub });
    let flip = null;
    if (p.visual === 'flip') {
      flip = flipBoard();
      body.append(flip.root, caption);
    } else body.append(time, caption);
    return (text, extra, tone = '') => {
      if (flip) flip.set(text);
      else {
        time.textContent = text;
        time.className = `face-time ${text.length > 8 ? 'long' : ''} ${tone}`;
      }
      if (extra !== undefined && caption.textContent !== extra) caption.textContent = extra;
    };
  }

  function build(next) {
    body.replaceChildren();
    const head = brand();
    if (head) body.append(head);
    if (p.showName) body.append(h('div', { class: 'face-sub', text: config.name || '' }));

    if (next === 'world') {
      const cells = (p.zones.length ? p.zones : ['UTC']).filter((z) => safeZone(z)).map((zone) => {
        const time = h('strong');
        const note = h('span');
        return { zone, time, note, node: h('div', { class: 'world-cell' }, h('span', { text: zoneLabel(zone) }), time, note) };
      });
      body.append(h('div', { class: 'world-grid' }, cells.map((c) => c.node)));
      return (now) => {
        for (const c of cells) {
          const parts = zonedParts(now, c.zone);
          c.time.textContent = `${timeText(parts, p)} ${meridiem(parts, p)}`.trim();
          c.note.textContent = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: c.zone }).format(now);
        }
      };
    }

    if (next === 'timer' || next === 'stopwatch') {
      const set = large(next === 'timer' ? 'Timer' : 'Stopwatch');
      return (now) => {
        const clock = config.clocks?.[next];
        if (!clock) return set(next === 'timer' ? '00:00' : '00:00.000', next);
        if (next === 'timer') {
          const left = remainingMs(clock, now);
          const tone = left <= 0 ? 'overtime' : left < Math.min(60000, clock.durationMs / 5) ? 'warning' : '';
          return set(formatDuration(left), left <= 0 && clock.running ? 'Overtime' : clock.running ? 'Timer' : 'Timer paused', tone);
        }
        const laps = clock.laps?.length ? `Lap ${clock.laps.length} · ${formatDuration(clock.laps.at(-1), { showMs: true })}` : 'Stopwatch';
        return set(formatDuration(elapsedMs(clock, now), { showMs: true }), laps);
      };
    }

    if (next === 'countdown') {
      const set = large(p.countdownLabel || 'Countdown');
      return (now) => {
        if (!p.countdownTo) return set('--:--', 'Set a countdown date');
        // Interpret the wall-clock target in the display's zone.
        const target = Date.parse(`${p.countdownTo}Z`);
        const zone = safeZone(p.timeZone);
        const q = zonedParts(now, zone);
        const wallNow = Date.UTC(q.year, q.month - 1, q.day, q.hour, q.minute, q.second, q.ms);
        const left = Math.max(0, target - wallNow);
        const days = Math.floor(left / 86400000);
        set(`${days ? `${days}d ` : ''}${formatDuration(left % 86400000, { forceHours: true })}`, p.countdownLabel || 'Countdown');
      };
    }

    if (p.visual === 'analog') {
      const dial = analogDial(p.face);
      const caption = h('div', { class: 'face-sub' });
      body.append(dial.svg, caption);
      return (now) => {
        const parts = zonedParts(now, safeZone(p.timeZone));
        setAnalog(dial, parts, p);
        caption.textContent = dateLine(parts, now);
      };
    }

    const set = large('');
    return (now) => {
      const parts = zonedParts(now, safeZone(p.timeZone));
      set(timeText(parts, p), [meridiem(parts, p), dateLine(parts, now)].filter(Boolean).join('  ·  '));
    };
  }

  return {
    root,
    update(now) {
      const next = p.mode === 'slideshow' ? slideAt(config.playlist, now) : p.mode;
      if (next !== mode) {
        mode = next;
        paint = build(mode);
      }
      paint(now);
    },
  };
}
