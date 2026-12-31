import test from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "search-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const answer = (value) => ({ ok: true, results: [value] });
const diskPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 4 };
const memoryPolicy = { saveToDisk: false, keepMs: 60_000, dailyLimit: 4 };
const input = { text: "  useful query  ", owner: "alice", limit: 5, page: 2 };

test("repeats a normalized search from cache without asking again", async () => {
  let asks = 0;
  const cache = createSearchCache({ file: memoryFile(), now: () => 1000 });
  const first = await cache.search(
    "skills.sh",
    input,
    memoryPolicy,
    async () => {
      asks++;
      return answer("saved");
    },
  );
  const second = await cache.search(
    "skills.sh",
    { ...input, text: "useful query" },
    memoryPolicy,
    async () => {
      asks++;
      return answer("wrong");
    },
  );
  assert.equal(asks, 1);
  assert.deepEqual(first.results, ["saved"]);
  assert.equal(second.fromCache, true);
  assert.equal(second.fetchedAt, 1000);
});

test("expires results after keepMs", async () => {
  let now = 10;
  let asks = 0;
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const ask = async () => answer(++asks);
  await cache.search("s", input, { ...memoryPolicy, keepMs: 20 }, ask);
  now = 30;
  const result = await cache.search(
    "s",
    input,
    { ...memoryPolicy, keepMs: 20 },
    ask,
  );
  assert.equal(asks, 2);
  assert.deepEqual(result.results, [2]);
});

test("restart keeps all source counts and disk eligible skills.sh results", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  let now = Date.UTC(2026, 0, 1, 12);
  const first = createSearchCache({
    file: nodeCacheFile(path),
    now: () => now,
  });
  let asks = 0;
  await first.search("skills.sh", input, diskPolicy, async () => {
    asks++;
    return answer("persisted");
  });
  await first.search("other", input, memoryPolicy, async () => {
    asks++;
    return answer("private");
  });
  const restarted = createSearchCache({
    file: nodeCacheFile(path),
    now: () => now,
  });
  const saved = await restarted.search(
    "skills.sh",
    input,
    diskPolicy,
    async () => {
      asks++;
      return answer("miss");
    },
  );
  const limited = await restarted.search(
    "other",
    input,
    { ...memoryPolicy, dailyLimit: 1 },
    async () => {
      asks++;
      return answer("miss");
    },
  );
  assert.equal(saved.fromCache, true);
  assert.equal(limited.kind, "limit-reached");
  assert.equal(asks, 2);
});

test("does not write memory-only search text or results to disk", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  const cache = createSearchCache({ file: nodeCacheFile(path), now: () => 42 });
  await cache.search("private-source", input, memoryPolicy, async () =>
    answer("private result marker"),
  );
  const stored = await readFile(path, "utf8");
  assert.equal(stored.includes("useful query"), false);
  assert.equal(stored.includes("private result marker"), false);
  assert.equal(stored.includes("private-source"), true);
});

test("enforces daily limit and resets at next UTC midnight", async () => {
  let now = Date.UTC(2026, 3, 2, 23, 59, 59, 500);
  let asks = 0;
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const policy = { ...memoryPolicy, dailyLimit: 1 };
  await cache.search("source", input, policy, async () => {
    asks++;
    return answer("first");
  });
  const blocked = await cache.search(
    "source",
    { text: "another" },
    policy,
    async () => {
      asks++;
      return answer("second");
    },
  );
  assert.deepEqual(blocked, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source",
    retryAt: Date.UTC(2026, 3, 3),
  });
  now = Date.UTC(2026, 3, 3);
  await cache.search("source", { text: "another" }, policy, async () => {
    asks++;
    return answer("third");
  });
  assert.equal(asks, 2);
});

