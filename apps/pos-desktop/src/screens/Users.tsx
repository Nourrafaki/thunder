import { Fragment, useEffect, useMemo, useState } from "react";
import { describeError, get, post } from "../api.ts";
import { dateTime } from "../format.ts";
import { Icon } from "../icons.tsx";
import type { AppContextValue } from "../App.tsx";

interface UserRow {
  id: string;
  username: string;
  displayName: string;
  isActive: boolean;
  isLocked: boolean;
  lockedUntil: string | null;
  roleCodes: string[];
  isEmployee: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  isSelf: boolean;
}

interface Role {
  code: string;
  name: string;
  permissions: string[];
  maxLineDiscountBp: number;
  maxTicketDiscountBp: number;
  userCount: number;
}

export const ROLE_INFO: Record<string, { label: string; description: string }> = {
  owner: { label: "Gérant", description: "Accès complet : configuration, utilisateurs, rapports, sauvegardes." },
  branch_manager: { label: "Responsable", description: "Gère l'établissement : retours, remises élevées, catalogue et stock." },
  cashier: { label: "Caissier", description: "Vend et tient sa session de caisse, avec des remises limitées." },
  accountant: { label: "Comptable", description: "Consulte rapports, historique de caisse et journal. Ne vend pas." }
};

const PERMISSION_GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: "Ventes",
    items: [
      ["sale.create", "Vendre et encaisser"],
      ["sale.discount.line", "Remise sur une ligne"],
      ["sale.discount.ticket", "Remise sur le ticket"],
      ["sale.return", "Retours et remboursements"],
      ["sale.void", "Annuler une vente"],
      ["sale.reprint", "Réimprimer un ticket"]
    ]
  },
  {
    title: "Caisse",
    items: [
      ["cash.open", "Ouvrir la caisse"],
      ["cash.close", "Clôturer la caisse"],
      ["cash.movement", "Entrées / sorties d'espèces, tiroir"],
      ["cash.view_history", "Historique des sessions"]
    ]
  },
  {
    title: "Catalogue et stock",
    items: [
      ["catalog.view", "Consulter le catalogue"],
      ["catalog.edit", "Créer et modifier des articles"],
      ["catalog.import", "Importer un fichier d'articles"],
      ["catalog.view_cost", "Voir les prix d'achat"],
      ["stock.view", "Consulter le stock"],
      ["stock.adjust", "Mouvements de stock"]
    ]
  },
  {
    title: "Rapports",
    items: [
      ["reports.own", "Ses propres résultats"],
      ["reports.team", "Résultats de l'équipe"],
      ["reports.all", "Tous les rapports"]
    ]
  },
  {
    title: "Administration",
    items: [
      ["users.manage", "Gérer les utilisateurs"],
      ["settings.manage", "Paramètres du poste (imprimante)"],
      ["settings.theme", "Apparence"],
      ["settings.receipt", "Modèle de ticket"],
      ["audit.view", "Journal d'audit"],
      ["backup.run", "Lancer une sauvegarde"],
      ["backup.restore", "Restaurer une sauvegarde"]
    ]
  }
];

/** Identifiant suggéré à partir du nom : minuscules, sans accent, sans espace. */
function suggestUsername(name: string): string {
  const parts = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "";
  return (parts.length > 1 ? `${parts[0]}.${parts[parts.length - 1]![0]}` : parts[0]!).slice(0, 32);
}

const pct = (bp: number) => `${bp / 100} %`;

type Panel = { kind: "create" } | { kind: "edit"; id: string } | null;

