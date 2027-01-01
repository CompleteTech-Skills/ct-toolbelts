import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const SCOPES = ["scope-a", "scope-b", "scope-c"];
const IDS = [
  "skill:alpha",
  "skill:beta",
  "skill:gamma",
  "skill:shared",
  "skill:session",
];

function makeEntry(id, options) {
  const entry = {
    id,
    name: options.name,
    description: options.description,
    version: options.version,
    kind: { value: options.kind ?? "skill", origin: "stated" },
    provider: { value: options.provider, origin: "stated" },
    category: { value: options.category, origin: "stated" },
    sources: { value: options.sources, origin: "stated" },
    private: options.private,
    mayBeSaved: options.mayBeSaved,
  };
  if (options.tasks !== undefined) {
    entry.tasks = { value: options.tasks, origin: "stated" };
  }
  if (options.useCases !== undefined) {
    entry.useCases = { value: options.useCases, origin: "stated" };
  }
  if (options.sourceTags !== undefined) {
    entry.sourceTags = options.sourceTags;
  }
  if (options.sourceCategories !== undefined) {
    entry.sourceCategories = options.sourceCategories;
  }
  return entry;
}

/**
 * Four phases (initial + three cyclic rotations) over the same constant ID set.
 * - skill:alpha rotates scope-a -> scope-b -> scope-c -> scope-a and returns to v1.0.0.
 * - skill:beta rotates scope-b -> scope-c -> scope-a -> scope-b, toggling private & mayBeSaved.
 * - skill:gamma rotates scope-c -> scope-a -> scope-b -> scope-c, rotating stated metadata.
 * - skill:shared is contributed by two scopes in every phase, rotating both scopes together.
 * - skill:session is always session-only (mayBeSaved: false) and rotates across all three scopes.
 */
