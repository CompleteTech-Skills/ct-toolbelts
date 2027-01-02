import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import {
  returnReviewedExportSelection,
  startExportWarningRevisionReview,
} from "../packages/picker/src/export-warning-revision-return.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const BELT_NAME = "mixed-export-check";
const BELT_VERSION = "1.0.0";

const REPO_ALPHA = "github.com/example-org/alpha-skills";
const REPO_BETA = "github.com/example-org/beta-skills";
const PATH_ALPHA = "skills/alpha-check";
const PATH_BETA = "skills/beta-docs";

const SKILL_ALPHA_NAME = "alpha-check";
const SKILL_BETA_NAME = "beta-docs";

const COMMIT_A = "a".repeat(40);
const COMMIT_B_OLD = "b".repeat(40);
const COMMIT_B_NEW = "c".repeat(40);

const LOCAL_SERVER_NAME = "local-helper";
const PORTABLE_SERVER_NAME = "portable-tools";
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

const INITIAL_VISIBILITY = Object.freeze({
  [REPO_ALPHA]: "private",
  [REPO_BETA]: "private",
});

const REFRESHED_VISIBILITY = Object.freeze({
  [REPO_ALPHA]: "public",
  [REPO_BETA]: "private",
});

const ALLOWED_BELT_EXPORT_FIELDS = new Set([
  "format_version",
  "name",
  "version",
  "description",
  "license",
  "tasks",
  "category",
  "items",
]);

const ALLOWED_SKILL_EXPORT_FIELDS = new Set([
  "kind",
  "name",
  "repo",
  "path",
  "commit",
  "found_on",
]);

const ALLOWED_TOOL_SERVER_EXPORT_FIELDS = new Set([
  "kind",
  "server",
  "package",
  "url",
  "tools",
]);

const ALLOWED_TOOL_EXPORT_FIELDS = new Set(["name", "fingerprint"]);

const LOCAL_REVIEW_STATE_FIELDS = [
  "repositoryVisibility",
  "preflight",
  "previousPreflight",
  "currentPreflight",
  "warnings",
  "changes",
  "affectedItems",
  "entryId",
  "entryOrigin",
  "entryRevision",
  "storedAt",
  "id",
  "origin",
  "completed",
  "actions",
  "exported",
  "status",
  "summary",
  "selection",
  "visibility",
];

function buildItems({ commitBeta = COMMIT_B_OLD, reverse = false } = {}) {
  const items = [
    {
      kind: "skill",
      name: SKILL_ALPHA_NAME,
      repo: REPO_ALPHA,
      path: PATH_ALPHA,
      commit: COMMIT_A,
    },
    {
      kind: "tool",
      server: LOCAL_SERVER_NAME,
      tools: [
        { name: "scan_files", fingerprint: FP_1 },
        { name: "lint_links", fingerprint: FP_2 },
      ],
    },
    {
      kind: "skill",
      name: SKILL_BETA_NAME,
      repo: REPO_BETA,
      path: PATH_BETA,
      commit: commitBeta,
    },
    {
      kind: "tool",
      server: PORTABLE_SERVER_NAME,
      package: "npm:@example-org/portable-tools@1.0.0",
      tools: [{ name: "check_status", fingerprint: FP_3 }],
    },
  ];
  return reverse ? [...items].reverse() : items;
}

function buildBelt(options = {}) {
  return {
    format_version: 1,
    name: BELT_NAME,
    version: BELT_VERSION,
    items: buildItems(options),
  };
}

function serializeBelt(belt) {
  return `${JSON.stringify(belt, null, 2)}\n`;
}

function parseLocalBelt(text) {
  const parsed = readBelt(text, "local");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    throw new Error(
      `expected valid local belt: ${JSON.stringify(parsed.problems)}`,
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
    belt: parseLocalBelt(entry.text),
  };
}

function renderedLineForItem(rendered, itemPosition) {
  const line = rendered
    .match(/<p(?:\s[^>]*)?>.*?<\/p>/gs)
    ?.find((candidate) => candidate.includes(`Belt item ${itemPosition}:`));
  assert.ok(line, `expected rendered line for belt item ${itemPosition}`);
  return line;
}

