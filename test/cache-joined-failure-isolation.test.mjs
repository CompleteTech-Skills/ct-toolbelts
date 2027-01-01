import assert from "node:assert/strict";
import { dirname, join, normalize } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const start = Date.UTC(2026, 0, 1, 12);
const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
const input = { text: "shared query" };

function memoryFile() {
  return {
    async read() {
      return this.contents;
    },
    async replace(text) {
      this.contents = text;
    },
  };
}

test("joined callers keep the failure fields and independent details of an Error", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => 1 });
  const failure = Object.assign(new Error("Wait"), {
    ok: false,
    kind: "limit-reached",
    retryAt: 50,
    details: { remaining: 0 },
  });
  let calls = 0;
  const ask = async () => {
    calls++;
    return failure;
  };
  const [first, second] = await Promise.all([
    cache.search("alpha", input, policy, ask),
    cache.search("alpha", input, policy, ask),
  ]);
  assert.equal(calls, 1);
  const expected = {
    ok: false,
    kind: "limit-reached",
    message: "Wait",
    retryAt: 50,
    details: { remaining: 0 },
  };
  assert.deepEqual(first, expected);
  first.message = "edited";
  first.retryAt = 1;
  first.details.remaining++;
  assert.deepEqual(second, expected);
  assert.equal(failure.message, "Wait");
  assert.equal(failure.retryAt, 50);
  assert.equal(failure.details.remaining, 0);
  assert.equal(JSON.parse(file.contents).blocks.alpha, 50);
});

test("joined callers keep independent failure details alongside an enumerable method", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => start });
  const failure = {
    ok: false,
    kind: "offline",
    message: "Unavailable",
    results: [],
    toJSON() {
      return "offline";
    },
    diagnostics: { callback() {} },
    details: { attempts: [1] },
  };
  let calls = 0;
  const ask = async () => {
    calls++;
    return failure;
  };
  const [first, second] = await Promise.all([
    cache.search("alpha", input, policy, ask),
    cache.search("alpha", input, policy, ask),
  ]);
  assert.equal(calls, 1);
  const expected = {
    ok: false,
    kind: "offline",
    message: "Unavailable",
    results: [],
    details: { attempts: [1] },
  };
  assert.deepEqual(first, expected);
  first.details.attempts.push(2);
  assert.deepEqual(second, expected);
  assert.deepEqual(failure.details, expected.details);
  assert.equal(failure.toJSON(), "offline");
  assert.deepEqual(Object.values(JSON.parse(file.contents).counts), [1]);
});

async function assertJoinedLimit(failure) {
  let now = 1;
  let calls = 0;
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => now });
  const source = createCachedSourceSearch(
    {
      source: "alpha",
      async search() {
        calls++;
        return failure;
      },
    },
    cache,
    policy,
  );
  const search = () => searchAllSources([source], input, { timeLimitMs: 1000 });
  const joined = await Promise.all([search(), search()]);
  assert.equal(calls, 1);
  for (const { skipped } of joined) {
    assert.equal(skipped[0].reason, "limit-reached");
    assert.equal(skipped[0].retryAt, 50);
  }
  assert.equal(JSON.parse(file.contents).blocks.alpha, 50);
  now = 49;
  const { skipped } = await search();
  assert.equal(calls, 1);
  assert.equal(skipped[0].reason, "limit-reached");
  assert.equal(skipped[0].retryAt, 50);
  assert.deepEqual(Object.values(JSON.parse(file.contents).counts), [1]);
}

const limit = { ok: false, kind: "limit-reached", message: "Wait" };