function buildPhases() {
  return [
    {
      label: "phase-0-initial",
      replacements: [
        {
          scope: "scope-a",
          entries: [
            makeEntry("skill:alpha", {
              name: "Alpha",
              description: "Alpha initial in scope A",
              version: "1.0.0",
              provider: "provider-a",
              category: "software-development",
              sources: ["src-a"],
              tasks: [{ verb: "check", object: "alpha" }],
              sourceTags: ["tag-a", "cycle"],
              private: false,
              mayBeSaved: true,
            }),
            makeEntry("skill:shared", {
              name: "Shared",
              description: "Shared contribution from A and B",
              version: "10.0.0",
              provider: "provider-shared-ab",
              category: "testing-and-quality",
              sources: ["shared-a"],
              private: false,
              mayBeSaved: true,
            }),
            makeEntry("skill:session", {
              name: "Session",
              description: "Session-only entry in A",
              version: "0.1.0",
              provider: "session-a",
              category: "other",
              sources: ["ephemeral-a"],
              private: false,
              mayBeSaved: false,
            }),
          ],
        },
        {
          scope: "scope-b",
          entries: [
            makeEntry("skill:beta", {
              name: "Beta",
              description: "Beta initial private in scope B",
              version: "2.0.0",
              provider: "provider-b",
              category: "security",
              sources: ["src-b"],
              useCases: ["audit-b"],
              private: true,
              mayBeSaved: true,
            }),
            makeEntry("skill:shared", {
              name: "Shared",
              description: "Shared contribution from A and B",
              version: "10.0.0",
              provider: "provider-shared-ab",
              category: "testing-and-quality",
              sources: ["shared-b"],
              private: true,
              mayBeSaved: true,
            }),
          ],
        },
        {
          scope: "scope-c",
          entries: [
            makeEntry("skill:gamma", {
              name: "Gamma",
              description: "Gamma initial in scope C",
              version: "3.0.0",
              provider: "provider-c",
              category: "infrastructure",
              sources: ["src-c"],
              sourceCategories: ["ops"],
              private: false,
              mayBeSaved: true,
            }),
          ],
        },
      ],
    },
    {
      label: "phase-1-rotate-once",
      replacements: [
        {
          scope: "scope-a",
          entries: [
            makeEntry("skill:gamma", {
              name: "Gamma",
              description: "Gamma rotated into scope A",
              version: "3.1.0",
              provider: "provider-a",
              category: "data-and-analysis",
              sources: ["src-a-gamma"],
              sourceCategories: ["analytics"],
              private: true,
              mayBeSaved: true,
            }),
          ],
        },
        {
          scope: "scope-b",
          entries: [
            makeEntry("skill:alpha", {
              name: "Alpha",
              description: "Alpha rotated into scope B",
              version: "1.1.0",
              provider: "provider-b",
              category: "testing-and-quality",
              sources: ["src-b-alpha"],
              tasks: [{ verb: "verify", object: "alpha" }],
              sourceTags: ["tag-b", "cycle"],
              private: true,
              mayBeSaved: true,
            }),
            makeEntry("skill:shared", {
              name: "Shared",
              description: "Shared contribution from B and C",
              version: "10.1.0",
              provider: "provider-shared-bc",
              category: "security",
              sources: ["shared-b2"],
              private: false,
              mayBeSaved: true,
            }),
            makeEntry("skill:session", {
              name: "Session",
              description: "Session-only entry in B",
              version: "0.2.0",
              provider: "session-b",
              category: "communication",
              sources: ["ephemeral-b"],
              private: true,
              mayBeSaved: false,
            }),
          ],
        },
        {
          scope: "scope-c",
          entries: [
            makeEntry("skill:beta", {
              name: "Beta",
              description: "Beta rotated into scope C as session-only",
              version: "2.1.0",
              provider: "provider-c",
              category: "documents-and-files",
              sources: ["src-c-beta"],
              useCases: ["audit-c"],
              private: false,
              mayBeSaved: false,
            }),
            makeEntry("skill:shared", {
              name: "Shared",
              description: "Shared contribution from B and C",
              version: "10.1.0",
              provider: "provider-shared-bc",
              category: "security",
              sources: ["shared-c2"],
              private: false,
              mayBeSaved: true,
            }),
          ],
        },
      ],
    },
    {
      label: "phase-2-rotate-twice",
      replacements: [
        {
          scope: "scope-a",
          entries: [
            makeEntry("skill:beta", {
              name: "Beta",
              description: "Beta rotated into scope A and saved again",
              version: "2.2.0",
              provider: "provider-a",
              category: "research-and-search",
              sources: ["src-a-beta"],
              useCases: ["audit-a"],
              private: false,
              mayBeSaved: true,
            }),
            makeEntry("skill:shared", {
              name: "Shared",
              description: "Shared contribution from C and A",
              version: "10.2.0",
              provider: "provider-shared-ca",
              category: "writing-and-content",
              sources: ["shared-a3"],
              private: true,
              mayBeSaved: true,
            }),
          ],
        },
        {
          scope: "scope-b",
          entries: [
            makeEntry("skill:gamma", {
              name: "Gamma",
              description: "Gamma rotated into scope B",
              version: "3.2.0",
              provider: "provider-b",
              category: "design-and-media",
              sources: ["src-b-gamma"],
              sourceCategories: ["media"],
              private: false,
              mayBeSaved: true,
            }),
          ],
        },
        {
          scope: "scope-c",
          entries: [
            makeEntry("skill:alpha", {
              name: "Alpha",
              description: "Alpha rotated into scope C",
              version: "1.2.0",
              provider: "provider-c",
              category: "business-and-finance",
              sources: ["src-c-alpha"],
              tasks: [{ verb: "review", object: "alpha" }],
              sourceTags: ["tag-c", "cycle"],
              private: false,
              mayBeSaved: true,
            }),
            makeEntry("skill:shared", {
              name: "Shared",
              description: "Shared contribution from C and A",
              version: "10.2.0",
              provider: "provider-shared-ca",
              category: "writing-and-content",
              sources: ["shared-c3"],
              private: false,
              mayBeSaved: true,
            }),
            makeEntry("skill:session", {
              name: "Session",
              description: "Session-only entry in C",
              version: "0.3.0",
              provider: "session-c",
              category: "other",
              sources: ["ephemeral-c"],
              private: false,
              mayBeSaved: false,
            }),
          ],
        },
      ],
    },
    {
      label: "phase-3-return-home",
      replacements: [
        {
          scope: "scope-a",
          entries: [
            makeEntry("skill:alpha", {
              name: "Alpha",
              description: "Alpha returned to scope A at starting version",
              version: "1.0.0",
              provider: "provider-a",
              category: "software-development",
              sources: ["src-a"],
              tasks: [{ verb: "check", object: "alpha" }],
              sourceTags: ["tag-a", "cycle"],
              private: false,
              mayBeSaved: true,
            }),
            makeEntry("skill:shared", {
              name: "Shared",
              description: "Shared contribution returned to A and B",
              version: "10.0.0",
              provider: "provider-shared-ab",
              category: "testing-and-quality",
              sources: ["shared-a"],
              private: false,
              mayBeSaved: true,
            }),
            makeEntry("skill:session", {
              name: "Session",
              description: "Session-only entry returned to A",
              version: "0.1.0",
              provider: "session-a",
              category: "other",
              sources: ["ephemeral-a"],
              private: false,
              mayBeSaved: false,
            }),
          ],
        },
        {
          scope: "scope-b",
          entries: [
            makeEntry("skill:beta", {
              name: "Beta",
              description: "Beta returned private to scope B",
              version: "2.0.0",
              provider: "provider-b",
              category: "security",
              sources: ["src-b"],
              useCases: ["audit-b"],
              private: true,
              mayBeSaved: true,
            }),
            makeEntry("skill:shared", {
              name: "Shared",
              description: "Shared contribution returned to A and B",
              version: "10.0.0",
              provider: "provider-shared-ab",
              category: "testing-and-quality",
              sources: ["shared-b"],
              private: true,
              mayBeSaved: true,
            }),
          ],
        },
        {
          scope: "scope-c",
          entries: [
            makeEntry("skill:gamma", {
              name: "Gamma",
              description: "Gamma returned to scope C",
              version: "3.0.0",
              provider: "provider-c",
              category: "infrastructure",
              sources: ["src-c"],
              sourceCategories: ["ops"],
              private: false,
              mayBeSaved: true,
            }),
          ],
        },
      ],
    },
  ];
}

