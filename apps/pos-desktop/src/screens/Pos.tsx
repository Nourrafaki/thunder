import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { computeSale, type SaleLineInput } from "@thunder/domain";
import { ApiError, describeError, get, getText, post, type ProductView, type SaleView } from "../api.ts";
import { money, newIdempotencyKey, parseMoney, qty as fmtQty } from "../format.ts";
import { useT } from "../i18n.ts";
import type { AppContextValue } from "../App.tsx";
import { printSale, type PrinterSettingsView } from "../print.ts";
import { useTheme } from "../theme.tsx";

interface CartLine {
  productId: string;
  label: string;
  unitPriceMinor: number;
  taxRateBp: number;
  priceIncludesTax: boolean;
  qtyMilli: number;
  discountBp?: number;
  discountReason?: string;
}

type PayMethod = "cash" | "card_terminal" | "mobile" | "other";

export function Pos({ ctx }: { ctx: AppContextValue }) {
  const { t } = useT();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ProductView[]>([]);
  const [favorites, setFavorites] = useState<ProductView[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [message, setMessage] = useState<{ kind: "error" | "warn" | "ok"; text: string; unknownCode?: string } | null>(null);
  const [paying, setPaying] = useState(false);
  const [held, setHeld] = useState<{ id: string; label: string | null; userName: string; lineCount: number }[]>([]);
  const [showHeld, setShowHeld] = useState(false);
  const [done, setDone] = useState<{ sale: SaleView; receipt: string } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { theme, setPosBusy } = useTheme();

  // Vente en cours (panier, paiement ou ticket affiché) : un nouveau thème attend la fin de la vente.
  useEffect(() => {
    setPosBusy(cart.length > 0 || paying || !!done);
  }, [cart.length, paying, done, setPosBusy]);
  useEffect(() => () => setPosBusy(false), [setPosBusy]);

  const loadFavorites = useCallback(() => get<ProductView[]>("/catalog/favorites").then(setFavorites).catch(() => undefined), []);
  const loadHeld = useCallback(() => get<typeof held>("/sales/held").then(setHeld).catch(() => undefined), []);
  useEffect(() => {
    void loadFavorites();
    void loadHeld();
  }, [loadFavorites, loadHeld]);

  const computed = useMemo(() => {
    if (cart.length === 0) return null;
    try {
      const inputs: SaleLineInput[] = cart.map((l) => ({
        productId: l.productId,
        label: l.label,
        qtyMilli: l.qtyMilli,
        unitPriceMinor: l.unitPriceMinor,
        taxRateBp: l.taxRateBp,
        priceIncludesTax: l.priceIncludesTax,
        ...(l.discountBp ? { discount: { kind: "percent" as const, value: l.discountBp } } : {})
      }));
      return computeSale(inputs);
    } catch {
      return null;
    }
  }, [cart]);

  const addProduct = (p: ProductView, qtyMilli = 1000) => {
    setCart((c) => {
      const idx = c.findIndex((l) => l.productId === p.id && !l.discountBp);
      if (idx >= 0) {
        const next = [...c];
        next[idx] = { ...next[idx]!, qtyMilli: next[idx]!.qtyMilli + qtyMilli };
        setSelected(idx);
        return next;
      }
      setSelected(c.length);
      return [...c, { productId: p.id, label: p.name, unitPriceMinor: p.priceMinor, taxRateBp: p.taxRateBp, priceIncludesTax: p.priceIncludesTax, qtyMilli }];
    });
    if (p.trackStock && p.stockMilli !== null && p.stockMilli - qtyMilli < 0) {
      setMessage({ kind: "warn", text: `Stock insuffisant pour « ${p.name} » (${fmtQty(p.stockMilli)} en stock). Vente autorisée, écart à régulariser.` });
    } else setMessage(null);
    setQuery("");
    setResults([]);
    searchRef.current?.focus();
  };

  const runSearch = useCallback(async (q: string) => {
    if (!q.trim()) return setResults([]);
    try {
      const r = await get<{ exact: boolean; products: ProductView[] }>(`/catalog/search?q=${encodeURIComponent(q)}`);
      setResults(r.products);
    } catch (e) {
      setMessage({ kind: "error", text: describeError(e) });
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => void runSearch(query), 150);
    return () => clearTimeout(id);
  }, [query, runSearch]);

  const onSearchEnter = async () => {
    const code = query.trim();
    if (!code) return;
    try {
      const r = await get<{ product: ProductView; qtyMilli: number }>(`/catalog/scan/${encodeURIComponent(code)}`);
      addProduct(r.product, r.qtyMilli);
    } catch (e) {
      if (e instanceof ApiError && e.code === "UNKNOWN_BARCODE") {
        if (results.length === 1) return addProduct(results[0]!);
        setMessage({ kind: "warn", text: `${t("unknownCode")} (${code})`, unknownCode: code });
      } else setMessage({ kind: "error", text: describeError(e) });
    }
  };

  const changeQty = (idx: number, delta: number) =>
    setCart((c) => c.map((l, i) => (i === idx ? { ...l, qtyMilli: Math.max(1000, l.qtyMilli + delta * 1000) } : l)));
  const setQty = (idx: number, value: string) => {
    const n = Number(value.replace(",", "."));
    if (!Number.isFinite(n) || n <= 0) return;
    setCart((c) => c.map((l, i) => (i === idx ? { ...l, qtyMilli: Math.round(n * 1000) } : l)));
  };
  const removeLine = (idx: number) => {
    setCart((c) => c.filter((_, i) => i !== idx));
    setSelected(null);
  };
  const setDiscount = (idx: number, pct: string, reason: string) => {
    const n = Number(pct.replace(",", "."));
    const bp = Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
    if (bp > ctx.actor.maxLineDiscountBp) {
      setMessage({ kind: "error", text: `Remise au-delà de votre plafond (${ctx.actor.maxLineDiscountBp / 100} %).` });
      return;
    }
    setCart((c) => c.map((l, i) => (i === idx ? { ...l, discountBp: bp || undefined, discountReason: reason || undefined } : l)));
  };

  const holdCart = async () => {
    if (cart.length === 0) return;
    try {
      await post("/sales/hold", { cart: { lines: cart.map((l) => ({ productId: l.productId, qtyMilli: l.qtyMilli, ...(l.discountBp ? { discount: { kind: "percent", value: l.discountBp, reason: l.discountReason } } : {}) })) } });
      setCart([]);
      setMessage({ kind: "ok", text: "Panier mis en attente." });
      await loadHeld();
    } catch (e) {
      setMessage({ kind: "error", text: describeError(e) });
    }
  };

  const resumeHeld = async (id: string) => {
    try {
      const c = await post<{ lines: { productId: string; qtyMilli: number; discount?: { value: number; reason?: string } }[] }>(`/sales/held/${id}/take`);
      const lines: CartLine[] = [];
      for (const l of c.lines) {
        const p = await get<ProductView>(`/catalog/products/${l.productId}`);
        lines.push({ productId: p.id, label: p.name, unitPriceMinor: p.priceMinor, taxRateBp: p.taxRateBp, priceIncludesTax: p.priceIncludesTax, qtyMilli: l.qtyMilli, ...(l.discount ? { discountBp: l.discount.value, discountReason: l.discount.reason } : {}) });
      }
      setCart(lines);
      setShowHeld(false);
      await loadHeld();
    } catch (e) {
      setMessage({ kind: "error", text: describeError(e) });
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F12") {
        e.preventDefault();
        if (cart.length && !paying && !done) setPaying(true);
      } else if (e.key === "F9") {
        e.preventDefault();
        void holdCart();
      } else if (e.key === "F2") {
        e.preventDefault();
        searchRef.current?.focus();
      } else if (e.key === "Escape") {
        setPaying(false);
        setShowHeld(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, paying, done]);

  const onSaleDone = async (sale: SaleView) => {
    const receipt = await getText(`/sales/${sale.id}/receipt`).catch(() => "");
    setDone({ sale, receipt });
    setPaying(false);
    setCart([]);
    setSelected(null);
    await ctx.refreshSession();
    await loadFavorites();
  };

  const shown = query.trim() ? results : favorites;

  return (
    <div className={`pos${theme.layout.cartSide === "left" ? " cart-left" : ""}`}>
      <section className="pos-left">
        <input
          ref={searchRef}
          className="search"
          autoFocus
          placeholder={t("search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void onSearchEnter();
            }
          }}
        />
        {message && (
          <div className={`alert ${message.kind}`}>
            {message.text}
            {message.unknownCode && ctx.can("catalog.edit") && (
              <QuickCreate code={message.unknownCode} onCreated={(p) => { setMessage(null); addProduct(p); }} />
            )}
          </div>
        )}
        {!ctx.session && <div className="alert warn">{t("noSession")} Ouvrir la caisse dans l'onglet « {t("cash")} » avant d'encaisser.</div>}
        <div className="muted">{query.trim() ? `${results.length} résultat(s)` : t("favorites")}</div>
        <div className="tiles">
          {shown.map((p) => (
            <button key={p.id} className="tile" onClick={() => addProduct(p)}>
              <span className="name">{p.name}</span>
              <span className="foot">
                <span className="price">{money(p.priceMinor, ctx.currency)}</span>
                {theme.layout.showStockOnTiles && p.trackStock && p.stockMilli !== null && (
                  <span className={`stock${p.stockMilli <= 0 ? " badge warn" : ""}`}>{fmtQty(p.stockMilli)} {p.unit}</span>
                )}
              </span>
            </button>
          ))}
          {shown.length === 0 && <div className="muted">Aucun article. Ajoutez des favoris dans le catalogue.</div>}
        </div>
      </section>

      <section className="pos-right">
        <div className="row">
          <h2 className="grow">{t("cart")}</h2>
          <button onClick={() => setShowHeld(true)} disabled={held.length === 0}>{t("held")} ({held.length})</button>
          <button className="ghost" onClick={() => { setCart([]); setSelected(null); }} disabled={cart.length === 0}>{t("clear")}</button>
        </div>
        <div className="cart">
          {cart.length === 0 && <div className="muted" style={{ padding: 14 }}>{t("emptyCart")}</div>}
          {cart.map((l, idx) => {
            const cl = computed?.lines[idx];
            return (
              <div key={idx} className={`cart-line ${selected === idx ? "selected" : ""}`} onClick={() => setSelected(idx)}>
                <div>
                  <div className="label">{l.label}</div>
                  <div className="detail">
                    {fmtQty(l.qtyMilli)} × {money(l.unitPriceMinor, ctx.currency)}
                    {l.discountBp ? ` · remise ${l.discountBp / 100} %` : ""}
                  </div>
                  {selected === idx && (
                    <div className="qty-controls" onClick={(e) => e.stopPropagation()}>
                      <button onClick={() => changeQty(idx, -1)}>−</button>
                      <input style={{ width: 80, minHeight: 36 }} defaultValue={fmtQty(l.qtyMilli)} onBlur={(e) => setQty(idx, e.target.value)} />
                      <button onClick={() => changeQty(idx, 1)}>+</button>
                      {ctx.actor.maxLineDiscountBp > 0 && (
                        <input style={{ width: 90, minHeight: 36 }} placeholder={t("discount")} defaultValue={l.discountBp ? String(l.discountBp / 100) : ""} onBlur={(e) => setDiscount(idx, e.target.value, l.discountReason ?? "")} />
                      )}
                      <button className="danger" onClick={() => removeLine(idx)}>{t("remove")}</button>
                    </div>
                  )}
                </div>
                <div className="amount">{cl ? money(cl.netMinor, ctx.currency) : ""}</div>
              </div>
            );
          })}
        </div>
        <div className="totals">
          {computed && computed.totals.discountMinor > 0 && (
            <>
              <div className="line"><span>{t("subtotal")}</span><span>{money(computed.totals.grossMinor, ctx.currency)}</span></div>
              <div className="line"><span>{t("discounts")}</span><span>−{money(computed.totals.discountMinor, ctx.currency)}</span></div>
            </>
          )}
          <div className="line grand"><span>{t("total")}</span><span>{money(computed?.totals.totalMinor ?? 0, ctx.currency)}</span></div>
          <div className="line muted"><span>{t("taxes")}</span><span>{money(computed?.totals.taxMinor ?? 0, ctx.currency)}</span></div>
          <div className="actions">
            <button onClick={() => void holdCart()} disabled={cart.length === 0}>{t("hold")}</button>
            <button onClick={() => searchRef.current?.focus()}>F2 · {t("search").split(" ")[0]}</button>
            <button className="primary big pay" disabled={cart.length === 0 || !ctx.session} onClick={() => setPaying(true)}>{t("pay")}</button>
          </div>
        </div>
      </section>

      {paying && computed && (
        <PaymentModal ctx={ctx} totalMinor={computed.totals.totalMinor} cart={cart} onCancel={() => setPaying(false)} onDone={onSaleDone} />
      )}
      {showHeld && (
        <div className="modal-backdrop" onClick={() => setShowHeld(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>{t("held")}</h2>
            {held.map((h) => (
              <div key={h.id} className="row" style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                <span className="grow">{h.label ?? "Panier"} · {h.lineCount} ligne(s) · {h.userName}</span>
                <button className="primary" onClick={() => void resumeHeld(h.id)}>{t("resume")}</button>
              </div>
            ))}
          </div>
        </div>
      )}
      {done && (
        <div className="modal-backdrop">
          <div className="modal">
            <h2>{t("receipt")} {done.sale.number}</h2>
            <div className="alert ok">
              Vente enregistrée. {t("change")} : <strong>{money(done.sale.changeMinor, ctx.currency)}</strong>
            </div>
            <ReceiptActions ctx={ctx} saleId={done.sale.id} text={done.receipt} autoPrint />
            <div className="row" style={{ marginTop: 12 }}>
              <button className="primary big grow" autoFocus onClick={() => { setDone(null); searchRef.current?.focus(); }}>{t("newSale")}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function QuickCreate({ code, onCreated }: { code: string; onCreated: (p: ProductView) => void }) {
  const { t } = useT();
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const submit = async () => {
    const minor = parseMoney(price);
    if (!name.trim() || minor === null) return setErr("Nom et prix requis.");
    try {
      onCreated(await post<ProductView>("/catalog/products", { name: name.trim(), priceMinor: minor, barcodes: [code] }));
    } catch (e) {
      setErr(describeError(e));
    }
  };
  return (
    <div className="row" style={{ marginTop: 8 }}>
      <input placeholder={t("product")} value={name} onChange={(e) => setName(e.target.value)} style={{ maxWidth: 260 }} />
      <input placeholder={t("price")} value={price} onChange={(e) => setPrice(e.target.value)} style={{ maxWidth: 120 }} />
      <button className="primary" onClick={() => void submit()}>{t("createProduct")}</button>
      {err && <span>{err}</span>}
    </div>
  );
}

export function ReceiptActions({ ctx, saleId, text, autoPrint = false, onPrinted }: { ctx: AppContextValue; saleId: string; text: string; autoPrint?: boolean; onPrinted?: () => void }) {
  const { t } = useT();
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  const run = async (reprint: boolean) => {
    setBusy(true);
    try {
      const r = await printSale(saleId, { reprint });
      setStatus(r);
      onPrinted?.();
    } catch (e) {
      setStatus({ ok: false, message: describeError(e) });
    } finally {
      setBusy(false);
      await ctx.refreshSession();
    }
  };

  useEffect(() => {
    if (!autoPrint || started.current) return;
    started.current = true;
    // Impression automatique seulement si une imprimante est configurée (sinon la boîte de dialogue gênerait la vente suivante).
    get<PrinterSettingsView>("/settings/printer")
      .then((s) => {
        if (s.transport !== "none" && s.autoPrint) void run(false);
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPrint, saleId]);

  return (
    <div className="stack">
      <div className="receipt">{text}</div>
      {status && <div className={`alert ${status.ok ? "ok" : "error"}`}>{status.message}</div>}
      <div className="row">
        <button disabled={busy} onClick={() => void run(false)}>{status && !status.ok ? t("retryPrint") : t("print")}</button>
        {ctx.can("sale.reprint") && <button disabled={busy} onClick={() => void run(true)}>{t("reprint")}</button>}
        {busy && <span className="muted">Impression…</span>}
      </div>
    </div>
  );
}

function PaymentModal({ ctx, totalMinor, cart, onCancel, onDone }: { ctx: AppContextValue; totalMinor: number; cart: CartLine[]; onCancel: () => void; onDone: (s: SaleView) => Promise<void> }) {
  const { t } = useT();
  const [method, setMethod] = useState<PayMethod>("cash");
  const [tendered, setTendered] = useState<string>("");
  const [split, setSplit] = useState<{ method: PayMethod; amountMinor: number }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const keyRef = useRef(newIdempotencyKey());
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus(), []);

  const splitTotal = split.reduce((a, p) => a + p.amountMinor, 0);
  const remaining = totalMinor - splitTotal;
  const tenderedMinor = parseMoney(tendered) ?? (method !== "cash" ? remaining : 0);
  const change = method === "cash" ? Math.max(0, tenderedMinor - remaining) : 0;
  const enough = tenderedMinor >= remaining;

  const quick = [remaining, ...[2000, 5000, 10000, 20000].filter((v) => v > remaining)].slice(0, 4);

  const addSplit = () => {
    if (tenderedMinor <= 0 || tenderedMinor >= remaining) return;
    setSplit([...split, { method, amountMinor: tenderedMinor }]);
    setTendered("");
  };

  const submit = async () => {
    if (!enough || busy) return;
    setBusy(true);
    setError(null);
    try {
      const payments = [...split, { method, amountMinor: tenderedMinor }];
      const r = await post<{ sale: SaleView; replayed: boolean }>("/sales", {
        idempotencyKey: keyRef.current,
        lines: cart.map((l) => ({ productId: l.productId, qtyMilli: l.qtyMilli, ...(l.discountBp ? { discount: { kind: "percent", value: l.discountBp, reason: l.discountReason } } : {}) })),
        payments
      });
      await onDone(r.sale);
    } catch (e) {
      // La clé d'idempotence est conservée : un réessai ne crée pas de double vente.
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const methods: { k: PayMethod; label: string }[] = [
    { k: "cash", label: t("cashMethod") },
    { k: "card_terminal", label: t("cardMethod") },
    { k: "mobile", label: t("mobileMethod") },
    { k: "other", label: t("otherMethod") }
  ];

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <h2>{t("payment")}</h2>
        {error && <div className="alert error">{error} — réessayer ne créera pas de double vente.</div>}
        <div className="bigamount">{money(remaining, ctx.currency)}</div>
        {split.length > 0 && (
          <div className="muted">
            {split.map((s, i) => (
              <div key={i}>{methods.find((m) => m.k === s.method)?.label} : {money(s.amountMinor, ctx.currency)}</div>
            ))}
          </div>
        )}
        <div className="quick">
          {methods.map((m) => (
            <button key={m.k} className={method === m.k ? "primary" : ""} onClick={() => setMethod(m.k)}>{m.label}</button>
          ))}
        </div>
        <div className="field">
          <label>{method === "cash" ? t("received") : "Montant"}</label>
          <input
            ref={inputRef}
            inputMode="decimal"
            value={tendered}
            placeholder={(remaining / 100).toFixed(2)}
            onChange={(e) => setTendered(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit();
            }}
          />
        </div>
        {method === "cash" && (
          <div className="quick">
            {quick.map((v) => (
              <button key={v} onClick={() => setTendered((v / 100).toFixed(2))}>{money(v, ctx.currency)}</button>
            ))}
          </div>
        )}
        {method === "cash" && <div className="line row"><span className="grow">{t("change")}</span><strong>{money(change, ctx.currency)}</strong></div>}
        <div className="row" style={{ marginTop: 12 }}>
          <button onClick={onCancel}>{t("cancel")} (Échap)</button>
          <button onClick={addSplit} disabled={tenderedMinor <= 0 || tenderedMinor >= remaining}>Paiement partagé +</button>
          <button className="primary big grow" disabled={!enough || busy} onClick={() => void submit()}>{t("validate")}</button>
        </div>
        <p className="muted">Terminal bancaire autonome : saisir ou confirmer le montant accepté par le TPE. Aucun numéro de carte n'est traité.</p>
      </div>
    </div>
  );
}
