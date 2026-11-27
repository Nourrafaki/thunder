/*
 * Canal entre la caisse et l'écran client (même application, autre fenêtre) : BroadcastChannel du navigateur,
 * aucune donnée ne sort du poste. La caisse publie l'état ; l'écran client l'affiche et demande l'état en ouvrant.
 */
export interface CustomerLine {
  label: string;
  qty: string;
  unit: string;
  totalMinor: number;
  promo: string | null;
}

export type CustomerMessage =
  | { type: "hello" }
  | { type: "idle"; currency: string; promos: { badge: string; name: string }[] }
  | { type: "order"; currency: string; lines: CustomerLine[]; totalMinor: number; discountMinor: number; itemCount: number; lastIndex: number }
  | { type: "payment"; currency: string; totalMinor: number; paidMinor: number; changeMinor: number; remainingMinor: number }
  | { type: "done"; currency: string; totalMinor: number; changeMinor: number };

const NAME = "thunder-customer-display";
let channel: BroadcastChannel | null = null;
const ch = () => {
  if (typeof BroadcastChannel === "undefined") return null;
  channel ??= new BroadcastChannel(NAME);
  return channel;
};

export function publishCustomer(msg: CustomerMessage): void {
  try {
    ch()?.postMessage(msg);
  } catch {
    /* écran client absent : rien à faire */
  }
}

export function onCustomer(listener: (msg: CustomerMessage) => void): () => void {
  const c = ch();
  if (!c) return () => undefined;
  const h = (e: MessageEvent<CustomerMessage>) => listener(e.data);
  c.addEventListener("message", h);
  return () => c.removeEventListener("message", h);
}

/* ---- Réglages propres au poste ---- */
const KEY = "thunder.customerDisplay";
export interface CustomerDisplaySettings {
  enabled: boolean;
  displayId: number | null;
  welcome: string;
}
export function customerDisplaySettings(): CustomerDisplaySettings {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<CustomerDisplaySettings>;
    return { enabled: !!v.enabled, displayId: v.displayId ?? null, welcome: v.welcome ?? "Bienvenue" };
  } catch {
    return { enabled: false, displayId: null, welcome: "Bienvenue" };
  }
}
export function saveCustomerDisplaySettings(s: CustomerDisplaySettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* non retenu */
  }
}

/** Ouvre l'écran client : second moniteur dans l'application installée, sinon une fenêtre à part. */
export async function openCustomerDisplay(displayId: number | null): Promise<{ ok: boolean; error?: string }> {
  const api = window.thunder?.customerDisplay;
  if (api) return api.open(displayId);
  const w = window.open(`${location.origin}${location.pathname}#customer`, "thunder-ecran-client", "popup,width=1024,height=600");
  return w ? { ok: true } : { ok: false, error: "Fenêtre bloquée par le navigateur." };
}
export async function closeCustomerDisplay(): Promise<void> {
  await window.thunder?.customerDisplay?.close();
}
