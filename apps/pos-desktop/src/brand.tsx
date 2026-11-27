import { useEffect, useRef, useState } from "react";

/*
 * Identité Thunder, d'après la maquette « Thunder — Logo & ouverture » (2026-11-26) :
 * le ticket de caisse au bord dentelé et l'éclair. Couleurs : Éclair #FFC400, Orage #0E1116, Nuage #F5F5F2.
 */
export const BRAND = { bolt: "#FFC400", storm: "#0E1116", cloud: "#F5F5F2" } as const;

const TICKET = "M14 4 H50 A6 6 0 0 1 56 10 V60 L50 56 L44 60 L38 56 L32 60 L26 56 L20 60 L14 56 L8 60 V10 A6 6 0 0 1 14 4 Z";
const BOLT = "M35 11 L19 34 H30 L27 51 L44 27 H33 Z";

/** Le symbole seul. `tone` : « dark » = ticket jaune et éclair sombre (sur fond sombre), « light » = l'inverse. */
export function ThunderMark({ size = 32, tone = "dark", title }: { size?: number; tone?: "dark" | "light"; title?: string }) {
  const ticket = tone === "dark" ? BRAND.bolt : BRAND.storm;
  const bolt = tone === "dark" ? BRAND.storm : BRAND.bolt;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <path d={TICKET} fill={ticket} />
      <path d={BOLT} fill={bolt} />
    </svg>
  );
}

/** Icône d'application : symbole sur carré arrondi « Orage ». */
export function ThunderAppIcon({ size = 36 }: { size?: number }) {
  return (
    <span className="th-appicon" style={{ width: size, height: size, borderRadius: Math.round(size * 0.235) }}>
      <ThunderMark size={Math.round(size * 0.66)} tone="dark" />
    </span>
  );
}

/** Logo horizontal : symbole + mot « Thunder » (Space Grotesk). */
export function ThunderLogo({ size = 28, tone = "light", tagline = false }: { size?: number; tone?: "dark" | "light"; tagline?: boolean }) {
  return (
    <span className={`th-logo th-logo--${tone}`} style={{ fontSize: size }}>
      <ThunderMark size={Math.round(size * 1.15)} tone={tone === "dark" ? "dark" : "light"} />
      <span className="th-logo-words">
        <span className="th-logo-name">Thunder</span>
        {tagline && <span className="th-logo-tag">Point de vente</span>}
      </span>
    </span>
  );
}

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * Animation d'ouverture : la fente d'imprimante, le ticket qui s'imprime, l'éclair qui se dessine et frappe,
 * le nom lettre par lettre, la barre de chargement. ~3,2 s ; un toucher ou une touche la passe.
 * `ready` = l'application est prête ; l'écran ne se ferme qu'une fois l'animation finie ET l'application prête.
 */
export function Splash({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const [played, setPlayed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const doneRef = useRef(false);

  useEffect(() => {
    // Aperçu : « #splash » dans l'adresse garde l'écran affiché jusqu'au toucher (relecture du design).
    if (window.location.hash === "#splash") return;
    const id = setTimeout(() => setPlayed(true), reducedMotion() ? 400 : 3200);
    return () => clearTimeout(id);
  }, []);

  useEffect(() => {
    if (!played || !ready || doneRef.current) return;
    doneRef.current = true;
    setLeaving(true);
    const id = setTimeout(onDone, 260);
    return () => clearTimeout(id);
  }, [played, ready, onDone]);

  useEffect(() => {
    const skip = () => setPlayed(true);
    window.addEventListener("keydown", skip);
    return () => window.removeEventListener("keydown", skip);
  }, []);

  return (
    <div className={`th-splash${leaving ? " leaving" : ""}`} onPointerDown={() => setPlayed(true)} role="status" aria-label="Démarrage de Thunder">
      <div className="th-rainfield" aria-hidden>
        {[90, 230, 380, 520, 700, 860, 1010, 1160].map((x, i) => (
          <span key={x} className="th-rain" style={{ left: `${(x / 1280) * 100}%`, animationDelay: `${[0, 0.4, 0.8, 0.2, 0.6, 0.1, 0.5, 0.9][i]}s` }} />
        ))}
      </div>
      <div className="th-stage">
        <div className="th-printer">
          <div className="th-slot" />
          <div className="th-print">
            <div className="th-glow">
              <svg width="176" height="176" viewBox="0 0 64 64" aria-hidden="true">
                <path d={TICKET} fill={BRAND.bolt} />
                <path className="th-bolt" d={BOLT} fill={BRAND.storm} stroke={BRAND.storm} strokeWidth="1.6" strokeLinejoin="round" />
              </svg>
            </div>
          </div>
        </div>
        <h1 className="th-word" aria-label="Thunder">
          {"Thunder".split("").map((c, i) => (
            <span key={i} className="th-ltr" style={{ animationDelay: `${1.75 + i * 0.06}s` }} aria-hidden>
              {c}
            </span>
          ))}
        </h1>
        <p className="th-tag">Point de vente</p>
        <div className="th-track">
          <div className="th-bar" />
        </div>
      </div>
      <div className="th-flash" aria-hidden />
    </div>
  );
}
