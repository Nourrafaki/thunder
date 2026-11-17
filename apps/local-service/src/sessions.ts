import { randomBytes } from "node:crypto";

export interface Session {
  token: string;
  userId: string;
  terminalId: string;
  expiresAt: number;
}

/** Sessions applicatives en mémoire : expirables, révocables, jamais persistées avec un secret. */
export class SessionStore {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly ttlMs: number) {}

  create(userId: string, terminalId: string): Session {
    const token = randomBytes(32).toString("hex");
    const session = { token, userId, terminalId, expiresAt: Date.now() + this.ttlMs };
    this.sessions.set(token, session);
    return session;
  }

  get(token: string): Session | null {
    const s = this.sessions.get(token);
    if (!s) return null;
    if (s.expiresAt < Date.now()) {
      this.sessions.delete(token);
      return null;
    }
    s.expiresAt = Date.now() + this.ttlMs; // glissement
    return s;
  }

  revoke(token: string): void {
    this.sessions.delete(token);
  }

  revokeUser(userId: string): void {
    for (const [t, s] of this.sessions) if (s.userId === userId) this.sessions.delete(t);
  }
}
