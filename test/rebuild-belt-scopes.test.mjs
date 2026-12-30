import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  IMPORTED_BELTS_SCOPE,
  SAVED_BELTS_SCOPE,
} from "../packages/core/src/library-belt-refresh.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import {
  PUBLIC_BELTS_SCOPE,
  rebuildPublicBeltScope,
} from "../packages/core/src/rebuild-belt-scopes.ts";
import { toolIndexScope } from "../packages/core/src/tool-index-refresh.ts";

const FETCHED_AT = "2026-12-30T12:00:00.000Z";
const UPDATED_AT = "2026-12-30T13:00:00.000Z";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

async function withWorkspace(run) {
  const raw = await mkdtemp(path.join(os.tmpdir(), "rebuild-belt-scopes-"));
  const dir = await realpath(raw);
  try {
    const indexPath = path.join(dir, "local-index.json");
    await run({ dir, indexPath, indexFile: nodeIndexFile(indexPath) });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function publicBelt(name, options = {}) {
  return {
    id: options.id ?? `belt:public:${name}`,
    name,
    version: options.version ?? "1.0.0",
    description: options.description ?? `Public belt for ${name}`,
    kind: { value: "belt", origin: "stated" },
    tasks: {
      value: options.tasks ?? [{ verb: "check", object: "website" }],
      origin: "stated",
    },
    category: {
      value: options.category ?? "testing-and-quality",
      origin: "stated",
    },
    sources: { value: ["public-belt-list"], origin: "stated" },
    private: options.private ?? false,
    mayBeSaved: options.mayBeSaved ?? true,
  };
}

function personalBelt(name, source = "saved", options = {}) {
  return {
    id: options.id ?? `belt:${source}:${name}`,
    name,
    version: options.version ?? "1.0.0",
    description: options.description ?? `Personal belt for ${name}`,
    kind: { value: "belt", origin: "stated" },
    tasks: {
      value: options.tasks ?? [{ verb: "review", object: "notes" }],
      origin: "stated",
    },
    sources: { value: [source], origin: "stated" },
    private: true,
    mayBeSaved: false,
  };
}

function serverTool(server, name, options = {}) {
  return {
    id: `tool:${JSON.stringify([server, name])}`,
    name,
    description: options.description ?? `Tool ${name}`,
    kind: { value: "tool", origin: "stated" },
    tasks: {
      value: options.tasks ?? [{ verb: "format", object: "code" }],
      origin: "stated",
    },
    sources: { value: [server], origin: "stated" },
    private: true,
    mayBeSaved: options.mayBeSaved ?? true,
  };
}

function searchSkill(name, options = {}) {
  return {
    id: `skill:search:${name}`,
    name,
    description: options.description ?? `Search result ${name}`,
    kind: { value: "skill", origin: "stated" },
    tasks: {
      value: options.tasks ?? [{ verb: "audit", object: "packages" }],
      origin: "stated",
    },
    sources: { value: ["search-result"], origin: "stated" },
    private: false,
    mayBeSaved: options.mayBeSaved ?? true,
  };
}

function queryByTask(index, text, kind) {
  return searchIndex(index.all(), {
    text,
    ...(kind ? { filters: { kind } } : {}),
  });
}

function memoryIndexFile(initial) {
  let text = initial;
  let fail = false;
  let writeCount = 0;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(next) {
        if (fail) throw new Error("disk full");
        writeCount += 1;
        text = next;
      },
    },
    setFail(value) {
      fail = value;
    },
    getText() {
      return text;
    },
    getWriteCount() {
      return writeCount;
    },
  };
}

function beltListJson(items) {
  return JSON.stringify({
    list_version: 1,
    belts: items.map((item) => ({
      file: `belts/${item.name}.yaml`,
      sha256: "b".repeat(64),
      belt: {
        format_version: 1,
        name: item.name,
        version: item.version ?? "1.0.0",
        description: item.description ?? `Belt ${item.name}`,
        license: "CC-BY-4.0",
        tasks: item.tasks ?? ["check a website"],
        category: item.category ?? "testing-and-quality",
        items: [
          {
            kind: "tool",
            server: "site-tools",
            package: "npm:@example-org/site-tools@1.2.3",
            tools: [{ name: "check_links", fingerprint: FINGERPRINT }],
          },
          {
            kind: "skill",
            name: "site-check",
            repo: "github.com/example-org/sample-skills",
            path: "skills/site-check",
            commit: COMMIT,
          },
        ],
      },
    })),
  });
}

