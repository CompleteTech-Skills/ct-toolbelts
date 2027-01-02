import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";
import {
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";

const PUBLIC_REPO = "github.com/example-org/public-skills";
const PRIVATE_REPO = "github.com/example-org/private-skills";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const COMMIT_D = "d".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;
const SERVER_ADDRESS = "https://mcp.example.org/audit-tools";
const SHARED_SERVER = "audit-tools";
const UNRELATED_SERVER = "docs-tools";

function serializeBelt(belt) {
  return `${JSON.stringify(belt, null, 2)}\n`;
}

function makeEntry({ id, origin, name, version, storedAt, belt }) {
  return Object.freeze({
    id,
    origin,
    name,
    version,
    storedAt,
    text: serializeBelt(belt),
  });
}

function parseEntryBelt(entry) {
  const mode = entry.origin === "saved" ? "local" : "portable";
  const parsed = readBelt(entry.text, mode);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    throw new Error(
      `expected valid ${mode} belt text: ${JSON.stringify(parsed.problems)}`,
    );
  }
  return parsed.belt;
}

function toSelectedEntry(entry) {
  return {
    id: entry.id,
    origin: entry.origin,
    name: entry.name,
    version: entry.version,
    storedAt: entry.storedAt,
    belt: parseEntryBelt(entry),
  };
}

function buildFixtures() {
  const savedOriginal = makeEntry({
    id: "saved-shared",
    origin: "saved",
    name: "shared-belt",
    version: "1.0.0",
    storedAt: "2026-12-30T10:00:00.000Z",
    belt: {
      format_version: 1,
      name: "shared-belt",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "site-audit",
          repo: PUBLIC_REPO,
          path: "skills/public-audit",
          commit: COMMIT_A,
        },
        {
          kind: "tool",
          server: SHARED_SERVER,
          url: SERVER_ADDRESS,
          tools: [
            { name: "check_links", fingerprint: FP_1 },
            { name: "check_headers", fingerprint: FP_2 },
          ],
        },
      ],
    },
  });

  const savedRevised = makeEntry({
    id: "saved-shared",
    origin: "saved",
    name: "shared-belt",
    version: "1.1.0",
    storedAt: "2026-12-30T11:00:00.000Z",
    belt: {
      format_version: 1,
      name: "shared-belt",
      version: "1.1.0",
      items: [
        {
          kind: "skill",
          name: "private-audit",
          repo: PRIVATE_REPO,
          path: "skills/private-audit",
          commit: COMMIT_D,
        },
        {
          kind: "tool",
          server: SHARED_SERVER,
          tools: [
            { name: "check_links", fingerprint: FP_1 },
            { name: "check_headers", fingerprint: FP_2 },
          ],
        },
      ],
    },
  });

  const importedCopy = makeEntry({
    id: "imported-shared",
    origin: "imported",
    name: "shared-belt",
    version: "1.0.0",
    storedAt: "2026-12-30T10:05:00.000Z",
    belt: {
      format_version: 1,
      name: "shared-belt",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "site-audit",
          repo: PUBLIC_REPO,
          path: "skills/public-audit",
          commit: COMMIT_B,
        },
        {
          kind: "tool",
          server: SHARED_SERVER,
          url: SERVER_ADDRESS,
          tools: [{ name: "check_links", fingerprint: FP_3 }],
        },
      ],
    },
  });

  const unrelatedBelt = makeEntry({
    id: "saved-unrelated",
    origin: "saved",
    name: "unrelated-belt",
    version: "1.0.0",
    storedAt: "2026-12-30T10:10:00.000Z",
    belt: {
      format_version: 1,
      name: "unrelated-belt",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "docs-check",
          repo: PUBLIC_REPO,
          path: "skills/docs-check",
          commit: COMMIT_C,
        },
        {
          kind: "tool",
          server: UNRELATED_SERVER,
          package: "npm:@example-org/docs-tools@1.0.0",
          tools: [{ name: "lint_docs", fingerprint: FP_4 }],
        },
      ],
    },
  });

  return { savedOriginal, savedRevised, importedCopy, unrelatedBelt };
}

function assertReadOnlyNoExport(review) {
  assert.equal(review.exported, false);
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.warnings), true);
  assert.equal("serialized" in review, false);
  assert.equal("yaml" in review, false);
  assert.equal("json" in review, false);
  assert.equal("text" in review, false);
  assert.equal("content" in review, false);
  assert.equal("belt" in review, false);
  const raw = JSON.stringify(review);
  assert.doesNotMatch(raw, /https:\/\/mcp\.example\.org\/audit-tools/);
}