export function Users({ ctx }: { ctx: AppContextValue }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [filter, setFilter] = useState<"active" | "inactive" | "all">("active");
  const [q, setQ] = useState("");
  const [panel, setPanel] = useState<Panel>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = async () => {
    try {
      const [u, r] = await Promise.all([get<UserRow[]>("/users"), get<Role[]>("/roles")]);
      setUsers(u);
      setRoles(r);
    } catch (e) {
      setMsg({ kind: "error", text: describeError(e) });
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return users.filter(
      (u) =>
        (filter === "all" || (filter === "active" ? u.isActive : !u.isActive)) &&
        (!term || u.displayName.toLowerCase().includes(term) || u.username.includes(term))
    );
  }, [users, filter, q]);

  const done = async (text: string) => {
    setMsg({ kind: "ok", text });
    await load();
  };

  const editing = panel?.kind === "edit" ? users.find((u) => u.id === panel.id) ?? null : null;
  const counts = { active: users.filter((u) => u.isActive).length, inactive: users.filter((u) => !u.isActive).length };

  return (
    <div className="stack">
      <div className="card row" style={{ padding: "12px 16px" }}>
        <div className="grow">
          <h2 style={{ margin: 0 }}>Utilisateurs</h2>
          <div className="muted small">Un compte individuel par personne : les ventes, encaissements et écarts de caisse lui sont attribués.</div>
        </div>
        <button className="primary" onClick={() => { setPanel({ kind: "create" }); setMsg(null); }}>
          <Icon name="user" /> Ajouter un utilisateur
        </button>
      </div>
      {msg && <div className={`alert ${msg.kind}`}>{msg.text}</div>}

      <div style={{ display: "grid", gridTemplateColumns: panel ? "minmax(0, 1fr) minmax(360px, 440px)" : "1fr", gap: "var(--gap)", alignItems: "start" }}>
        <div className="card stack">
          <div className="row">
            <div className="segmented">
              <button className={filter === "active" ? "active" : ""} onClick={() => setFilter("active")}>Actifs ({counts.active})</button>
              <button className={filter === "inactive" ? "active" : ""} onClick={() => setFilter("inactive")}>Désactivés ({counts.inactive})</button>
              <button className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>Tous</button>
            </div>
            <input placeholder="Rechercher un nom ou un identifiant" value={q} onChange={(e) => setQ(e.target.value)} style={{ maxWidth: 300 }} />
          </div>
          <table>
            <thead>
              <tr>
                <th>Personne</th>
                <th>Rôles</th>
                <th>Statut</th>
                <th>Dernière connexion</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((u) => (
                <tr key={u.id} style={{ opacity: u.isActive ? 1 : 0.6, background: editing?.id === u.id ? "var(--primary-soft)" : undefined }}>
                  <td>
                    <div className="row" style={{ gap: 10, flexWrap: "nowrap" }}>
                      <span className="avatar">{u.displayName.slice(0, 1).toUpperCase()}</span>
                      <div>
                        <div style={{ fontWeight: 600 }}>
                          {u.displayName} {u.isSelf && <span className="muted small">(vous)</span>}
                        </div>
                        <div className="muted small">{u.username}{u.isEmployee ? " · employé" : ""}</div>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="row" style={{ gap: 4 }}>
                      {u.roleCodes.map((r) => (
                        <span key={r} className={`badge plain${r === "owner" ? " brand" : ""}`}>{ROLE_INFO[r]?.label ?? r}</span>
                      ))}
                    </div>
                  </td>
                  <td>
                    {!u.isActive ? <span className="badge">Désactivé</span> : u.isLocked ? <span className="badge danger">Verrouillé</span> : <span className="badge ok">Actif</span>}
                  </td>
                  <td className="muted small">{u.lastLoginAt ? dateTime(u.lastLoginAt) : "Jamais"}</td>
                  <td className="num">
                    <button onClick={() => { setPanel({ kind: "edit", id: u.id }); setMsg(null); }}>Gérer</button>
                  </td>
                </tr>
              ))}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">Aucun utilisateur ne correspond.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {panel?.kind === "create" && <CreatePanel roles={roles} canGrantOwner={ctx.actor.roleCodes.includes("owner")} onClose={() => setPanel(null)} onDone={async (name) => { setPanel(null); await done(`Compte de ${name} créé. Communiquez-lui son identifiant et son PIN de vive voix.`); }} />}
        {editing && (
          <EditPanel
            key={editing.id}
            user={editing}
            roles={roles}
            canGrantOwner={ctx.actor.roleCodes.includes("owner")}
            onClose={() => setPanel(null)}
            onDone={done}
          />
        )}
      </div>

      <RolesMatrix roles={roles} />
    </div>
  );
}

function RolePicker({ roles, value, onChange, canGrantOwner, lockOwner }: { roles: Role[]; value: string[]; onChange: (v: string[]) => void; canGrantOwner: boolean; lockOwner?: boolean }) {
  return (
    <div className="stack" style={{ gap: 6 }}>
      {roles.map((r) => {
        const checked = value.includes(r.code);
        const disabled = (r.code === "owner" && !canGrantOwner) || (r.code === "owner" && lockOwner && checked);
        return (
          <label key={r.code} className={`role-option${checked ? " active" : ""}${disabled ? " disabled" : ""}`}>
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={(e) => onChange(e.target.checked ? [...value, r.code] : value.filter((c) => c !== r.code))}
            />
            <span>
              <strong>{ROLE_INFO[r.code]?.label ?? r.name}</strong>
              <span className="muted small" style={{ display: "block" }}>{ROLE_INFO[r.code]?.description}</span>
              <span className="muted small">Remise ligne ≤ {pct(r.maxLineDiscountBp)} · ticket ≤ {pct(r.maxTicketDiscountBp)}</span>
            </span>
          </label>
        );
      })}
    </div>
  );
}

