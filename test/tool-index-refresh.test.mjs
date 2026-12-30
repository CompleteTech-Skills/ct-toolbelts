import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import {
  refreshServerToolIndex,
  toolEntryId,
  toolIndexScope,
} from "../packages/core/src/tool-index-refresh.ts";

async function withIndexFile(run) {
  const rawFolder = await mkdtemp(
    path.join(os.tmpdir(), "tool-index-refresh-"),
  );
  const folder = await realpath(rawFolder);
  try {
    const filename = path.join(folder, "local-index.json");
    await run(filename, nodeIndexFile(filename));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function skillEntry(name = "lint-check") {
  return entryFromListing(
    {
      name,
      listingUrl: `https://example.invalid/skills/${name}`,
      sources: ["example-list"],
      description: "Unrelated public skill",
      repo: "github.com/example-org/example-skills",
      path: `skills/${name}`,
      version: "1.0.0",
    },
    { mayBeSaved: true, private: false },
  );
}

test("two servers with identically named tools keep distinct IDs and scopes", async () => {
  await withIndexFile(async (_filename, file) => {
    const index = await openLocalIndex(file);
    const first = await refreshServerToolIndex({
      index,
      server: "alpha",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          {
            name: "search",
            description: "Alpha search tool",
            fingerprint:
              "sha256:1111111111111111111111111111111111111111111111111111111111111111",
          },
        ],
      },
    });
    const second = await refreshServerToolIndex({
      index,
      server: "beta",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          {
            name: "search",
            description: "Beta search tool",
          },
        ],
      },
    });

    assert.equal(first.status, "refreshed");
    assert.equal(second.status, "refreshed");
    assert.notEqual(toolIndexScope("alpha"), toolIndexScope("beta"));
    assert.notEqual(
      toolEntryId("alpha", "search"),
      toolEntryId("beta", "search"),
    );

    const alphaEntry = index.get(toolEntryId("alpha", "search"));
    const betaEntry = index.get(toolEntryId("beta", "search"));
    assert.ok(alphaEntry);
    assert.ok(betaEntry);
    assert.equal(alphaEntry.description, "Alpha search tool");
    assert.equal(
      alphaEntry.version,
      "sha256:1111111111111111111111111111111111111111111111111111111111111111",
    );
    assert.equal(alphaEntry.provider, undefined);
    assert.deepEqual(alphaEntry.kind, { value: "tool", origin: "stated" });
    assert.equal(alphaEntry.private, true);
    assert.equal(alphaEntry.mayBeSaved, true);

    assert.equal(betaEntry.description, "Beta search tool");
    assert.equal(betaEntry.version, undefined);
    assert.equal(betaEntry.provider, undefined);
    assert.equal(betaEntry.private, true);
    assert.deepEqual(index.shareable(), []);

    const reopened = await openLocalIndex(file);
    assert.equal(
      reopened.get(toolEntryId("alpha", "search"))?.description,
      "Alpha search tool",
    );
    assert.equal(
      reopened.get(toolEntryId("beta", "search"))?.description,
      "Beta search tool",
    );
    assert.deepEqual(reopened.shareable(), []);
  });
});

