import assert from "node:assert/strict";
import { dirname, join, normalize } from "node:path";
import test from "node:test";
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
    details: { attempts: [1] },
  };
  assert.deepEqual(first, expected);
  first.details.attempts.push(2);
  assert.deepEqual(second, expected);
  assert.deepEqual(failure.details, expected.details);
  assert.equal(failure.toJSON(), "offline");
  assert.deepEqual(Object.values(JSON.parse(file.contents).counts), [1]);
});

test("unreadable metadata leaves the parallel search reason and retry deadline intact", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => 1 });
  const source = createCachedSourceSearch(
    {
      source: "alpha",
      search: async () => ({
        ok: false,
        kind: "limit-reached",
        message: "Wait",
        retryAt: 50,
        get diagnostics() {
          throw new Error("Unavailable diagnostics");
        },
      }),
    },
    cache,
    policy,
  );
  const { skipped } = await searchAllSources([source], input, {
    timeLimitMs: 1000,
  });
  assert.equal(skipped[0].reason, "limit-reached");
  assert.equal(skipped[0].retryAt, 50);
  assert.equal(JSON.parse(file.contents).blocks.alpha, 50);
});

test("the search type preserves success fields and only guarantees the failure contract", () => {
  const caller = `
    import type { SearchCache } from "./packages/core/src/search-cache.ts";
    declare const cache: SearchCache;
    declare function ask(): Promise<
      | { ok: true; results: string[]; more: boolean }
      | { ok: false; kind: "offline"; message: string; retryAt: number; toJSON(): string; details: object }
    >;
    const answer = await cache.search("alpha", { text: "q" }, { saveToDisk: false, keepMs: 1 }, ask);
    if (answer.ok) {
      const more: boolean = answer.more;
    } else if (answer.kind === "offline") {
      const retryAt: number = answer.retryAt;
      const failure: typeof answer = { ok: false, kind: "offline", message: "Unavailable", retryAt };
    }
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
  assert.deepEqual(
    ts
      .getPreEmitDiagnostics(program)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")),
    [],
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