function PinFields({ pin, pin2, setPin, setPin2, label = "PIN" }: { pin: string; pin2: string; setPin: (v: string) => void; setPin2: (v: string) => void; label?: string }) {
  const clean = (v: string) => v.replace(/\D/g, "").slice(0, 12);
  return (
    <div className="two">
      <div className="field">
        <label>{label} (4 à 12 chiffres)</label>
        <input type="password" inputMode="numeric" autoComplete="new-password" value={pin} onChange={(e) => setPin(clean(e.target.value))} />
      </div>
      <div className="field">
        <label>Confirmation</label>
        <input type="password" inputMode="numeric" autoComplete="new-password" value={pin2} onChange={(e) => setPin2(clean(e.target.value))} />
      </div>
    </div>
  );
}

function pinProblem(pin: string, pin2: string): string | null {
  if (pin.length < 4) return "Le PIN doit contenir au moins 4 chiffres.";
  if (pin !== pin2) return "Les deux PIN ne correspondent pas.";
  if (/^(\d)\1+$/.test(pin)) return "Évitez un PIN composé d'un seul chiffre répété.";
  return null;
}

function CreatePanel({ roles, canGrantOwner, onClose, onDone }: { roles: Role[]; canGrantOwner: boolean; onClose: () => void; onDone: (name: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [roleCodes, setRoleCodes] = useState<string[]>(["cashier"]);
  const [isEmployee, setIsEmployee] = useState(true);
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const p = pinProblem(pin, pin2);
    if (!name.trim()) return setError("Indiquez le nom de la personne.");
    if (roleCodes.length === 0) return setError("Choisissez au moins un rôle.");
    if (p) return setError(p);
    setBusy(true);
    try {
      await post("/users", { displayName: name.trim(), username: username.trim(), pin, roleCodes, isEmployee });
      await onDone(name.trim());
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card stack">
      <div className="row">
        <h3 className="grow" style={{ margin: 0 }}>Nouvel utilisateur</h3>
        <button className="ghost" onClick={onClose}>Fermer</button>
      </div>
      {error && <div className="alert error">{error}</div>}
      <div className="field">
        <label>Nom complet</label>
        <input
          autoFocus
          value={name}
          maxLength={100}
          onChange={(e) => {
            setName(e.target.value);
            if (!usernameTouched) setUsername(suggestUsername(e.target.value));
          }}
        />
      </div>
      <div className="field">
        <label>Identifiant de connexion</label>
        <input
          value={username}
          maxLength={32}
          onChange={(e) => {
            setUsernameTouched(true);
            setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9._-]/g, ""));
          }}
        />
      </div>
      <div className="section-title">Rôles</div>
      <RolePicker roles={roles} value={roleCodes} onChange={setRoleCodes} canGrantOwner={canGrantOwner} />
      <label className="row">
        <input type="checkbox" checked={isEmployee} onChange={(e) => setIsEmployee(e.target.checked)} />
        Réalise des ventes ou prestations (chiffre d'affaires attribué)
      </label>
      <div className="section-title">PIN de connexion</div>
      <PinFields pin={pin} pin2={pin2} setPin={setPin} setPin2={setPin2} />
      <div className="row">
        <button className="primary grow" disabled={busy} onClick={() => void submit()}>Créer le compte</button>
      </div>
    </div>
  );
}