test("changed definitions and removed tools update one server without affecting others or skills", async () => {
  await withIndexFile(async (_filename, file) => {
    const index = await openLocalIndex(file);
    const skill = skillEntry("format-code");
    await index.add("skills", [skill]);

    const oldFp =
      "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const newFp =
      "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    await refreshServerToolIndex({
      index,
      server: "alpha",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          { name: "keep", description: "Old description", fingerprint: oldFp },
          { name: "remove-me", description: "Temporary tool" },
        ],
      },
    });
    await refreshServerToolIndex({
      index,
      server: "beta",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [{ name: "keep", description: "Beta stays" }],
      },
    });

    await refreshServerToolIndex({
      index,
      server: "alpha",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [
          { name: "keep", description: "New description", fingerprint: newFp },
        ],
      },
    });

    assert.equal(
      index.get(toolEntryId("alpha", "keep"))?.description,
      "New description",
    );
    assert.equal(index.get(toolEntryId("alpha", "keep"))?.version, newFp);
    assert.equal(index.get(toolEntryId("alpha", "remove-me")), undefined);
    assert.equal(
      index.get(toolEntryId("beta", "keep"))?.description,
      "Beta stays",
    );
    assert.deepEqual(index.get(skill.id), skill);
    assert.deepEqual(index.shareable(), [skill]);

    const reopened = await openLocalIndex(file);
    assert.equal(
      reopened.get(toolEntryId("alpha", "keep"))?.description,
      "New description",
    );
    assert.equal(reopened.get(toolEntryId("alpha", "keep"))?.version, newFp);
    assert.equal(reopened.get(toolEntryId("alpha", "remove-me")), undefined);
    assert.equal(
      reopened.get(toolEntryId("beta", "keep"))?.description,
      "Beta stays",
    );
    assert.deepEqual(reopened.get(skill.id), skill);
    assert.deepEqual(reopened.shareable(), [skill]);
  });
});

test("complete empty inventory removes old entries for that server while unavailable preserves them", async () => {
  await withIndexFile(async (_filename, file) => {
    const index = await openLocalIndex(file);
    const skill = skillEntry("keep-skill");
    await index.add("skills", [skill]);

    await refreshServerToolIndex({
      index,
      server: "alpha",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [{ name: "read", description: "Read local files" }],
      },
    });
    await refreshServerToolIndex({
      index,
      server: "beta",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [{ name: "read", description: "Beta read" }],
      },
    });

    const preserved = await refreshServerToolIndex({
      index,
      server: "alpha",
      mayBeSaved: true,
      inventory: { status: "unavailable", reason: "server offline" },
    });
    assert.deepEqual(preserved, {
      status: "preserved",
      scope: toolIndexScope("alpha"),
      reason: "server offline",
    });
    assert.equal(
      index.get(toolEntryId("alpha", "read"))?.description,
      "Read local files",
    );

    const cleared = await refreshServerToolIndex({
      index,
      server: "alpha",
      mayBeSaved: true,
      inventory: { status: "complete", tools: [] },
    });
    assert.deepEqual(cleared, {
      status: "refreshed",
      scope: toolIndexScope("alpha"),
      entries: [],
    });
    assert.equal(index.get(toolEntryId("alpha", "read")), undefined);
    assert.equal(
      index.get(toolEntryId("beta", "read"))?.description,
      "Beta read",
    );
    assert.deepEqual(index.get(skill.id), skill);
    assert.deepEqual(index.shareable(), [skill]);

    const reopened = await openLocalIndex(file);
    assert.equal(reopened.get(toolEntryId("alpha", "read")), undefined);
    assert.equal(
      reopened.get(toolEntryId("beta", "read"))?.description,
      "Beta read",
    );
    assert.deepEqual(reopened.get(skill.id), skill);
  });
});

test("requires explicit mayBeSaved and keeps false entries out of persisted storage", async () => {
  await withIndexFile(async (_filename, file) => {
    const index = await openLocalIndex(file);

    await assert.rejects(
      () =>
        refreshServerToolIndex({
          index,
          server: "alpha",
          inventory: { status: "complete", tools: [{ name: "ping" }] },
        }),
      TypeError,
    );
    await assert.rejects(
      () =>
        refreshServerToolIndex({
          index,
          server: "alpha",
          mayBeSaved: "yes",
          inventory: { status: "complete", tools: [{ name: "ping" }] },
        }),
      TypeError,
    );
    assert.deepEqual(index.all(), []);

    await refreshServerToolIndex({
      index,
      server: "alpha",
      mayBeSaved: false,
      inventory: {
        status: "complete",
        tools: [{ name: "ping", description: "Memory only" }],
      },
    });
    assert.equal(
      index.get(toolEntryId("alpha", "ping"))?.description,
      "Memory only",
    );
    assert.equal(index.get(toolEntryId("alpha", "ping"))?.private, true);
    assert.deepEqual(index.shareable(), []);

    const reopened = await openLocalIndex(file);
    assert.equal(reopened.get(toolEntryId("alpha", "ping")), undefined);
  });
});

