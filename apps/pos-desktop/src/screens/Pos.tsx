import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { bestPromotion, computeSale, promotionBadge, promotionIsLive, promotionTargets, type Promotion, type SaleLineInput } from "@thunder/domain";
import { ApiError, describeError, get, getText, post, type ProductView, type SaleView } from "../api.ts";
import { money, newIdempotencyKey, parseMoney, qty as fmtQty } from "../format.ts";
import { useT } from "../i18n.ts";
import type { AppContextValue } from "../App.tsx";
import { printSale, type PrinterSettingsView } from "../print.ts";
import { useTheme } from "../theme.tsx";
import { categoryColor as catColorOf, hashColor } from "../categoryColors.ts";
import { Icon, type IconName } from "../icons.tsx";
import { connectScale, subscribeScale, type ScaleConfig, type ScaleState } from "../scale.ts";
import { onCustomer, publishCustomer, type CustomerMessage } from "../customerChannel.ts";
import { playDrawerSound } from "../sound.ts";

/*
 * Écran de vente organisé comme les caisses tactiles courantes (type Odoo POS) :
 *   1. Commande : articles par catégorie à toucher + ticket avec pavé numérique (Qté / % Remise) ;
 *   2. Paiement : plein écran — toucher un moyen de paiement, taper le montant, « Valider » ;
 *   3. Reçu     : plein écran — rendu en grand, impression, « Nouvelle commande ».
 * Le moteur reste l'autorité : prix, taxes, plafonds de remise et paiements sont revérifiés par le service.
 */

interface CartLine {
  productId: string;
  label: string;
  unit: string;
  categoryId: string | null;
  unitPriceMinor: number;
  taxRateBp: number;
  priceIncludesTax: boolean;
  qtyMilli: number;
  discountBp?: number;
  discountReason?: string;
}

interface Category {
  id: string;
  name: string;
  color: string | null;
  productCount: number;
}

type PayMethod = "cash" | "card_terminal" | "mobile" | "other";
type Phase = "order" | "payment" | "receipt";
type PadMode = "qty" | "discount";

/**
 * Poste tactile : on n'ouvre pas le clavier de Windows (il masque la caisse). La recherche utilise le clavier
 * intégré (TouchKeyboard) et la douchette est captée sans que le champ ait le focus.
 */
const TOUCH = (() => {
  // Forçage possible (écran mal détecté) : localStorage « thunder.touch » = "1" ou "0".
  try {
    const forced = localStorage.getItem("thunder.touch");
    if (forced === "1" || forced === "0") return forced === "1";
  } catch {
    /* stockage indisponible : détection automatique */
  }
  return typeof window !== "undefined" && (navigator.maxTouchPoints > 0 || window.matchMedia?.("(pointer: coarse)").matches === true);
})();

/** Tuiles affichées d'un coup (grands catalogues : « Afficher plus », ou la recherche). */
const PAGE = 120;

const colorFor = hashColor;

/** Saisie au pavé : chiffres, une virgule, au plus `decimals` décimales. */
function pushKey(buffer: string, key: string, decimals: number): string {
  if (key === ",") return buffer.includes(".") || decimals === 0 ? buffer : (buffer || "0") + ".";
  const dot = buffer.indexOf(".");
  if (dot >= 0 && buffer.length - dot - 1 >= decimals) return buffer;
  if (buffer === "0") return key;
  if (buffer.replace(".", "").length >= 9) return buffer;
  return buffer + key;
}

const toNumber = (buffer: string) => (buffer === "" || buffer === "." ? 0 : Number(buffer));
const toMinor = (buffer: string) => Math.round(toNumber(buffer) * 100);
const minorToBuffer = (minor: number) => (minor % 100 === 0 ? String(minor / 100) : (minor / 100).toFixed(2));