function EditPanel({ user, roles, canGrantOwner, onClose, onDone }: { user: UserRow; roles: Role[]; canGrantOwner: boolean; onClose: () => void; onDone: (text: string) => Promise<void> }) {
  const [name, setName] = useState(user.displayName);
  const [roleCodes, setRoleCodes] = useState(user.roleCodes);
  const [isEmployee, setIsEmployee] = useState(user.isEmployee);
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [confirmOff, setConfirmOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = name.trim() !== user.displayName || [...roleCodes].sort().join() !== [...user.roleCodes].sort().join() || isEmployee !== user.isEmployee;

  const run = async (fn: () => Promise<unknown>, text: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onDone(text);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    if (roleCodes.length === 0) return setError("Choisissez au moins un rôle.");
    void run(() => post(`/users/${user.id}`, { displayName: name.trim(), roleCodes, isEmployee }), `Compte de ${name.trim()} mis à jour. Les nouveaux droits s'appliquent immédiatement.`);
  };

  const resetPin = () => {
    const p = pinProblem(pin, pin2);
    if (p) return setError(p);
    void run(async () => {
      await post(`/users/${user.id}/reset-pin`, { pin });
      setPin("");
      setPin2("");
    }, `Nouveau PIN enregistré pour ${user.displayName}. Ses sessions ouvertes ont été fermées.`);
  };

  return (
    <div className="card stack">
      <div className="row">
        <span className="avatar" style={{ width: 40, height: 40 }}>{user.displayName.slice(0, 1).toUpperCase()}</span>
        <div className="grow">
          <h3 style={{ margin: 0 }}>{user.displayName}</h3>
          <div className="muted small">{user.username} · créé le {dateTime(user.createdAt)}</div>
        </div>
        <button className="ghost" onClick={onClose}>Fermer</button>
      </div>
      {error && <div className="alert error">{error}</div>}
      {user.isLocked && (
        <div className="alert warn row">
          <span className="grow">Compte verrouillé après plusieurs PIN erronés{user.lockedUntil ? ` (jusqu'à ${dateTime(user.lockedUntil)})` : ""}.</span>
          <button disabled={busy} onClick={() => void run(() => post(`/users/${user.id}/unlock`), `${user.displayName} peut de nouveau se connecter.`)}>Débloquer</button>
        </div>
      )}

      <fieldset disabled={!user.isActive || busy} className="stack">
        <div className="field">
          <label>Nom complet</label>
          <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="section-title">Rôles</div>
        <RolePicker roles={roles} value={roleCodes} onChange={setRoleCodes} canGrantOwner={canGrantOwner} lockOwner={user.isSelf} />
        <label className="row">
          <input type="checkbox" checked={isEmployee} onChange={(e) => setIsEmployee(e.target.checked)} />
          Réalise des ventes ou prestations (chiffre d'affaires attribué)
        </label>
        <button className="primary" disabled={!changed} onClick={save}>Enregistrer les modifications</button>
      </fieldset>

      {user.isActive && (
        <>
          <div className="section-title">Réinitialiser le PIN</div>
          <PinFields pin={pin} pin2={pin2} setPin={setPin} setPin2={setPin2} label="Nouveau PIN" />
          <button disabled={busy || pin.length < 4} onClick={resetPin}>Définir ce PIN</button>
        </>
      )}

      <div className="section-title">Accès</div>
      {user.isSelf ? (
        <p className="muted small" style={{ margin: 0 }}>Vous ne pouvez pas désactiver votre propre compte. Changez votre PIN depuis votre menu personnel.</p>
      ) : user.isActive ? (
        confirmOff ? (
          <div className="alert error stack" style={{ gap: 8 }}>
            <strong>Désactiver le compte de {user.displayName} ?</strong>
            <span>La connexion est bloquée immédiatement et ses sessions sont fermées. Ses ventes et encaissements restent dans l'historique ; le compte peut être réactivé.</span>
            <div className="row">
              <button onClick={() => setConfirmOff(false)}>Annuler</button>
              <button className="danger" disabled={busy} onClick={() => void run(() => post(`/users/${user.id}`, { isActive: false }), `Compte de ${user.displayName} désactivé.`)}>
                Confirmer la désactivation
              </button>
            </div>
          </div>
        ) : (
          <button className="danger" onClick={() => setConfirmOff(true)}>Désactiver le compte</button>
        )
      ) : (
        <button className="primary" disabled={busy} onClick={() => void run(() => post(`/users/${user.id}`, { isActive: true }), `Compte de ${user.displayName} réactivé avec ses rôles précédents.`)}>
          Réactiver le compte
        </button>
      )}
    </div>
  );
}

function RolesMatrix({ roles }: { roles: Role[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="card stack">
      <div className="row">
        <div className="grow">
          <h3 style={{ margin: 0 }}>Droits par rôle</h3>
          <div className="muted small">Les droits sont vérifiés par le moteur de la caisse, pas seulement à l'écran. Un compte peut cumuler plusieurs rôles.</div>
        </div>
        <button onClick={() => setOpen((o) => !o)}>{open ? "Masquer le détail" : "Afficher le détail"}</button>
      </div>
      {open && (
        <div style={{ overflow: "auto" }}>
          <table>
            <thead>
              <tr>
                <th>Droit</th>
                {roles.map((r) => (
                  <th key={r.code} style={{ textAlign: "center" }}>
                    {ROLE_INFO[r.code]?.label ?? r.name}
                    <div className="muted" style={{ textTransform: "none", letterSpacing: 0, fontWeight: 500 }}>{r.userCount} actif(s)</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PERMISSION_GROUPS.map((g) => (
                <Fragment key={g.title}>
                  <tr>
                    <td colSpan={roles.length + 1} className="section-title" style={{ paddingTop: 14 }}>{g.title}</td>
                  </tr>
                  {g.items.map(([perm, label]) => (
                    <tr key={perm}>
                      <td>{label}</td>
                      {roles.map((r) => (
                        <td key={r.code} style={{ textAlign: "center" }}>
                          {r.permissions.includes(perm) ? (
                            <span style={{ color: "var(--ok)" }} aria-label="autorisé"><Icon name="check" /></span>
                          ) : (
                            <span className="muted" aria-label="non autorisé">—</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </Fragment>
              ))}
              <tr>
                <td>Remise maximale ligne / ticket</td>
                {roles.map((r) => (
                  <td key={r.code} style={{ textAlign: "center" }} className="small">{pct(r.maxLineDiscountBp)} / {pct(r.maxTicketDiscountBp)}</td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