test("rebuilds a deleted local index file from a complete download snapshot and finds belts by task", async () => {
  await withWorkspace(async ({ indexPath, indexFile }) => {
    const initial = await openLocalIndex(indexFile);
    await rebuildPublicBeltScope({
      index: initial,
      publicResult: {
        entries: [
          publicBelt("site-check", {
            tasks: [{ verb: "check", object: "website" }],
          }),
        ],
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: 0,
      },
    });

    // Simulate deleting the local index file.
    await rm(indexPath, { force: true });
    const reopenedMissing = await openLocalIndex(indexFile);
    assert.equal(reopenedMissing.all().length, 0);

    const outcome = await rebuildPublicBeltScope({
      index: reopenedMissing,
      publicResult: {
        entries: [
          publicBelt("site-check", {
            tasks: [{ verb: "check", object: "website" }],
          }),
          publicBelt("sql-audit", {
            tasks: [{ verb: "audit", object: "database" }],
            category: "security",
          }),
        ],
        from: "download",
        fetchedAt: UPDATED_AT,
        skipped: 0,
      },
    });

    assert.deepEqual(outcome, {
      status: "rebuilt",
      scope: PUBLIC_BELTS_SCOPE,
      from: "download",
      fetchedAt: UPDATED_AT,
      skipped: 0,
      entryCount: 2,
    });

    const reopened = await openLocalIndex(indexFile);
    const hits = queryByTask(reopened, "audit database", "belt");
    assert.deepEqual(
      hits.hits.map((hit) => hit.id),
      ["belt:public:sql-audit"],
    );
    const siteHits = queryByTask(reopened, "check website", "belt");
    assert.deepEqual(
      siteHits.hits.map((hit) => hit.id),
      ["belt:public:site-check"],
    );
  });
});

test("replaces a belt version, removes missing public belts, and preserves personal, tool, and search scopes", async () => {
  await withWorkspace(async ({ indexFile }) => {
    const index = await openLocalIndex(indexFile);
    await index.replaceScope(SAVED_BELTS_SCOPE, [
      personalBelt("my-notes", "saved"),
    ]);
    await index.replaceScope(IMPORTED_BELTS_SCOPE, [
      personalBelt("shared-plan", "imported", {
        tasks: [{ verb: "plan", object: "release" }],
      }),
    ]);
    await index.replaceScope(toolIndexScope("local-tools"), [
      serverTool("local-tools", "fmt"),
    ]);
    await index.replaceScope("search:audit", [searchSkill("pkg-audit")]);
    await rebuildPublicBeltScope({
      index,
      publicResult: {
        entries: [
          publicBelt("site-check", {
            version: "1.0.0",
            tasks: [{ verb: "check", object: "website" }],
          }),
          publicBelt("old-belt", {
            version: "0.9.0",
            tasks: [{ verb: "scan", object: "logs" }],
          }),
        ],
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: 0,
      },
    });

    const outcome = await rebuildPublicBeltScope({
      index,
      publicResult: {
        entries: [
          publicBelt("site-check", {
            version: "2.0.0",
            description: "Updated website checker",
            tasks: [{ verb: "verify", object: "links" }],
          }),
        ],
        from: "saved",
        fetchedAt: UPDATED_AT,
        skipped: 0,
      },
    });

    assert.equal(outcome.status, "rebuilt");
    assert.equal(outcome.from, "saved");
    assert.equal(outcome.entryCount, 1);

    // Verify in-memory personal belts remain intact alongside rebuilt public belt.
    assert.equal(index.get("belt:saved:my-notes")?.private, true);
    assert.equal(index.get("belt:imported:shared-plan")?.private, true);

    // Reopen persisted file and verify public, tool, and search scopes.
    const reopened = await openLocalIndex(indexFile);
    assert.equal(reopened.get("belt:public:site-check")?.version, "2.0.0");
    assert.equal(
      reopened.get("belt:public:site-check")?.description,
      "Updated website checker",
    );
    assert.equal(reopened.get("belt:public:old-belt"), undefined);
    assert.deepEqual(
      queryByTask(reopened, "verify links", "belt").hits.map((h) => h.id),
      ["belt:public:site-check"],
    );
    assert.equal(queryByTask(reopened, "scan logs", "belt").total, 0);
    assert.equal(queryByTask(reopened, "format code", "tool").total, 1);
    assert.equal(queryByTask(reopened, "audit packages", "skill").total, 1);
    // Personal belts are memory-only and must not appear in the reopened file.
    assert.equal(reopened.get("belt:saved:my-notes"), undefined);
    assert.equal(reopened.get("belt:imported:shared-plan"), undefined);
  });
});