export function Pos({ ctx }: { ctx: AppContextValue }) {
  const { t } = useT();
  const { theme, setPosBusy } = useTheme();
  const [phase, setPhase] = useState<Phase>("order");
  const [products, setProducts] = useState<ProductView[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [category, setCategoryState] = useState<string>("all");
  const [limit, setLimit] = useState(PAGE);
  const setCategory = (c: string) => {
    setCategoryState(c);
    setLimit(PAGE);
  };
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ProductView[] | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [padMode, setPadMode] = useState<PadMode>("qty");
  const [buffer, setBuffer] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "error" | "warn" | "ok"; text: string; unknownCode?: string } | null>(null);
  const [held, setHeld] = useState<{ id: string; label: string | null; userName: string; lineCount: number }[]>([]);
  const [showHeld, setShowHeld] = useState(false);
  const [openPrompt, setOpenPrompt] = useState(true);
  const [done, setDone] = useState<{ sale: SaleView; receipt: string } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [keyboard, setKeyboard] = useState(false);
  /** Au clavier physique, le curseur revient dans la recherche ; en tactile, jamais (pas de clavier Windows). */
  const focusSearch = () => {
    if (!TOUCH) searchRef.current?.focus();
  };

  // Vente en cours (ticket, paiement ou reçu affiché) : un nouveau thème attend la fin de la vente.
  useEffect(() => {
    setPosBusy(cart.length > 0 || phase !== "order");
  }, [cart.length, phase, setPosBusy]);
  useEffect(() => () => setPosBusy(false), [setPosBusy]);

  const loadCatalog = useCallback(async () => {
    try {
      const [p, c] = await Promise.all([get<ProductView[]>("/catalog/products?limit=1000"), get<Category[]>("/catalog/categories")]);
      setProducts(p);
      setCategories(c.filter((x) => x.productCount > 0));
    } catch (e) {
      setMessage({ kind: "error", text: describeError(e) });
    }
  }, []);
  // Avertissements et confirmations : notification brève qui ne décale pas les articles.
  useEffect(() => {
    if (!message || message.unknownCode || message.kind === "error") return;
    const id = setTimeout(() => setMessage(null), 4000);
    return () => clearTimeout(id);
  }, [message]);
  const loadHeld = useCallback(() => get<typeof held>("/sales/held").then(setHeld).catch(() => undefined), []);
  useEffect(() => {
    void loadCatalog();
    void loadHeld();
  }, [loadCatalog, loadHeld]);

  // Écran tactile : on démarre sur les Favoris s'il y en a (plus rapide que de parcourir tout le catalogue).
  const startedOnFav = useRef(false);
  useEffect(() => {
    if (startedOnFav.current || products.length === 0) return;
    startedOnFav.current = true;
    if (products.some((p) => p.isFavorite)) setCategoryState("fav");
  }, [products]);

  // Quantité déjà dans le ticket, affichée sur les tuiles.
  const inCart = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of cart) m.set(l.productId, (m.get(l.productId) ?? 0) + Math.max(0, l.qtyMilli));
    return m;
  }, [cart]);

  // « Vider » demande une confirmation (évite d'effacer une commande d'un toucher accidentel).
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => {
    if (!confirmClear) return;
    const id = setTimeout(() => setConfirmClear(false), 3000);
    return () => clearTimeout(id);
  }, [confirmClear]);

  /** +1 / −1 sur la ligne sélectionnée (boutons tactiles sous la ligne). */
  const bump = (idx: number, delta: number) => {
    setBuffer(null);
    setCart((c) => c.map((l, i) => (i === idx ? { ...l, qtyMilli: Math.max(1000, Math.round(l.qtyMilli / 1000) * 1000 + delta * 1000) } : l)));
  };

  const categoryColor = useMemo(() => new Map(categories.map((c) => [c.id, catColorOf(c)])), [categories]);
  const hasFavorites = products.some((p) => p.isFavorite);

  // Promotions en vigueur : rechargées régulièrement ; le moteur refait exactement le même calcul à l'encaissement.
  const [promos, setPromos] = useState<Promotion[]>([]);
  useEffect(() => {
    const load = () => get<Promotion[]>("/promotions/live").then(setPromos).catch(() => undefined);
    void load();
    const id = setInterval(load, 120_000);
    return () => clearInterval(id);
  }, []);
  const linePromos = useMemo(() => {
    const now = new Date().toISOString();
    return cart.map((l) => (l.discountBp ? null : bestPromotion(promos, { productId: l.productId, categoryId: l.categoryId, qtyMilli: Math.max(1, l.qtyMilli), unitPriceMinor: l.unitPriceMinor }, now)));
  }, [cart, promos]);
  /** Badge « promo » d'une tuile : la première promotion en vigueur qui vise l'article. */
  const tilePromo = useCallback(
    (p: ProductView) => {
      const now = new Date().toISOString();
      const hit = promos.find((x) => promotionIsLive(x, now) && promotionTargets(x, { productId: p.id, categoryId: p.categoryId }));
      return hit ? promotionBadge(hit) : null;
    },
    [promos]
  );

  const computed = useMemo(() => {
    if (cart.length === 0) return null;
    try {
      const inputs: SaleLineInput[] = cart.map((l, i) => {
        const promo = linePromos[i];
        return {
          productId: l.productId,
          label: l.label,
          qtyMilli: Math.max(1, l.qtyMilli),
          unitPriceMinor: l.unitPriceMinor,
          taxRateBp: l.taxRateBp,
          priceIncludesTax: l.priceIncludesTax,
          ...(l.discountBp
            ? { discount: { kind: "percent" as const, value: l.discountBp } }
            : promo
              ? { discount: { kind: "fixed" as const, value: promo.discountMinor } }
              : {})
        };
      });
      return computeSale(inputs);
    } catch {
      return null;
    }
  }, [cart, linePromos]);

  // La ligne sélectionnée (souvent la dernière ajoutée) reste visible dans le ticket.
  useEffect(() => {
    if (selected !== null) document.querySelector(".oline.selected, .spos-line.selected")?.scrollIntoView({ block: "nearest" });
  }, [selected, cart.length]);

  const selectLine = (idx: number | null) => {
    setSelected(idx);
    setBuffer(null);
  };

  // Retour visuel : la tuile touchée répond, la ligne concernée glisse en place.
  const [flash, setFlash] = useState<{ line: number; product: string; tick: number }>({ line: -1, product: "", tick: 0 });
  const [weighing, setWeighing] = useState<ProductView | null>(null);
  const [mult, setMult] = useState<number | null>(null);
  const multRef = useRef<number | null>(null);
  const [picker, setPicker] = useState(false);
  const [priceCheck, setPriceCheck] = useState(false);
  const [lastSale, setLastSale] = useState<{ number: string; changeMinor: number; totalMinor: number } | null>(null);
  const [scaleCfg, setScaleCfg] = useState<(ScaleConfig & { connection: "none" | "serial" }) | null>(null);
  useEffect(() => {
    get<ScaleConfig & { connection: "none" | "serial" }>("/settings/scale")
      .then((c) => {
        setScaleCfg(c);
        if (c.connection === "serial") void connectScale(c, false);
      })
      .catch(() => undefined);
  }, []);
  const byWeight = (p: ProductView) => p.unit === "kg";
  /** Toucher une tuile (ou choisir un résultat) : un article au kilo ouvre la pesée, les autres s'ajoutent. */
  const pick = (p: ProductView) => (byWeight(p) ? setWeighing(p) : addProduct(p));

  const addProduct = (p: ProductView, qtyMilli = 1000) => {
    // Mode supermarché : « 6 × » puis scan = 6 articles (jamais pour un article au poids).
    const m = multRef.current;
    if (m) {
      if (!byWeight(p)) qtyMilli = qtyMilli * m;
      multRef.current = null;
      setMult(null);
    }
    const merge = !byWeight(p);
    const existing = merge ? cart.findIndex((l) => l.productId === p.id && !l.discountBp) : -1;
    setFlash((f) => ({ line: existing >= 0 ? existing : cart.length, product: p.id, tick: f.tick + 1 }));
    setCart((c) => {
      const idx = merge ? c.findIndex((l) => l.productId === p.id && !l.discountBp) : -1;
      if (idx >= 0) {
        const next = [...c];
        next[idx] = { ...next[idx]!, qtyMilli: Math.max(0, next[idx]!.qtyMilli) + qtyMilli };
        setSelected(idx);
        return next;
      }
      setSelected(c.length);
      return [...c, { productId: p.id, label: p.name, unit: p.unit, categoryId: p.categoryId, unitPriceMinor: p.priceMinor, taxRateBp: p.taxRateBp, priceIncludesTax: p.priceIncludesTax, qtyMilli }];
    });
    setBuffer(null);
    setPadMode("qty");
    if (p.trackStock && p.stockMilli !== null && p.stockMilli - qtyMilli < 0) {
      setMessage({ kind: "warn", text: `Stock insuffisant pour « ${p.name} » (${fmtQty(p.stockMilli)} en stock). Vente autorisée, écart à régulariser.` });
    } else setMessage(null);
    if (query) {
      setQuery("");
      setResults(null);
    }
    setKeyboard(false);
    focusSearch();
  };

  // Recherche (nom, référence, code) pendant la frappe ; Entrée = code-barres exact (douchette).
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults(null);
      return;
    }
    const id = setTimeout(() => {
      get<{ exact: boolean; products: ProductView[] }>(`/catalog/search?q=${encodeURIComponent(q)}`)
        .then((r) => setResults(r.products))
        .catch((e) => setMessage({ kind: "error", text: describeError(e) }));
    }, 150);
    return () => clearTimeout(id);
  }, [query]);

  const onSearchEnter = async () => {
    const code = query.trim();
    if (!code) return;
    try {
      const r = await get<{ product: ProductView; qtyMilli: number; scale?: { content: string; value: number } }>(`/catalog/scan/${encodeURIComponent(code)}`);
      if (!r.scale && byWeight(r.product)) {
        setQuery("");
        setResults(null);
        setWeighing(r.product);
      } else addProduct(r.product, r.qtyMilli);
    } catch (e) {
      if (e instanceof ApiError && e.code === "UNKNOWN_BARCODE") {
        if (results?.length === 1) return pick(results[0]!);
        setMessage({ kind: "warn", text: `${t("unknownCode")} (${code})`, unknownCode: code });
      } else setMessage({ kind: "error", text: describeError(e) });
    }
  };

  const removeLine = (idx: number) => {
    const nextLen = cart.length - 1;
    setCart((c) => c.filter((_, i) => i !== idx));
    selectLine(nextLen > 0 ? Math.min(idx, nextLen - 1) : null);
  };

  const applyBuffer = (idx: number, next: string) => {
    const n = toNumber(next);
    if (padMode === "qty") {
      setBuffer(next);
      // 0 provisoire : la ligne reste affichée ; un second ⌫ la supprime.
      setCart((c) => c.map((l, i) => (i === idx ? { ...l, qtyMilli: Math.round(n * 1000) } : l)));
      return;
    }
    const bp = Math.round(Math.min(n, 100) * 100);
    if (bp > ctx.actor.maxLineDiscountBp) {
      setMessage({ kind: "error", text: `Remise au-delà de votre plafond (${ctx.actor.maxLineDiscountBp / 100} %).` });
      return;
    }
    setBuffer(next);
    setMessage(null);
    setCart((c) => c.map((l, i) => (i === idx ? { ...l, discountBp: bp || undefined } : l)));
  };

  /** Pavé du ticket : la première touche remplace la valeur de la ligne, les suivantes complètent. */
  const padPress = (key: string) => {
    if (selected === null || !cart[selected]) return;
    if (key === "del") {
      if (buffer === "" && padMode === "qty") return removeLine(selected);
      return applyBuffer(selected, buffer === null ? "" : buffer.slice(0, -1));
    }
    applyBuffer(selected, pushKey(buffer ?? "", key, padMode === "qty" ? 3 : 2));
  };

  const switchMode = (m: PadMode) => {
    setPadMode(m);
    setBuffer(null);
  };

  const holdCart = async () => {
    const lines = cart.filter((l) => l.qtyMilli > 0);
    if (lines.length === 0) return;
    try {
      await post("/sales/hold", { cart: { lines: lines.map((l) => ({ productId: l.productId, qtyMilli: l.qtyMilli, ...(l.discountBp ? { discount: { kind: "percent", value: l.discountBp, reason: l.discountReason } } : {}) })) } });
      setCart([]);
      selectLine(null);
      setMessage({ kind: "ok", text: "Commande mise en attente." });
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
        lines.push({ productId: p.id, label: p.name, unit: p.unit, categoryId: p.categoryId, unitPriceMinor: p.priceMinor, taxRateBp: p.taxRateBp, priceIncludesTax: p.priceIncludesTax, qtyMilli: l.qtyMilli, ...(l.discount ? { discountBp: l.discount.value, discountReason: l.discount.reason } : {}) });
      }
      setCart(lines);
      selectLine(lines.length ? lines.length - 1 : null);
      setShowHeld(false);
      await loadHeld();
    } catch (e) {
      setMessage({ kind: "error", text: describeError(e) });
    }
  };

  const hasZero = cart.some((l) => l.qtyMilli <= 0);
  const canPay = cart.length > 0 && !hasZero && !!ctx.session && !!computed;
  const goPay = () => {
    if (canPay) setPhase("payment");
    else if (hasZero) setMessage({ kind: "warn", text: "Une ligne a une quantité de 0 : corrigez-la ou supprimez-la (⌫)." });
    else if (!ctx.session) setOpenPrompt(true);
  };

  useEffect(() => {
    if (phase !== "order") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F12") {
        e.preventDefault();
        goPay();
      } else if (e.key === "F9") {
        e.preventDefault();
        void holdCart();
      } else if (e.key === "F2") {
        e.preventDefault();
        focusSearch();
      } else if (e.key === "Escape") {
        setShowHeld(false);
        setKeyboard(false);
        setQuery("");
      } else {
        // Douchette ou clavier physique alors qu'aucun champ n'a le focus (cas normal en tactile).
        const el = document.activeElement;
        const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
        if (typing || e.ctrlKey || e.altKey || e.metaKey || document.querySelector(".modal-backdrop")) return;
        if (e.key === "Enter") {
          if (query.trim()) {
            e.preventDefault();
            void onSearchEnter();
          }
        } else if (e.key === "Backspace") {
          setQuery((q) => q.slice(0, -1));
        } else if (e.key.length === 1) {
          e.preventDefault();
          setQuery((q) => q + e.key);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart, phase, ctx.session, computed, query, results]);

  // Écran client : la caisse publie l'état (accueil + promotions, ticket en cours) ; paiement et fin de vente
  // sont publiés par l'écran de paiement et l'écran de reçu.
  const customerState = useMemo<CustomerMessage | null>(() => {
    if (phase !== "order") return null;
    if (cart.length === 0 || !computed) {
      const now = new Date().toISOString();
      return { type: "idle", currency: ctx.currency, promos: promos.filter((p) => promotionIsLive(p, now)).map((p) => ({ badge: promotionBadge(p), name: p.name })) };
    }
    return {
      type: "order",
      currency: ctx.currency,
      lines: cart.map((l, i) => ({
        label: l.label,
        qty: fmtQty(Math.max(0, l.qtyMilli)),
        unit: l.unit,
        totalMinor: computed.lines[i]?.netMinor ?? 0,
        promo: !l.discountBp && linePromos[i] ? promotionBadge(linePromos[i]!.promotion) : l.discountBp ? `−${l.discountBp / 100} %` : null
      })),
      totalMinor: computed.totals.totalMinor,
      discountMinor: computed.totals.discountMinor,
      itemCount: cart.reduce((a, l) => a + (l.qtyMilli % 1000 === 0 ? l.qtyMilli / 1000 : 1), 0),
      lastIndex: flash.line >= 0 ? flash.line : cart.length - 1
    };
  }, [phase, cart, computed, promos, linePromos, flash.line, ctx.currency]);
  const customerRef = useRef(customerState);
  customerRef.current = customerState;
  useEffect(() => {
    if (customerState) publishCustomer(customerState);
  }, [customerState]);
  useEffect(
    () =>
      onCustomer((m) => {
        if (m.type === "hello" && customerRef.current) publishCustomer(customerRef.current);
      }),
    []
  );

  const onSaleDone = async (sale: SaleView) => {
    setLastSale({ number: sale.number, changeMinor: sale.changeMinor, totalMinor: sale.totals.totalMinor });
    publishCustomer({ type: "done", currency: ctx.currency, totalMinor: sale.totals.totalMinor, changeMinor: sale.changeMinor });
    const receipt = await getText(`/sales/${sale.id}/receipt`).catch(() => "");
    setDone({ sale, receipt });
    setPhase("receipt");
    setCart([]);
    selectLine(null);
    setMessage(null);
    await ctx.refreshSession();
    void loadCatalog(); // stocks à jour sur les tuiles
  };

  const newOrder = useCallback(() => {
    setDone(null);
    setPhase("order");
    setTimeout(focusSearch, 0);
  }, []);

  if (phase === "payment" && computed) {
    return <PaymentScreen ctx={ctx} totalMinor={computed.totals.totalMinor} cart={cart} onBack={() => setPhase("order")} onDone={onSaleDone} />;
  }
  if (phase === "receipt" && done) {
    return <ReceiptScreen ctx={ctx} sale={done.sale} receipt={done.receipt} onNext={newOrder} />;
  }

  const shown = results ?? products.filter((p) => (category === "all" ? true : category === "fav" ? p.isFavorite : p.categoryId === category));
  const current = selected !== null ? cart[selected] : undefined;
  const itemCount = cart.reduce((a, l) => a + (l.qtyMilli % 1000 === 0 ? l.qtyMilli / 1000 : 1), 0);

  const scanMode = (theme.layout.saleMode ?? "tiles") === "scan";
  const productsSection = (
      <section className="opos-products">
        <div className="opos-search">
          <input
            ref={searchRef}
            className="search"
            autoFocus={!TOUCH}
            inputMode={TOUCH ? "none" : undefined}
            onFocus={() => TOUCH && setKeyboard(true)}
            placeholder={TOUCH ? "Rechercher un article (ou scanner)" : t("search")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void onSearchEnter();
              }
            }}
          />
          {query && (
            <button className="ghost" onClick={() => { setQuery(""); focusSearch(); }}>
              Effacer
            </button>
          )}
          {TOUCH && !keyboard && (
            <button className="kb-toggle" onClick={() => setKeyboard(true)} aria-label="Afficher le clavier">
              <Icon name="keyboard" size={22} />
            </button>
          )}
        </div>
        {!query && (
          <div className="opos-cats">
            <button className={category === "all" ? "active" : ""} onClick={() => setCategory("all")}>Tous</button>
            {hasFavorites && (
              <button className={category === "fav" ? "active" : ""} onClick={() => setCategory("fav")}><Icon name="star" size={16} /> {t("favorites")}</button>
            )}
            {categories.map((c) => (
              <button key={c.id} className={category === c.id ? "active" : ""} onClick={() => setCategory(c.id)} style={{ "--cat": categoryColor.get(c.id) } as React.CSSProperties}>
                <span className="dot" />
                {c.name}
              </button>
            ))}
          </div>
        )}
        {message && !message.unknownCode && message.kind !== "error" && (
          <div className={`toast ${message.kind}`} role="status" onClick={() => setMessage(null)}>
            {message.text}
          </div>
        )}
        {message && (message.unknownCode || message.kind === "error") && (
          <div className={`alert ${message.kind}`}>
            {message.text}
            {message.unknownCode && ctx.can("catalog.edit") && (
              <QuickCreate code={message.unknownCode} onCreated={(p) => { setMessage(null); addProduct(p); void loadCatalog(); }} />
            )}
          </div>
        )}
        {query && <div className="muted small">{results === null ? "Recherche…" : `${results.length} résultat(s) pour « ${query} »`}</div>}
        <div className="ptiles">
          {shown.slice(0, limit).map((p) => {
            const color = (p.categoryId && categoryColor.get(p.categoryId)) || colorFor(p.categoryId ?? p.id);
            const out = p.trackStock && p.stockMilli !== null && p.stockMilli <= 0;
            return (
              <button key={flash.product === p.id ? `${p.id}-${flash.tick}` : p.id} className={`ptile${flash.product === p.id ? " added" : ""}`} onClick={() => pick(p)} style={{ "--cat": color } as React.CSSProperties} title={p.name}>
                {inCart.get(p.id) ? <span className="ptile-incart">×{fmtQty(inCart.get(p.id)!)}</span> : null}
                {tilePromo(p) ? <span className="ptile-promo">{tilePromo(p)}</span> : null}
                <span className="ptile-name">{p.name}</span>
                <span className="ptile-foot">
                  <span className="ptile-price">{money(p.priceMinor, ctx.currency)}</span>
                  {theme.layout.showStockOnTiles && p.trackStock && p.stockMilli !== null && (
                    <span className={`ptile-stock${out ? " out" : ""}`}>{out ? "Rupture" : `${fmtQty(p.stockMilli)} ${p.unit}`}</span>
                  )}
                </span>
              </button>
            );
          })}
          {shown.length === 0 && <div className="muted" style={{ padding: 12 }}>{query ? "Aucun article trouvé." : "Aucun article dans cette catégorie."}</div>}
          {shown.length > limit && (
            <button className="ptiles-more" onClick={() => setLimit((l) => l + PAGE)}>
              Afficher plus ({shown.length - limit} autres articles)
            </button>
          )}
        </div>
        {keyboard && (
          <TouchKeyboard
            onKey={(k) => setQuery((q) => q + k)}
            onBackspace={() => setQuery((q) => q.slice(0, -1))}
            onClear={() => setQuery("")}
            onEnter={() => void onSearchEnter()}
            onClose={() => {
              setKeyboard(false);
              searchRef.current?.blur();
            }}
          />
        )}
      </section>
  );
  const orderSection = (
      <section className="opos-order">
        <div className="opos-order-head">
          <strong className="grow">Commande en cours</strong>
          {held.length > 0 && (
            <button className="ghost" onClick={() => setShowHeld(true)}>
              En attente <span className="count">{held.length}</span>
            </button>
          )}
          {cart.length > 0 &&
            (confirmClear ? (
              <button className="danger" onClick={() => { setCart([]); selectLine(null); setConfirmClear(false); }}>Vider la commande ?</button>
            ) : (
              <button className="ghost" onClick={() => setConfirmClear(true)}>{t("clear")}</button>
            ))}
        </div>
        <div className="olines">
          {cart.length === 0 && (
            <div className="oempty">
              <span className="oempty-icon"><Icon name="cart" size={30} strokeWidth={1.5} /></span>
              <span>Touchez un article ou scannez un code-barres</span>
            </div>
          )}
          {cart.map((l, idx) => {
            const cl = computed?.lines[idx];
            const editing = selected === idx && buffer !== null;
            return (
              <div key={flash.line === idx ? `${idx}-${flash.tick}` : idx} className={`oline-wrap${selected === idx ? " selected" : ""}`}>
              <button className={`oline${selected === idx ? " selected" : ""}${l.qtyMilli <= 0 ? " zero" : ""}${flash.line === idx ? " fresh" : ""}`} onClick={() => selectLine(idx)}>
                <span className="oline-name">
                  <span className={`oline-qty${editing && padMode === "qty" ? " editing" : ""}`}>{editing && padMode === "qty" ? buffer || "0" : fmtQty(l.qtyMilli)}</span>
                  {l.label}
                </span>
                <span className="oline-total">{cl && l.qtyMilli > 0 ? money(cl.netMinor, ctx.currency) : "—"}</span>
                <span className="oline-detail">
                  {money(l.unitPriceMinor, ctx.currency)} / {l.unit}
                  {(!!l.discountBp || (editing && padMode === "discount")) && (
                    <span className={`oline-disc${editing && padMode === "discount" ? " editing" : ""}`}>
                      remise {editing && padMode === "discount" ? buffer || "0" : String((l.discountBp ?? 0) / 100).replace(".", ",")} %
                    </span>
                  )}
                  {!l.discountBp && linePromos[idx] && !(editing && padMode === "discount") && (
                    <span className="oline-promo">
                      {promotionBadge(linePromos[idx]!.promotion)} · −{money(linePromos[idx]!.discountMinor, ctx.currency)}
                    </span>
                  )}
                </span>
              </button>
              {selected === idx && (
                <div className="oline-ctrl">
                  <button onClick={() => bump(idx, -1)} disabled={l.qtyMilli <= 1000} aria-label="Un de moins">−</button>
                  <button onClick={() => bump(idx, 1)} aria-label="Un de plus">+</button>
                  {ctx.actor.maxLineDiscountBp > 0 && (
                    <button className={`txt${padMode === "discount" ? " on" : ""}`} onClick={() => switchMode(padMode === "discount" ? "qty" : "discount")}>
                      % Remise
                    </button>
                  )}
                  <button className="txt danger-soft" onClick={() => removeLine(idx)}>
                    <Icon name="trash" size={18} /> Retirer
                  </button>
                </div>
              )}
              </div>
            );
          })}
        </div>
        <div className="ototal">
          <div className="row">
            <span className="grow muted small">
              {itemCount} article(s)
              {computed && computed.totals.discountMinor > 0 ? ` · remises −${money(computed.totals.discountMinor, ctx.currency)}` : ""}
            </span>
            <span className="muted small">{t("taxes")} {money(computed?.totals.taxMinor ?? 0, ctx.currency)}</span>
          </div>
          <div className="ototal-grand">
            <span>{t("total")}</span>
            <span key={computed?.totals.totalMinor ?? 0} className="bump">{money(computed?.totals.totalMinor ?? 0, ctx.currency)}</span>
          </div>
        </div>
        <div className="opad">
          <div className="numpad">
            {["1", "2", "3"].map((k) => <button key={k} disabled={!current} onClick={() => padPress(k)}>{k}</button>)}
            <button className={`mode${padMode === "qty" ? " active" : ""}`} disabled={!current} onClick={() => switchMode("qty")}>Qté</button>
            {["4", "5", "6"].map((k) => <button key={k} disabled={!current} onClick={() => padPress(k)}>{k}</button>)}
            <button
              className={`mode${padMode === "discount" ? " active" : ""}`}
              disabled={!current || ctx.actor.maxLineDiscountBp === 0}
              onClick={() => switchMode("discount")}
              title={ctx.actor.maxLineDiscountBp === 0 ? "Remises non autorisées pour votre compte" : `Jusqu'à ${ctx.actor.maxLineDiscountBp / 100} %`}
            >
              % Remise
            </button>
            {["7", "8", "9"].map((k) => <button key={k} disabled={!current} onClick={() => padPress(k)}>{k}</button>)}
            <button className="mode danger-soft" disabled={!current} onClick={() => selected !== null && removeLine(selected)}>Supprimer</button>
            <button disabled={!current} onClick={() => padPress(",")}>,</button>
            <button disabled={!current} onClick={() => padPress("0")}>0</button>
            <button className="span2" disabled={!current} onClick={() => padPress("del")} aria-label="Effacer"><Icon name="backspace" size={22} /></button>
          </div>
          <div className="opad-actions">
            <button disabled={cart.length === 0} onClick={() => void holdCart()} title="Mettre la commande en attente (F9)">Attente</button>
            <button className="primary opay" disabled={cart.length === 0} onClick={goPay} title="F12">
              <span>Paiement</span>
              <span className="opay-amount">{money(computed?.totals.totalMinor ?? 0, ctx.currency)}</span>
            </button>
          </div>
          {!ctx.session && (
            <button className="linklike" onClick={() => setOpenPrompt(true)}>
              Caisse fermée : l'ouvrir pour encaisser
            </button>
          )}
        </div>
      </section>
  );

  /** Mode supermarché : chiffres tapés au pavé (ou douchette) dans le même champ que la recherche. */
  const padKey = (k: string) => {
    if (k === "C") {
      setQuery("");
      setMult(null);
      multRef.current = null;
    } else if (k === "←") setQuery((q) => q.slice(0, -1));
    else if (k === "×") {
      const n = Number(query.trim());
      if (Number.isInteger(n) && n >= 1 && n <= 999) {
        setMult(n);
        multRef.current = n;
        setQuery("");
      } else setMessage({ kind: "warn", text: "Tapez une quantité (1 à 999) puis ×, puis scannez l'article." });
    } else if (k === "✓") void onSearchEnter();
    else setQuery((q) => (q.length < 30 ? q + k : q));
  };
  const navigate = (screen: string) => window.dispatchEvent(new CustomEvent("thunder:navigate", { detail: screen }));
  const sel = selected !== null ? cart[selected] : undefined;
  const fnQty = () => {
    const n = Number(query.replace(",", "."));
    if (selected === null || !sel) return setMessage({ kind: "warn", text: "Touchez d'abord une ligne du ticket." });
    if (!Number.isFinite(n) || n <= 0) return setMessage({ kind: "warn", text: "Tapez la quantité au pavé, puis « Quantité »." });
    setCart((c) => c.map((l, i) => (i === selected ? { ...l, qtyMilli: Math.round(n * 1000) } : l)));
    setQuery("");
  };
  const fnDiscount = () => {
    const n = Number(query.replace(",", "."));
    if (selected === null || !sel) return setMessage({ kind: "warn", text: "Touchez d'abord une ligne du ticket." });
    if (!Number.isFinite(n) || n <= 0 || n > 100) return setMessage({ kind: "warn", text: "Tapez le pourcentage au pavé (ex. 10), puis « Remise »." });
    const bp = Math.round(n * 100);
    if (bp > ctx.actor.maxLineDiscountBp) return setMessage({ kind: "error", text: `Remise au-delà de votre plafond (${ctx.actor.maxLineDiscountBp / 100} %).` });
    setCart((c) => c.map((l, i) => (i === selected ? { ...l, discountBp: bp } : l)));
    setQuery("");
  };
  const reprintLast = async () => {
    try {
      const last = (await get<SaleView[]>("/sales?limit=1"))[0];
      if (!last) return setMessage({ kind: "warn", text: "Aucun ticket à réimprimer." });
      const r = await printSale(last.id, { reprint: true });
      setMessage({ kind: r.ok ? "ok" : "error", text: r.ok ? `Duplicata du ticket ${last.number} imprimé.` : r.message });
    } catch (e) {
      setMessage({ kind: "error", text: describeError(e) });
    }
  };
  const openDrawer = async () => {
    try {
      await post("/cash/drawer/open", { reason: "Ouverture depuis l'écran de vente" });
      playDrawerSound();
    } catch (e) {
      setMessage({ kind: "error", text: describeError(e) });
    }
  };
  const fn: { label: string; icon: IconName; tone: "blue" | "orange" | "red" | "plain"; onClick: () => void; disabled?: boolean; badge?: number }[] = [
    { label: "Choix article", icon: "box", tone: "blue", onClick: () => setPicker(true) },
    { label: "Info prix", icon: "search", tone: "orange", onClick: () => setPriceCheck(true) },
    { label: "Retour article", icon: "back", tone: "orange", onClick: () => navigate("sales"), disabled: !ctx.can("sale.return") },
    { label: "Duplicata dernier ticket", icon: "receipt", tone: "plain", onClick: () => void reprintLast(), disabled: !ctx.can("sale.reprint") },
    { label: "Mise en attente", icon: "pause", tone: "plain", onClick: () => void holdCart(), disabled: cart.length === 0 },
    { label: "Rappeler", icon: "cart", tone: "plain", onClick: () => setShowHeld(true), disabled: held.length === 0, badge: held.length },
    { label: "Quantité", icon: "layers", tone: "plain", onClick: fnQty, disabled: !sel },
    { label: "Remise %", icon: "percent", tone: "plain", onClick: fnDiscount, disabled: !sel || ctx.actor.maxLineDiscountBp === 0 },
    { label: "Supprimer ligne", icon: "trash", tone: "plain", onClick: () => selected !== null && removeLine(selected), disabled: !sel },
    { label: "Ouvrir tiroir", icon: "cash", tone: "plain", onClick: () => void openDrawer(), disabled: !ctx.can("cash.movement") },
    { label: confirmClear ? "Confirmer l'abandon ?" : "Abandon ticket", icon: "close", tone: "red", onClick: () => (confirmClear ? (setCart([]), selectLine(null), setConfirmClear(false)) : setConfirmClear(true)), disabled: cart.length === 0 },
    { label: "Clôture", icon: "check", tone: "orange", onClick: () => navigate("cash") }
  ];

  const scanMain = (
    <>
      <section className="spos-ticket">
        <div className="spos-head">
          <strong className="grow">Vente en cours</strong>
          {held.length > 0 && <span className="pill warn">{held.length} en attente</span>}
          <span className="muted">{itemCount} article(s)</span>
        </div>
        <div className="spos-lines">
          {cart.length === 0 ? (
            <div className="spos-next">
              <strong>Client suivant</strong>
              <span>Scannez le premier article</span>
              {lastSale && (
                <span className="muted">
                  Dernier ticket {lastSale.number} · {money(lastSale.totalMinor, ctx.currency)}
                  {lastSale.changeMinor > 0 ? ` · rendu ${money(lastSale.changeMinor, ctx.currency)}` : ""}
                </span>
              )}
            </div>
          ) : (
            cart.map((l, idx) => {
              const cl = computed?.lines[idx];
              const pr = !l.discountBp ? linePromos[idx] : null;
              return (
                <button key={flash.line === idx ? `${idx}-${flash.tick}` : idx} className={`spos-line${selected === idx ? " selected" : ""}${flash.line === idx ? " fresh" : ""}`} onClick={() => selectLine(selected === idx ? null : idx)}>
                  <span className="spos-name">{l.label}</span>
                  <span className="spos-amount">{cl && l.qtyMilli > 0 ? money(cl.netMinor, ctx.currency) : "—"}</span>
                  <span className="spos-detail">
                    {fmtQty(l.qtyMilli)} × {money(l.unitPriceMinor, ctx.currency)}
                    {l.unit !== "pc" ? ` / ${l.unit}` : ""}
                    {pr && <span className="oline-promo">{promotionBadge(pr.promotion)} · −{money(pr.discountMinor, ctx.currency)}</span>}
                    {!!l.discountBp && <span className="oline-disc">remise {String(l.discountBp / 100).replace(".", ",")} %</span>}
                  </span>
                </button>
              );
            })
          )}
        </div>
        <div className="spos-total">
          <span className="spos-total-label">TOTAL</span>
          <strong>{money(computed?.totals.totalMinor ?? 0, ctx.currency)}</strong>
          <span className="muted small">
            dont TVA {money(computed?.totals.taxMinor ?? 0, ctx.currency)}
            {computed && computed.totals.discountMinor > 0 ? ` · économies ${money(computed.totals.discountMinor, ctx.currency)}` : ""}
          </span>
        </div>
      </section>

      <section className="spos-side">
        {message && !message.unknownCode && message.kind !== "error" && (
          <div className={`toast ${message.kind}`} role="status" onClick={() => setMessage(null)}>{message.text}</div>
        )}
        {message && (message.unknownCode || message.kind === "error") && (
          <div className={`alert ${message.kind}`} onClick={() => !message.unknownCode && setMessage(null)}>
            {message.text}
            {message.unknownCode && ctx.can("catalog.edit") && (
              <QuickCreate code={message.unknownCode} onCreated={(p) => { setMessage(null); addProduct(p); void loadCatalog(); }} />
            )}
          </div>
        )}
        {!ctx.session && <button className="alert warn" style={{ textAlign: "start" }} onClick={() => setOpenPrompt(true)}>Caisse fermée : toucher ici pour l'ouvrir.</button>}
        <div className="spos-fn">
          {fn.map((f) => (
            <button key={f.label} className={`spos-key ${f.tone}`} disabled={f.disabled} onClick={f.onClick}>
              <Icon name={f.icon} size={24} />
              <span>{f.label}</span>
              {f.badge ? <span className="spos-badge">{f.badge}</span> : null}
            </button>
          ))}
        </div>
        <div className="spos-entry">
          {mult && <span className="spos-mult">{mult} ×</span>}
          <span className={`grow ${query ? "" : "muted"}`}>{query || "Code-barres, PLU ou quantité"}</span>
        </div>
        <div className="spos-pad">
          {["7", "8", "9", "×", "4", "5", "6", "←", "1", "2", "3", "C", "0", "00"].map((k) => (
            <button key={k} className={`spos-padkey${["×", "←", "C"].includes(k) ? " op" : ""}`} onClick={() => padKey(k)}>{k}</button>
          ))}
          <button className="spos-padkey ok" onClick={() => padKey("✓")} aria-label="Valider le code"><Icon name="check" size={28} strokeWidth={2.5} /></button>
          <button className="spos-padkey total" disabled={cart.length === 0} onClick={goPay}>
            <span>TOTAL</span>
            <small>{money(computed?.totals.totalMinor ?? 0, ctx.currency)}</small>
          </button>
        </div>
      </section>
    </>
  );

  return (
    <div className={scanMode ? "spos" : `opos${theme.layout.cartSide === "left" ? " order-left" : ""}`}>
      {scanMode ? scanMain : (
        <>
          {productsSection}
          {orderSection}
        </>
      )}
      {scanMode && picker && (
        <div className="modal-backdrop" onClick={() => setPicker(false)}>
          <div className="modal spos-picker" onClick={(e) => e.stopPropagation()}>
            <div className="row" style={{ marginBottom: 8 }}>
              <h2 className="grow" style={{ margin: 0 }}>Choix article{mult ? ` · ${mult} ×` : ""}</h2>
              <button className="primary" onClick={() => setPicker(false)}>Terminé</button>
            </div>
            {productsSection}
          </div>
        </div>
      )}
      {priceCheck && <PriceCheck currency={ctx.currency} promos={promos} onClose={() => setPriceCheck(false)} onAdd={(p) => { setPriceCheck(false); pick(p); }} />}

      {!ctx.session && openPrompt && <OpenSessionDialog ctx={ctx} onClose={() => setOpenPrompt(false)} />}
      {weighing && (
        <WeighDialog
          product={weighing}
          currency={ctx.currency}
          cfg={scaleCfg}
          onCancel={() => setWeighing(null)}
          onConfirm={(grams) => {
            addProduct(weighing, grams);
            setWeighing(null);
          }}
        />
      )}
      {showHeld && (
        <div className="modal-backdrop" onClick={() => setShowHeld(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Commandes en attente</h2>
            {held.map((h) => (
              <div key={h.id} className="row" style={{ padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                <span className="grow">{h.label ?? "Commande"} · {h.lineCount} ligne(s) · {h.userName}</span>
                <button className="primary" onClick={() => void resumeHeld(h.id)}>{t("resume")}</button>
              </div>
            ))}
            {cart.length > 0 && <p className="muted small">La commande en cours sera remplacée : mettez-la d'abord en attente si besoin.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Clavier intégré (AZERTY) pour la recherche sur écran tactile. */
function TouchKeyboard({ onKey, onBackspace, onClear, onEnter, onClose }: { onKey: (k: string) => void; onBackspace: () => void; onClear: () => void; onEnter: () => void; onClose: () => void }) {
  const rows = ["1234567890", "AZERTYUIOP", "QSDFGHJKLM", "WXCVBN'-."];
  // Un toucher sur le clavier ne doit pas retirer le focus du champ de recherche.
  const keep = (e: React.PointerEvent) => e.preventDefault();
  return (
    <div className="tkb" onPointerDown={keep}>
      {rows.map((r) => (
        <div key={r} className="tkb-row">
          {[...r].map((k) => (
            <button key={k} onClick={() => onKey(k.toLowerCase())}>{k}</button>
          ))}
          {r.startsWith("W") && <button className="wide" onClick={onBackspace} aria-label="Effacer un caractère"><Icon name="backspace" size={20} /></button>}
        </div>
      ))}
      <div className="tkb-row">
        <button className="wide" onClick={onClear}>Effacer</button>
        <button className="space" onClick={() => onKey(" ")}>Espace</button>
        <button className="wide primary" onClick={onEnter}>OK</button>
        <button className="wide" onClick={onClose}>Fermer</button>
      </div>
    </div>
  );
}

/** Ouverture de caisse directement depuis l'écran de vente (fond de caisse au pavé). */
function OpenSessionDialog({ ctx, onClose }: { ctx: AppContextValue; onClose: () => void }) {
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const allowed = ctx.can("cash.open");
  const press = (k: string) => setAmount((a) => (k === "del" ? a.slice(0, -1) : pushKey(a, k, 2)));
  const open = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await post("/cash/open", { openingMinor: toMinor(amount) });
      await ctx.refreshSession();
      onClose();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (!allowed) return;
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "," || e.key === ".") press(",");
      else if (e.key === "Backspace") press("del");
      else if (e.key === "Enter") void open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, allowed, busy]);

  return (
    <div className="modal-backdrop">
      <div className="modal" style={{ width: "min(420px, 100%)" }}>
        <h2>Ouverture de la caisse</h2>
        {!allowed ? (
          <div className="stack">
            <p style={{ margin: 0 }}>La caisse n'est pas ouverte sur ce poste et votre compte ne peut pas l'ouvrir. Demandez à un responsable.</p>
            <button className="primary big" onClick={onClose}>Compris</button>
          </div>
        ) : (
          <div className="stack">
            <p className="muted" style={{ margin: 0 }}>Comptez les espèces présentes dans le tiroir (fond de caisse).</p>
            {error && <div className="alert error">{error}</div>}
            <div className="pay-display">{money(toMinor(amount), ctx.currency)}</div>
            <div className="numpad three">
              {["1", "2", "3", "4", "5", "6", "7", "8", "9", ",", "0"].map((k) => (
                <button key={k} onClick={() => press(k)}>{k}</button>
              ))}
              <button onClick={() => press("del")} aria-label="Effacer"><Icon name="backspace" size={22} /></button>
            </div>
            <div className="row">
              <button onClick={onClose}>Plus tard</button>
              <button className="primary big grow" disabled={busy} onClick={() => void open()}>Ouvrir la caisse</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface PayLine {
  id: number;
  method: PayMethod;
  amountMinor: number;
}

function PaymentScreen({ ctx, totalMinor, cart, onBack, onDone }: { ctx: AppContextValue; totalMinor: number; cart: CartLine[]; onBack: () => void; onDone: (s: SaleView) => Promise<void> }) {
  const { t } = useT();
  const [lines, setLines] = useState<PayLine[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [buffer, setBuffer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const keyRef = useRef(newIdempotencyKey());
  const nextId = useRef(1);

  const methods: { k: PayMethod; label: string; icon: IconName }[] = [
    { k: "cash", label: t("cashMethod"), icon: "banknote" },
    { k: "card_terminal", label: t("cardMethod"), icon: "card" },
    { k: "mobile", label: t("mobileMethod"), icon: "phone" },
    { k: "other", label: t("otherMethod"), icon: "receipt" }
  ];
  const labelOf = (m: PayMethod) => methods.find((x) => x.k === m)?.label ?? m;

  const paid = lines.reduce((a, l) => a + l.amountMinor, 0);
  const cashPaid = lines.filter((l) => l.method === "cash").reduce((a, l) => a + l.amountMinor, 0);
  const remaining = Math.max(0, totalMinor - paid);
  const change = Math.max(0, paid - totalMinor);
  const overNonCash = change > cashPaid;
  const ready = paid >= totalMinor && !overNonCash && !busy;
  useEffect(() => {
    if (!busy) publishCustomer({ type: "payment", currency: ctx.currency, totalMinor, paidMinor: paid, changeMinor: change, remainingMinor: remaining });
  }, [paid, change, remaining, totalMinor, busy, ctx.currency]);

  /** Toucher un moyen de paiement ajoute une ligne pour le reste à payer (souvent : compte juste). */
  const addMethod = (m: PayMethod) => {
    const id = nextId.current++;
    setLines((ls) => [...ls, { id, method: m, amountMinor: remaining }]);
    setSelected(id);
    setBuffer(null);
  };

  const setAmount = (id: number, minor: number) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, amountMinor: minor } : l)));

  const press = (key: string) => {
    let id = selected !== null && lines.some((l) => l.id === selected) ? selected : null;
    if (id === null) {
      // Montant tapé sans moyen choisi : espèces (cas le plus courant).
      if (key === "del") return;
      const newId = nextId.current++;
      id = newId;
      setLines((ls) => [...ls, { id: newId, method: "cash", amountMinor: 0 }]);
      setSelected(newId);
    }
    const lineId = id;
    if (key === "del") {
      if (buffer === "") {
        setLines((ls) => ls.filter((l) => l.id !== lineId));
        setSelected(null);
        setBuffer(null);
        return;
      }
      const next = buffer === null ? "" : buffer.slice(0, -1);
      setBuffer(next);
      setAmount(lineId, toMinor(next));
      return;
    }
    if (key.startsWith("+")) {
      // Billets : le premier billet remplace le montant proposé, les suivants s'additionnent (50 + 20 …).
      const base = buffer === null ? 0 : toMinor(buffer);
      const next = base + Number(key.slice(1)) * 100;
      setBuffer(minorToBuffer(next));
      setAmount(lineId, next);
      return;
    }
    const next = pushKey(buffer ?? "", key, 2);
    setBuffer(next);
    setAmount(lineId, toMinor(next));
  };

  const removeLine = (id: number) => {
    setLines((ls) => ls.filter((l) => l.id !== id));
    if (selected === id) {
      setSelected(null);
      setBuffer(null);
    }
  };

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const payments = lines.filter((l) => l.amountMinor > 0).map((l) => ({ method: l.method, amountMinor: l.amountMinor }));
      const r = await post<{ sale: SaleView; replayed: boolean }>("/sales", {
        idempotencyKey: keyRef.current,
        lines: cart.map((l) => ({ productId: l.productId, qtyMilli: l.qtyMilli, ...(l.discountBp ? { discount: { kind: "percent", value: l.discountBp, reason: l.discountReason } } : {}) })),
        payments
      });
      await onDone(r.sale);
    } catch (e) {
      // La clé d'idempotence est conservée : un réessai ne crée pas de double vente.
      setError(`${describeError(e)} — réessayer ne créera pas de double vente.`);
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "," || e.key === ".") press(",");
      else if (e.key === "Backspace") press("del");
      else if (e.key === "Enter") {
        e.preventDefault();
        void submit();
      } else if (e.key === "Escape" && !busy) onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, selected, buffer, ready, busy]);

  return (
    <div className="paysc">
      <header className="paysc-head">
        <button className="big" disabled={busy} onClick={onBack}><Icon name="back" size={20} /> Retour</button>
        <h1 className="grow">Paiement</h1>
        <button className="primary big paysc-validate" disabled={!ready} onClick={() => void submit()}>
          {busy ? "Enregistrement…" : "Valider"}
          <span className="kbd">Entrée</span>
        </button>
      </header>
      <div className="paysc-body">
        <aside className="paysc-methods">
          {currencyHasBills(ctx.currency) && (
            <div className="paysc-bills">
              {[2000, 5000, 10000, 20000].map((v) => (
                <button key={v} className={`bill bill-${v / 100}${moneyPhoto("billet", v / 100) ? " photo" : ""}`} onClick={() => press(`+${v / 100}`)} aria-label={`Billet de ${v / 100}`}>
                  {moneyPhoto("billet", v / 100) ? (
                    <img src={moneyPhoto("billet", v / 100)} alt="" draggable={false} />
                  ) : (
                    <>
                      <span className="bill-value">{v / 100}</span>
                      <span className="bill-cur">{ctx.currency === "MAD" ? "DIRHAMS" : ctx.currency}</span>
                    </>
                  )}
                </button>
              ))}
            </div>
          )}
          {coinsFor(ctx.currency).length > 0 && (
            <div className="paysc-coins">
              {coinsFor(ctx.currency).map((c) => (
                <button key={c.value} className={`coin coin-${c.metal}`} style={{ "--coin": `${c.size}px` } as React.CSSProperties} onClick={() => press(`+${c.value}`)} aria-label={`Pièce de ${c.label}`}>
                  {moneyPhoto("piece", c.value) ? (
                    <img className="coin-photo" src={moneyPhoto("piece", c.value)} alt="" draggable={false} />
                  ) : (
                    <span className="coin-face">
                      <span className="coin-value">{c.label}</span>
                      <span className="coin-unit">{c.unit}</span>
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
          <div className="section-title">Moyens de paiement</div>
          {methods.map((m) => (
            <button key={m.k} className="paymethod" onClick={() => addMethod(m.k)}>
              <span className="paymethod-icon"><Icon name={m.icon} size={22} /></span>
              {m.label}
            </button>
          ))}
          <p className="muted small">Carte : saisir le montant accepté par le terminal bancaire. Aucun numéro de carte n'est traité.</p>
        </aside>

        <section className="paysc-center">
          {error && <div className="alert error">{error}</div>}
          <div className="paysc-summary">
            {paid === 0 ? (
              <>
                <div className="paysc-label">À payer</div>
                <div className="paysc-big">{money(totalMinor, ctx.currency)}</div>
                <div className="muted">Touchez un moyen de paiement, ou tapez directement le montant reçu en espèces.</div>
              </>
            ) : change > 0 ? (
              <>
                <div className="paysc-label">Rendu à donner</div>
                <div className="paysc-big ok">{money(change, ctx.currency)}</div>
                <div className="muted">Total {money(totalMinor, ctx.currency)} · reçu {money(paid, ctx.currency)}</div>
              </>
            ) : remaining > 0 ? (
              <>
                <div className="paysc-label">Reste à payer</div>
                <div className="paysc-big warn">{money(remaining, ctx.currency)}</div>
                <div className="muted">Total {money(totalMinor, ctx.currency)} · reçu {money(paid, ctx.currency)}</div>
              </>
            ) : (
              <>
                <div className="paysc-label">Compte juste</div>
                <div className="paysc-big ok">{money(totalMinor, ctx.currency)}</div>
                <div className="muted">Appuyez sur Valider.</div>
              </>
            )}
          </div>
          {overNonCash && <div className="alert warn">Le montant dépasse le total : seul un paiement en espèces peut donner lieu à un rendu.</div>}
          <div className="paylines">
            {lines.map((l) => (
              <div key={l.id} className={`payline${selected === l.id ? " selected" : ""}`} onClick={() => { setSelected(l.id); setBuffer(null); }}>
                <span className="grow">{labelOf(l.method)}</span>
                <strong className={selected === l.id && buffer !== null ? "editing" : ""}>{money(l.amountMinor, ctx.currency)}</strong>
                <button className="ghost icon" aria-label="Retirer ce paiement" onClick={(e) => { e.stopPropagation(); removeLine(l.id); }}><Icon name="close" size={18} /></button>
              </div>
            ))}
          </div>
        </section>

        <aside className="paysc-pad">
          <div className="numpad">
            {["1", "2", "3", "+20", "4", "5", "6", "+50", "7", "8", "9", "+100", ",", "0", "del", "+200"].map((k) => (
              <button key={k} className={k.startsWith("+") ? "mode" : ""} onClick={() => press(k)} aria-label={k === "del" ? "Effacer" : undefined}>
                {k === "del" ? <Icon name="backspace" size={24} /> : k}
              </button>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}

function ReceiptScreen({ ctx, sale, receipt, onNext }: { ctx: AppContextValue; sale: SaleView; receipt: string; onNext: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") {
        e.preventDefault();
        onNext();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onNext]);

  return (
    <div className="rcsc">
      <section className="rcsc-main">
        <div className="rcsc-check"><Icon name="check" size={44} strokeWidth={2.25} /></div>
        <h1>Paiement réussi</h1>
        <div className="muted">Ticket {sale.number} · {money(sale.totals.totalMinor, ctx.currency)}</div>
        {sale.changeMinor > 0 && (
          <div className="rcsc-change">
            <span>Rendu</span>
            <strong>{money(sale.changeMinor, ctx.currency)}</strong>
          </div>
        )}
        <button className="primary rcsc-next" onClick={onNext}>
          Nouvelle commande
          <span className="kbd">Entrée</span>
        </button>
      </section>
      <section className="rcsc-ticket">
        <ReceiptActions ctx={ctx} saleId={sale.id} text={receipt} autoPrint />
      </section>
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

/**
 * Pesée d'un article vendu au kilo : poids en direct de la balance reliée au PC (bouton actif seulement quand le
 * poids est stable), ou saisie au pavé si la balance n'est pas branchée.
 */
function WeighDialog({ product, currency, cfg, onCancel, onConfirm }: { product: ProductView; currency: string; cfg: (ScaleConfig & { connection: "none" | "serial" }) | null; onCancel: () => void; onConfirm: (grams: number) => void }) {
  const [scale, setScale] = useState<ScaleState | null>(null);
  const [manual, setManual] = useState(cfg?.connection !== "serial");
  const [buf, setBuf] = useState("");
  useEffect(() => subscribeScale(setScale), []);
  const live = !manual && scale?.status === "connected";
  const grams = live ? Math.max(0, scale?.grams ?? 0) : Math.round(toNumber(buf) * 1000);
  const stable = live ? !!scale?.stable : true;
  const ok = grams > 0 && stable;
  const press = (k: string) => setBuf((b) => (k === "del" ? b.slice(0, -1) : pushKey(b, k, 3)));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
      else if (e.key === "Enter" && ok) onConfirm(grams);
      else if (manual && /^\d$/.test(e.key)) press(e.key);
      else if (manual && (e.key === "," || e.key === ".")) press(",");
      else if (manual && e.key === "Backspace") press("del");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const kg = (g: number) => (g / 1000).toFixed(3).replace(".", ",");
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal weigh" style={{ width: "min(480px, 100%)" }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 6 }}>
          <h2 className="grow" style={{ margin: 0 }}>{product.name}</h2>
          <button className="ghost icon" onClick={onCancel} aria-label="Fermer"><Icon name="close" size={20} /></button>
        </div>
        <div className="muted">{money(product.priceMinor, currency)} le kilo</div>
        <div className={`weigh-display${live ? (stable ? " stable" : " moving") : ""}`}>
          <span className="weigh-kg">{kg(grams)} <small>kg</small></span>
          <span className="weigh-price">{money(Math.round((product.priceMinor * grams) / 1000), currency)}</span>
          {live && <span className={`weigh-state ${stable ? "ok" : "warn"}`}>{stable ? "Poids stable" : "Stabilisation…"}</span>}
        </div>
        {!manual && scale?.status !== "connected" && (
          <div className="alert warn">
            {scale?.status === "unsupported" ? "Ce poste ne permet pas de lire une balance série." : scale?.status === "error" ? `Balance : ${scale.error}` : "Balance non connectée."}
            {cfg && scale?.status !== "unsupported" && (
              <button style={{ marginInlineStart: 8 }} onClick={() => void connectScale(cfg, true)}>Connecter la balance</button>
            )}
          </div>
        )}
        {manual && (
          <div className="numpad three" style={{ marginTop: 10 }}>
            {["1", "2", "3", "4", "5", "6", "7", "8", "9", ",", "0"].map((k) => <button key={k} onClick={() => press(k)}>{k}</button>)}
            <button onClick={() => press("del")} aria-label="Effacer"><Icon name="backspace" size={22} /></button>
          </div>
        )}
        <div className="row" style={{ marginTop: 12, flexWrap: "nowrap" }}>
          <button onClick={() => setManual((m) => !m)}>{manual ? "Lire la balance" : "Saisir le poids"}</button>
          <button className="primary big grow" disabled={!ok} onClick={() => onConfirm(grams)}>
            Ajouter {kg(grams)} kg
          </button>
        </div>
      </div>
    </div>
  );
}

/** Billets proposés à l'écran de paiement (dirham marocain et euro). */
function currencyHasBills(currency: string): boolean {
  return currency === "MAD" || currency === "EUR";
}

/** Info prix : scanner ou chercher un article pour voir son prix, sa promotion et son stock, sans l'ajouter. */
function PriceCheck({ currency, promos, onClose, onAdd }: { currency: string; promos: Promotion[]; onClose: () => void; onAdd: (p: ProductView) => void }) {
  const [code, setCode] = useState("");
  const [found, setFound] = useState<ProductView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const look = async () => {
    const c = code.trim();
    if (!c) return;
    setError(null);
    try {
      setFound((await get<{ product: ProductView }>(`/catalog/scan/${encodeURIComponent(c)}`)).product);
    } catch {
      const r = await get<{ products: ProductView[] }>(`/catalog/search?q=${encodeURIComponent(c)}&limit=2`).catch(() => ({ products: [] as ProductView[] }));
      if (r.products.length >= 1) setFound(r.products[0]!);
      else {
        setFound(null);
        setError(`Aucun article pour « ${c} ».`);
      }
    }
    setCode("");
  };
  const now = new Date().toISOString();
  const promo = found ? promos.find((x) => promotionIsLive(x, now) && promotionTargets(x, { productId: found.id, categoryId: found.categoryId })) : undefined;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: "min(520px, 100%)" }} onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ marginBottom: 10 }}>
          <h2 className="grow" style={{ margin: 0 }}>Info prix</h2>
          <button className="ghost icon" onClick={onClose} aria-label="Fermer"><Icon name="close" size={20} /></button>
        </div>
        <div className="row" style={{ flexWrap: "nowrap" }}>
          <input autoFocus placeholder="Scanner l'article ou taper son nom" value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void look()} />
          <button onClick={() => void look()} disabled={!code.trim()}>Voir</button>
        </div>
        {error && <div className="alert warn" style={{ marginTop: 10 }}>{error}</div>}
        {found && (
          <div className="pricecheck">
            <strong className="pc-name">{found.name}</strong>
            <span className="pc-price">{money(found.priceMinor, currency)}{found.unit !== "pc" ? <small> / {found.unit}</small> : null}</span>
            {promo && <span className="cd-promo-badge">{promotionBadge(promo)} · {promo.name}</span>}
            <span className="muted">
              {found.categoryName ?? "Sans catégorie"}
              {found.trackStock && found.stockMilli !== null ? ` · stock ${fmtQty(found.stockMilli)} ${found.unit}` : ""}
            </span>
            <button className="primary big" onClick={() => onAdd(found)}>Ajouter au ticket</button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Photos des billets et pièces : déposer les fichiers dans src/assets/monnaie, nommés billet-20, billet-50,
 * billet-100, billet-200, piece-0.5, piece-1, piece-2, piece-5, piece-10 (.jpg, .png ou .webp).
 * Sans photo, le billet ou la pièce est dessiné.
 */
const MONEY_PHOTOS = import.meta.glob<string>("../assets/monnaie/*.{jpg,jpeg,png,webp}", { eager: true, query: "?url", import: "default" });
function moneyPhoto(kind: "billet" | "piece", value: number): string | undefined {
  const name = `${kind}-${value}`;
  for (const [path, url] of Object.entries(MONEY_PHOTOS)) {
    if (path.slice(path.lastIndexOf("/") + 1).replace(/\.[a-z]+$/i, "") === name) return url;
  }
  return undefined;
}

/** Pièces proposées à l'écran de paiement : dessinées (métal, bimétal), taille proportionnelle à la vraie pièce. */
type Coin = { value: number; label: string; unit: string; metal: "silver" | "gold" | "bi-gold" | "bi-silver"; size: number };
function coinsFor(currency: string): Coin[] {
  if (currency === "MAD")
    return [
      { value: 0.5, label: "½", unit: "DH", metal: "gold", size: 42 },
      { value: 1, label: "1", unit: "DH", metal: "silver", size: 46 },
      { value: 2, label: "2", unit: "DH", metal: "silver", size: 50 },
      { value: 5, label: "5", unit: "DH", metal: "bi-silver", size: 52 },
      { value: 10, label: "10", unit: "DH", metal: "bi-gold", size: 56 }
    ];
  if (currency === "EUR")
    return [
      { value: 0.5, label: "50", unit: "cent", metal: "gold", size: 46 },
      { value: 1, label: "1", unit: "euro", metal: "bi-gold", size: 50 },
      { value: 2, label: "2", unit: "euro", metal: "bi-silver", size: 54 }
    ];
  return [];
}
