/*
 * Son d'ouverture du tiroir-caisse (Web Audio, hors ligne). Trois choix, réglables par poste (Paramètres > Imprimante) :
 *   « recording » (par défaut) : enregistrement réel d'une caisse Sam4s ER-180T (Work With Sounds / Werstas,
 *                                CC BY 4.0 — voir assets/sounds/CREDITS.md), seul le passage du tiroir est joué ;
 *   « drawer »   : synthèse — clic de l'électroaimant, roulement, choc en butée, pièces ;
 *   « register » : synthèse — cliquetis mécanique puis le « tching » de la cloche.
 */
import recordingUrl from "./assets/sounds/cash-register-sam4s.ogg";

/** Passage de l'enregistrement où le tiroir s'ouvre (secondes) : verrou, choc, roulement qui s'éteint. */
const CLIP = { start: 10.15, duration: 1.0, fadeIn: 0.01, fadeOut: 0.25, gain: 1.6 };
export const RECORDING_CREDIT = "Son enregistré : Work With Sounds / Werstas, CC BY 4.0 (Wikimedia Commons)";
const KEY = "thunder.drawerSound";
const STYLE_KEY = "thunder.drawerSoundStyle";

export type DrawerSoundStyle = "recording" | "drawer" | "register";

const read = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* stockage indisponible : réglage non retenu */
  }
};

export const drawerSoundEnabled = (): boolean => read(KEY) !== "0";
export const setDrawerSoundEnabled = (on: boolean): void => write(KEY, on ? "1" : "0");
export const drawerSoundStyle = (): DrawerSoundStyle => {
  const v = read(STYLE_KEY);
  return v === "drawer" || v === "register" ? v : "recording";
};
export const setDrawerSoundStyle = (s: DrawerSoundStyle): void => write(STYLE_KEY, s);

let ctx: AudioContext | null = null;
let noiseBuf: AudioBuffer | null = null;
let recording: Promise<AudioBuffer> | null = null;

/** Décode l'enregistrement une seule fois (le fichier est livré avec l'application). */
function loadRecording(ac: AudioContext): Promise<AudioBuffer> {
  recording ??= fetch(recordingUrl)
    .then((r) => r.arrayBuffer())
    .then((b) => ac.decodeAudioData(b))
    .catch((e) => {
      recording = null;
      throw e;
    });
  return recording;
}

async function playRecording(ac: AudioContext, out: AudioNode): Promise<void> {
  const buf = await loadRecording(ac);
  const t = ac.currentTime + 0.01;
  const src = ac.createBufferSource();
  src.buffer = buf;
  const g = ac.createGain();
  const end = t + CLIP.duration;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(CLIP.gain, t + CLIP.fadeIn);
  g.gain.setValueAtTime(CLIP.gain, end - CLIP.fadeOut);
  g.gain.exponentialRampToValueAtTime(0.0001, end);
  src.connect(g).connect(out);
  src.start(t, CLIP.start, CLIP.duration);
}

/** Prépare l'enregistrement à l'avance pour que le son parte sans délai à la première ouverture. */
export function preloadDrawerSound(): void {
  if (!drawerSoundEnabled() || drawerSoundStyle() !== "recording") return;
  try {
    ctx ??= new AudioContext();
    void loadRecording(ctx).catch(() => undefined);
  } catch {
    /* pas d'audio */
  }
}

