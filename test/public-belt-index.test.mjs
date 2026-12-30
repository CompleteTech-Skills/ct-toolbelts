import test from "node:test";
import assert from "node:assert/strict";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";

const url = "https://example.test/index.json";
const valid = {
  id: "belt:one",
  name: "One",
  kind: { value: "belt", origin: "stated" },
  sources: { value: ["public"], origin: "stated" },
  private: false,
  mayBeSaved: true,
};
const skill = {
  ...valid,
  id: "skill:one",
  kind: { value: "skill", origin: "stated" },
};

function memoryFile(initial) {
  let text = initial;
  return {
    get text() {
      return text;
    },
    async read() {
      return text;
    },
    async replace(value) {
      text = value;
    },
  };
}

function make(options = {}) {
  const file = options.file ?? memoryFile();
  let calls = 0;
  const fetch =
    options.fetch ??
    (async (_url, request) => {
      assert.deepEqual(request, {
        method: "GET",
        redirect: "error",
        credentials: "omit",
        signal: request.signal,
      });
      return new Response(JSON.stringify([valid]), { status: 200 });
    });
  return {
    file,
    get calls() {
      return calls;
    },
    index: createPublicBeltIndex({
      url,
      file,
      fetch: async (...args) => {
        calls++;
        return fetch(...args);
      },
      now: options.now ?? (() => new Date("2026-12-30T12:00:00.000Z")),
      parse: options.parse ?? JSON.parse,
      ...options.config,
    }),
  };
}

test("second call uses the saved index without requesting again", async () => {
  const fixture = make();
  const first = await fixture.index.get();
  const second = await fixture.index.get();
  assert.equal(fixture.calls, 1);
  assert.equal(first.from, "download");
  assert.equal(second.from, "saved");
  assert.deepEqual(second.entries, [valid]);
});

test("a saved index is parsed independently of the upstream response shape", async () => {
  const file = memoryFile();
  const now = () => new Date("2026-12-30T12:00:00.000Z");
  const parse = (text) => JSON.parse(text).entries;
  const first = make({
    file,
    now,
    parse,
    fetch: async () => new Response(JSON.stringify({ entries: [valid] })),
  });

  assert.deepEqual((await first.index.get()).entries, [valid]);

  const fresh = make({ file, now, parse });
  const saved = await fresh.index.get();
  assert.equal(fresh.calls, 0);
  assert.equal(saved.from, "saved");
  assert.deepEqual(saved.entries, [valid]);

  const offline = make({
    file,
    now: () => new Date("2026-12-31T12:00:00.000Z"),
    parse,
    fetch: async () => {
      throw new Error("offline");
    },
  });
  const stale = await offline.index.get();
  assert.equal(offline.calls, 1);
  assert.equal(stale.from, "stale");
  assert.deepEqual(stale.entries, [valid]);
});

test("expired and future saved copies refresh", async () => {
  for (const fetchedAt of [
    "2026-12-29T11:59:59.999Z",
    "2026-12-31T00:00:00.000Z",
  ]) {
    const fixture = make({
      file: memoryFile(
        JSON.stringify({
          format: 2,
          url,
          fetchedAt,
          text: JSON.stringify([valid]),
          leftOut: 0,
          skipped: 0,
        }),
      ),
    });
    const result = await fixture.index.get();
    assert.equal(fixture.calls, 1);
    assert.equal(result.from, "download");
  }
});

test("offline failure returns valid saved data as stale without changing its timestamp", async () => {
  const fetchedAt = "2026-12-29T11:00:00.000Z";
  const file = memoryFile(
    JSON.stringify({
      format: 2,
      url,
      fetchedAt,
      text: JSON.stringify([valid]),
      leftOut: 0,
      skipped: 2,
    }),
  );
  const fixture = make({
    file,
    fetch: async () => {
      throw new Error("offline");
    },
  });
  const result = await fixture.index.get({ refresh: true });
  assert.equal(result.from, "stale");
  assert.equal(result.fetchedAt, fetchedAt);
  assert.equal(result.skipped, 2);
  assert.equal(JSON.parse(file.text).fetchedAt, fetchedAt);
});