test("each joined caller can use a copied failure detail as a Map key", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 1 });
  const item = { page: 2 };
  const failure = {
    ...limit,
    retryAt: 50,
    item,
    reasons: new Map([[item, "page limit"]]),
    diagnostics: { callback() {} },
  };
  let calls = 0;
  const search = () =>
    cache.search("alpha", input, policy, async () => {
      calls++;
      return failure;
    });
  const [first, second] = await Promise.all([search(), search()]);
  assert.equal(calls, 1);
  for (const answer of [first, second]) {
    assert.equal(answer.reasons.get(answer.item), "page limit");
    assert.notEqual(answer.item, item);
    assert.equal("diagnostics" in answer, false);
  }
  first.item.page++;
  first.reasons.set(first.item, "edited");
  assert.equal(second.item.page, 2);
  assert.equal(second.reasons.get(second.item), "page limit");
  assert.equal(item.page, 2);
  assert.equal(failure.reasons.get(item), "page limit");
});

test("references to the source failure point to each caller's own answer", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => 1 });
  const failure = { ...limit, retryAt: 50 };
  failure.details = { response: failure };
  failure.notes = new Map([
    [failure, "retry later"],
    [failure.details, failure],
  ]);
  const search = () =>
    cache.search("alpha", input, policy, async () => failure);
  const [first, second] = await Promise.all([search(), search()]);
  for (const answer of [first, second]) {
    assert.equal(answer.notes.get(answer), "retry later");
    assert.equal(answer.details.response, answer);
    assert.equal(answer.notes.get(answer.details), answer);
  }
  first.notes.set(first, "edited");
  first.details.response.retryAt = 1;
  for (const untouched of [second, failure]) {
    assert.equal(untouched.notes.get(untouched), "retry later");
    assert.equal(untouched.retryAt, 50);
  }
  assert.equal(JSON.parse(file.contents).blocks.alpha, 50);
  assert.deepEqual(Object.values(JSON.parse(file.contents).counts), [1]);
});

test("a success-only callback can join a failure with filtered details and cycles", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 1 });
  class Wait extends Error {
    ok = false;
    kind = "limit-reached";
    retryAt = 50;
    results = [];
    get dropped() {
      return 0;
    }
  }
  const failure = new Wait("Wait");
  failure.diagnostics = { callback() {} };
  failure.self = failure;
  failure.related = [new Set([failure])];
  failure.when = Object.assign(new Date(1), { response: failure });
  failure.shared = Object.assign(new SharedArrayBuffer(1), {
    response: failure,
  });
  const [first, joined] = await Promise.all([
    cache.search("alpha", input, policy, async () => failure),
    cache.search("alpha", input, policy, async () => ({
      ok: true,
      results: [],
      dropped: 0,
    })),
  ]);
  for (const answer of [first, joined]) {
    assert.equal(answer.ok, false);
    assert.deepEqual(answer.results, []);
    assert.equal("dropped" in answer, false);
    assert.equal("diagnostics" in answer, false);
    assert.equal(answer.self, answer);
    assert.ok(answer.related[0].has(answer));
    assert.deepEqual(answer.when, new Date(1));
    assert.equal("shared" in answer, false);
  }
});

for (const field of ["kind", "message"]) {
  test(`a throwing ${field} rejects both callers but preserves the block across restart`, async () => {
    let now = 1;
    let calls = 0;
    const reads = [];
    const file = memoryFile();
    const open = () => createSearchCache({ file, now: () => now });
    const cache = open();
    const error = new Error(`Cannot read ${field}`);
    const ask = async () => {
      calls++;
      if (calls > 1) return { ok: true, results: [] };
      return {
        ...limit,
        get retryAt() {
          reads.push("retryAt");
          return 50;
        },
        get [field]() {
          reads.push(field);
          throw error;
        },
      };
    };
    const search = () => cache.search("alpha", input, policy, ask);
    for (const reply of await Promise.allSettled([search(), search()])) {
      assert.equal(reply.status, "rejected");
      assert.equal(reply.reason, error);
    }
    assert.equal(JSON.parse(file.contents).blocks.alpha, 50);
    assert.deepEqual(reads, ["retryAt", field]);

    now = 49;
    const reopened = open();
    const blocked = await reopened.search("alpha", input, policy, ask);
    assert.equal(blocked.kind, "limit-reached");
    assert.equal(blocked.retryAt, 50);
    assert.equal(calls, 1);
    assert.deepEqual(Object.values(JSON.parse(file.contents).counts), [1]);

    now = 50;
    const retry = await reopened.search("alpha", input, policy, ask);
    assert.equal(retry.ok, true);
    assert.equal(calls, 2);
  });
}

