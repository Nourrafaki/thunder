import { useEffect, useRef, useState } from "react";
import { money } from "../format.ts";
import { useTheme } from "../theme.tsx";
import { customerDisplaySettings, onCustomer, publishCustomer, type CustomerMessage } from "../customerChannel.ts";
import { ThunderMark } from "../brand.tsx";

/**
 * Écran client (second moniteur tourné vers le client) : accueil avec promotions entre deux clients, articles et
 * total pendant la vente, montant reçu et monnaie au paiement, remerciement après la vente.
 * Lecture seule : il n'envoie rien d'autre que « hello » pour recevoir l'état courant.
 */
export function CustomerDisplay() {
  const { theme } = useTheme();
  const [msg, setMsg] = useState<CustomerMessage>({ type: "idle", currency: "MAD", promos: [] });
  const listRef = useRef<HTMLDivElement>(null);
  const welcome = customerDisplaySettings().welcome || "Bienvenue";
  const name = theme.brand.displayName || "";

  useEffect(() => {
    const off = onCustomer((m) => {
      if (m.type !== "hello") setMsg(m);
    });
    publishCustomer({ type: "hello" });
    document.title = "Écran client";
    return off;
  }, []);
  useEffect(() => {
    if (msg.type === "order") listRef.current?.querySelector(".cd-line.last")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [msg]);

  const brand = (
    <div className="cd-brand">
      {theme.brand.logoDataUrl ? <img src={theme.brand.logoDataUrl} alt="" /> : <span className="cd-mark">{(name || "T").slice(0, 1).toUpperCase()}</span>}
      {name && <span>{name}</span>}
    </div>
  );

  if (msg.type === "idle" || msg.type === "hello") {
    const promos = msg.type === "idle" ? msg.promos : [];
    return (
      <div className="cd cd-idle">
        {brand}
        <h1 className="cd-welcome">{welcome}</h1>
        {promos.length > 0 && (
          <div className="cd-promos">
            <div className="cd-promos-title">En ce moment</div>
            {promos.slice(0, 6).map((p, i) => (
              <div key={i} className="cd-promo">
                <span className="cd-promo-badge">{p.badge}</span>
                <span>{p.name}</span>
              </div>
            ))}
          </div>
        )}
        <div className="cd-foot"><ThunderMark size={16} tone="light" /> Thunder</div>
      </div>
    );
  }

  if (msg.type === "done") {
    return (
      <div className="cd cd-done">
        {brand}
        <div className="cd-check">✓</div>
        <h1>Merci de votre visite</h1>
        {msg.changeMinor > 0 && (
          <div className="cd-change">
            <span>Votre monnaie</span>
            <strong>{money(msg.changeMinor, msg.currency)}</strong>
          </div>
        )}
      </div>
    );
  }

  if (msg.type === "payment") {
    return (
      <div className="cd cd-pay">
        {brand}
        <div className="cd-pay-grid">
          <div><span>Total à payer</span><strong>{money(msg.totalMinor, msg.currency)}</strong></div>
          <div><span>Reçu</span><strong>{money(msg.paidMinor, msg.currency)}</strong></div>
          {msg.changeMinor > 0 ? (
            <div className="ok"><span>Monnaie à rendre</span><strong>{money(msg.changeMinor, msg.currency)}</strong></div>
          ) : (
            <div className={msg.remainingMinor > 0 ? "warn" : "ok"}><span>{msg.remainingMinor > 0 ? "Reste à payer" : "Compte juste"}</span><strong>{money(msg.remainingMinor, msg.currency)}</strong></div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="cd cd-order">
      <section className="cd-lines" ref={listRef}>
        {msg.lines.map((l, i) => (
          <div key={i} className={`cd-line${i === msg.lastIndex ? " last" : ""}`}>
            <span className="cd-qty">{l.qty}</span>
            <span className="cd-label">
              {l.label}
              {l.promo && <span className="cd-line-promo">{l.promo}</span>}
            </span>
            <span className="cd-amount">{money(l.totalMinor, msg.currency)}</span>
          </div>
        ))}
      </section>
      <aside className="cd-total">
        {brand}
        <div className="cd-total-box">
          <span>{msg.itemCount} article(s)</span>
          {msg.discountMinor > 0 && <span className="cd-saved">Vous économisez {money(msg.discountMinor, msg.currency)}</span>}
          <span className="cd-total-label">Total</span>
          <strong>{money(msg.totalMinor, msg.currency)}</strong>
        </div>
      </aside>
    </div>
  );
}
