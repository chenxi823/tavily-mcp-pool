import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface StoredKey {
  apiKey: string;
  remainingCredit: number;
}

export class KeyStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS api_keys (
        api_key TEXT PRIMARY KEY,
        remaining_credit INTEGER NOT NULL
      )
    `);
  }

  list(): StoredKey[] {
    return this.db
      .prepare("SELECT api_key, remaining_credit FROM api_keys ORDER BY api_key")
      .all()
      .map((row) => {
        const value = row as { api_key: string; remaining_credit: number };
        return { apiKey: value.api_key, remainingCredit: value.remaining_credit };
      });
  }

  get(apiKey: string): StoredKey | null {
    const row = this.db
      .prepare("SELECT api_key, remaining_credit FROM api_keys WHERE api_key = ?")
      .get(apiKey) as { api_key: string; remaining_credit: number } | undefined;

    return row ? { apiKey: row.api_key, remainingCredit: row.remaining_credit } : null;
  }

  put(apiKey: string, remainingCredit: number): void {
    this.db
      .prepare(`
        INSERT INTO api_keys (api_key, remaining_credit) VALUES (?, ?)
        ON CONFLICT(api_key) DO UPDATE SET remaining_credit = excluded.remaining_credit
      `)
      .run(apiKey, remainingCredit);
  }

  delete(apiKey: string): void {
    this.db.prepare("DELETE FROM api_keys WHERE api_key = ?").run(apiKey);
  }

  deduct(apiKey: string, amount: number): void {
    this.db
      .prepare(`
        UPDATE api_keys
        SET remaining_credit = MAX(0, remaining_credit - ?)
        WHERE api_key = ?
      `)
      .run(amount, apiKey);
  }

  close(): void {
    this.db.close();
  }
}