test("unreadable metadata leaves the parallel search reason and retry deadline intact", async () => {
  await assertJoinedLimit({
    ...limit,
    retryAt: 50,
    get diagnostics() {
      throw new Error("Unavailable diagnostics");
    },
  });
});

for (const location of ["direct", "nested"]) {
  test(`joined searches skip a ${location} getter that would start rejected work`, async () => {
    let reads = 0;
    const extra = {
      get diagnostics() {
        reads++;
        return Promise.reject(new Error("Unavailable diagnostics"));
      },
    };
    const failure = location === "direct" ? extra : { details: [extra] };
    await assertJoinedLimit(Object.assign(failure, limit, { retryAt: 50 }));
    await setImmediate();
    assert.equal(reads, 0);
  });
}

test("joined failures keep plain details without reading getters inside collections", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 1 });
  let reads = 0;
  const detail = {
    get trace() {
      reads++;
      return "unavailable";
    },
  };
  const safe = new Map([["attempts", new Set([1])]]);
  safe.set("self", safe);
  const failure = {
    ...limit,
    retryAt: 50,
    safe,
    diagnostics: new Map([[detail, "key"]]),
    nested: new Map([["values", new Set([detail])]]),
    cause: new Error("Wait", { cause: detail }),
  };
  const search = () =>
    cache.search("alpha", input, policy, async () => failure);
  const [first, second] = await Promise.all([search(), search()]);
  assert.equal(reads, 0);
  assert.equal(first.safe.get("self"), first.safe);
  first.safe.get("attempts").add(2);
  assert.deepEqual(second.safe, safe);
  assert.deepEqual([...safe.get("attempts")], [1]);
});

test("connector failures cannot supply cache timestamps or hit flags", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 1 });
  const offline = { ok: false, kind: "offline", message: "Down" };
  const failure = {
    ...offline,
    fetchedAt: "2026-01-01T00:00:00Z",
    fromCache: "yes",
  };
  const search = () =>
    cache.search("alpha", input, policy, async () => failure);
  const joined = await Promise.all([search(), search()]);
  assert.deepEqual(joined, [offline, offline]);
});

test("joined searches keep the source limit when listing extra fields throws", async () => {
  const failure = new Proxy(
    { ...limit, retryAt: 50 },
    {
      ownKeys() {
        throw new Error("Cannot list fields");
      },
    },
  );
  await assertJoinedLimit(failure);
});

test("joined searches never inspect proxy descriptors that read optional getters", async () => {
  let reads = 0;
  const failure = new Proxy(
    {
      ...limit,
      retryAt: 50,
      get diagnostics() {
        reads++;
        return "unavailable";
      },
    },
    {
      getOwnPropertyDescriptor(target, key) {
        if (!Object.hasOwn(target, key)) return undefined;
        return { value: target[key], enumerable: true, configurable: true };
      },
    },
  );
  await assertJoinedLimit(failure);
  await setImmediate();
  assert.equal(reads, 0);
});

test("joined searches read a computed deadline once even without a retryAt key", async () => {
  let reads = 0;
  const failure = new Proxy(
    { ...limit },
    {
      get(target, key, receiver) {
        if (key !== "retryAt") return Reflect.get(target, key, receiver);
        reads++;
        return 50;
      },
    },
  );
  await assertJoinedLimit(failure);
  assert.equal(reads, 1);
});

for (const deadline of ["undefined", "unreadable"]) {
  test(`an ${deadline} deadline is omitted without rereading it as metadata`, async () => {
    let reads = 0;
    const cache = createSearchCache({ file: memoryFile(), now: () => 1 });
    const answer = await cache.search("alpha", input, policy, async () => ({
      ...limit,
      get retryAt() {
        reads++;
        if (deadline === "unreadable") throw new Error("No deadline");
        return undefined;
      },
    }));
    assert.equal(reads, 1);
    assert.deepEqual(answer, limit);
  });
}