test("a new loader uses a fresh complete disk copy without requesting", async () => {
  const fetchedAt = "2026-12-30T11:00:00.000Z";
  const file = memoryFile(
    JSON.stringify({
      format: 2,
      url,
      fetchedAt,
      text: JSON.stringify([valid]),
      leftOut: 0,
      skipped: 2,
    }),
  );
  const fixture = make({ file });

  const result = await fixture.index.get();

  assert.equal(fixture.calls, 0);
  assert.equal(result.from, "saved");
  assert.equal(result.fetchedAt, fetchedAt);
  assert.equal(result.skipped, 2);
  assert.deepEqual(result.entries, [valid]);
});

test("a saved copy without completeness counts is refreshed", async () => {
  const file = memoryFile(
    JSON.stringify({
      format: 1,
      url,
      fetchedAt: "2026-12-30T11:00:00.000Z",
      text: JSON.stringify([valid]),
    }),
  );
  const fixture = make({ file });

  const result = await fixture.index.get();

  assert.equal(fixture.calls, 1);
  assert.equal(result.from, "download");
});

test("a saved copy with invalid counts is refreshed", async () => {
  const file = memoryFile(
    JSON.stringify({
      format: 2,
      url,
      fetchedAt: "2026-12-30T11:00:00.000Z",
      text: JSON.stringify([valid]),
      leftOut: -1,
      skipped: 0,
    }),
  );
  const fixture = make({ file });

  const result = await fixture.index.get();

  assert.equal(fixture.calls, 1);
  assert.equal(result.from, "download");
});

test("offline without a saved copy rejects clearly", async () => {
  const fixture = make({
    fetch: async () => {
      throw new Error("offline");
    },
  });
  await assert.rejects(fixture.index.get(), /public belt index.*unavailable/i);
});

test("refuses a body larger than five MiB while streaming", async () => {
  let canceled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(5 * 1024 * 1024));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() {
      canceled = true;
    },
  });
  const fixture = make({ fetch: async () => new Response(body) });
  await assert.rejects(fixture.index.get(), /5 MiB/);
  assert.equal(canceled, true);
});

test("skips invalid, non-belt, and private entries", async () => {
  const fixture = make({
    fetch: async () =>
      new Response(
        JSON.stringify([
          valid,
          skill,
          { ...valid, id: "private", private: true },
          { nope: true },
        ]),
      ),
  });
  const result = await fixture.index.get();
  assert.deepEqual(result.entries, [valid]);
  assert.equal(result.skipped, 3);
});

test("keeps unsaveable belts in memory but out of the saved copy", async () => {
  const noSave = { ...valid, id: "belt:no-save", mayBeSaved: false };
  const privateBelt = { ...valid, id: "belt:private", private: true };
  const fixture = make({
    fetch: async () =>
      new Response(JSON.stringify([valid, noSave, privateBelt, skill])),
  });

  const downloaded = await fixture.index.get();
  assert.deepEqual(downloaded.entries, [valid, noSave]);
  const saved = JSON.parse(fixture.file.text);
  const savedEntries = JSON.parse(saved.text);
  assert.deepEqual(savedEntries, [valid]);
  assert.equal(saved.text.includes("belt:no-save"), false);
  assert.equal(saved.text.includes("belt:private"), false);
  assert.equal(saved.text.includes("skill:one"), false);
  assert.equal(saved.leftOut, 1);
  assert.equal(saved.skipped, 2);

  const cached = await fixture.index.get();
  assert.equal(cached.from, "saved");
  assert.deepEqual(cached.entries, [valid, noSave]);
  assert.equal(fixture.calls, 1);
});

test("a fresh disk copy with unsaveable belts downloads again", async () => {
  const noSave = { ...valid, id: "belt:no-save", mayBeSaved: false };
  const file = memoryFile();
  const first = make({
    file,
    fetch: async () => new Response(JSON.stringify([valid, noSave])),
  });
  await first.index.get();

  const second = make({
    file,
    fetch: async () => new Response(JSON.stringify([valid, noSave])),
  });
  const result = await second.index.get();

  assert.equal(second.calls, 1);
  assert.equal(result.from, "download");
  assert.deepEqual(result.entries, [valid, noSave]);
});

