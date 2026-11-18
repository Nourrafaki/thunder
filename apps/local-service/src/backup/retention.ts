/**
 * Politique de conservation (ARCHITECTURE_DESKTOP §5) : on garde les plus récentes,
 * puis la plus récente de chaque jour, de chaque semaine ISO et de chaque mois.
 * Les autres archives sont supprimables. Fonction pure, testée.
 */
export interface RetentionPolicy {
  recent: number;
  daily: number;
  weekly: number;
  monthly: number;
}

export const LOCAL_POLICY: RetentionPolicy = { recent: 8, daily: 3, weekly: 0, monthly: 0 };
export const EXTERNAL_POLICY: RetentionPolicy = { recent: 4, daily: 7, weekly: 4, monthly: 3 };

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function isoWeekKey(d: Date): string {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${week}`;
}

function monthKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}`;
}

export function selectToKeep<T extends { createdAt: Date }>(items: T[], policy: RetentionPolicy): Set<T> {
  const sorted = [...items].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const keep = new Set<T>(sorted.slice(0, policy.recent));
  const bucket = (n: number, key: (d: Date) => string) => {
    const seen = new Set<string>();
    for (const it of sorted) {
      if (seen.size >= n) break;
      const k = key(it.createdAt);
      if (!seen.has(k)) {
        seen.add(k);
        keep.add(it);
      }
    }
  };
  bucket(policy.daily, dayKey);
  bucket(policy.weekly, isoWeekKey);
  bucket(policy.monthly, monthKey);
  return keep;
}