test("coalesces identical in-flight searches into one ask", async () => {
  let asks = 0;
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const cache = createSearchCache({ file: memoryFile(), now: () => 50 });
  const ask = async () => {
    asks++;
    await gate;
    return answer("shared");
  };
  const one = cache.search("s", input, memoryPolicy, ask);
  const two = cache.search("s", input, memoryPolicy, ask);
  release();
  const results = await Promise.all([one, two]);
  assert.equal(asks, 1);
  assert.deepEqual(
    results.map((result) => result.results),
    [["shared"], ["shared"]],
  );
});

test("future retryAt blocks the source and failures are not cached", async () => {
  let asks = 0;
  const cache = createSearchCache({ file: memoryFile(), now: () => 500 });
  const policy = { ...memoryPolicy };
  const limited = await cache.search("s", input, policy, async () => {
    asks++;
    return { ok: false, kind: "slow-down", message: "wait", retryAt: 900 };
  });
  assert.equal(limited.retryAt, 900);
  const blocked = await cache.search(
    "s",
    { text: "different" },
    policy,
    async () => {
      asks++;
      return answer("unexpected");
    },
  );
  assert.equal(blocked.kind, "limit-reached");
  assert.equal(blocked.retryAt, 900);
  assert.equal(asks, 1);
  const rejectedCache = createSearchCache({
    file: memoryFile(),
    now: () => 10,
  });
  await assert.rejects(
    rejectedCache.search("fail", input, memoryPolicy, async () => {
      throw new Error("offline");
    }),
    /offline/,
  );
  const blockedAfterReject = await rejectedCache.search(
    "fail",
    { text: "different" },
    { ...memoryPolicy, dailyLimit: 1 },
    async () => answer("should not run"),
  );
  assert.equal(blockedAfterReject.kind, "limit-reached");
});

test("damaged file starts empty", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  const file = nodeCacheFile(path);
  await (await import("node:fs/promises")).writeFile(path, "not json");
  let asks = 0;
  const cache = createSearchCache({ file, now: () => 100 });
  const result = await cache.search(
    "skills.sh",
    input,
    diskPolicy,
    async () => {
      asks++;
      return answer("fresh");
    },
  );
  assert.equal(asks, 1);
  assert.deepEqual(result.results, ["fresh"]);
  const stored = await readFile(path, "utf8");
  assert.doesNotThrow(() => JSON.parse(stored));
});

test("failed writes do not lose an answer or its in-memory count", async () => {
  let writes = 0;
  const file = {
    read: async () => undefined,
    replace: async () => {
      writes++;
      throw new Error("disk full");
    },
  };
  let asks = 0;
  const cache = createSearchCache({ file, now: () => 100 });
  const first = await cache.search("s", input, memoryPolicy, async () => {
    asks++;
    return answer("kept");
  });
  const second = await cache.search("s", input, memoryPolicy, async () => {
    asks++;
    return answer("lost");
  });
  assert.deepEqual(first.results, ["kept"]);
  assert.equal(second.fromCache, true);
  assert.equal(asks, 1);
  assert.ok(writes > 0);
});

test("node cache file is readable and owner-only on POSIX", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  const cache = createSearchCache({
    file: nodeCacheFile(path),
    now: () => 100,
  });
  await cache.search("skills.sh", input, diskPolicy, async () =>
    answer("saved"),
  );
  assert.ok(JSON.parse(await readFile(path, "utf8")));
  // Windows does not implement POSIX permission bits.
  if (process.platform !== "win32") {
    assert.equal((await stat(path)).mode & 0o777, 0o600);
  }
});

function memoryFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
  };
}

test("memory-only policy removes previously saved data on hits and refreshes", async () => {
  for (const keepMs of [1000, 50]) {
    let now = 0;
    const file = memoryFile();
    const cache = createSearchCache({ file, now: () => now });
    await cache.search(
      "s",
      input,
      { saveToDisk: true, keepMs: 1000 },
      async () => answer("old secret"),
    );
    now = 100;
    const result = await cache.search(
      "s",
      input,
      { saveToDisk: false, keepMs },
      async () => answer("new secret"),
    );
    assert.deepEqual(result.results, [
      keepMs === 1000 ? "old secret" : "new secret",
    ]);
    const text = await file.read();
    assert.equal(text.includes("secret"), false);
    const restarted = createSearchCache({ file, now: () => now });
    assert.deepEqual(
      (
        await restarted.search("s", input, memoryPolicy, async () =>
          answer("fresh"),
        )
      ).results,
      ["fresh"],
    );
  }
});