function extractAllowedExportBelt(belt) {
  const out = {};
  for (const key of Object.keys(belt)) {
    if (!ALLOWED_BELT_EXPORT_FIELDS.has(key)) continue;
    if (key !== "items") {
      out[key] = belt[key];
      continue;
    }
    out.items = belt.items.map((item) => {
      if (item.kind === "skill") {
        const skill = {};
        for (const field of Object.keys(item)) {
          if (ALLOWED_SKILL_EXPORT_FIELDS.has(field)) {
            skill[field] = item[field];
          }
        }
        return skill;
      }
      const server = {};
      for (const field of Object.keys(item)) {
        if (!ALLOWED_TOOL_SERVER_EXPORT_FIELDS.has(field)) continue;
        if (field === "tools") {
          server.tools = item.tools.map((tool) => {
            const entry = {};
            for (const toolField of Object.keys(tool)) {
              if (ALLOWED_TOOL_EXPORT_FIELDS.has(toolField)) {
                entry[toolField] = tool[toolField];
              }
            }
            return entry;
          });
        } else {
          server[field] = item[field];
        }
      }
      return server;
    });
  }
  return out;
}

function assertOnlyAllowedExportFields(candidate) {
  for (const key of Object.keys(candidate)) {
    assert.ok(
      ALLOWED_BELT_EXPORT_FIELDS.has(key),
      `unexpected top-level export field: ${key}`,
    );
  }
  for (const field of LOCAL_REVIEW_STATE_FIELDS) {
    assert.equal(
      Object.hasOwn(candidate, field),
      false,
      `local review state field leaked at top level: ${field}`,
    );
  }
  for (const item of candidate.items) {
    const allowed =
      item.kind === "skill"
        ? ALLOWED_SKILL_EXPORT_FIELDS
        : ALLOWED_TOOL_SERVER_EXPORT_FIELDS;
    for (const key of Object.keys(item)) {
      assert.ok(allowed.has(key), `unexpected item export field: ${key}`);
    }
    for (const field of LOCAL_REVIEW_STATE_FIELDS) {
      assert.equal(
        Object.hasOwn(item, field),
        false,
        `local review state field leaked in item: ${field}`,
      );
    }
    if (item.kind === "tool") {
      for (const tool of item.tools) {
        for (const key of Object.keys(tool)) {
          assert.ok(
            ALLOWED_TOOL_EXPORT_FIELDS.has(key),
            `unexpected tool export field: ${key}`,
          );
        }
        for (const field of LOCAL_REVIEW_STATE_FIELDS) {
          assert.equal(
            Object.hasOwn(tool, field),
            false,
            `local review state field leaked in tool: ${field}`,
          );
        }
      }
    }
  }
}

async function makeTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "export-return-vis-pin-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

