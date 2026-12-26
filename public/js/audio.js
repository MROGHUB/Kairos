let context;

function ctx() {
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  context ||= new Ctor();
  return context;
}

export const audioLocked = () => {
  const c = ctx();
  return Boolean(c) && c.state === 'suspended';
};

export async function unlockAudio() {
  await ctx()?.resume();
}

function beep(volume) {
  const c = ctx();
  if (!c) return;
  for (let i = 0; i < 3; i += 1) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    const start = c.currentTime + i * 0.35;
    osc.frequency.value = i === 2 ? 1175 : 880;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, volume), start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.28);
    osc.connect(gain).connect(c.destination);
    osc.start(start);
    osc.stop(start + 0.3);
  }
}

/** Plays the uploaded chime if given, otherwise a synthesized three-tone alert. */
export async function playChime({ chime = '', volume = 0.7 } = {}) {
  if (volume <= 0) return;
  if (chime) {
    try {
      const player = new Audio(`/assets/chimes/${encodeURIComponent(chime)}`);
      player.volume = Math.min(1, volume);
      await player.play();
      return;
    } catch {
      // Fall through to the synthesized tone.
    }
  }
  await unlockAudio().catch(() => {});
  beep(volume);
}
