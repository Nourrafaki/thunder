/*
 * Son d'ouverture du tiroir-caisse, synthétisé (Web Audio) : aucun fichier, fonctionne hors ligne.
 * Un « clac » de tiroir qui glisse, puis le tintement de caisse. Activable par poste (Paramètres > Imprimante).
 */
const KEY = "thunder.drawerSound";

export function drawerSoundEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function setDrawerSoundEnabled(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* stockage indisponible : réglage non retenu */
  }
}

let ctx: AudioContext | null = null;

/** Joue le son du tiroir. `force` : même si le son est désactivé (bouton « Écouter »). */
export function playDrawerSound(force = false): void {
  if (!force && !drawerSoundEnabled()) return;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    const t0 = ctx.currentTime + 0.02;
    const out = ctx.createGain();
    out.gain.value = 0.55;
    out.connect(ctx.destination);

    // 1. Le tiroir glisse et bute : bruit filtré qui s'assourdit + coup sourd.
    const len = Math.floor(ctx.sampleRate * 0.22);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
    const noise = ctx.createBufferSource();
    noise.buffer = buf;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(2600, t0);
    lp.frequency.exponentialRampToValueAtTime(300, t0 + 0.2);
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.5, t0);
    ng.gain.exponentialRampToValueAtTime(0.001, t0 + 0.22);
    noise.connect(lp).connect(ng).connect(out);
    noise.start(t0);

    const thump = ctx.createOscillator();
    thump.type = "sine";
    thump.frequency.setValueAtTime(140, t0 + 0.16);
    thump.frequency.exponentialRampToValueAtTime(55, t0 + 0.3);
    const tg = ctx.createGain();
    tg.gain.setValueAtTime(0.0001, t0);
    tg.gain.setValueAtTime(0.7, t0 + 0.16);
    tg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.34);
    thump.connect(tg).connect(out);
    thump.start(t0 + 0.15);
    thump.stop(t0 + 0.36);

    // 2. Le tintement de caisse : deux cloches claires avec leurs harmoniques.
    const bell = (start: number, freq: number, level: number) => {
      for (const [mult, amp] of [[1, 1], [2.76, 0.35], [5.4, 0.12]] as const) {
        const o = ctx!.createOscillator();
        o.type = "sine";
        o.frequency.value = freq * mult;
        const g = ctx!.createGain();
        g.gain.setValueAtTime(0.0001, start);
        g.gain.exponentialRampToValueAtTime(level * amp, start + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, start + 1.1 / mult ** 0.5);
        o.connect(g).connect(out);
        o.start(start);
        o.stop(start + 1.2);
      }
    };
    bell(t0 + 0.3, 1568, 0.28); // sol
    bell(t0 + 0.42, 2093, 0.32); // do aigu
  } catch {
    /* pas de sortie audio : silence, la caisse continue */
  }
}
