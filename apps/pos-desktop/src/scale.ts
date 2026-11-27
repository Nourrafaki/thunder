/*
 * Balance reliée au PC (RS-232 ou USB-série) lue par Web Serial (intégré à Electron/Chromium, aucun pilote ni module
 * natif). Une seule connexion pour tout l'écran ; les écrans s'abonnent au poids.
 * Stabilité : celle annoncée par la balance si elle le dit, sinon trois lectures identiques d'affilée.
 */
import { parseScaleFrame, splitFrames } from "./scaleParse.ts";

export interface ScaleConfig {
  baudRate: number;
  request: "none" | "W" | "ENQ" | "P";
}
export interface ScaleState {
  status: "unsupported" | "disconnected" | "connecting" | "connected" | "error";
  grams: number | null;
  stable: boolean;
  error?: string;
}

interface SerialPortLike {
  open(o: { baudRate: number; dataBits?: number; stopBits?: number; parity?: string }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}
interface SerialLike {
  getPorts(): Promise<SerialPortLike[]>;
  requestPort(o?: object): Promise<SerialPortLike>;
}
const serial = (): SerialLike | null => ((navigator as unknown as { serial?: SerialLike }).serial ?? null);

type Listener = (s: ScaleState) => void;
const listeners = new Set<Listener>();
let state: ScaleState = { status: serial() ? "disconnected" : "unsupported", grams: null, stable: false };
let port: SerialPortLike | null = null;
let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
let poll: ReturnType<typeof setInterval> | null = null;
let history: number[] = [];

const emit = (patch: Partial<ScaleState>) => {
  state = { ...state, ...patch };
  for (const l of listeners) l(state);
};

export function scaleState(): ScaleState {
  return state;
}

export function subscribeScale(l: Listener): () => void {
  listeners.add(l);
  l(state);
  return () => listeners.delete(l);
}

const REQUEST_BYTES: Record<ScaleConfig["request"], number[] | null> = {
  none: null,
  W: [0x57, 0x0d], // « W » + CR (Mettler-Toledo, nombreuses balances)
  ENQ: [0x05], // ENQ (CAS, Dibal, Avery en mode PC)
  P: [0x50, 0x0d] // « P » + CR (impression du poids)
};

/**
 * Connecte la balance. `ask` : autorise la fenêtre de choix du port (doit venir d'un toucher de l'utilisateur la
 * première fois) ; sinon on réutilise un port déjà autorisé.
 */
export async function connectScale(cfg: ScaleConfig, ask = false): Promise<void> {
  const s = serial();
  if (!s) return emit({ status: "unsupported" });
  await disconnectScale();
  emit({ status: "connecting", error: undefined });
  try {
    const known = await s.getPorts();
    port = known[0] ?? (ask ? await s.requestPort() : null);
    if (!port) return emit({ status: "disconnected" });
    await port.open({ baudRate: cfg.baudRate, dataBits: 8, stopBits: 1, parity: "none" });
    emit({ status: "connected", grams: null, stable: false });
    void readLoop();
    const bytes = REQUEST_BYTES[cfg.request];
    if (bytes && port.writable) {
      const writer = port.writable.getWriter();
      poll = setInterval(() => void writer.write(new Uint8Array(bytes)).catch(() => undefined), 300);
    }
  } catch (e) {
    port = null;
    emit({ status: "error", error: e instanceof Error ? e.message : String(e) });
  }
}

async function readLoop(): Promise<void> {
  if (!port?.readable) return;
  reader = port.readable.getReader();
  const decoder = new TextDecoder("latin1");
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { frames, rest } = splitFrames(buffer);
      buffer = rest;
      for (const f of frames) {
        const r = parseScaleFrame(f);
        if (!r) continue;
        history = [...history.slice(-2), r.grams];
        const steady = history.length === 3 && history.every((g) => g === r.grams);
        emit({ grams: r.grams, stable: r.stable ?? steady });
      }
    }
  } catch (e) {
    emit({ status: "error", error: e instanceof Error ? e.message : String(e) });
  } finally {
    reader?.releaseLock();
    reader = null;
  }
}

export async function disconnectScale(): Promise<void> {
  if (poll) clearInterval(poll);
  poll = null;
  history = [];
  try {
    await reader?.cancel();
  } catch {
    /* déjà fermé */
  }
  try {
    await port?.close();
  } catch {
    /* déjà fermé */
  }
  port = null;
  if (state.status !== "unsupported") emit({ status: "disconnected", grams: null, stable: false });
}
