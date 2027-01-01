import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
} from "../packages/core/src/index-search-batches.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const PUBLIC_SCOPE = "search:public";
const PRIVATE_SCOPE = "search:private";
const SECONDARY_SCOPE = "search:secondary";
const EPHEMERAL_SCOPE = "search:ephemeral";
const PERSONAL_BELTS_SCOPE = "personal:belts";
const PERSONAL_TOOLS_SCOPE = "personal:tools";

const PUBLIC_PERMISSIONS = { mayBeSaved: true, private: false };
const PRIVATE_PERMISSIONS = { mayBeSaved: true, private: true };
const EPHEMERAL_PERMISSIONS = { mayBeSaved: false, private: false };

const skillId = (repo, repoPath) =>
  `skill:${JSON.stringify(["repo", repo, repoPath])}`;

const listing = (source, listingUrl, overrides = {}) => ({
  source,
  name: "",
  listingUrl,
  scores: [],
  ...overrides,
});

function combinedPage({ found, skipped = [] }) {
  return combineSearchResults({ found, skipped });
}

function snapshot(index) {
  return {
    visible: index.all(),
    shareable: index.shareable(),
  };
}

function assertCheckpointsEqual(actual, expected, label) {
  assert.deepEqual(actual.visible, expected.visible, `${label}: visible`);
  assert.deepEqual(actual.shareable, expected.shareable, `${label}: shareable`);
}

