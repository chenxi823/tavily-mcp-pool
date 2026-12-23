import { KeyStore } from "./database.js";

export interface KeyInfo {
  apiKey: string;
  remainingCredit: number;
}

export interface KeyRefreshResult extends KeyInfo {
  refreshed: boolean;
  error?: string;
}

export class KeyRateLimiter {
  private readonly nextAvailableAt = new Map<string, number>();

  constructor(private readonly intervalMs = 1100) {}

  async acquire(store: KeyStore, excludedKeys: ReadonlySet<string> = new Set()): Promise<string | null> {
    while (true) {
      const candidates = store
        .list()
        .filter((key) => key.remainingCredit > 0 && !excludedKeys.has(key.apiKey));
      if (candidates.length === 0) return null;

      const now = Date.now();
      // A key without scheduling history is the least recently used. Giving
      // it priority is important after a balance refresh, when previously
      // exhausted keys become eligible again.
      const earliest = Math.min(
        ...candidates.map((key) => this.nextAvailableAt.get(key.apiKey) ?? 0)
      );
      const selected = candidates.find(
        (key) => (this.nextAvailableAt.get(key.apiKey) ?? 0) === earliest
      )!.apiKey;
      const scheduledAt = Math.max(now, earliest);

      // Reserve before yielding so concurrent callers cannot select the same slot.
      this.nextAvailableAt.set(selected, scheduledAt + this.intervalMs);

      const delayMs = scheduledAt - now;
      if (delayMs > 0) {
        console.log(`[pool] All eligible keys are busy; waiting ${delayMs}ms`);
        await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
      }

      const current = store.get(selected);
      if (current && current.remainingCredit > 0 && !excludedKeys.has(selected)) {
        return selected;
      }
    }
  }
}

export async function queryRemainingCredit(apiKey: string): Promise<number> {
  const res = await fetch("https://api.tavily.com/usage", {
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`Failed to query usage for key: ${res.status}`);
  }

  const data = (await res.json()) as {
    key: { usage: number; limit: number | null };
    account: { plan_limit: number; plan_usage: number };
  };

  if (data.key.limit !== null) {
    return Math.max(0, data.key.limit - data.key.usage);
  }
  return Math.max(0, data.account.plan_limit - data.account.plan_usage);
}

export async function listKeys(store: KeyStore): Promise<KeyInfo[]> {
  return store.list();
}

export async function addKey(store: KeyStore, apiKey: string): Promise<KeyInfo> {
  const remaining = await queryRemainingCredit(apiKey);
  store.put(apiKey, remaining);
  return { apiKey, remainingCredit: remaining };
}

export async function deleteKey(store: KeyStore, apiKey: string): Promise<void> {
  store.delete(apiKey);
}

export async function refreshAllKeys(store: KeyStore): Promise<KeyRefreshResult[]> {
  const results: KeyRefreshResult[] = [];

  for (const key of store.list()) {
    try {
      const remainingCredit = await queryRemainingCredit(key.apiKey);
      store.put(key.apiKey, remainingCredit);
      results.push({ apiKey: key.apiKey, remainingCredit, refreshed: true });
    } catch {
      results.push({ ...key, refreshed: false, error: "Unable to refresh this balance" });
    }
  }

  return results;
}

export async function deductCredit(store: KeyStore, apiKey: string, amount: number): Promise<void> {
  store.deduct(apiKey, amount);
}

export async function invalidateKey(store: KeyStore, apiKey: string): Promise<void> {
  console.log("[pool] Invalidating rejected key");
  store.put(apiKey, -1000);
}