function noise(ac: AudioContext): AudioBuffer {
  if (noiseBuf && noiseBuf.sampleRate === ac.sampleRate) return noiseBuf;
  const len = ac.sampleRate; // 1 s de bruit blanc réutilisable
  noiseBuf = ac.createBuffer(1, len, ac.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return noiseBuf;
}

/** Rafale de bruit filtrée, avec enveloppe (attaque, maintien, chute). */
function burst(ac: AudioContext, out: AudioNode, at: number, o: { type: BiquadFilterType; freq: number; q?: number; level: number; attack?: number; hold?: number; decay: number; freqEnd?: number }) {
  const src = ac.createBufferSource();
  src.buffer = noise(ac);
  const f = ac.createBiquadFilter();
  f.type = o.type;
  f.frequency.setValueAtTime(o.freq, at);
  if (o.freqEnd) f.frequency.exponentialRampToValueAtTime(o.freqEnd, at + (o.attack ?? 0.002) + (o.hold ?? 0) + o.decay);
  f.Q.value = o.q ?? 0.8;
  const g = ac.createGain();
  const a = o.attack ?? 0.002;
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(o.level, at + a);
  g.gain.setValueAtTime(o.level, at + a + (o.hold ?? 0));
  g.gain.exponentialRampToValueAtTime(0.0001, at + a + (o.hold ?? 0) + o.decay);
  src.connect(f).connect(g).connect(out);
  src.start(at, Math.random() * 0.5);
  src.stop(at + a + (o.hold ?? 0) + o.decay + 0.02);
}

/** Tintement métallique court (pièce, ressort) : partiels inharmoniques qui s'éteignent vite. */
function ping(ac: AudioContext, out: AudioNode, at: number, freq: number, level: number, decay: number) {
  for (const [m, a] of [[1, 1], [2.32, 0.5], [3.87, 0.28], [5.1, 0.14]] as const) {
    const o = ac.createOscillator();
    o.type = "sine";
    o.frequency.value = freq * m;
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(level * a, at + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, at + decay / Math.sqrt(m));
    o.connect(g).connect(out);
    o.start(at);
    o.stop(at + decay + 0.02);
  }
}

/** Coup sourd (butée, cliquet) : sinus grave qui chute. */
function thump(ac: AudioContext, out: AudioNode, at: number, from: number, to: number, level: number, decay: number) {
  const o = ac.createOscillator();
  o.type = "sine";
  o.frequency.setValueAtTime(from, at);
  o.frequency.exponentialRampToValueAtTime(to, at + decay);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(level, at + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
  o.connect(g).connect(out);
  o.start(at);
  o.stop(at + decay + 0.02);
}

function playDrawer(ac: AudioContext, out: AudioNode, t: number) {
  // 1. Clic de l'électroaimant qui libère le tiroir (sec, métallique).
  burst(ac, out, t, { type: "highpass", freq: 2500, level: 0.9, decay: 0.012 });
  burst(ac, out, t, { type: "bandpass", freq: 3400, q: 9, level: 0.6, decay: 0.05 });
  thump(ac, out, t, 220, 120, 0.35, 0.05);

  // 2. Le tiroir roule sur ses rails : grondement filtré, haché par les roulettes.
  const roll = ac.createGain();
  roll.gain.value = 1;
  const lfo = ac.createOscillator();
  lfo.frequency.value = 38;
  const lfoDepth = ac.createGain();
  lfoDepth.gain.value = 0.45;
  lfo.connect(lfoDepth).connect(roll.gain);
  lfo.start(t + 0.04);
  lfo.stop(t + 0.42);
  roll.connect(out);
  burst(ac, roll, t + 0.04, { type: "bandpass", freq: 900, freqEnd: 500, q: 1.2, level: 0.55, attack: 0.06, hold: 0.18, decay: 0.12 });
  burst(ac, roll, t + 0.04, { type: "lowpass", freq: 300, level: 0.5, attack: 0.05, hold: 0.2, decay: 0.1 });

  // 3. Choc en butée.
  const stop = t + 0.38;
  thump(ac, out, stop, 130, 55, 0.9, 0.16);
  burst(ac, out, stop, { type: "lowpass", freq: 1800, freqEnd: 400, level: 0.7, decay: 0.09 });
  burst(ac, out, stop, { type: "bandpass", freq: 2600, q: 6, level: 0.25, decay: 0.07 });

  // 4. Les pièces tintent dans les cases sous le choc.
  for (let i = 0; i < 9; i++) {
    const at = stop + 0.01 + Math.random() * 0.22 * (i / 9 + 0.3);
    ping(ac, out, at, 2800 + Math.random() * 3200, 0.09 + Math.random() * 0.08, 0.05 + Math.random() * 0.09);
  }
}

function playRegister(ac: AudioContext, out: AudioNode, t: number) {
  // Cliquetis des touches et du mécanisme.
  for (let i = 0; i < 4; i++) {
    const at = t + i * 0.045;
    burst(ac, out, at, { type: "bandpass", freq: 1800 + i * 300, q: 4, level: 0.55, decay: 0.03 });
    thump(ac, out, at, 300, 160, 0.25, 0.04);
  }
  // Tiroir qui saute + cloche « tching ».
  thump(ac, out, t + 0.2, 140, 60, 0.8, 0.14);
  burst(ac, out, t + 0.2, { type: "lowpass", freq: 1500, freqEnd: 300, level: 0.6, decay: 0.1 });
  const bellAt = t + 0.22;
  for (const [m, a, d] of [[1, 1, 1.4], [2.0, 0.55, 1.0], [2.76, 0.4, 0.7], [5.4, 0.18, 0.35], [8.9, 0.08, 0.2]] as const) {
    const o = ac.createOscillator();
    o.type = "sine";
    o.frequency.value = 1340 * m;
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, bellAt);
    g.gain.exponentialRampToValueAtTime(0.28 * a, bellAt + 0.003);
    g.gain.exponentialRampToValueAtTime(0.0001, bellAt + d);
    o.connect(g).connect(out);
    o.start(bellAt);
    o.stop(bellAt + d + 0.02);
  }
  for (let i = 0; i < 6; i++) ping(ac, out, t + 0.24 + Math.random() * 0.15, 3000 + Math.random() * 2500, 0.07, 0.08);
}

/**
 * Joue le son du tiroir. `force` : même si le son est désactivé (bouton « Écouter ») ;
 * `style` : imposer un style (sinon celui choisi pour ce poste).
 */
export function playDrawerSound(force = false, style?: DrawerSoundStyle): void {
  if (!force && !drawerSoundEnabled()) return;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    const out = ctx.createGain();
    out.gain.value = 0.7;
    // Léger compresseur : un son franc sans saturer les haut-parleurs du PC.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    out.connect(comp).connect(ctx.destination);
    const t = ctx.currentTime + 0.03;
    const chosen = style ?? drawerSoundStyle();
    if (chosen === "recording") {
      const ac = ctx;
      // Enregistrement indisponible (fichier manquant, décodage impossible) : son de synthèse à la place.
      playRecording(ac, out).catch(() => playDrawer(ac, out, ac.currentTime + 0.02));
    } else if (chosen === "register") playRegister(ctx, out, t);
    else playDrawer(ctx, out, t);
  } catch {
    /* pas de sortie audio : silence, la caisse continue */
  }
}