test("refreshing to a genuinely empty complete list removes public belts without touching other scopes", async () => {
  await withWorkspace(async ({ indexFile }) => {
    const index = await openLocalIndex(indexFile);
    await index.replaceScope(SAVED_BELTS_SCOPE, [
      personalBelt("my-notes", "saved"),
    ]);
    await index.replaceScope(toolIndexScope("local-tools"), [
      serverTool("local-tools", "fmt"),
    ]);
    await index.replaceScope("search:audit", [searchSkill("pkg-audit")]);
    await rebuildPublicBeltScope({
      index,
      publicResult: {
        entries: [publicBelt("site-check")],
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: 0,
      },
    });

    const outcome = await rebuildPublicBeltScope({
      index,
      publicResult: {
        entries: [],
        from: "download",
        fetchedAt: UPDATED_AT,
        skipped: 0,
      },
    });

    assert.deepEqual(outcome, {
      status: "rebuilt",
      scope: PUBLIC_BELTS_SCOPE,
      from: "download",
      fetchedAt: UPDATED_AT,
      skipped: 0,
      entryCount: 0,
    });
    assert.equal(index.get("belt:saved:my-notes")?.private, true);

    const reopened = await openLocalIndex(indexFile);
    assert.equal(queryByTask(reopened, "check website", "belt").total, 0);
    assert.equal(queryByTask(reopened, "format code", "tool").total, 1);
    assert.equal(queryByTask(reopened, "audit packages", "skill").total, 1);
  });
});

test("stale and partly rejected snapshots preserve existing public belts with no writes", async () => {
  await withWorkspace(async ({ indexPath, indexFile }) => {
    const index = await openLocalIndex(indexFile);
    await rebuildPublicBeltScope({
      index,
      publicResult: {
        entries: [
          publicBelt("kept-belt", {
            version: "1.0.0",
            tasks: [{ verb: "check", object: "website" }],
          }),
        ],
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: 0,
      },
    });
    const beforeDisk = await readFile(indexPath, "utf8");

    const staleOutcome = await rebuildPublicBeltScope({
      index,
      publicResult: {
        entries: [],
        from: "stale",
        fetchedAt: UPDATED_AT,
        skipped: 0,
      },
    });
    assert.deepEqual(staleOutcome, {
      status: "preserved",
      scope: PUBLIC_BELTS_SCOPE,
      reason: "stale",
      from: "stale",
      fetchedAt: UPDATED_AT,
      skipped: 0,
      entryCount: 0,
    });

    const partialOutcome = await rebuildPublicBeltScope({
      index,
      publicResult: {
        entries: [publicBelt("other-belt")],
        from: "download",
        fetchedAt: UPDATED_AT,
        skipped: 2,
      },
    });
    assert.deepEqual(partialOutcome, {
      status: "preserved",
      scope: PUBLIC_BELTS_SCOPE,
      reason: "partial",
      from: "download",
      fetchedAt: UPDATED_AT,
      skipped: 2,
      entryCount: 1,
    });

    const stalePartialOutcome = await rebuildPublicBeltScope({
      index,
      publicResult: {
        entries: [],
        from: "stale",
        fetchedAt: UPDATED_AT,
        skipped: 1,
      },
    });
    assert.equal(stalePartialOutcome.status, "preserved");
    assert.equal(stalePartialOutcome.reason, "stale");
    assert.equal(stalePartialOutcome.skipped, 1);

    assert.equal(await readFile(indexPath, "utf8"), beforeDisk);
    const reopened = await openLocalIndex(indexFile);
    assert.deepEqual(
      queryByTask(reopened, "check website", "belt").hits.map((h) => h.id),
      ["belt:public:kept-belt"],
    );
    assert.equal(reopened.get("belt:public:other-belt"), undefined);
  });
});

test("failed writes reject and leave both memory and stored file unchanged", async () => {
  const stored = memoryIndexFile();
  const index = await openLocalIndex(stored.file);

  await rebuildPublicBeltScope({
    index,
    publicResult: {
      entries: [
        publicBelt("stable-belt", {
          version: "1.0.0",
          tasks: [{ verb: "check", object: "website" }],
        }),
      ],
      from: "download",
      fetchedAt: FETCHED_AT,
      skipped: 0,
    },
  });
  const savedBefore = stored.getText();
  const writesBefore = stored.getWriteCount();

  stored.setFail(true);
  await assert.rejects(
    () =>
      rebuildPublicBeltScope({
        index,
        publicResult: {
          entries: [
            publicBelt("replacement-belt", {
              version: "2.0.0",
              tasks: [{ verb: "verify", object: "links" }],
            }),
          ],
          from: "download",
          fetchedAt: UPDATED_AT,
          skipped: 0,
        },
      }),
    /disk full/,
  );

  assert.equal(stored.getText(), savedBefore);
  assert.equal(stored.getWriteCount(), writesBefore);
  assert.equal(index.get("belt:public:stable-belt")?.version, "1.0.0");
  assert.equal(index.get("belt:public:replacement-belt"), undefined);

  const reopened = await openLocalIndex(stored.file);
  assert.deepEqual(
    queryByTask(reopened, "check website", "belt").hits.map((h) => h.id),
    ["belt:public:stable-belt"],
  );
});