test("concurrent retry responses retain the latest deadline in either order", async () => {
  for (const deadlines of [
    [1000, 200],
    [200, 1000],
  ]) {
    const cache = createSearchCache({ file: memoryFile(), now: () => 100 });
    const releases = [];
    const requests = deadlines.map((retryAt, i) =>
      cache.search(
        "s",
        { text: String(i) },
        memoryPolicy,
        () =>
          new Promise((resolve) => {
            releases[i] = () =>
              resolve({ ok: false, kind: "wait", message: "wait", retryAt });
          }),
      ),
    );
    while (releases.length < 2)
      await new Promise((resolve) => setImmediate(resolve));
    releases[0]();
    await requests[0];
    releases[1]();
    await requests[1];
    const blocked = await cache.search(
      "s",
      { text: "third" },
      memoryPolicy,
      async () => answer("wrong"),
    );
    assert.equal(blocked.retryAt, 1000);
  }
});

test("successful metadata survives cache hits and restart", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => 100 });
  const original = {
    ok: true,
    results: ["item"],
    nextPage: 2,
    totalIsExact: false,
  };
  await cache.search("s", input, diskPolicy, async () => original);
  for (const instance of [cache, createSearchCache({ file, now: () => 100 })]) {
    const hit = await instance.search("s", input, diskPolicy, async () =>
      answer("wrong"),
    );
    assert.equal(hit.fromCache, true);
    assert.equal(hit.nextPage, 2);
    assert.equal(hit.totalIsExact, false);
  }
});

test("clear retains daily counts and retry blocks through restart", async () => {
  for (const retry of [false, true]) {
    const file = memoryFile();
    const cache = createSearchCache({ file, now: () => 100 });
    const policy = { ...memoryPolicy, dailyLimit: retry ? 5 : 1 };
    await cache.search("s", input, policy, async () =>
      retry
        ? { ok: false, kind: "wait", message: "wait", retryAt: 1000 }
        : answer("one"),
    );
    await cache.clear();
    for (const instance of [
      cache,
      createSearchCache({ file, now: () => 100 }),
    ]) {
      const result = await instance.search(
        "s",
        { text: "other" },
        policy,
        async () => answer("wrong"),
      );
      assert.equal(result.kind, "limit-reached");
      if (retry) assert.equal(result.retryAt, 1000);
    }
  }
});

test("clear separates pending requests and prevents old completion from restoring results or deleting new work", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => 100 });
  let oldRelease, newRelease, oldStarted, newStarted;
  let freshStarted = false;
  const oldReady = new Promise((resolve) => (oldStarted = resolve));
  const newReady = new Promise((resolve) => (newStarted = resolve));
  const old = cache.search(
    "s",
    input,
    diskPolicy,
    () =>
      new Promise((resolve) => {
        oldRelease = resolve;
        oldStarted();
      }),
  );
  await oldReady;
  await cache.clear();
  const fresh = cache.search(
    "s",
    input,
    diskPolicy,
    () =>
      new Promise((resolve) => {
        newRelease = resolve;
        freshStarted = true;
        newStarted();
      }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(freshStarted, true);
  await newReady;
  oldRelease(answer("old"));
  await old;
  assert.equal((await file.read()).includes("old"), false);
  let extraAsks = 0;
  const joined = cache.search("s", input, diskPolicy, async () => {
    extraAsks++;
    return answer("wrong");
  });
  newRelease(answer("new"));
  assert.deepEqual((await fresh).results, ["new"]);
  assert.deepEqual((await joined).results, ["new"]);
  assert.equal(extraAsks, 0);
  assert.equal((await file.read()).includes("old"), false);
});

