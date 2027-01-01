import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
} from "../packages/picker/src/export-portability-preflight.ts";
import { compareExportVisibilityCorrections } from "../packages/picker/src/export-visibility-corrections.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_ALPHA = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_BETA = "fedcba9876543210fedcba9876543210fedcba98";
const FP_ONE = `sha256:${"a".repeat(64)}`;
const FP_TWO = `sha256:${"b".repeat(64)}`;

const SKILL_ALPHA = {
  name: "release-check",
  repo: "github.com/example-org/release-check-public-name",
  path: "skills/release-check-alpha",
  commit: COMMIT_ALPHA,
};

const SKILL_BETA = {
  name: "release-check-notes",
  repo: "github.com/example-org/release-check-private-name",
  path: "skills/release-check-beta",
  commit: COMMIT_BETA,
};

const LOCAL_SERVER = {
  server: "local-audit",
  tools: [
    { name: "scan_draft", fingerprint: FP_ONE },
    { name: "check_notes", fingerprint: FP_TWO },
  ],
};

function renderSkillYaml(skill, indent = "  ") {
  return [
    `${indent}- kind: skill`,
    `${indent}  name: ${skill.name}`,
    `${indent}  repo: ${skill.repo}`,
    `${indent}  path: ${skill.path}`,
    `${indent}  commit: ${skill.commit}`,
  ].join("\n");
}

function renderLocalServerYaml(server, indent = "  ") {
  const toolLines = server.tools.flatMap((tool) => [
    `${indent}      - name: ${tool.name}`,
    `${indent}        fingerprint: ${tool.fingerprint}`,
  ]);
  return [
    `${indent}- kind: tool`,
    `${indent}  server: ${server.server}`,
    `${indent}  tools:`,
    ...toolLines,
  ].join("\n");
}

function buildCompactBeltYaml() {
  return [
    "format_version: 1",
    "name: review-order-belt",
    "version: 1.0.0",
    "items:",
    renderSkillYaml(SKILL_ALPHA),
    renderLocalServerYaml(LOCAL_SERVER),
    renderSkillYaml(SKILL_BETA),
    "",
  ].join("\n");
}

function buildReorderedSpacedBeltYaml(lineEnding = "\n") {
  return [
    "format_version: 1",
    "",
    "name: review-order-belt",
    "version: 1.0.0",
    "",
    "items:",
    "",
    renderSkillYaml(SKILL_BETA),
    "",
    "",
    renderLocalServerYaml(LOCAL_SERVER),
    "",
    "",
    renderSkillYaml(SKILL_ALPHA),
    "",
  ].join(lineEnding);
}

function findLineNumber(text, exactFieldLine) {
  const lines = text.split(/\r?\n/);
  const matches = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].trim() === exactFieldLine) {
      matches.push(index + 1);
    }
  }
  assert.equal(
    matches.length,
    1,
    `expected exactly one line matching ${JSON.stringify(exactFieldLine)}`,
  );
  return matches[0];
}

function toSelectedEntry(storedEntry) {
  const parsed = readBelt(storedEntry.text, storedEntry.origin);
  assert.equal(parsed.ok, true, "stored library copy must remain valid");
  return {
    id: storedEntry.id,
    origin: storedEntry.origin,
    name: storedEntry.name,
    version: storedEntry.version,
    storedAt: storedEntry.storedAt,
    belt: parsed.belt,
  };
}

async function createTempLibrary(t) {
  const rawRoot = await mkdtemp(join(tmpdir(), "ct-export-warning-lines-"));
  const root = await realpath(rawRoot);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  let tick = 0;
  return openBeltLibrary({
    root,
    read: readBelt,
    now: () => new Date(Date.parse("2026-12-30T10:00:00.000Z") + tick++ * 1000),
  });
}