test("returnReviewedExportSelection distinguishes facts alone, pin swap alone, and both changes together", async (t) => {
  const root = await makeTempRoot(t);
  const library = openLibrary(root);

  const initialBelt = buildBelt();
  const initialText = serializeBelt(initialBelt);
  const stored = await library.put(initialText, "saved");
  assert.equal(stored.status, "stored");

  const started = startExportWarningRevisionReview(
    stored.entry,
    INITIAL_VISIBILITY,
  );
  assert.equal(started.ok, true);
  assert.equal(started.review.preflight.warnings.length, 3);

  const initialSelected = toSelectedEntry(stored.entry);

  // Baseline: no changes completes return with original warning positions.
  const unchanged = await returnReviewedExportSelection(
    started.review,
    library,
  );
  assert.equal(unchanged.status, "completed");
  assert.equal(unchanged.completed, true);
  assert.equal(unchanged.exported, false);
  assert.deepEqual(unchanged.changes, {
    version: false,
    origin: false,
    text: false,
    visibility: false,
    revision: false,
  });
  assert.deepEqual(unchanged.affectedItems, []);
  assert.equal(unchanged.warnings.length, 3);

  const unchangedLocated = locateExportWarningsInSelectedBelt(
    unchanged.selection.preflight,
    initialSelected,
  );
  assert.equal(unchangedLocated.status, "matched");
  assert.deepEqual(
    unchangedLocated.locations.map((loc) => loc.itemPosition),
    [1, 2, 3],
  );

  // Change 1: facts alone (visibility refreshed, saved text unchanged).
  const factsOnly = await returnReviewedExportSelection(
    started.review,
    library,
    { repositoryVisibility: REFRESHED_VISIBILITY },
  );
  assert.equal(factsOnly.status, "re-review-required");
  assert.equal(factsOnly.completed, false);
  assert.equal(factsOnly.selection, null);
  assert.equal(factsOnly.exported, false);
  assert.deepEqual(factsOnly.actions, ["review-again", "cancel"]);
  assert.deepEqual(factsOnly.changes, {
    version: false,
    origin: false,
    text: false,
    visibility: true,
    revision: false,
  });
  assert.deepEqual(
    factsOnly.affectedItems.map((item) => ({
      kind: item.kind,
      name: item.name,
      reasons: item.reasons,
      previousVisibility: item.previousVisibility,
      currentVisibility: item.currentVisibility,
      warningCodes: item.warningCodes,
    })),
    [
      {
        kind: "skill",
        name: SKILL_ALPHA_NAME,
        reasons: ["visibility_changed"],
        previousVisibility: "private",
        currentVisibility: "public",
        warningCodes: [],
      },
    ],
  );
  assert.equal(factsOnly.warnings.length, 2);

  const factsLocated = locateExportWarningsInSelectedBelt(
    factsOnly.currentPreflight,
    initialSelected,
  );
  assert.equal(factsLocated.status, "matched");
  assert.equal(
    factsLocated.entryRevision,
    factsOnly.currentPreflight.entryRevision,
  );
  assert.deepEqual(
    factsLocated.locations.map((loc) => [loc.itemPosition, loc.warning.code]),
    [
      [2, "non_portable_server_origin"],
      [3, "private_repository_skill"],
    ],
  );
  assert.deepEqual(crosscheckExportPins(initialBelt, initialSelected.belt), {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: [LOCAL_SERVER_NAME],
  });

  // Swap the beta skill commit pin under the unchanged display name.
  const updatedBelt = buildBelt({ commitBeta: COMMIT_B_NEW });
  const updatedText = serializeBelt(updatedBelt);
  const replaced = await library.replaceIfUnchanged(
    stored.entry.id,
    initialText,
    updatedText,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  assert.equal(replaced.entry.id, stored.entry.id);
  assert.equal(replaced.entry.name, stored.entry.name);
  assert.equal(replaced.entry.version, stored.entry.version);

  const updatedSelected = toSelectedEntry(replaced.entry);

  // Change 2: text alone (new pin under unchanged display name, initial facts).
  const textOnly = await returnReviewedExportSelection(
    started.review,
    library,
    { repositoryVisibility: INITIAL_VISIBILITY },
  );
  assert.equal(textOnly.status, "re-review-required");
  assert.equal(textOnly.completed, false);
  assert.equal(textOnly.selection, null);
  assert.equal(textOnly.exported, false);
  assert.deepEqual(textOnly.actions, ["review-again", "cancel"]);
  assert.deepEqual(textOnly.changes, {
    version: false,
    origin: false,
    text: true,
    visibility: false,
    revision: true,
  });
  assert.deepEqual(
    textOnly.affectedItems.map((item) => ({
      kind: item.kind,
      name: item.name,
      commit: item.commit,
      reasons: item.reasons,
      previousVisibility: item.previousVisibility,
      currentVisibility: item.currentVisibility,
      warningCodes: item.warningCodes,
    })),
    [
      {
        kind: "skill",
        name: SKILL_BETA_NAME,
        commit: COMMIT_B_NEW,
        reasons: ["commit_changed"],
        previousVisibility: "private",
        currentVisibility: "private",
        warningCodes: ["private_repository_skill"],
      },
    ],
  );
  assert.equal(textOnly.warnings.length, 3);
  assert.deepEqual(crosscheckExportPins(initialBelt, updatedBelt), {
    matches: false,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [{ repo: REPO_BETA, path: PATH_BETA }],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: [LOCAL_SERVER_NAME],
  });

  const textStale = locateExportWarningsInSelectedBelt(
    textOnly.previousPreflight,
    updatedSelected,
  );
  assert.equal(textStale.status, "stale");
  assert.deepEqual(textStale.locations, []);
  assert.doesNotMatch(
    renderPage(renderExportWarningItemLocations(textStale)),
    /Belt item [1-4]/,
  );

  const textLocated = locateExportWarningsInSelectedBelt(
    textOnly.currentPreflight,
    updatedSelected,
  );
  assert.equal(textLocated.status, "matched");
  assert.deepEqual(
    textLocated.locations.map((loc) => [
      loc.itemPosition,
      loc.skill?.pin ?? null,
    ]),
    [
      [1, COMMIT_A],
      [2, null],
      [3, COMMIT_B_NEW],
    ],
  );

  // Change 3: both changes together (refreshed visibility and new pin).
  const bothChanged = await returnReviewedExportSelection(
    started.review,
    library,
    { repositoryVisibility: REFRESHED_VISIBILITY },
  );
  assert.equal(bothChanged.status, "re-review-required");
  assert.equal(bothChanged.completed, false);
  assert.equal(bothChanged.selection, null);
  assert.equal(bothChanged.exported, false);
  assert.deepEqual(bothChanged.actions, ["review-again", "cancel"]);
  assert.deepEqual(bothChanged.changes, {
    version: false,
    origin: false,
    text: true,
    visibility: true,
    revision: true,
  });
  assert.deepEqual(
    bothChanged.affectedItems.map((item) => ({
      kind: item.kind,
      name: item.name,
      reasons: item.reasons,
      previousVisibility: item.previousVisibility,
      currentVisibility: item.currentVisibility,
      warningCodes: item.warningCodes,
    })),
    [
      {
        kind: "skill",
        name: SKILL_ALPHA_NAME,
        reasons: ["visibility_changed"],
        previousVisibility: "private",
        currentVisibility: "public",
        warningCodes: [],
      },
      {
        kind: "skill",
        name: SKILL_BETA_NAME,
        reasons: ["commit_changed"],
        previousVisibility: "private",
        currentVisibility: "private",
        warningCodes: ["private_repository_skill"],
      },
    ],
  );
  assert.equal(bothChanged.warnings.length, 2);

  const bothStale = locateExportWarningsInSelectedBelt(
    bothChanged.previousPreflight,
    updatedSelected,
  );
  assert.equal(bothStale.status, "stale");
  assert.deepEqual(bothStale.locations, []);

  const bothLocated = locateExportWarningsInSelectedBelt(
    bothChanged.currentPreflight,
    updatedSelected,
  );
  assert.equal(bothLocated.status, "matched");
  assert.equal(
    bothLocated.entryRevision,
    bothChanged.currentPreflight.entryRevision,
  );
  assert.deepEqual(
    bothLocated.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.skill?.pin ?? null,
      loc.affectedToolPositions,
    ]),
    [
      [2, "non_portable_server_origin", null, [1, 2]],
      [3, "private_repository_skill", COMMIT_B_NEW, []],
    ],
  );

  const renderedBoth = renderPage(
    renderExportWarningItemLocations(bothLocated),
  );
  const localLine = renderedLineForItem(renderedBoth, 2);
  assert.match(localLine, /local-helper/);
  assert.match(localLine, /Affected tool positions: 1, 2\./);
  const betaLine = renderedLineForItem(renderedBoth, 3);
  assert.match(betaLine, /beta-docs/);
  assert.ok(betaLine.includes(COMMIT_B_NEW));
  assert.match(betaLine, /visibility: private/);
  assert.doesNotMatch(renderedBoth, /portable-tools/);
  assert.doesNotMatch(renderedBoth, /alpha-check/);
});