test("successful cache lifetime starts when the answer arrives", async () => {
  let now = 0;
  const cache = createSearchCache({ file: memoryFile(), now: () => now });
  const policy = { ...memoryPolicy, keepMs: 100 };
  const first = await cache.search("s", input, policy, async () => {
    now = 150;
    return answer("slow");
  });
  const second = await cache.search("s", input, policy, async () =>
    answer("wrong"),
  );
  assert.equal(first.fetchedAt, 150);
  assert.equal(second.fromCache, true);
  assert.deepEqual(second.results, ["slow"]);
});

test("a memory-only caller revokes disk storage of an in-flight result", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => 100 });
  let release, started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const first = cache.search(
    "s",
    input,
    diskPolicy,
    () =>
      new Promise((resolve) => {
        release = resolve;
        started();
      }),
  );
  await ready;
  const second = cache.search("s", input, memoryPolicy, async () =>
    answer("wrong"),
  );
  await new Promise((resolve) => setImmediate(resolve));
  release(answer("private"));
  assert.deepEqual((await first).results, ["private"]);
  assert.deepEqual((await second).results, ["private"]);
  assert.equal((await file.read()).includes("private"), false);
});

test("failed disk revocation rejects and retries for hits, refreshes, and expired entries", async () => {
  for (const keepMs of [1000, 50, 0]) {
    let now = 0;
    let fail = false;
    const storage = memoryFile();
    const file = {
      read: storage.read,
      replace: async (text) => {
        if (fail) throw new Error("disk full");
        await storage.replace(text);
      },
    };
    const cache = createSearchCache({ file, now: () => now });
    await cache.search(
      "s",
      input,
      { ...diskPolicy, keepMs: keepMs === 0 ? 50 : 1000 },
      async () => answer("secret"),
    );
    now = 100;
    fail = true;
    let asks = 0;
    const ask = async () => {
      asks++;
      return answer("fresh");
    };
    const policy = { ...memoryPolicy, keepMs: keepMs || 1000 };
    await assert.rejects(cache.search("s", input, policy, ask), /disk full/);
    await assert.rejects(cache.search("s", input, policy, ask), /disk full/);
    assert.equal(asks, 0);
    assert.match(await storage.read(), /secret/);
    fail = false;
    await cache.search("s", input, policy, ask);
    assert.doesNotMatch(await storage.read(), /secret/);
    const restarted = createSearchCache({ file, now: () => now });
    assert.deepEqual(
      (
        await restarted.search("s", input, memoryPolicy, async () =>
          answer("after restart"),
        )
      ).results,
      ["after restart"],
    );
  }
});

test("a failed clear rejects, and its disk revocation is retryable by a memory-only search", async () => {
  const storage = memoryFile();
  let fail = false;
  const file = {
    read: storage.read,
    replace: async (text) => {
      if (fail) throw new Error("disk full");
      await storage.replace(text);
    },
  };
  const cache = createSearchCache({ file, now: () => 100 });
  await cache.search("s", input, diskPolicy, async () => answer("secret"));
  fail = true;
  await assert.rejects(cache.clear(), /disk full/);
  const beforeRetry = createSearchCache({ file, now: () => 100 });
  assert.deepEqual(
    (
      await beforeRetry.search("s", input, diskPolicy, async () =>
        answer("new"),
      )
    ).results,
    ["secret"],
  );
  await assert.rejects(
    cache.search("s", input, memoryPolicy, async () => answer("new")),
    /disk full/,
  );
  fail = false;
  await cache.search("s", input, memoryPolicy, async () => answer("new"));
  assert.doesNotMatch(await storage.read(), /secret/);
  const afterRetry = createSearchCache({ file, now: () => 100 });
  assert.deepEqual(
    (
      await afterRetry.search("s", input, memoryPolicy, async () =>
        answer("new"),
      )
    ).results,
    ["new"],
  );
});

