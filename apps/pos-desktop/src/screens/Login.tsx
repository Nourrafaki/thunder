import { useEffect, useState } from "react";
import { describeError, get, post, setToken, type PublicActor } from "../api.ts";
import { useT } from "../i18n.ts";
import { useTheme } from "../theme.tsx";
import { Icon } from "../icons.tsx";
import { ThunderMark } from "../brand.tsx";
import type { Installation } from "../App.tsx";

export function Login({ installation, onLogin }: { installation: Installation; onLogin: (a: PublicActor) => void }) {
  const { t } = useT();
  const { theme } = useTheme();
  const [accounts, setAccounts] = useState<{ username: string; displayName: string }[]>([]);
  const [username, setUsername] = useState("");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get<{ username: string; displayName: string }[]>("/auth/candidates")
      .then((a) => {
        setAccounts(a);
        if (a.length === 1) setUsername(a[0]!.username);
      })
      .catch((e) => setError(describeError(e)));
  }, []);

  const submit = async () => {
    if (!username || pin.length < 4) return;
    setBusy(true);
    setError(null);
    try {
      const r = await post<{ token: string; actor: PublicActor }>("/auth/login", { username, pin });
      setToken(r.token);
      onLogin(r.actor);
    } catch (e) {
      setError(describeError(e));
      setPin("");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) setPin((p) => (p.length < 12 ? p + e.key : p));
      else if (e.key === "Backspace") setPin((p) => p.slice(0, -1));
      else if (e.key === "Enter") void submit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [username, pin]);

  const brandName = theme.brand.displayName || installation.tenantName || "Thunder";
  return (
    <div className="login">
      <div className="card">
        <div className="stack">
          <div className="brand-block">
            {theme.brand.logoDataUrl ? (
              <img src={theme.brand.logoDataUrl} alt={brandName} />
            ) : (
              <span className="avatar" style={{ width: 52, height: 52, borderRadius: 14, background: "var(--primary)", color: "var(--primary-text)", fontSize: "1.4em" }}>
                {brandName.slice(0, 1).toUpperCase()}
              </span>
            )}
            <div>
              <h1 style={{ margin: 0 }}>{brandName}</h1>
              <div className="muted">{installation.branchName} · {installation.terminalName}</div>
            </div>
          </div>
          <p className="muted" style={{ margin: 0 }}>{t("welcome")}</p>
          <div className="accounts">
            {accounts.map((a) => (
              <button key={a.username} className={username === a.username ? "active big" : "big"} onClick={() => setUsername(a.username)}>
                <span className="avatar">{a.displayName.slice(0, 1).toUpperCase()}</span>
                <span>{a.displayName}</span>
                <span className="muted small" style={{ marginInlineStart: "auto" }}>{a.username}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="stack" style={{ alignItems: "center" }}>
          <h2 style={{ alignSelf: "stretch", textAlign: "center" }}>{t("pin")}</h2>
          {error && <div className="alert error" style={{ alignSelf: "stretch" }}>{error}</div>}
          <div className="pin-display" aria-live="polite">{pin.length ? "●".repeat(pin.length) : <span className="muted" style={{ letterSpacing: 0, fontSize: "0.5em" }}>Saisir le code</span>}</div>
          <div className="pinpad">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
              <button key={d} onClick={() => setPin((p) => p + d)}>{d}</button>
            ))}
            <button aria-label="Effacer" onClick={() => setPin((p) => p.slice(0, -1))}><Icon name="backspace" size={24} /></button>
            <button onClick={() => setPin((p) => p + "0")}>0</button>
            <button className="primary" disabled={busy || !username || pin.length < 4} onClick={() => void submit()}>{t("enter")}</button>
          </div>
        </div>
      </div>
      <div className="login-footer">
        <ThunderMark size={18} tone="light" />
        Thunder · point de vente
      </div>
    </div>
  );
}