test("reordered belt with new pin and refreshed visibility binds each displayed warning to the reviewed revision", async (t) => {
  const root = await makeTempRoot(t);
  const library = openLibrary(root);

  const initialBelt = buildBelt();
  const initialText = serializeBelt(initialBelt);
  const stored = await library.put(initialText, "saved");
  assert.equal(stored.status, "stored");

  const started = startExportWarningRevisionReview(
    stored.entry,
    INITIAL_VISIBILITY,
  );
  assert.equal(started.ok, true);

  const updatedOrderBelt = buildBelt({ commitBeta: COMMIT_B_NEW });
  const reorderedBelt = buildBelt({ commitBeta: COMMIT_B_NEW, reverse: true });
  const replaced = await library.replaceIfUnchanged(
    stored.entry.id,
    initialText,
    serializeBelt(reorderedBelt),
    "saved",
  );
  assert.equal(replaced.status, "stored");

  const result = await returnReviewedExportSelection(started.review, library, {
    repositoryVisibility: REFRESHED_VISIBILITY,
  });
  assert.equal(result.status, "re-review-required");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(result.exported, false);
  assert.deepEqual(result.changes, {
    version: false,
    origin: false,
    text: true,
    visibility: true,
    revision: true,
  });

  // Pin crosscheck sees the swapped commit from initial, and ignores reorder alone.
  assert.deepEqual(crosscheckExportPins(initialBelt, reorderedBelt), {
    matches: false,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [{ repo: REPO_BETA, path: PATH_BETA }],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: [LOCAL_SERVER_NAME],
  });
  assert.deepEqual(crosscheckExportPins(updatedOrderBelt, reorderedBelt), {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: [LOCAL_SERVER_NAME],
  });

  const reorderedSelected = toSelectedEntry(replaced.entry);

  // Previous review warnings must be rejected as stale against the reordered belt.
  const stale = locateExportWarningsInSelectedBelt(
    result.previousPreflight,
    reorderedSelected,
  );
  assert.equal(stale.status, "stale");
  assert.deepEqual(stale.locations, []);
  assert.doesNotMatch(
    renderPage(renderExportWarningItemLocations(stale)),
    /Belt item [1-4]/,
  );

  // Current review warnings match the reordered positions (portable=1, beta=2, local=3, alpha=4).
  const relocated = locateExportWarningsInSelectedBelt(
    result.currentPreflight,
    reorderedSelected,
  );
  assert.equal(relocated.status, "matched");
  assert.equal(relocated.entryRevision, result.currentPreflight.entryRevision);
  assert.deepEqual(
    relocated.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.skill?.pin ?? null,
      loc.affectedToolPositions,
    ]),
    [
      [2, "private_repository_skill", COMMIT_B_NEW, []],
      [3, "non_portable_server_origin", null, [1, 2]],
    ],
  );

  const rendered = renderPage(renderExportWarningItemLocations(relocated));
  const betaLine = renderedLineForItem(rendered, 2);
  assert.match(betaLine, /beta-docs/);
  assert.ok(betaLine.includes(COMMIT_B_NEW));
  assert.match(betaLine, /visibility: private/);
  const localLine = renderedLineForItem(rendered, 3);
  assert.match(localLine, /local-helper/);
  assert.match(localLine, /Affected tool positions: 1, 2\./);
});