test("a successful clear removes its revocation after the disk write", async () => {
  const storage = memoryFile();
  let fail = false;
  const file = {
    read: storage.read,
    replace: async (text) => {
      if (fail) throw new Error("disk full");
      await storage.replace(text);
    },
  };
  const cache = createSearchCache({ file, now: () => 100 });
  await cache.search("s", input, diskPolicy, async () => answer("old"));
  await cache.clear();
  fail = true;
  let asks = 0;
  const result = await cache.search("s", input, memoryPolicy, async () => {
    asks++;
    return answer("fresh");
  });
  assert.equal(asks, 1);
  assert.deepEqual(result.results, ["fresh"]);
});

test("expired disk results reject when their removal cannot be persisted", async () => {
  let now = 0;
  let fail = false;
  const storage = memoryFile();
  const file = {
    read: storage.read,
    replace: async (text) => {
      if (fail) throw new Error("disk full");
      await storage.replace(text);
    },
  };
  const cache = createSearchCache({ file, now: () => now });
  await cache.search("s", input, { ...diskPolicy, keepMs: 10 }, async () =>
    answer("expired"),
  );
  now = 10;
  fail = true;
  let asks = 0;
  await assert.rejects(
    cache.search("s", input, diskPolicy, async () => {
      asks++;
      return answer("fresh");
    }),
    /disk full/,
  );
  assert.equal(asks, 0);
  assert.match(await storage.read(), /expired/);
});

test("memory-only expiry does not require disk writes or leave stale revocations", async () => {
  let now = 0;
  let fail = true;
  const storage = memoryFile();
  const file = {
    read: storage.read,
    replace: async (text) => {
      if (fail) throw new Error("disk full");
      await storage.replace(text);
    },
  };
  const cache = createSearchCache({ file, now: () => now });
  let asks = 0;
  const ask = async () => answer(`memory ${++asks}`);
  const shortMemoryPolicy = { ...memoryPolicy, keepMs: 10 };
  await cache.search("memory", input, shortMemoryPolicy, ask);
  now = 10;
  assert.deepEqual(
    (await cache.search("memory", input, shortMemoryPolicy, ask)).results,
    ["memory 2"],
  );

  fail = false;
  await cache.search("disk", input, { ...diskPolicy, keepMs: 10 }, async () =>
    answer("expired disk"),
  );
  now = 20;
  await assert.rejects(
    cache.search("disk", input, diskPolicy, async () => {
      throw new Error("offline");
    }),
    /offline/,
  );
  fail = true;
  now = 30;
  assert.deepEqual(
    (await cache.search("disk", input, memoryPolicy, ask)).results,
    ["memory 3"],
  );
});

test("live caches reserve the same daily budget on one path", async (t) => {
  const path = join(await sandbox(t), "shared", "cache.json");
  let now = Date.UTC(2026, 0, 1, 12);
  const create = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => now });
  const a = create();
  const b = create();
  await a.clear();
  await b.clear();
  let asks = 0;
  const search = (cache, text) =>
    cache.search("s", { text }, { ...memoryPolicy, dailyLimit: 2 }, async () =>
      answer(++asks),
    );

  for (const [i, cache] of [a, b, a, b].entries()) {
    const response = await search(cache, String(i));
    assert.equal(response.ok, i < 2);
  }
  assert.equal(asks, 2);
  now = Date.UTC(2026, 0, 2);
  const responses = await Promise.all(
    [a, b, a, b, a, b].map((cache, i) => search(cache, String(i))),
  );
  assert.equal(responses.filter((response) => response.ok).length, 2);
  assert.equal(asks, 4);
  assert.equal((await search(create(), "restart")).kind, "limit-reached");
});