test("reordering skills, changing source spacing, and correcting one exact visibility reference keeps warnings aligned to the selected copy", async (t) => {
  const library = await createTempLibrary(t);
  const initialText = buildCompactBeltYaml();
  const initialPut = await library.put(initialText, "saved");
  assert.equal(initialPut.status, "stored");

  const initialStored = await library.get(initialPut.entry.id);
  assert.ok(initialStored);
  const initialSelected = toSelectedEntry(initialStored);

  const initialVisibility = {
    [SKILL_ALPHA.repo]: "private",
    [SKILL_BETA.repo]: "private",
  };
  const initialReview = reviewExportPortability({
    entry: initialSelected,
    repositoryVisibility: initialVisibility,
  });
  const initialLocations = locateExportWarningsInSelectedBelt(
    initialReview,
    initialSelected,
  );
  assert.equal(initialLocations.status, "matched");
  assert.deepEqual(
    initialLocations.locations.map((loc) => loc.itemPosition),
    [1, 2, 3],
  );
  assert.equal(
    findLineNumber(initialStored.text, `path: ${SKILL_ALPHA.path}`),
    8,
  );
  assert.equal(
    findLineNumber(initialStored.text, `server: ${LOCAL_SERVER.server}`),
    11,
  );
  assert.equal(
    findLineNumber(initialStored.text, `path: ${SKILL_BETA.path}`),
    20,
  );

  // Reorder skills, add blank lines and CRLF endings, and replace the library copy.
  const editedText = buildReorderedSpacedBeltYaml("\r\n");
  const replaced = await library.replaceIfUnchanged(
    initialStored.id,
    initialStored.text,
    editedText,
    "saved",
  );
  assert.equal(replaced.status, "stored");

  const editedStored = await library.get(initialStored.id);
  assert.ok(editedStored);
  const editedSelected = toSelectedEntry(editedStored);

  // Stale selection control: the old review must not produce locations or a
  // comparable visibility diff against the reordered copy.
  const staleLocations = locateExportWarningsInSelectedBelt(
    initialReview,
    editedSelected,
  );
  assert.equal(staleLocations.status, "stale");
  assert.deepEqual(staleLocations.locations, []);
  assert.equal(staleLocations.readOnly, true);
  assert.equal(staleLocations.exported, false);
  const stalePage = renderPage(
    renderExportWarningItemLocations(staleLocations),
  );
  assert.doesNotMatch(stalePage, /Belt item [1-3]/);

  // Rebuild both baseline and corrected reviews against the selected edited copy.
  const baselineOnEdited = reviewExportPortability({
    entry: editedSelected,
    repositoryVisibility: initialVisibility,
  });
  const crossRevisionDiff = compareExportVisibilityCorrections(
    initialReview,
    baselineOnEdited,
  );
  assert.equal(crossRevisionDiff.status, "unavailable");
  assert.equal(crossRevisionDiff.reason, "different_entry_revision");
  assert.deepEqual(crossRevisionDiff.newlyPrivateRepositories, []);
  assert.deepEqual(crossRevisionDiff.unresolvedRepositories, []);
  assert.deepEqual(crossRevisionDiff.nowPublicRepositories, []);
  assert.equal(crossRevisionDiff.exported, false);
  assert.equal(crossRevisionDiff.contactedRepositories, false);

  // Correct only SKILL_ALPHA's exact repository reference to public; SKILL_BETA remains private.
  const correctedVisibility = {
    [SKILL_ALPHA.repo]: "public",
    [SKILL_BETA.repo]: "private",
  };
  const correctedOnEdited = reviewExportPortability({
    entry: editedSelected,
    repositoryVisibility: correctedVisibility,
  });

  const correctionDiff = compareExportVisibilityCorrections(
    baselineOnEdited,
    correctedOnEdited,
  );
  assert.equal(correctionDiff.status, "comparable");
  assert.equal(correctionDiff.reason, null);
  assert.equal(correctionDiff.previousRevision, baselineOnEdited.entryRevision);
  assert.equal(correctionDiff.currentRevision, correctedOnEdited.entryRevision);
  assert.deepEqual(correctionDiff.newlyPrivateRepositories, []);
  assert.deepEqual(correctionDiff.unresolvedRepositories, []);
  assert.deepEqual(
    correctionDiff.nowPublicRepositories.map((group) => ({
      repo: group.repo,
      previousVisibility: group.previousVisibility,
      currentVisibility: group.currentVisibility,
      skills: group.skills,
    })),
    [
      {
        repo: SKILL_ALPHA.repo,
        previousVisibility: "private",
        currentVisibility: "public",
        skills: [
          {
            name: SKILL_ALPHA.name,
            path: SKILL_ALPHA.path,
            commit: SKILL_ALPHA.commit,
          },
        ],
      },
    ],
  );
  assert.equal(correctionDiff.exported, false);
  assert.equal(correctionDiff.contactedRepositories, false);

  // Resolved warning for SKILL_ALPHA is gone; SKILL_BETA and local-audit remain.
  assert.equal(
    correctedOnEdited.warnings.some(
      (warning) =>
        warning.code !== "non_portable_server_origin" &&
        warning.repo === SKILL_ALPHA.repo,
    ),
    false,
  );
  assert.equal(correctedOnEdited.warnings.length, 2);

  // Check warning names, item positions, and shifted line destinations against the stored text.
  const editedLocations = locateExportWarningsInSelectedBelt(
    correctedOnEdited,
    editedSelected,
  );
  assert.equal(editedLocations.status, "matched");
  assert.equal(editedLocations.readOnly, true);
  assert.equal(editedLocations.exported, false);
  assert.deepEqual(
    editedLocations.locations.map((loc) => ({
      itemPosition: loc.itemPosition,
      code: loc.warning.code,
      label:
        loc.warning.code === "non_portable_server_origin"
          ? loc.warning.server
          : loc.warning.skillName,
      folder: loc.skill?.folder ?? null,
      pin: loc.skill?.pin ?? null,
      visibility: loc.skill?.visibility ?? null,
      affectedToolPositions: loc.affectedToolPositions,
    })),
    [
      {
        itemPosition: 1,
        code: "private_repository_skill",
        label: SKILL_BETA.name,
        folder: SKILL_BETA.path,
        pin: SKILL_BETA.commit,
        visibility: "private",
        affectedToolPositions: [],
      },
      {
        itemPosition: 2,
        code: "non_portable_server_origin",
        label: LOCAL_SERVER.server,
        folder: null,
        pin: null,
        visibility: null,
        affectedToolPositions: [1, 2],
      },
    ],
  );

  // Line destinations moved after both reordering and extra blank lines.
  const betaPathLine = findLineNumber(
    editedStored.text,
    `path: ${SKILL_BETA.path}`,
  );
  const serverLine = findLineNumber(
    editedStored.text,
    `server: ${LOCAL_SERVER.server}`,
  );
  const alphaPathLine = findLineNumber(
    editedStored.text,
    `path: ${SKILL_ALPHA.path}`,
  );
  assert.ok(betaPathLine < serverLine && serverLine < alphaPathLine);
  assert.notEqual(
    betaPathLine,
    findLineNumber(initialStored.text, `path: ${SKILL_BETA.path}`),
  );
  assert.notEqual(
    serverLine,
    findLineNumber(initialStored.text, `server: ${LOCAL_SERVER.server}`),
  );

  const editedPage = renderPage(
    renderExportWarningItemLocations(editedLocations),
  );
  assert.match(editedPage, /Belt item 1:/);
  assert.match(editedPage, new RegExp(SKILL_BETA.name));
  assert.match(editedPage, new RegExp(SKILL_BETA.path));
  assert.match(editedPage, new RegExp(SKILL_BETA.commit));
  assert.match(editedPage, /visibility: private/);
  assert.match(editedPage, /Belt item 2:/);
  assert.match(editedPage, new RegExp(LOCAL_SERVER.server));
  assert.match(editedPage, /Affected tool positions: 1, 2/);
  assert.doesNotMatch(editedPage, new RegExp(SKILL_ALPHA.path));
  assert.doesNotMatch(editedPage, /Belt item 3:/);

  // Exported field list on the stored parsed belt items is untouched.
  for (const item of editedSelected.belt.items) {
    if (item.kind === "skill") {
      assert.deepEqual(Object.keys(item).sort(), [
        "commit",
        "kind",
        "name",
        "path",
        "repo",
      ]);
    } else {
      assert.deepEqual(Object.keys(item).sort(), ["kind", "server", "tools"]);
    }
  }
});

