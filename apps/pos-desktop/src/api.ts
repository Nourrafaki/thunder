import type { CashSessionView, DailySummary, EmployeeAmountsReport, ImportPreview, ProductView, SaleView, StockLevelView } from "@thunder/engine";

export type { CashSessionView, DailySummary, EmployeeAmountsReport, ImportPreview, ProductView, SaleView, StockLevelView };

export interface PublicActor {
  userId: string;
  displayName: string;
  employeeId: string | null;
  branchId: string;
  terminalId: string;
  roleCodes: string[];
  permissions: string[];
  maxLineDiscountBp: number;
  maxTicketDiscountBp: number;
}

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

declare global {
  interface Window {
    thunder?: {
      serviceUrl?: string;
      platform?: string;
      printText?: (text: string) => Promise<{ ok: boolean; error?: string }>;
      restartApp?: () => Promise<void>;
      customerDisplay?: {
        open: (displayId: number | null) => Promise<{ ok: boolean; error?: string }>;
        close: () => Promise<void>;
        list: () => Promise<{ id: number; label: string; primary: boolean; width: number; height: number }[]>;
      };
    };
  }
}

const BASE = window.thunder?.serviceUrl ?? (import.meta.env.VITE_THUNDER_SERVICE_URL as string | undefined) ?? "http://127.0.0.1:7474";

let token: string | null = sessionStorage.getItem("thunder.token");

export function setToken(t: string | null): void {
  token = t;
  if (t) sessionStorage.setItem("thunder.token", t);
  else sessionStorage.removeItem("thunder.token");
}

export function hasToken(): boolean {
  return !!token;
}

export async function api<T>(method: "GET" | "POST", path: string, body?: unknown, opts: { text?: boolean } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch {
    throw new ApiError("SERVICE_UNREACHABLE", "Service local injoignable. Vérifier que le service Thunder est démarré sur ce poste.", 0);
  }
  if (res.status === 401) {
    setToken(null);
    window.dispatchEvent(new CustomEvent("thunder:unauthenticated"));
  }
  if (opts.text) {
    if (!res.ok) throw new ApiError("INTERNAL", await res.text(), res.status);
    return (await res.text()) as unknown as T;
  }
  const json = (await res.json().catch(() => ({}))) as { code?: string; message?: string; details?: Record<string, unknown> };
  if (!res.ok) throw new ApiError(json.code ?? "INTERNAL", json.message ?? `erreur ${res.status}`, res.status, json.details ?? {});
  return json as T;
}

export const get = <T,>(path: string) => api<T>("GET", path);
export const post = <T,>(path: string, body?: unknown) => api<T>("POST", path, body ?? {});
export const getText = (path: string) => api<string>("GET", path, undefined, { text: true });

export function describeError(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
}