test("a late result preserves another process's reservations, results and retry block", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  const create = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => 100 });
  const cache = create();
  const policy = { ...diskPolicy, dailyLimit: 2 };
  const moduleUrl = new URL(
    "../packages/core/src/search-cache.ts",
    import.meta.url,
  );
  await cache.search("s", input, policy, async () => {
    const script = `
      import { createSearchCache, nodeCacheFile } from ${JSON.stringify(moduleUrl.href)};
      const cache = createSearchCache({ file: nodeCacheFile(process.argv[1]), now: () => 100 });
      const policy = ${JSON.stringify(policy)};
      const result = await cache.search("s", {text: "peer"}, policy, async () => ({ok: true, results: ["peer"]}));
      if (!result.ok) throw new Error("second reservation failed");
      await cache.search("other", {text: "slow"}, policy, async () => ({
        ok: false, kind: "wait", message: "wait", retryAt: 500,
      }));
    `;
    await promisify(execFile)(
      process.execPath,
      [
        "--experimental-strip-types",
        "--input-type=module",
        "--eval",
        script,
        path,
      ],
      { timeout: 15_000 },
    );
    return answer("late");
  });
  const unexpected = async () => assert.fail("unexpected upstream request");
  for (const instance of [cache, create()]) {
    const blocked = await instance.search(
      "s",
      { text: "third" },
      policy,
      unexpected,
    );
    assert.equal(blocked.kind, "limit-reached");
    assert.deepEqual(
      (await instance.search("s", { text: "peer" }, policy, unexpected))
        .results,
      ["peer"],
    );
    assert.equal(
      (await instance.search("other", input, policy, unexpected)).retryAt,
      500,
    );
  }
});

test("a peer clear preserves counts and prevents pending results from returning to disk", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  const create = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => 42 });
  const a = create();
  const b = create();
  await b.clear();
  await a.search("s", input, diskPolicy, async () => {
    await b.clear();
    return answer("before clear");
  });
  assert.doesNotMatch(await readFile(path, "utf8"), /before clear/);
  for (const cache of [a, b, create()]) {
    const result = await cache.search(
      "s",
      input,
      { ...diskPolicy, dailyLimit: 1 },
      async () => answer("wrong"),
    );
    assert.equal(result.kind, "limit-reached");
  }
});

test("unrelated writes cannot restore a result revoked by a peer", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  const create = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => 42 });
  const a = create();
  const b = create();
  await a.search("s", input, diskPolicy, async () => answer("secret"));
  await b.search("s", input, memoryPolicy, async () => answer("wrong"));
  await a.search("other", input, diskPolicy, async () => answer("another"));
  assert.doesNotMatch(await readFile(path, "utf8"), /secret/);
});

test("mixed cache replay keeps a fresh answer after a Windows sharing error", async (t) => {
  const root = await sandbox(t);
  const path = join(root, "cache.json");
  let interrupted = false;
  const file = nodeCacheFile(path, {
    platform: "win32",
    async rename(from, to) {
      if (
        !interrupted &&
        (await readFile(from, "utf8")).includes("saved listing")
      ) {
        interrupted = true;
        throw Object.assign(new Error("file in use"), { code: "EPERM" });
      }
      return rename(from, to);
    },
  });
  const cache = createSearchCache({ file, now: () => 1000 });
  const calls = [];
  const search = (instance, source, keepMs) =>
    instance.search(source, input, { ...diskPolicy, keepMs }, async () => {
      calls.push(source);
      return answer(
        source === "fresh" ? "saved listing" : "short-lived listing",
      );
    });
  const mixed = (instance) =>
    Promise.all([
      search(instance, "expired", 10),
      search(instance, "fresh", 10_000),
    ]);
  const first = await mixed(cache);
  const replay = await mixed(
    createSearchCache({ file: nodeCacheFile(path), now: () => 2000 }),
  );
  assert.deepEqual(calls, ["expired", "fresh", "expired"]);
  assert.deepEqual(
    replay.map((a) => a.results),
    first.map((a) => a.results),
  );
  assert.equal(replay[1].fromCache, true);
  assert.equal(interrupted, true);
  assert.deepEqual(await readdir(root), ["cache.json"]);
});