function normalizeEntry(entry) {
  if (entry === undefined) return undefined;
  const copy = structuredClone(entry);
  copy.sources.value = [...copy.sources.value].sort();
  if (copy.sourceTags !== undefined) {
    copy.sourceTags = [...copy.sourceTags].sort();
  }
  if (copy.sourceCategories !== undefined) {
    copy.sourceCategories = [...copy.sourceCategories].sort();
  }
  return copy;
}

function normalizeEntries(entries) {
  return entries
    .map(normalizeEntry)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function normalizeStoredFile(text) {
  assert.equal(typeof text, "string", "expected persisted index JSON text");
  const parsed = JSON.parse(text);
  assert.equal(parsed.version, 1);
  assert.ok(Array.isArray(parsed.records));
  return parsed.records
    .map((record) => ({
      scope: record.scope,
      entry: normalizeEntry(record.entry),
    }))
    .sort((a, b) => {
      if (a.scope !== b.scope) return a.scope < b.scope ? -1 : 1;
      return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
    });
}

function snapshotIndex(index) {
  const byId = {};
  const outside = {};
  for (const id of IDS) {
    byId[id] = normalizeEntry(index.get(id));
    outside[id] = {};
    for (const scope of SCOPES) {
      outside[id][scope] = normalizeEntry(index.getOutsideScope(scope, id));
    }
  }
  return {
    all: normalizeEntries(index.all()),
    shareable: normalizeEntries(index.shareable()),
    byId,
    outside,
  };
}

function reverseReplacements(replacements) {
  return [...replacements].reverse().map((item) => ({
    scope: item.scope,
    entries: [...item.entries].reverse(),
  }));
}

function saveableOnly(replacements) {
  return replacements.map((item) => ({
    scope: item.scope,
    entries: item.entries.filter((entry) => entry.mayBeSaved),
  }));
}

function createFaultableIndexFile(base) {
  let failNextReplace = false;
  let replaceAttempts = 0;
  let replaceSuccesses = 0;
  return {
    file: {
      read: () => base.read(),
      withLock: base.withLock
        ? (operation) => base.withLock(operation)
        : undefined,
      async replace(text) {
        replaceAttempts += 1;
        if (failNextReplace) {
          failNextReplace = false;
          throw new Error("injected IndexFile replace failure");
        }
        await base.replace(text);
        replaceSuccesses += 1;
      },
    },
    failOnce() {
      failNextReplace = true;
    },
    stats() {
      return { replaceAttempts, replaceSuccesses };
    },
  };
}

async function withTempFolder(run) {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-batch-scope-rotation-")),
  );
  try {
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function cleanRebuild(folder, label, replacements) {
  const rebuildFile = nodeIndexFile(path.join(folder, `rebuild-${label}.json`));
  const rebuilt = await openLocalIndex(rebuildFile);
  // Insert scopes and entries in reverse order to confirm logical equivalence
  // does not depend on record ordering.
  await rebuilt.replaceScopes(reverseReplacements(replacements));
  return { rebuilt, text: await rebuildFile.read() };
}

test("cyclic three-scope replaceScopes rotation matches clean rebuild and survives injected failure", async () => {
  await withTempFolder(async (folder) => {
    const indexPath = path.join(folder, "index.json");
    const baseFile = nodeIndexFile(indexPath);
    const faultable = createFaultableIndexFile(baseFile);
    const phases = buildPhases();

    const index = await openLocalIndex(faultable.file);

    for (let i = 0; i < phases.length; i += 1) {
      const phase = phases[i];

      if (i === 2) {
        const beforeText = await baseFile.read();
        const beforeLive = snapshotIndex(index);
        const beforeStats = faultable.stats();

        faultable.failOnce();
        await assert.rejects(
          () => index.replaceScopes(phase.replacements),
          /injected IndexFile replace failure/,
        );

        assert.equal(
          faultable.stats().replaceAttempts,
          beforeStats.replaceAttempts + 1,
        );
        assert.equal(
          faultable.stats().replaceSuccesses,
          beforeStats.replaceSuccesses,
        );
        assert.equal(
          await baseFile.read(),
          beforeText,
          "failed replaceScopes must not modify persisted index file",
        );
        assert.deepEqual(
          snapshotIndex(index),
          beforeLive,
          "failed replaceScopes must not publish mixed in-memory state",
        );

        const reopenedAfterFailure = await openLocalIndex(baseFile);
        assert.deepEqual(
          snapshotIndex(reopenedAfterFailure).all,
          beforeLive.all.filter((entry) => entry.mayBeSaved),
          "reopening after failed replaceScopes must match prior persisted state",
        );
      }

      await index.replaceScopes(phase.replacements);

      // Constant overall ID set in memory across every rotation.
      const liveSnapshot = snapshotIndex(index);
      assert.deepEqual(
        liveSnapshot.all.map((entry) => entry.id),
        [...IDS].sort(),
        `${phase.label}: overall ID set must stay constant`,
      );

      // Live index matches a clean rebuild given reversed scope/entry order.
      const liveRebuild = await cleanRebuild(
        folder,
        `${phase.label}-live`,
        phase.replacements,
      );
      assert.deepEqual(
        liveSnapshot,
        snapshotIndex(liveRebuild.rebuilt),
        `${phase.label}: live state must match clean rebuild`,
      );
      assert.deepEqual(
        normalizeStoredFile(await baseFile.read()),
        normalizeStoredFile(liveRebuild.text),
        `${phase.label}: persisted records must match clean rebuild regardless of order`,
      );

      // Session-only entries are never persisted or exposed via getOutsideScope.
      const persistedRecords = normalizeStoredFile(await baseFile.read());
      assert.ok(
        persistedRecords.every((record) => record.entry.mayBeSaved === true),
        `${phase.label}: persisted file must exclude session-only entries`,
      );
      for (const scope of SCOPES) {
        assert.equal(
          index.getOutsideScope(scope, "skill:session"),
          undefined,
          `${phase.label}: session-only entry must not appear in getOutsideScope`,
        );
      }

      // Shareable excludes every private entry, including privacy inherited from a shared scope.
      const expectedShareableIds = liveSnapshot.all
        .filter((entry) => !entry.private)
        .map((entry) => entry.id);
      assert.deepEqual(
        liveSnapshot.shareable.map((entry) => entry.id),
        expectedShareableIds,
        `${phase.label}: shareable must match non-private entries`,
      );

      // Reopened index matches a clean rebuild of saveable entries only.
      const reopened = await openLocalIndex(baseFile);
      const reopenedSnapshot = snapshotIndex(reopened);
      const savedRebuild = await cleanRebuild(
        folder,
        `${phase.label}-reopened`,
        saveableOnly(phase.replacements),
      );
      assert.deepEqual(
        reopenedSnapshot,
        snapshotIndex(savedRebuild.rebuilt),
        `${phase.label}: reopened state must match clean rebuild of saveable entries`,
      );
      assert.equal(
        reopened.get("skill:session"),
        undefined,
        `${phase.label}: session-only entry must be absent after reopening`,
      );
    }

    // Confirm skill:alpha returned to scope-a with its starting version.
    assert.equal(index.get("skill:alpha")?.version, "1.0.0");
    assert.equal(index.getOutsideScope("scope-a", "skill:alpha"), undefined);
    assert.equal(
      index.getOutsideScope("scope-b", "skill:alpha")?.version,
      "1.0.0",
    );
    assert.equal(
      index.getOutsideScope("scope-c", "skill:alpha")?.version,
      "1.0.0",
    );

    // Confirm skill:shared is contributed by both scope-a and scope-b after full cycle,
    // inheriting privacy from scope-b while combining both source labels.
    assert.equal(index.get("skill:shared")?.private, true);
    assert.deepEqual([...index.get("skill:shared").sources.value].sort(), [
      "shared-a",
      "shared-b",
    ]);
    assert.equal(
      index.getOutsideScope("scope-a", "skill:shared")?.version,
      "10.0.0",
    );
    assert.equal(
      index.getOutsideScope("scope-b", "skill:shared")?.version,
      "10.0.0",
    );
    assert.equal(
      index.getOutsideScope("scope-c", "skill:shared")?.version,
      "10.0.0",
    );

    // Four successful rotations + one failed attempt = 5 replace calls.
    assert.deepEqual(faultable.stats(), {
      replaceAttempts: 5,
      replaceSuccesses: 4,
    });
  });
});
