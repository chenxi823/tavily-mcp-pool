import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { KeyStore } from "../src/database.js";
import { KeyRateLimiter } from "../src/key-pool.js";

test("spreads a burst across keys and queues overflow", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tavily-key-pool-"));
  const store = new KeyStore(join(directory, "test.db"));

  try {
    const apiKeys = Array.from({ length: 11 }, (_, index) => `key-${index + 1}`);
    for (const apiKey of apiKeys) {
      store.put(apiKey, 100);
    }

    const limiter = new KeyRateLimiter(50);
    const startedAt = Date.now();
    const assignments = await Promise.all(
      Array.from({ length: 20 }, async () => ({
        apiKey: await limiter.acquire(store),
        elapsedMs: Date.now() - startedAt,
      }))
    );

    assert.equal(new Set(assignments.slice(0, 11).map((item) => item.apiKey)).size, 11);
    assert.ok(assignments.slice(11).every((item) => item.elapsedMs >= 40));

    for (const apiKey of apiKeys) {
      const times = assignments
        .filter((item) => item.apiKey === apiKey)
        .map((item) => item.elapsedMs)
        .sort((a, b) => a - b);
      if (times.length === 2) {
        assert.ok(times[1] - times[0] >= 40);
      }
    }
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("prioritizes newly refreshed keys over a previously active key", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tavily-key-pool-idle-"));
  const store = new KeyStore(join(directory, "test.db"));

  try {
    const limiter = new KeyRateLimiter(10);
    store.put("key-1", 100);
    store.put("key-2", 0);
    store.put("key-3", 0);

    const first = await limiter.acquire(store);

    // Simulate a monthly refresh restoring the previously exhausted keys.
    store.put("key-2", 100);
    store.put("key-3", 100);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await limiter.acquire(store);
    const third = await limiter.acquire(store);

    assert.equal(first, "key-1");
    assert.equal(second, "key-2");
    assert.equal(third, "key-3");
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("round-robins sparse requests after cooldowns expire", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tavily-key-pool-sparse-"));
  const store = new KeyStore(join(directory, "test.db"));

  try {
    for (const apiKey of ["key-1", "key-2", "key-3"]) {
      store.put(apiKey, 100);
    }

    const limiter = new KeyRateLimiter(5);
    const assignments: Array<string | null> = [];
    for (let index = 0; index < 4; index += 1) {
      assignments.push(await limiter.acquire(store));
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    assert.deepEqual(assignments, ["key-1", "key-2", "key-3", "key-1"]);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