test("cache replacement bounds Windows retries and preserves the old file on failure", async (t) => {
  const root = await sandbox(t);
  const path = join(root, "cache.json");
  await nodeCacheFile(path).replace("old");
  for (const [platform, code, expected] of [
    ["win32", "EACCES", 3],
    ["win32", "EIO", 1],
    ["linux", "EBUSY", 1],
  ]) {
    const error = Object.assign(new Error("replacement failed"), { code });
    let attempts = 0;
    const file = nodeCacheFile(path, {
      platform,
      maxTransientAttempts: 2,
      delay: async () => {},
      async rename() {
        attempts++;
        throw error;
      },
    });
    await assert.rejects(file.replace("new"), (caught) => caught === error);
    assert.equal(attempts, expected);
    assert.equal(await readFile(path, "utf8"), "old");
    assert.deepEqual(await readdir(root), ["cache.json"]);
  }
});

test("failed shared reservations do not spend an unrecorded request or strand the lock", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  const file = nodeCacheFile(path);
  const cache = createSearchCache({
    file: {
      ...file,
      replace: async () => {
        throw new Error("disk full");
      },
    },
    now: () => 42,
  });
  let asks = 0;
  const ask = async () => answer(++asks);
  await assert.rejects(
    cache.search("s", input, memoryPolicy, ask),
    /disk full/,
  );
  assert.equal(asks, 0);
  const peer = createSearchCache({ file: nodeCacheFile(path), now: () => 42 });
  assert.equal((await peer.search("s", input, memoryPolicy, ask)).ok, true);
  assert.equal(asks, 1);
});

test("damaged count containers cannot silently drop shared reservations", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  await nodeCacheFile(path).replace(
    JSON.stringify({ version: 1, counts: [], results: {}, blocks: {} }),
  );
  const create = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => 42 });
  const policy = { ...memoryPolicy, dailyLimit: 1 };
  await create().search("s", input, policy, async () => answer("first"));
  const second = await create().search("s", input, policy, async () =>
    answer("wrong"),
  );
  assert.equal(second.kind, "limit-reached");
});

test("overlapping failures share one reservation and release it for later searches", async (t) => {
  const path = join(await sandbox(t), "cache.json");
  const cache = createSearchCache({ file: nodeCacheFile(path), now: () => 42 });
  const policy = { ...memoryPolicy, dailyLimit: 2 };
  let asks = 0;
  const ask = () => {
    asks++;
    throw new Error("source unavailable");
  };
  const failures = await Promise.allSettled([
    cache.search("s", input, policy, ask),
    cache.search("s", input, policy, ask),
  ]);
  for (const failure of failures) {
    assert.equal(failure.status, "rejected");
    assert.match(failure.reason.message, /source unavailable/);
  }
  assert.equal(asks, 1);
  const result = await cache.search("s", input, policy, async () =>
    answer("fresh"),
  );
  assert.equal(result.ok, true);
});

test("a transient read failure cannot reset the shared daily count", async () => {
  const storage = memoryFile();
  let unavailable = false;
  const file = {
    ...storage,
    async read() {
      if (unavailable) throw new Error("read failed");
      return storage.read();
    },
  };
  const create = () => createSearchCache({ file, now: () => 100 });
  const policy = { ...memoryPolicy, dailyLimit: 1 };
  let asks = 0;
  const ask = async () => answer(++asks);
  await create().search("s", input, policy, ask);
  unavailable = true;
  await assert.rejects(create().search("s", input, policy, ask), /read failed/);
  unavailable = false;
  const response = await create().search("s", input, policy, ask);
  assert.equal(response.kind, "limit-reached");
  assert.equal(asks, 1);
});