function personalFixtures() {
  return {
    belt: {
      id: "belt:personal:release-checklist",
      name: "Release checklist",
      description: "Personal steps to verify before publishing.",
      version: "1.0.0",
      kind: { value: "belt", origin: "stated" },
      tasks: {
        value: [{ verb: "verify", object: "release" }],
        origin: "stated",
      },
      sources: { value: ["personal-belt"], origin: "stated" },
      private: true,
      mayBeSaved: true,
    },
    tool: {
      id: "tool:personal:note-helper",
      name: "Note helper",
      description: "Format local release notes.",
      version: "0.3.0",
      kind: { value: "tool", origin: "stated" },
      tasks: {
        value: [{ verb: "format", object: "notes" }],
        origin: "stated",
      },
      sources: { value: ["personal-tool"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
  };
}

async function seedPersonalEntries(index, personal) {
  await index.add(PERSONAL_BELTS_SCOPE, [personal.belt]);
  await index.add(PERSONAL_TOOLS_SCOPE, [personal.tool]);
}

async function withTempDir(prefix, fn) {
  const folder = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)));
  try {
    await fn(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("paged rebuild after an interrupted search matches reference checkpoints", async (t) => {
  await withTempDir("index-paged-rebuild-", async (folder) => {
    const personal = personalFixtures();
    const originalFile = nodeIndexFile(path.join(folder, "original.json"));
    const rebuiltFilename = path.join(folder, "rebuilt.json");
    const rebuiltFile = nodeIndexFile(rebuiltFilename);
    const referenceFile = nodeIndexFile(path.join(folder, "reference.json"));

    const invoiceRepo = "github.com/example/skills";
    const invoicePath = "skills/invoice-reader";
    const alphaOnlyPath = "skills/alpha-only";
    const finalCheckPath = "skills/final-check";
    const secretRepo = "github.com/example/private-skills";
    const secretPath = "skills/secret-audit";

    const page1 = combinedPage({
      found: [
        {
          source: "alpha",
          more: true,
          results: [
            listing("alpha", "https://alpha.example/invoice", {
              name: "Invoice reader",
              repo: invoiceRepo,
              path: invoicePath,
              description: "Extract text from PDF invoices.",
              sourceVersion: "1.0.0",
              tags: ["pdf", "invoice"],
              categories: ["documents-and-files"],
            }),
            listing("alpha", "https://alpha.example/alpha-only", {
              name: "Alpha only",
              repo: invoiceRepo,
              path: alphaOnlyPath,
              description: "Skill present only on the first page.",
              sourceVersion: "1.0.0",
              tags: ["alpha"],
              categories: ["other"],
            }),
          ],
        },
      ],
      skipped: [
        {
          source: "gamma",
          reason: "timeout",
          message: "gamma timed out before replying",
        },
      ],
    });

    const page2 = combinedPage({
      found: [
        {
          source: "beta",
          more: true,
          results: [
            listing("beta", "https://beta.example/secret-audit", {
              name: "Secret audit",
              repo: secretRepo,
              path: secretPath,
              description: "Audit private repository configuration.",
              sourceVersion: "1.0.0",
              tags: ["audit", "private"],
              categories: ["security"],
            }),
          ],
        },
      ],
      skipped: [
        {
          source: "gamma",
          reason: "failed",
          message: "gamma unavailable during second batch",
        },
      ],
    });

    const page3 = combinedPage({
      found: [
        {
          source: "alpha",
          more: false,
          results: [
            listing("alpha", "https://alpha.example/invoice", {
              name: "Invoice reader",
              repo: invoiceRepo,
              path: invoicePath,
              description: "Convert PDF invoices into searchable text.",
              sourceVersion: "2.0.0",
              tags: ["pdf", "invoice", "conversion"],
              categories: ["documents-and-files"],
            }),
            listing("alpha", "https://alpha.example/final-check", {
              name: "Final check",
              repo: invoiceRepo,
              path: finalCheckPath,
              description: "Verify release artifacts before shipping.",
              sourceVersion: "1.2.0",
              tags: ["release"],
              categories: ["testing-and-quality"],
            }),
          ],
        },
      ],
      skipped: [],
    });

    const savedPages = [
      { scope: PUBLIC_SCOPE, batch: page1, permissions: PUBLIC_PERMISSIONS },
      { scope: PRIVATE_SCOPE, batch: page2, permissions: PRIVATE_PERMISSIONS },
    ];

    let original = await openLocalIndex(originalFile);
    let reference = await openLocalIndex(referenceFile);

    await t.test(
      "checkpoint 1: first partial page survives reopen",
      async () => {
        await seedPersonalEntries(original, personal);
        await seedPersonalEntries(reference, personal);

        const originalFirst = await ingestSearchBatch(
          original,
          PUBLIC_SCOPE,
          page1,
          PUBLIC_PERMISSIONS,
        );
        const referenceFirst = await ingestSearchBatch(
          reference,
          PUBLIC_SCOPE,
          page1,
          PUBLIC_PERMISSIONS,
        );

        assert.deepEqual(originalFirst.moreSources, ["alpha"]);
        assert.deepEqual(originalFirst.skipped, [
          {
            source: "gamma",
            reason: "timeout",
            message: "gamma timed out before replying",
          },
        ]);
        assert.deepEqual(originalFirst.rejected, []);
        assert.deepEqual(referenceFirst.moreSources, originalFirst.moreSources);
        assert.deepEqual(referenceFirst.skipped, originalFirst.skipped);

        original = await openLocalIndex(originalFile);
        assertCheckpointsEqual(
          snapshot(original),
          snapshot(reference),
          "after page1 reopen",
        );
        assert.equal(
          original.get(skillId(invoiceRepo, invoicePath))?.version,
          "1.0.0",
        );
        assert.equal(
          original.get(skillId(invoiceRepo, alphaOnlyPath))?.version,
          "1.0.0",
        );
      },
    );

    await t.test(
      "checkpoint 2: interrupted search keeps private entries out of shareable",
      async () => {
        const originalSecond = await ingestSearchBatch(
          original,
          PRIVATE_SCOPE,
          page2,
          PRIVATE_PERMISSIONS,
        );
        await ingestSearchBatch(
          reference,
          PRIVATE_SCOPE,
          page2,
          PRIVATE_PERMISSIONS,
        );

        assert.deepEqual(originalSecond.skipped, [
          {
            source: "gamma",
            reason: "failed",
            message: "gamma unavailable during second batch",
          },
        ]);

        original = await openLocalIndex(originalFile);
        const snap = snapshot(original);
        assertCheckpointsEqual(snap, snapshot(reference), "after page2 reopen");

        const secretKey = skillId(secretRepo, secretPath);
        assert.ok(snap.visible.some((entry) => entry.id === secretKey));
        assert.ok(!snap.shareable.some((entry) => entry.id === secretKey));
        assert.ok(
          !snap.shareable.some((entry) => entry.id === personal.belt.id),
        );
        assert.ok(
          snap.shareable.some((entry) => entry.id === personal.tool.id),
        );
      },
    );

    let rebuilt = await openLocalIndex(rebuiltFile);

    await t.test(
      "checkpoint 3: replaying saved pages into a blank index matches state",
      async () => {
        assert.deepEqual(rebuilt.all(), []);
        await seedPersonalEntries(rebuilt, personal);

        for (const saved of savedPages) {
          await ingestSearchBatch(
            rebuilt,
            saved.scope,
            saved.batch,
            saved.permissions,
          );
          rebuilt = await openLocalIndex(rebuiltFile);
        }

        assertCheckpointsEqual(
          snapshot(rebuilt),
          snapshot(original),
          "rebuilt vs original",
        );
        assertCheckpointsEqual(
          snapshot(rebuilt),
          snapshot(reference),
          "rebuilt vs reference",
        );

        const stored = JSON.parse(await readFile(rebuiltFilename, "utf8"));
        assert.equal(stored.version, 1);
        assert.ok(stored.records.every((record) => record.entry.mayBeSaved));
      },
    );

    await t.test(
      "checkpoint 4: final page updates repeated skill without deleting earlier entries",
      async () => {
        const originalFinal = await ingestSearchBatch(
          original,
          PUBLIC_SCOPE,
          page3,
          PUBLIC_PERMISSIONS,
        );
        const rebuiltFinal = await ingestSearchBatch(
          rebuilt,
          PUBLIC_SCOPE,
          page3,
          PUBLIC_PERMISSIONS,
        );
        await ingestSearchBatch(
          reference,
          PUBLIC_SCOPE,
          page3,
          PUBLIC_PERMISSIONS,
        );

        assert.deepEqual(originalFinal.moreSources, []);
        assert.deepEqual(originalFinal.skipped, []);
        assert.deepEqual(rebuiltFinal.moreSources, []);
        assert.deepEqual(rebuiltFinal.skipped, []);

        original = await openLocalIndex(originalFile);
        rebuilt = await openLocalIndex(rebuiltFile);
        reference = await openLocalIndex(referenceFile);

        assertCheckpointsEqual(
          snapshot(original),
          snapshot(reference),
          "final original vs reference",
        );
        assertCheckpointsEqual(
          snapshot(rebuilt),
          snapshot(reference),
          "final rebuilt vs reference",
        );

        const updatedInvoice = rebuilt.get(skillId(invoiceRepo, invoicePath));
        assert.equal(updatedInvoice?.version, "2.0.0");
        assert.equal(
          updatedInvoice?.description,
          "Convert PDF invoices into searchable text.",
        );
        assert.ok(rebuilt.get(skillId(invoiceRepo, alphaOnlyPath)));
        assert.ok(rebuilt.get(skillId(invoiceRepo, finalCheckPath)));
        assert.ok(rebuilt.get(skillId(secretRepo, secretPath)));
        assert.deepEqual(rebuilt.get(personal.belt.id), personal.belt);
        assert.deepEqual(rebuilt.get(personal.tool.id), personal.tool);
      },
    );

    await t.test(
      "checkpoint 5: complete scope replacement retires absent IDs while keeping personal entries",
      async () => {
        const replacementEntries = entriesFromSearchResults(
          page3,
          PUBLIC_PERMISSIONS,
        );
        await original.replaceScope(PUBLIC_SCOPE, replacementEntries);
        await rebuilt.replaceScope(PUBLIC_SCOPE, replacementEntries);
        await reference.replaceScope(PUBLIC_SCOPE, replacementEntries);

        original = await openLocalIndex(originalFile);
        rebuilt = await openLocalIndex(rebuiltFile);
        reference = await openLocalIndex(referenceFile);

        assertCheckpointsEqual(
          snapshot(original),
          snapshot(reference),
          "replaced original vs reference",
        );
        assertCheckpointsEqual(
          snapshot(rebuilt),
          snapshot(reference),
          "replaced rebuilt vs reference",
        );

        assert.equal(
          rebuilt.get(skillId(invoiceRepo, alphaOnlyPath)),
          undefined,
        );
        assert.equal(
          rebuilt.get(skillId(invoiceRepo, invoicePath))?.version,
          "2.0.0",
        );
        assert.ok(rebuilt.get(skillId(invoiceRepo, finalCheckPath)));
        assert.ok(rebuilt.get(skillId(secretRepo, secretPath)));
        assert.deepEqual(rebuilt.get(personal.belt.id), personal.belt);
        assert.deepEqual(rebuilt.get(personal.tool.id), personal.tool);
      },
    );
  });
});

test("unsaved and rejected listings do not leak into rebuilt state", async () => {
  await withTempDir("index-paged-unsaved-", async (folder) => {
    const personal = personalFixtures();
    const repo = "github.com/example/skills";
    const validKey = skillId(repo, "skills/valid");
    const rejectedKey = skillId(repo, "skills/missing-url");
    const unsavedKey = skillId(repo, "skills/unsaved");

    const savedPage = combinedPage({
      found: [
        {
          source: "alpha",
          more: false,
          results: [
            listing("alpha", "https://alpha.example/valid", {
              name: "Valid skill",
              repo,
              path: "skills/valid",
              sourceVersion: "1.0.0",
            }),
            listing("alpha", "   ", {
              name: "Missing url skill",
              repo,
              path: "skills/missing-url",
            }),
          ],
        },
      ],
      skipped: [],
    });

    const ephemeralPage = combinedPage({
      found: [
        {
          source: "temp",
          more: false,
          results: [
            listing("temp", "https://temp.example/unsaved", {
              name: "Unsaved skill",
              repo,
              path: "skills/unsaved",
              sourceVersion: "1.0.0",
            }),
          ],
        },
      ],
      skipped: [],
    });

    async function assertStoredEntries(file) {
      const { records } = JSON.parse(await file.read());
      const ids = records.map(({ entry }) => entry.id);
      assert.ok(ids.includes(validKey));
      assert.ok(!ids.includes(rejectedKey));
      assert.ok(!ids.includes(unsavedKey));
    }

    async function ingestAndReopen(filename, includeEphemeral) {
      const file = nodeIndexFile(path.join(folder, filename));
      const index = await openLocalIndex(file);
      assert.deepEqual(index.all(), []);
      await seedPersonalEntries(index, personal);

      const savedResult = await ingestSearchBatch(
        index,
        PUBLIC_SCOPE,
        savedPage,
        PUBLIC_PERMISSIONS,
      );
      assert.deepEqual(
        savedResult.entries.map((entry) => entry.id),
        [validKey],
      );
      assert.equal(savedResult.rejected.length, 1);
      assert.equal(savedResult.rejected[0].skill, "Missing url skill");
      assert.equal(index.get(rejectedKey), undefined);
      await assertStoredEntries(file);

      if (includeEphemeral) {
        await ingestSearchBatch(
          index,
          EPHEMERAL_SCOPE,
          ephemeralPage,
          EPHEMERAL_PERMISSIONS,
        );
        assert.ok(index.get(unsavedKey));
        assert.equal(index.get(rejectedKey), undefined);
        await assertStoredEntries(file);
      }

      const reopened = await openLocalIndex(file);
      assert.equal(reopened.get(rejectedKey), undefined);
      assert.equal(reopened.get(unsavedKey), undefined);
      assert.ok(reopened.get(validKey));
      assert.deepEqual(reopened.get(personal.belt.id), personal.belt);
      assert.deepEqual(reopened.get(personal.tool.id), personal.tool);
      return snapshot(reopened);
    }

    const original = await ingestAndReopen("original.json", true);
    const rebuilt = await ingestAndReopen("rebuilt.json", false);
    assertCheckpointsEqual(rebuilt, original, "saved page replay");
  });
});

test("repeated skill in a different scope keeps existing saved version on replay", async () => {
  await withTempDir("index-paged-cross-scope-", async (folder) => {
    const repo = "github.com/example/skills";
    const repoPath = "skills/shared-skill";

    const firstScopeBatch = combinedPage({
      found: [
        {
          source: "alpha",
          more: true,
          results: [
            listing("alpha", "https://alpha.example/shared", {
              name: "Shared skill",
              repo,
              path: repoPath,
              sourceVersion: "1.0.0",
            }),
          ],
        },
      ],
    });

    const secondScopeBatch = combinedPage({
      found: [
        {
          source: "beta",
          more: false,
          results: [
            listing("beta", "https://beta.example/shared", {
              name: "Shared skill",
              repo,
              path: repoPath,
              sourceVersion: "2.0.0",
            }),
          ],
        },
      ],
    });

    const id = skillId(repo, repoPath);
    async function ingestAndReopen(filename, reopenBetweenBatches) {
      const file = nodeIndexFile(path.join(folder, filename));
      let index = await openLocalIndex(file);
      assert.deepEqual(index.all(), []);
      await ingestSearchBatch(
        index,
        PUBLIC_SCOPE,
        firstScopeBatch,
        PUBLIC_PERMISSIONS,
      );
      if (reopenBetweenBatches) index = await openLocalIndex(file);
      assert.equal(index.get(id)?.version, "1.0.0");
      await ingestSearchBatch(
        index,
        SECONDARY_SCOPE,
        secondScopeBatch,
        PUBLIC_PERMISSIONS,
      );

      const reopened = await openLocalIndex(file);
      const beta = reopened.getOutsideScope(PUBLIC_SCOPE, id);
      assert.equal(beta?.version, "1.0.0");
      assert.deepEqual(beta.sources.value, ["beta"]);
      const alpha = reopened.getOutsideScope(SECONDARY_SCOPE, id);
      assert.equal(alpha?.version, "1.0.0");
      assert.deepEqual(alpha.sources.value, ["alpha"]);

      const merged = reopened.get(id);
      assert.equal(merged?.version, "1.0.0");
      assert.deepEqual(merged.sources.value, ["alpha", "beta"]);
      return snapshot(reopened);
    }

    const original = await ingestAndReopen("original.json", false);
    const rebuilt = await ingestAndReopen("rebuilt.json", true);
    assertCheckpointsEqual(rebuilt, original, "cross-scope replay");
  });
});
