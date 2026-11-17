import { useEffect, useState } from "react";
import { describeError, get, post, setToken, type PublicActor } from "../api.ts";
import { useT } from "../i18n.ts";
import type { Installation } from "../App.tsx";

export function Login({ installation, onLogin }: { installation: Installation; onLogin: (a: PublicActor) => void }) {
  const { t } = useT();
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

  return (
    <div className="login">
      <div className="card">
        <div>
          <h1>⚡ {installation.tenantName}</h1>
          <p className="muted">{installation.branchName} · {installation.terminalName}</p>
          <p>{t("welcome")}</p>
          <div className="accounts">
            {accounts.map((a) => (
              <button key={a.username} className={username === a.username ? "active big" : "big"} onClick={() => setUsername(a.username)}>
                {a.displayName} <span className="muted">({a.username})</span>
              </button>
            ))}
          </div>
        </div>
        <div>
          <h2>{t("pin")}</h2>
          {error && <div className="alert error">{error}</div>}
          <div className="pin-display">{"●".repeat(pin.length)}</div>
          <div className="pinpad">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
              <button key={d} onClick={() => setPin((p) => p + d)}>{d}</button>
            ))}
            <button onClick={() => setPin((p) => p.slice(0, -1))}>⌫</button>
            <button onClick={() => setPin((p) => p + "0")}>0</button>
            <button className="primary" disabled={busy || !username || pin.length < 4} onClick={() => void submit()}>{t("enter")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