test("visibility is never inferred from skill names or repository names", async (t) => {
  const library = await createTempLibrary(t);
  const putResult = await library.put(buildReorderedSpacedBeltYaml(), "saved");
  assert.equal(putResult.status, "stored");
  const selected = toSelectedEntry(putResult.entry);

  // Keying by skill name instead of exact repository path has no effect.
  const nameOnlyFacts = {
    [SKILL_ALPHA.name]: "public",
    [SKILL_BETA.name]: "public",
  };
  const unknownReview = reviewExportPortability({
    entry: selected,
    repositoryVisibility: nameOnlyFacts,
  });
  assert.deepEqual(
    unknownReview.warnings
      .filter((warning) => warning.code !== "non_portable_server_origin")
      .map((warning) => [warning.skillName, warning.code, warning.visibility]),
    [
      [SKILL_BETA.name, "unknown_repository_visibility", "unknown"],
      [SKILL_ALPHA.name, "unknown_repository_visibility", "unknown"],
    ],
  );

  // A repository whose name contains "public" can still be marked private,
  // while one containing "private" can be marked public.
  const invertedReview = reviewExportPortability({
    entry: selected,
    repositoryVisibility: {
      [SKILL_ALPHA.repo]: "private",
      [SKILL_BETA.repo]: "public",
    },
  });
  const diff = compareExportVisibilityCorrections(
    unknownReview,
    invertedReview,
  );
  assert.equal(diff.status, "comparable");
  assert.deepEqual(
    diff.newlyPrivateRepositories.map((group) => [
      group.repo,
      group.skills.map((skill) => skill.name),
    ]),
    [[SKILL_ALPHA.repo, [SKILL_ALPHA.name]]],
  );
  assert.deepEqual(
    diff.nowPublicRepositories.map((group) => [
      group.repo,
      group.skills.map((skill) => skill.name),
    ]),
    [[SKILL_BETA.repo, [SKILL_BETA.name]]],
  );
  assert.deepEqual(diff.unresolvedRepositories, []);

  const located = locateExportWarningsInSelectedBelt(invertedReview, selected);
  assert.equal(located.status, "matched");
  assert.deepEqual(
    located.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.skill?.folder ?? loc.warning.server,
    ]),
    [
      [2, "non_portable_server_origin", LOCAL_SERVER.server],
      [3, "private_repository_skill", SKILL_ALPHA.path],
    ],
  );
});

test("cancelled reviews refuse both visibility comparison and warning locations", async (t) => {
  const library = await createTempLibrary(t);
  const putResult = await library.put(buildCompactBeltYaml(), "saved");
  assert.equal(putResult.status, "stored");
  const selected = toSelectedEntry(putResult.entry);

  const active = reviewExportPortability({
    entry: selected,
    repositoryVisibility: {
      [SKILL_ALPHA.repo]: "private",
      [SKILL_BETA.repo]: "private",
    },
  });
  const cancelled = cancelExportPortabilityReview(active);

  const diff = compareExportVisibilityCorrections(active, cancelled);
  assert.equal(diff.status, "unavailable");
  assert.equal(diff.reason, "cancelled_review");
  assert.deepEqual(diff.newlyPrivateRepositories, []);
  assert.deepEqual(diff.unresolvedRepositories, []);
  assert.deepEqual(diff.nowPublicRepositories, []);
  assert.equal(diff.exported, false);

  const locations = locateExportWarningsInSelectedBelt(cancelled, selected);
  assert.equal(locations.status, "cancelled");
  assert.deepEqual(locations.locations, []);
  assert.equal(locations.readOnly, true);
  assert.equal(locations.exported, false);
});