test("offline use rejects a saved copy with no saveable belts", async () => {
  const noSave = { ...valid, id: "belt:no-save", mayBeSaved: false };
  const file = memoryFile();
  const online = make({
    file,
    fetch: async () => new Response(JSON.stringify([noSave])),
  });

  const downloaded = await online.index.get();

  assert.deepEqual(downloaded.entries, [noSave]);
  assert.deepEqual(JSON.parse(file.text), {
    format: 2,
    url,
    fetchedAt: "2026-12-30T12:00:00.000Z",
    text: "[]",
    leftOut: 1,
    skipped: 0,
  });

  const offline = make({
    file,
    fetch: async () => {
      throw new Error("offline");
    },
  });

  await assert.rejects(
    offline.index.get(),
    /public belt index is unavailable: offline/i,
  );
  assert.equal(offline.calls, 1);
});

test("offline use keeps a genuinely empty saved index as stale", async () => {
  const file = memoryFile(
    JSON.stringify({
      format: 2,
      url,
      fetchedAt: "2026-12-29T11:00:00.000Z",
      text: "[]",
      leftOut: 0,
      skipped: 0,
    }),
  );
  const fixture = make({
    file,
    fetch: async () => {
      throw new Error("offline");
    },
  });

  const result = await fixture.index.get();

  assert.equal(result.from, "stale");
  assert.deepEqual(result.entries, []);
  assert.equal(fixture.calls, 1);
});

test("continues to download when reading the saved copy fails", async () => {
  let reads = 0;
  const file = {
    async read() {
      reads++;
      throw new Error("EACCES");
    },
    async replace() {},
  };
  const fixture = make({ file });

  const result = await fixture.index.get();

  assert.equal(reads, 1);
  assert.equal(fixture.calls, 1);
  assert.equal(result.from, "download");
  assert.deepEqual(result.entries, [valid]);
});

test("all-invalid nonempty download fails and damaged saved file is replaced", async () => {
  const file = memoryFile("not json");
  const fixture = make({
    file,
    fetch: async () => new Response(JSON.stringify([skill])),
  });
  await assert.rejects(fixture.index.get(), /no valid public belts/i);
  assert.equal(file.text, "not json");

  const replaced = make({ file });
  assert.equal((await replaced.index.get()).from, "download");
  assert.equal(JSON.parse(file.text).format, 2);
});

test("concurrent get calls share a download", async () => {
  let resolve;
  const response = new Promise((done) => {
    resolve = done;
  });
  const fixture = make({ fetch: async () => response });
  const first = fixture.index.get();
  const second = fixture.index.get({ refresh: true });
  resolve(new Response(JSON.stringify([valid])));
  const [a, b] = await Promise.all([first, second]);
  assert.equal(fixture.calls, 1);
  assert.deepEqual(a, b);
});

test("rejects unsafe URLs at creation", () => {
  for (const unsafe of [
    "http://example.test",
    "https://user@example.test",
    "https://example.test/?q=x",
    "https://example.test/?",
    "https://example.test/#x",
    "https://example.test/#",
  ]) {
    assert.throws(
      () =>
        createPublicBeltIndex({
          url: unsafe,
          file: memoryFile(),
          fetch: globalThis.fetch,
          now: () => new Date(),
          parse: JSON.parse,
        }),
      TypeError,
    );
  }
});

test("passes a timed GET request without user identifying headers", async () => {
  let request;
  const fixture = make({
    fetch: async (requestedUrl, options) => {
      assert.equal(requestedUrl, url);
      request = options;
      return new Response("[]");
    },
  });
  await fixture.index.get();
  assert.equal(request.method, "GET");
  assert.equal(request.redirect, "error");
  assert.equal(request.credentials, "omit");
  assert.ok(request.signal instanceof AbortSignal);
  assert.equal("headers" in request, false);
});

test("failed save does not fail the downloaded result", async () => {
  const file = {
    async read() {
      return undefined;
    },
    async replace() {
      throw new Error("read only");
    },
  };
  const fixture = make({ file });
  assert.equal((await fixture.index.get()).entries.length, 1);
});