test("joined failures omit shared memory and keep independent private bytes", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => 1 });
  const shared = new SharedArrayBuffer(1);
  const failure = {
    ...limit,
    retryAt: 50,
    details: { bytes: new Uint8Array(shared) },
    diagnostics: {
      get bytes() {
        return new Uint8Array(shared.slice(0));
      },
    },
    raw: shared,
    nested: new Map([["views", new Set([new DataView(shared)])]]),
    cause: new Error("Limit", { cause: shared }),
    safe: { bytes: new Uint8Array([3]) },
  };
  let calls = 0;
  const search = () =>
    cache.search("alpha", input, policy, async () => {
      calls++;
      return failure;
    });
  const [first, second] = await Promise.all([search(), search()]);
  assert.equal(calls, 1);
  const expected = {
    ...limit,
    retryAt: 50,
    safe: { bytes: new Uint8Array([3]) },
  };
  assert.deepEqual(first, expected);
  first.safe.bytes[0] = 7;
  assert.deepEqual(second, expected);
  assert.equal(failure.safe.bytes[0], 3);
  assert.equal(failure.details.bytes[0], 0);
  assert.equal(JSON.parse(file.contents).blocks.alpha, 50);
});

test("the search type preserves success fields and only guarantees the failure contract", () => {
  const caller = `
    import type { ConnectorResult } from "./packages/connectors/src/connector-contract.ts";
    import type { SearchCache } from "./packages/core/src/search-cache.ts";
    declare const cache: SearchCache;
    declare function ask(): Promise<
      | { ok: true; results: string[]; more: boolean }
      | { ok: false; kind: "offline"; message: string; retryAt: number; toJSON(): string; details: object }
    >;
    const policy = { saveToDisk: false, keepMs: 1 };
    const answer = await cache.search("alpha", { text: "q" }, policy, ask);
    if (answer.ok) {
      const more: boolean = answer.more;
    } else if (answer.kind === "offline") {
      const failure: typeof answer = { ok: false, kind: "offline", message: "Unavailable" };
      if (answer.retryAt !== undefined) answer.retryAt.toFixed();
      answer.retryAt.toFixed();
    } else {
      const retryAt: number = answer.retryAt;
    }
    if ("more" in answer) answer.results.join();

    class Offline {
      readonly ok = false;
      readonly kind = "offline";
      message = "Down";
      results = [];
      get dropped() { return 0; }
    }
    async function askConnector(): Promise<ConnectorResult> {
      return new Offline();
    }
    const [connector, joined] = await Promise.all([
      cache.search("alpha", { text: "q" }, policy, askConnector),
      cache.search("alpha", { text: "q" }, policy, async () => ({
        ok: true as const, results: [], dropped: 0,
      })),
    ]);
    if (connector.ok) connector.dropped.toFixed();
    if ("results" in connector) connector.dropped.toFixed();
    if (joined.ok) joined.dropped.toFixed();
    if ("results" in joined) joined.dropped.toFixed();
    const failedJoin: typeof joined = { ok: false, kind: "offline", message: "Down" };

    const askInferred = async () => ({
      ok: false, kind: "offline", message: "Down", results: [],
      toJSON() { return "offline"; }
    });
    const inferred = await cache.search("alpha", { text: "q" }, policy, askInferred);
    if (inferred.ok) {
      const results: string[] = inferred.results;
    } else if (inferred.kind === "offline") {
      const failure: typeof inferred = { ok: false, kind: "offline", message: "Down" };
      inferred.toJSON();
    }
    if ("results" in inferred) inferred.toJSON();
  `;
  const root = dirname(import.meta.dirname);
  const path = join(root, "tsconfig.json");
  const { config, error } = ts.readConfigFile(path, ts.sys.readFile);
  assert.ifError(error);
  const { options, errors } = ts.convertCompilerOptionsFromJson(
    config.compilerOptions,
    root,
    path,
  );
  assert.deepEqual(errors, []);
  const file = join(root, "cache-caller.mts");
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile;
  host.getSourceFile = (name, ...args) =>
    normalize(name) === file
      ? ts.createSourceFile(name, caller, args[0])
      : read(name, ...args);
  const program = ts.createProgram([file], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.deepEqual(
    diagnostics.map((d) => [
      d.code,
      d.file?.text.slice(d.start, d.start + d.length),
    ]),
    [
      [18048, "answer.retryAt"], // Possibly undefined on a connector failure.
      [18046, "answer.results"], // Success keys can also appear on failures.
      [18046, "connector.dropped"], // The failure keeps results but loses its getter.
      [18046, "joined.dropped"], // The first caller can supply the failure.
      [18046, "inferred.toJSON"], // Failure extras have unknown values.
      [18046, "inferred.toJSON"], // A failure can also retain results.
    ],
    diagnostics
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))
      .join("\n"),
  );
});