test("a complete non-saveable refresh replaces an earlier saved tool", async () => {
  await withIndexFile(async (filename, file) => {
    const index = await openLocalIndex(file);
    const id = toolEntryId("alpha", "ping");

    await refreshServerToolIndex({
      index,
      server: "alpha",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [{ name: "ping", description: "OLD saved text" }],
      },
    });
    await refreshServerToolIndex({
      index,
      server: "alpha",
      mayBeSaved: false,
      inventory: {
        status: "complete",
        tools: [{ name: "ping", description: "NEW text, saving not allowed" }],
      },
    });

    assert.deepEqual(index.get(id), {
      id,
      name: "ping",
      kind: { value: "tool", origin: "stated" },
      sources: { value: ["alpha"], origin: "stated" },
      description: "NEW text, saving not allowed",
      private: true,
      mayBeSaved: false,
    });
    const stored = JSON.parse(await readFile(filename, "utf8"));
    assert.equal(
      stored.records.some(({ entry }) => entry.id === id),
      false,
    );

    const reopened = await openLocalIndex(file);
    assert.equal(reopened.get(id), undefined);
  });
});

test("rejects invalid inputs and duplicate tool names without modifying existing entries", async () => {
  await withIndexFile(async (_filename, file) => {
    const index = await openLocalIndex(file);
    await refreshServerToolIndex({
      index,
      server: "alpha",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [{ name: "existing", description: "Original" }],
      },
    });

    await assert.rejects(
      () =>
        refreshServerToolIndex({
          index,
          server: "   ",
          mayBeSaved: true,
          inventory: { status: "complete", tools: [] },
        }),
      TypeError,
    );
    await assert.rejects(
      () =>
        refreshServerToolIndex({
          index,
          server: "alpha",
          mayBeSaved: true,
          inventory: { status: "partial", tools: [] },
        }),
      TypeError,
    );
    await assert.rejects(
      () =>
        refreshServerToolIndex({
          index,
          server: "alpha",
          mayBeSaved: true,
          inventory: {
            status: "complete",
            tools: [{ name: "dup" }, { name: "dup" }],
          },
        }),
      TypeError,
    );
    await assert.rejects(
      () =>
        refreshServerToolIndex({
          index,
          server: "alpha",
          mayBeSaved: true,
          inventory: {
            status: "complete",
            tools: [{ name: "bad-fp", fingerprint: "   " }],
          },
        }),
      TypeError,
    );
    await assert.rejects(
      () =>
        refreshServerToolIndex({
          index,
          server: "alpha",
          mayBeSaved: true,
          inventory: {
            status: "complete",
            tools: [{ name: "bad-desc", description: "x".repeat(2001) }],
          },
        }),
      TypeError,
    );

    assert.equal(
      index.get(toolEntryId("alpha", "existing"))?.description,
      "Original",
    );
    assert.equal(index.get(toolEntryId("alpha", "dup")), undefined);
    assert.equal(index.get(toolEntryId("alpha", "bad-fp")), undefined);
    assert.equal(index.get(toolEntryId("alpha", "bad-desc")), undefined);
  });
});

test("escapes server and tool names so delimiter characters cannot collide", async () => {
  assert.notEqual(toolIndexScope("a:b"), toolIndexScope("a"));
  assert.notEqual(toolEntryId("a/b", "c"), toolEntryId("a", "b/c"));

  let replaceCalls = 0;
  const fakeIndex = {
    async replaceScope() {
      replaceCalls += 1;
    },
  };
  await refreshServerToolIndex({
    index: fakeIndex,
    server: "a/b",
    mayBeSaved: true,
    inventory: { status: "unavailable" },
  });
  assert.equal(replaceCalls, 0);
});