async function reopenAndReview(selected, currentEntries, repositoryVisibility) {
  let listCalls = 0;
  const reader = {
    async list() {
      listCalls += 1;
      return {
        entries: currentEntries,
        unreadable: [],
      };
    },
  };

  const outcomes = await reopenLibraryBatch(selected, reader);
  assert.equal(listCalls, 1);
  assert.equal(outcomes.length, selected.length);

  const results = outcomes.map((outcome) => {
    assert.ok(outcome.status === "unchanged" || outcome.status === "revised");
    const entry = toSelectedEntry(outcome.entry);
    const review = reviewExportPortability({ entry, repositoryVisibility });
    assertReadOnlyNoExport(review);

    const check = verifyExportPreflightRevision(review, entry);
    assert.equal(check.ok, true);
    assert.equal(check.reason, "matched");
    assert.equal(check.exported, false);

    return { outcome, entry, review };
  });

  return results;
}

test("batch reopen hands revised entry to portability review without crossing to same-name copy or unrelated belt", async () => {
  const { savedOriginal, savedRevised, importedCopy, unrelatedBelt } =
    buildFixtures();
  const visibility = {
    [PUBLIC_REPO]: "public",
    [PRIVATE_REPO]: "private",
  };

  const priorSavedReview = reviewExportPortability({
    entry: toSelectedEntry(savedOriginal),
    repositoryVisibility: visibility,
  });
  assert.equal(priorSavedReview.status, "clear");
  assertReadOnlyNoExport(priorSavedReview);

  const selected = [savedOriginal, importedCopy, unrelatedBelt];
  const currentEntries = [savedRevised, importedCopy, unrelatedBelt];
  const selectedSnapshot = structuredClone(selected);
  const listingSnapshot = structuredClone(currentEntries);

  const results = await reopenAndReview(selected, currentEntries, visibility);

  assert.deepEqual(
    results.map((item) => [item.entry.id, item.outcome.status]),
    [
      ["saved-shared", "revised"],
      ["imported-shared", "unchanged"],
      ["saved-unrelated", "unchanged"],
    ],
  );
  assert.deepEqual(results[0].outcome.differences, {
    text: true,
    version: true,
    origin: false,
  });

  // Prior review of the replaced entry must be rejected as stale.
  const staleCheck = verifyExportPreflightRevision(
    priorSavedReview,
    results[0].entry,
  );
  assert.equal(staleCheck.ok, false);
  assert.equal(staleCheck.reason, "entry_replaced");
  assert.equal(staleCheck.exported, false);

  // Revised saved entry carries both the private-repo and missing-origin warnings.
  const savedReview = results[0].review;
  assert.equal(savedReview.status, "warnings");
  assert.equal(savedReview.entryOrigin, "saved");
  assert.equal(savedReview.entryVersion, "1.1.0");
  assert.equal(savedReview.warnings.length, 2);
  assert.deepEqual(
    savedReview.privateSkills.map((skill) => ({
      name: skill.name,
      repo: skill.repo,
      path: skill.path,
      commit: skill.commit,
      visibility: skill.visibility,
    })),
    [
      {
        name: "private-audit",
        repo: PRIVATE_REPO,
        path: "skills/private-audit",
        commit: COMMIT_D,
        visibility: "private",
      },
    ],
  );
  assert.equal(savedReview.unknownVisibilitySkills.length, 0);
  assert.deepEqual(savedReview.nonPortableServers, [
    {
      server: SHARED_SERVER,
      originKind: "missing",
      portableOrigin: false,
      affectedTools: ["check_links", "check_headers"],
    },
  ]);

  const skillWarning = savedReview.warnings.find(
    (warning) => warning.code === "private_repository_skill",
  );
  assert.ok(skillWarning);
  assert.equal(skillWarning.skillName, "private-audit");
  assert.equal(skillWarning.path, "skills/private-audit");
  assert.match(skillWarning.message, /private-audit/);
  assert.match(skillWarning.message, /skills\/private-audit/);
  assert.match(skillWarning.message, /private/i);

  const serverWarning = savedReview.warnings.find(
    (warning) => warning.code === "non_portable_server_origin",
  );
  assert.ok(serverWarning);
  assert.equal(serverWarning.server, SHARED_SERVER);
  assert.equal(serverWarning.originKind, "missing");
  assert.deepEqual(serverWarning.affectedTools, [
    "check_links",
    "check_headers",
  ]);
  assert.match(serverWarning.message, /audit-tools/);
  assert.match(serverWarning.message, /check_links/);
  assert.match(serverWarning.message, /check_headers/);

  // Same-name imported copy and unrelated belt stay clear with no crossed warnings.
  const importedReview = results[1].review;
  assert.equal(importedReview.status, "clear");
  assert.equal(importedReview.entryOrigin, "imported");
  assert.equal(importedReview.warnings.length, 0);
  assert.equal(importedReview.privateSkills.length, 0);
  assert.equal(importedReview.nonPortableServers.length, 0);

  const unrelatedReview = results[2].review;
  assert.equal(unrelatedReview.status, "clear");
  assert.equal(unrelatedReview.entryId, "saved-unrelated");
  assert.equal(unrelatedReview.warnings.length, 0);
  assert.equal(unrelatedReview.privateSkills.length, 0);
  assert.equal(unrelatedReview.nonPortableServers.length, 0);

  // Inputs remain untouched after reconciliation and review.
  assert.deepEqual(selected, selectedSnapshot);
  assert.deepEqual(currentEntries, listingSnapshot);
});

