/**
 * Lecture d'une trame envoyée par une balance série (ASCII). Formats courants pris en charge :
 *   CAS / A&D      « ST,GS,+  1.250kg » (ST = stable, US = instable)
 *   Mettler-Toledo « S S     1.250 kg » / « S D 1.250 kg » (S = stable, D = dynamique)
 *   génériques     « +0001.250kg », «   1250 g », « W 1.250 kg »
 *   Dibal / poids brut en grammes « 01250 » (nombre entier sans unité = grammes)
 * Le poids est rendu en grammes (millièmes de kg), entier. null si la trame ne contient pas de poids lisible.
 */
export interface ScaleReading {
  grams: number;
  /** La balance indique explicitement un poids stable (ST, S S) ; false si instable (US, S D, ?) ; null si elle ne dit rien. */
  stable: boolean | null;
}

export function parseScaleFrame(raw: string): ScaleReading | null {
  const text = raw.replace(/[\x00-\x1f\x7f]/g, " ").trim();
  if (!text) return null;
  const m = text.match(/([-+])?\s*(\d+(?:[.,]\d+)?)\s*(kg|g|lb)?\s*$/i) ?? text.match(/([-+])?\s*(\d+(?:[.,]\d+)?)\s*(kg|g|lb)?/i);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const num = Number(m[2]!.replace(",", "."));
  if (!Number.isFinite(num)) return null;
  const unit = (m[3] ?? "").toLowerCase();
  if (unit === "lb") return null; // livres : non pris en charge (balances en kg au Maroc et en Europe)
  const hasDecimal = /[.,]/.test(m[2]!);
  const grams = Math.round(sign * (unit === "g" ? num : unit === "kg" || hasDecimal ? num * 1000 : num));
  let stable: boolean | null = null;
  if (/\b(US|OL)\b|\?|\bS\s+D\b|\bmotion\b/i.test(text)) stable = false;
  else if (/\bST\b|\bS\s+S\b/i.test(text)) stable = true;
  return { grams, stable };
}

/** Découpe un flux en trames (fin de ligne, ETX). Renvoie les trames complètes et le reste à garder. */
export function splitFrames(buffer: string): { frames: string[]; rest: string } {
  const parts = buffer.split(/\r\n|\r|\n|\x03/);
  const rest = parts.pop() ?? "";
  return { frames: parts.filter((p) => p.trim() !== ""), rest: rest.length > 200 ? rest.slice(-200) : rest };
}