test("fresh review completes on the updated revision and allowed export fields exclude local review state", async (t) => {
  const root = await makeTempRoot(t);
  const library = openLibrary(root);

  const updatedBelt = buildBelt({ commitBeta: COMMIT_B_NEW });
  const stored = await library.put(serializeBelt(updatedBelt), "saved");
  assert.equal(stored.status, "stored");

  const freshReview = startExportWarningRevisionReview(
    stored.entry,
    REFRESHED_VISIBILITY,
  );
  assert.equal(freshReview.ok, true);

  const completed = await returnReviewedExportSelection(
    freshReview.review,
    library,
    { repositoryVisibility: REFRESHED_VISIBILITY },
  );
  assert.equal(completed.status, "completed");
  assert.equal(completed.completed, true);
  assert.equal(completed.exported, false);
  assert.equal(completed.selection.exported, false);
  assert.deepEqual(completed.changes, {
    version: false,
    origin: false,
    text: false,
    visibility: false,
    revision: false,
  });
  assert.deepEqual(completed.affectedItems, []);
  assert.equal(completed.warnings.length, 2);

  const freshSelected = toSelectedEntry(completed.selection.entry);
  const located = locateExportWarningsInSelectedBelt(
    completed.selection.preflight,
    freshSelected,
  );
  assert.equal(located.status, "matched");
  assert.equal(
    located.entryRevision,
    completed.selection.preflight.entryRevision,
  );
  assert.deepEqual(
    located.locations.map((loc) => [loc.itemPosition, loc.warning.code]),
    [
      [2, "non_portable_server_origin"],
      [3, "private_repository_skill"],
    ],
  );

  // Build export strictly from allowed belt fields and confirm local review state stays out.
  const exportedBelt = extractAllowedExportBelt(freshSelected.belt);
  assertOnlyAllowedExportFields(exportedBelt);

  const exportedText = serializeBelt(exportedBelt);
  for (const field of LOCAL_REVIEW_STATE_FIELDS) {
    assert.equal(
      exportedText.includes(`"${field}"`),
      false,
      `serialized export must not include local review field "${field}"`,
    );
  }

  const reparsed = parseLocalBelt(exportedText);
  assert.deepEqual(crosscheckExportPins(freshSelected.belt, reparsed), {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: [LOCAL_SERVER_NAME],
  });
});
