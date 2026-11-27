export function money(minor: number, currency = "MAD"): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  const int = Math.floor(abs / 100).toLocaleString("fr-FR").replace(/ /g, " ");
  return `${sign}${int},${String(abs % 100).padStart(2, "0")} ${currency}`;
}

export function qty(qtyMilli: number): string {
  if (qtyMilli % 1000 === 0) return String(qtyMilli / 1000);
  return (qtyMilli / 1000).toFixed(3).replace(/0+$/, "").replace(".", ",");
}

export function dateTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function time(iso: string): string {
  return new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

/** Saisie « 12,5 » → centimes ; null si invalide. */
export function parseMoney(input: string): number | null {
  const text = input.trim().replace(/\s/g, "").replace(",", ".");
  if (!/^\d+(\.\d{0,2})?$/.test(text)) return null;
  const [i = "0", f = ""] = text.split(".");
  return Number(i) * 100 + Number((f + "00").slice(0, 2));
}

export function rangeFor(preset: "today" | "week" | "month"): { from: string; to: string } {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const to = new Date(start.getTime() + 86_400_000);
  const days = preset === "today" ? 0 : preset === "week" ? 6 : 29;
  const from = new Date(start.getTime() - days * 86_400_000);
  return { from: from.toISOString(), to: to.toISOString() };
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

const METHOD_LABELS: Record<string, string> = {
  cash: "Espèces",
  card_terminal: "Carte (TPE)",
  mobile: "Mobile",
  transfer: "Virement",
  check: "Chèque",
  credit: "Crédit client",
  other: "Autre"
};

/** Libellé lisible d'un moyen de paiement (codes internes : cash, card_terminal…). */
export function methodLabel(method: string): string {
  return METHOD_LABELS[method] ?? method;
}