test("preserves privacy and storage semantics for memory-only and overlapping private belts", async () => {
  await withWorkspace(async ({ indexPath, indexFile }) => {
    const index = await openLocalIndex(indexFile);
    await index.replaceScope(SAVED_BELTS_SCOPE, [
      personalBelt("shared", "saved", {
        id: "belt:public:shared",
        version: "1.0.0",
      }),
    ]);

    const outcome = await rebuildPublicBeltScope({
      index,
      publicResult: {
        entries: [
          publicBelt("shared", { version: "1.0.0" }),
          publicBelt("memory-only", {
            mayBeSaved: false,
            tasks: [{ verb: "inspect", object: "cache" }],
          }),
        ],
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: 0,
      },
    });
    assert.equal(outcome.status, "rebuilt");

    // Overlapping private belt keeps the entry private and out of shareable().
    assert.equal(index.get("belt:public:shared")?.private, true);
    assert.deepEqual(
      index.shareable().map((entry) => entry.id),
      ["belt:public:memory-only"],
    );

    // Memory-only public belt is searchable in memory but never written to disk.
    assert.equal(queryByTask(index, "inspect cache", "belt").total, 1);
    const onDisk = await readFile(indexPath, "utf8");
    assert.ok(!onDisk.includes("memory-only"));

    const reopened = await openLocalIndex(indexFile);
    assert.equal(reopened.get("belt:public:memory-only"), undefined);
  });
});

test("rejects invalid inputs, private entries, non-belt entries, and duplicate ids with no side effects", async () => {
  const stored = memoryIndexFile();
  const index = await openLocalIndex(stored.file);
  const writesBefore = stored.getWriteCount();

  const cases = [
    null,
    {
      index: {},
      publicResult: {
        entries: [],
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: 0,
      },
    },
    {
      index,
      publicResult: {
        entries: [],
        from: "network",
        fetchedAt: FETCHED_AT,
        skipped: 0,
      },
    },
    {
      index,
      publicResult: {
        entries: [],
        from: "download",
        fetchedAt: "not-a-date",
        skipped: 0,
      },
    },
    {
      index,
      publicResult: {
        entries: [],
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: -1,
      },
    },
    {
      index,
      publicResult: {
        entries: [],
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: 1.5,
      },
    },
    {
      index,
      publicResult: {
        entries: "nope",
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: 0,
      },
    },
    {
      index,
      publicResult: {
        entries: [personalBelt("secret")],
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: 0,
      },
    },
    {
      index,
      publicResult: {
        entries: [searchSkill("not-a-belt")],
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: 0,
      },
    },
    {
      index,
      publicResult: {
        entries: [
          publicBelt("dup", { id: "belt:public:dup" }),
          publicBelt("dup", { id: "belt:public:dup" }),
        ],
        from: "download",
        fetchedAt: FETCHED_AT,
        skipped: 0,
      },
    },
  ];

  for (const input of cases) {
    await assert.rejects(() => rebuildPublicBeltScope(input), TypeError);
  }
  assert.equal(stored.getWriteCount(), writesBefore);
  assert.equal(stored.getText(), undefined);
});

test("integrates with createPublicBeltIndex offline results including stale fallback and skipped rows", async () => {
  await withWorkspace(async ({ indexFile }) => {
    let savedCache;
    const cacheFile = {
      async read() {
        return savedCache;
      },
      async replace(text) {
        savedCache = text;
      },
    };

    let responseFactory = () =>
      new Response(
        beltListJson([
          {
            name: "site-check",
            version: "1.0.0",
            tasks: ["check a website"],
          },
        ]),
        { status: 200 },
      );

    let nowMs = Date.parse(FETCHED_AT);
    const publicIndex = createPublicBeltIndex({
      url: "https://example.invalid/belts.json",
      file: cacheFile,
      fetch: async () => responseFactory(),
      now: () => new Date(nowMs),
      parse: parsePublicBeltList,
    });

    const localIndex = await openLocalIndex(indexFile);
    const first = await publicIndex.get({ refresh: true });
    assert.equal(first.from, "download");
    assert.equal(first.skipped, 0);

    const firstRebuild = await rebuildPublicBeltScope({
      index: localIndex,
      publicResult: first,
    });
    assert.equal(firstRebuild.status, "rebuilt");

    // Simulate offline failure returning a stale cached copy.
    nowMs += 48 * 60 * 60 * 1000;
    responseFactory = () => {
      throw new Error("offline");
    };
    const stale = await publicIndex.get({ refresh: true });
    assert.equal(stale.from, "stale");

    const staleRebuild = await rebuildPublicBeltScope({
      index: localIndex,
      publicResult: stale,
    });
    assert.equal(staleRebuild.status, "preserved");
    assert.equal(staleRebuild.reason, "stale");

    const reopened = await openLocalIndex(indexFile);
    assert.equal(queryByTask(reopened, "check website", "belt").total, 1);
  });
});