test("the cached source receives inherited and non-enumerable failure fields", async () => {
  const cache = createSearchCache({ file: memoryFile(), now: () => 1 });
  const failure = Object.create(
    { ok: false, kind: "limit-reached" },
    { message: { value: "Wait" }, retryAt: { value: 50 } },
  );
  const source = createCachedSourceSearch(
    { source: "alpha", search: async () => failure },
    cache,
    policy,
  );
  assert.deepEqual(await source.search(input), {
    ok: false,
    kind: "limit-reached",
    message: "Wait",
    retryAt: 50,
  });
});

for (const failure of [
  { ok: false, kind: "limit-reached", message: "Wait", retryAt: start + 5000 },
  { ok: false, kind: "offline", message: "Unavailable" },
]) {
  test(`joined callers receive independent ${failure.kind} answers and can retry`, async () => {
    let now = start;
    const file = memoryFile();
    const open = () => createSearchCache({ file, now: () => now });
    const cache = open();
    const state = () => JSON.parse(file.contents);
    const day = JSON.stringify(["alpha", "2026-01-01"]);

    async function joined(answer, expectedCount) {
      const started = Promise.withResolvers();
      const pending = Promise.withResolvers();
      let calls = 0;
      function ask() {
        calls++;
        started.resolve();
        return pending.promise;
      }

      const first = cache.search("alpha", input, policy, ask);
      const second = cache.search("alpha", input, policy, ask);
      await started.promise;
      assert.equal(state().counts[day], expectedCount);
      pending.resolve(answer);
      const pair = await Promise.all([first, second]);
      assert.equal(calls, 1);
      assert.equal(state().counts[day], expectedCount);
      return pair;
    }

    const supplied = { ...failure };
    const [first, second] = await joined(supplied, 1);
    assert.deepEqual(first, failure);
    first.kind = "changed";
    first.message = "edited locally";
    first.retryAt = now;
    assert.deepEqual(second, failure);
    assert.deepEqual(supplied, failure);
    assert.notStrictEqual(second, supplied);
    assert.deepEqual(state().results, {});

    const unexpected = () => assert.fail("unexpected source request");
    if (failure.retryAt !== undefined) {
      assert.equal(state().blocks.alpha, failure.retryAt);
      now = failure.retryAt - 1;
      const before = file.contents;
      const blocked = await open().search("alpha", input, policy, unexpected);
      assert.equal(blocked.kind, "limit-reached");
      assert.equal(blocked.retryAt, failure.retryAt);
      assert.equal(file.contents, before);
      now = failure.retryAt;
    } else {
      assert.deepEqual(state().blocks, {});
    }

    const success = { ok: true, results: [{ name: "original" }] };
    const [retry, peer] = await joined(success, 2);
    const expected = {
      ok: true,
      results: [{ name: "original" }],
      fetchedAt: now,
    };
    assert.deepEqual(retry, expected);
    retry.results[0].name = "edited locally";
    assert.deepEqual(peer, expected);
    assert.equal(success.results[0].name, "original");
    assert.deepEqual(state().blocks, {});
    const hit = await open().search("alpha", input, policy, unexpected);
    assert.deepEqual(hit, { ...expected, fromCache: true });
    assert.equal(state().counts[day], 2);
  });
}