test("reordered selections preserve request order and produce identical per-entry reviews", async () => {
  const { savedOriginal, savedRevised, importedCopy, unrelatedBelt } =
    buildFixtures();
  const visibility = {
    [PUBLIC_REPO]: "public",
    [PRIVATE_REPO]: "private",
  };
  const currentEntries = [savedRevised, importedCopy, unrelatedBelt];

  const orders = [
    [savedOriginal, importedCopy, unrelatedBelt],
    [unrelatedBelt, savedOriginal, importedCopy],
    [importedCopy, unrelatedBelt, savedOriginal],
  ];

  let baselineById = null;
  for (const selected of orders) {
    const results = await reopenAndReview(selected, currentEntries, visibility);
    assert.deepEqual(
      results.map((item) => item.entry.id),
      selected.map((item) => item.id),
    );
    const byId = new Map(results.map((item) => [item.entry.id, item.review]));
    if (!baselineById) {
      baselineById = byId;
      continue;
    }
    for (const [id, baselineReview] of baselineById.entries()) {
      assert.deepEqual(byId.get(id), baselineReview);
    }
  }
});

test("unknown visibility flags only the revised skill while keeping other copies clear across reordered batches", async () => {
  const { savedOriginal, savedRevised, importedCopy, unrelatedBelt } =
    buildFixtures();
  const currentEntries = [importedCopy, savedRevised, unrelatedBelt];

  const visibilityCases = [
    {
      label: "explicit unknown",
      facts: {
        [PUBLIC_REPO]: "public",
        [PRIVATE_REPO]: "unknown",
      },
    },
    {
      label: "omitted repository fact",
      facts: {
        [PUBLIC_REPO]: "public",
      },
    },
  ];

  const orders = [
    [savedOriginal, importedCopy, unrelatedBelt],
    [importedCopy, unrelatedBelt, savedOriginal],
  ];

  for (const { label, facts } of visibilityCases) {
    let baselineSavedReview = null;
    for (const selected of orders) {
      const results = await reopenAndReview(selected, currentEntries, facts);
      const byId = new Map(results.map((item) => [item.entry.id, item.review]));

      const savedReview = byId.get("saved-shared");
      assert.ok(savedReview, label);
      assert.equal(savedReview.status, "warnings", label);
      assert.equal(savedReview.privateSkills.length, 0, label);
      assert.equal(savedReview.unknownVisibilitySkills.length, 1, label);
      assert.deepEqual(
        savedReview.unknownVisibilitySkills[0],
        {
          name: "private-audit",
          repo: PRIVATE_REPO,
          path: "skills/private-audit",
          commit: COMMIT_D,
          visibility: "unknown",
        },
        label,
      );
      assert.equal(savedReview.warnings.length, 2, label);

      const unknownWarning = savedReview.warnings.find(
        (warning) => warning.code === "unknown_repository_visibility",
      );
      assert.ok(unknownWarning, label);
      assert.equal(unknownWarning.skillName, "private-audit", label);
      assert.equal(unknownWarning.path, "skills/private-audit", label);
      assert.equal(unknownWarning.visibility, "unknown", label);
      assert.match(unknownWarning.message, /private-audit/);
      assert.match(unknownWarning.message, /skills\/private-audit/);
      assert.match(unknownWarning.message, /unknown/i);

      const serverWarning = savedReview.warnings.find(
        (warning) => warning.code === "non_portable_server_origin",
      );
      assert.ok(serverWarning, label);
      assert.equal(serverWarning.server, SHARED_SERVER, label);
      assert.deepEqual(
        serverWarning.affectedTools,
        ["check_links", "check_headers"],
        label,
      );

      if (!baselineSavedReview) {
        baselineSavedReview = savedReview;
      } else {
        assert.deepEqual(savedReview, baselineSavedReview, label);
      }

      const importedReview = byId.get("imported-shared");
      assert.ok(importedReview, label);
      assert.equal(importedReview.status, "clear", label);
      assert.equal(importedReview.warnings.length, 0, label);

      const unrelatedReview = byId.get("saved-unrelated");
      assert.ok(unrelatedReview, label);
      assert.equal(unrelatedReview.status, "clear", label);
      assert.equal(unrelatedReview.warnings.length, 0, label);
    }
  }
});
