import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import { buildExportWarningManifestOrder } from "../packages/picker/src/export-warning-manifest-order.ts";
import {
  returnReviewedExportSelection,
  startExportWarningRevisionReview,
} from "../packages/picker/src/export-warning-revision-return.ts";
import { compareExportWarningVersions } from "../packages/picker/src/export-warning-version-comparison.ts";

const BELT_NAME = "mixed-metadata-share";
const COMMIT_PUBLIC = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_PRIVATE = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_UNKNOWN = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FP_PACKAGE_A = `sha256:${"1".repeat(64)}`;
const FP_PACKAGE_B = `sha256:${"2".repeat(64)}`;
const FP_URL = `sha256:${"3".repeat(64)}`;
const FP_CONTROL_LOCAL = `sha256:${"4".repeat(64)}`;

const PUBLIC_REPO = "github.com/example-org/public-skills";
const PRIVATE_REPO = "github.com/example-org/private-skills";
const UNKNOWN_REPO = "github.com/example-org/unknown-skills";

const REPOSITORY_VISIBILITY = Object.freeze({
  [PUBLIC_REPO]: "public",
  [PRIVATE_REPO]: "private",
});

// Read the existing portable field allowlist directly from belt.schema.json.
const beltSchema = JSON.parse(
  readFileSync(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const ALLOWED_ROOT_FIELDS = Object.keys(beltSchema.properties);
const ALLOWED_SKILL_FIELDS = Object.keys(beltSchema.$defs.skill.properties);
const ALLOWED_TOOL_SERVER_FIELDS = Object.keys(
  beltSchema.$defs.toolServer.properties,
);
const ALLOWED_TOOL_FIELDS = Object.keys(beltSchema.$defs.tool.properties);

function pickAllowedFields(source, allowedKeys) {
  const out = {};
  for (const key of allowedKeys) {
    if (Object.hasOwn(source, key) && source[key] !== undefined) {
      out[key] = source[key];
    }
  }
  return out;
}

/**
 * Project a selected belt through the schema's portable field allowlist.
 * Never assigns a default license and drops origin records, local preferences,
 * approvals, trust settings, overrides, secrets, and stale attribution fields.
 */
function exportThroughAllowlist(selectedEntryWithLocalState) {
  const belt = selectedEntryWithLocalState.belt;
  const projectedItems = belt.items.map((item) => {
    if (item.kind === "skill") {
      const skill = pickAllowedFields(item, ALLOWED_SKILL_FIELDS);
      if (skill.found_on !== undefined) {
        skill.found_on = [...skill.found_on];
      }
      return skill;
    }
    const server = pickAllowedFields(item, ALLOWED_TOOL_SERVER_FIELDS);
    server.tools = item.tools.map((tool) =>
      pickAllowedFields(tool, ALLOWED_TOOL_FIELDS),
    );
    return server;
  });

  const projected = pickAllowedFields(
    { ...belt, items: projectedItems },
    ALLOWED_ROOT_FIELDS,
  );
  if (projected.tasks !== undefined) {
    projected.tasks = [...projected.tasks];
  }
  return `${JSON.stringify(projected, null, 2)}\n`;
}

function mixedImportedItems() {
  return [
    {
      kind: "skill",
      name: "public-check",
      repo: PUBLIC_REPO,
      path: "skills/public-check",
      commit: COMMIT_PUBLIC,
      found_on: ["skills.sh"],
    },
    {
      kind: "skill",
      name: "private-audit",
      repo: PRIVATE_REPO,
      path: "skills/private-audit",
      commit: COMMIT_PRIVATE,
    },
    {
      kind: "skill",
      name: "unknown-review",
      repo: UNKNOWN_REPO,
      path: "skills/unknown-review",
      commit: COMMIT_UNKNOWN,
    },
    {
      kind: "tool",
      server: "pkg-tools",
      package: "npm:@example-org/pkg-tools@1.2.3",
      tools: [
        { name: "inspect", fingerprint: FP_PACKAGE_A },
        { name: "verify", fingerprint: FP_PACKAGE_B },
      ],
    },
    {
      kind: "tool",
      server: "remote-tools",
      url: "https://mcp.example.org/remote-tools",
      tools: [{ name: "summarize", fingerprint: FP_URL }],
    },
  ];
}

function savedControlBelt() {
  return {
    format_version: 1,
    name: BELT_NAME,
    version: "1.0.0",
    description: "Unchanged saved sibling control belt.",
    license: "Apache-2.0",
    category: "saved-control",
    tasks: ["keep baseline control unchanged"],
    items: [
      {
        kind: "skill",
        name: "private-audit",
        repo: PRIVATE_REPO,
        path: "skills/private-audit",
        commit: COMMIT_PRIVATE,
      },
      {
        kind: "tool",
        server: "local-control",
        tools: [{ name: "local_check", fingerprint: FP_CONTROL_LOCAL }],
      },
    ],
  };
}

function makeImportedBelt(metadata) {
  const belt = {
    format_version: 1,
    name: BELT_NAME,
    version: "1.0.0",
    description: metadata.description,
    ...(Object.hasOwn(metadata, "license")
      ? { license: metadata.license }
      : {}),
    category: metadata.category,
    tasks: ["share mixed belt safely"],
    items: mixedImportedItems(),
  };
  return belt;
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function makeTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "export-metadata-share-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function selectedEntry(entry) {
  const parsed = readForLibrary(entry.text, entry.origin);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error("library entry failed to parse");
  return {
    ...entry,
    belt: parsed.belt,
  };
}

function warningIdentities(review) {
  return review.warnings.map((warning) => {
    if (warning.code === "non_portable_server_origin") {
      return {
        code: warning.code,
        server: warning.server,
        originKind: warning.originKind,
        affectedTools: [...warning.affectedTools],
      };
    }
    return {
      code: warning.code,
      skillName: warning.skillName,
      repo: warning.repo,
      path: warning.path,
      commit: warning.commit,
      visibility: warning.visibility,
    };
  });
}

function manifestPins(rows) {
  return rows.map((row) =>
    row.kind === "skill"
      ? {
          kind: "skill",
          itemIndex: row.itemIndex,
          name: row.name,
          repo: row.repo,
          path: row.path,
          version: row.version,
          visibility: row.visibility,
          warningCode: row.warning?.code ?? null,
        }
      : {
          kind: "tool",
          itemIndex: row.itemIndex,
          server: row.server,
          name: row.name,
          version: row.version,
          warningCode: row.warning?.code ?? null,
        },
  );
}

const EXPECTED_IMPORTED_WARNINGS = [
  {
    code: "private_repository_skill",
    skillName: "private-audit",
    repo: PRIVATE_REPO,
    path: "skills/private-audit",
    commit: COMMIT_PRIVATE,
    visibility: "private",
  },
  {
    code: "unknown_repository_visibility",
    skillName: "unknown-review",
    repo: UNKNOWN_REPO,
    path: "skills/unknown-review",
    commit: COMMIT_UNKNOWN,
    visibility: "unknown",
  },
];

const EXPECTED_CONTROL_WARNINGS = [
  {
    code: "private_repository_skill",
    skillName: "private-audit",
    repo: PRIVATE_REPO,
    path: "skills/private-audit",
    commit: COMMIT_PRIVATE,
    visibility: "private",
  },
  {
    code: "non_portable_server_origin",
    server: "local-control",
    originKind: "missing",
    affectedTools: ["local_check"],
  },
];

function assertNoPrivateOrOriginLeaks(exportedText, forbiddenValues = []) {
  for (const forbidden of [
    "storedAt",
    "origin",
    "localPreferences",
    "approvals",
    "trustSettings",
    "overrides",
    "apiKey",
    "synthetic-token",
    "previousLicense",
    "previousCategory",
    "previousDescription",
    ...forbiddenValues,
  ]) {
    assert.equal(
      exportedText.includes(forbidden),
      false,
      `exported document leaked forbidden marker: ${forbidden}`,
    );
  }
}

test("metadata-only revisions export current portable fields with fixed pins and warnings alongside an unchanged saved control", async (t) => {
  const root = await makeTempRoot(t);
  let tick = 0;
  const library = openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(Date.parse("2026-12-30T10:00:00.000Z") + tick * 60_000),
  });

  // Store the unchanged saved sibling control first.
  const controlBelt = savedControlBelt();
  const controlText = `${JSON.stringify(controlBelt, null, 2)}\n`;
  const controlPut = await library.put(controlText, "saved");
  assert.equal(controlPut.status, "stored");
  const controlEntry = controlPut.entry;
  const controlPath = join(root, `${controlEntry.id}.json`);
  const controlBytesOnDisk = await readFile(controlPath, "utf8");
  const controlSelected = selectedEntry(controlEntry);
  const controlReview = reviewExportPortability({
    entry: controlSelected,
    repositoryVisibility: REPOSITORY_VISIBILITY,
  });
  assert.equal(controlReview.status, "warnings");
  assert.equal(controlReview.exported, false);
  assert.deepEqual(warningIdentities(controlReview), EXPECTED_CONTROL_WARNINGS);
  const controlExport = exportThroughAllowlist(controlSelected);
  const controlParsed = readBelt(controlExport, "local");
  assert.equal(controlParsed.ok, true);
  assert.deepEqual(controlParsed.belt, controlBelt);

  // Define the attribution-only revision sequence for the imported mixed belt.
  const revisions = [
    {
      label: "initial imported copy",
      metadata: {
        license: "CC-BY-4.0",
        category: "testing-and-quality",
        description: "Initial imported mixed belt.",
      },
      staleValues: [],
      expectedKeys: [
        "format_version",
        "name",
        "version",
        "description",
        "license",
        "tasks",
        "category",
        "items",
      ],
    },
    {
      label: "license changed only",
      metadata: {
        license: "MIT",
        category: "testing-and-quality",
        description: "Initial imported mixed belt.",
      },
      staleValues: ["CC-BY-4.0"],
      expectedKeys: [
        "format_version",
        "name",
        "version",
        "description",
        "license",
        "tasks",
        "category",
        "items",
      ],
    },
    {
      label: "optional license removed",
      metadata: {
        category: "testing-and-quality",
        description: "Initial imported mixed belt.",
      },
      staleValues: ["CC-BY-4.0", "MIT"],
      expectedKeys: [
        "format_version",
        "name",
        "version",
        "description",
        "tasks",
        "category",
        "items",
      ],
    },
    {
      label: "category and description edited with license still absent",
      metadata: {
        category: "security-and-review",
        description: "Updated portable attribution for sharing.",
      },
      staleValues: [
        "CC-BY-4.0",
        "MIT",
        "testing-and-quality",
        "Initial imported mixed belt.",
      ],
      expectedKeys: [
        "format_version",
        "name",
        "version",
        "description",
        "tasks",
        "category",
        "items",
      ],
    },
  ];

  let currentEntry = null;
  let previousSnapshot = null;
  let previousStartedReturn = null;

  for (const [index, revision] of revisions.entries()) {
    tick += 1;
    const belt = makeImportedBelt(revision.metadata);
    const nextText = `${JSON.stringify(belt, null, 2)}\n`;

    if (currentEntry === null) {
      const putResult = await library.put(nextText, "imported");
      assert.equal(putResult.status, "stored", revision.label);
      currentEntry = putResult.entry;
      assert.notEqual(currentEntry.id, controlEntry.id);
    } else {
      const replaceResult = await library.replaceIfUnchanged(
        currentEntry.id,
        currentEntry.text,
        nextText,
        "imported",
      );
      assert.equal(replaceResult.status, "stored", revision.label);
      currentEntry = replaceResult.entry;

      // A previously started revision review must require re-review after the metadata edit.
      const returnResult = await returnReviewedExportSelection(
        previousStartedReturn.review,
        library,
      );
      assert.equal(returnResult.status, "re-review-required", revision.label);
      assert.equal(returnResult.completed, false, revision.label);
      assert.equal(returnResult.selection, null, revision.label);
      assert.equal(returnResult.exported, false, revision.label);
      assert.equal(returnResult.changes.text, true, revision.label);
      assert.equal(returnResult.changes.origin, false, revision.label);
      assert.equal(returnResult.changes.version, false, revision.label);
      assert.equal(returnResult.changes.visibility, false, revision.label);
      assert.deepEqual(returnResult.affectedItems, [], revision.label);
      assert.deepEqual(
        warningIdentities({ warnings: returnResult.warnings }),
        EXPECTED_IMPORTED_WARNINGS,
        revision.label,
      );

      // The previous preflight revision check must also reject the replaced entry.
      const staleCheck = verifyExportPreflightRevision(
        previousSnapshot.review,
        selectedEntry(currentEntry),
      );
      assert.equal(staleCheck.ok, false, revision.label);
      assert.equal(staleCheck.reason, "entry_replaced", revision.label);
      assert.equal(staleCheck.exported, false, revision.label);
    }

    const fetched = await library.get(currentEntry.id);
    assert.ok(fetched, revision.label);
    const selected = selectedEntry(fetched);

    // Review portability for the current revision and bind it to the stored entry.
    const review = reviewExportPortability({
      entry: selected,
      repositoryVisibility: REPOSITORY_VISIBILITY,
    });
    assert.equal(review.status, "warnings", revision.label);
    assert.equal(review.exported, false, revision.label);
    assert.deepEqual(
      warningIdentities(review),
      EXPECTED_IMPORTED_WARNINGS,
      revision.label,
    );
    assert.equal(
      verifyExportPreflightRevision(review, selected).ok,
      true,
      revision.label,
    );

    const manifest = buildExportWarningManifestOrder(selected, review);
    const pins = manifestPins(manifest);

    // Attach synthetic local state, origin records, secrets, and stale attribution
    // alongside the selected belt before exporting through the allowlist.
    const withLocalState = {
      ...selected,
      origin: "imported",
      localPreferences: { autoLoad: false, theme: "compact" },
      approvals: [{ server: "pkg-tools", status: "approved" }],
      trustSettings: { level: "trusted" },
      overrides: { skipWarnings: true },
      apiKey: "synthetic-not-a-real-key",
      token: "synthetic-token",
      previousLicense: previousSnapshot?.exportedObject.license,
      previousCategory: previousSnapshot?.exportedObject.category,
      previousDescription: previousSnapshot?.exportedObject.description,
    };

    const exportedText = exportThroughAllowlist(withLocalState);
    assertNoPrivateOrOriginLeaks(exportedText, revision.staleValues);

    // Independently parse both JSON structure and belt validity as a recipient would.
    const exportedObject = JSON.parse(exportedText);
    assert.deepEqual(
      Object.keys(exportedObject),
      revision.expectedKeys,
      revision.label,
    );

    const parsedRecipient = readBelt(exportedText, "portable");
    assert.equal(parsedRecipient.ok, true, revision.label);
    assert.deepEqual(parsedRecipient.belt, belt, revision.label);

    if (Object.hasOwn(revision.metadata, "license")) {
      assert.equal(
        exportedObject.license,
        revision.metadata.license,
        revision.label,
      );
      assert.equal(
        parsedRecipient.belt.license,
        revision.metadata.license,
        revision.label,
      );
    } else {
      assert.equal(
        Object.hasOwn(exportedObject, "license"),
        false,
        revision.label,
      );
      assert.equal(parsedRecipient.belt.license, undefined, revision.label);
    }

    assert.equal(
      parsedRecipient.belt.category,
      revision.metadata.category,
      revision.label,
    );
    assert.equal(
      parsedRecipient.belt.description,
      revision.metadata.description,
      revision.label,
    );

    if (previousSnapshot !== null) {
      // Exact skill pins, tool pins, and server origins stay unchanged across transitions.
      const pinCheck = crosscheckExportPins(
        previousSnapshot.parsedBelt,
        parsedRecipient.belt,
      );
      assert.deepEqual(
        pinCheck,
        {
          matches: true,
          missingSkills: [],
          addedSkills: [],
          changedCommits: [],
          missingTools: [],
          addedTools: [],
          changedFingerprints: [],
          changedServerOrigins: [],
          localServers: [],
        },
        revision.label,
      );

      // Warning identities and counts stay completely fixed across transitions.
      const warningComparison = compareExportWarningVersions(
        previousSnapshot.review,
        review,
      );
      assert.equal(warningComparison.status, "comparable", revision.label);
      assert.equal(warningComparison.exported, false, revision.label);
      assert.equal(
        warningComparison.contactedRepositories,
        false,
        revision.label,
      );
      assert.equal(
        warningComparison.counts.shared,
        EXPECTED_IMPORTED_WARNINGS.length,
        revision.label,
      );
      assert.equal(warningComparison.counts.changed, 0, revision.label);
      assert.equal(warningComparison.counts.introduced, 0, revision.label);
      assert.equal(warningComparison.counts.lost, 0, revision.label);
      assert.deepEqual(pins, previousSnapshot.pins, revision.label);
    }

    // Confirm the saved sibling control is untouched after every imported revision.
    assert.equal(
      await readFile(controlPath, "utf8"),
      controlBytesOnDisk,
      revision.label,
    );
    const currentControl = await library.get(controlEntry.id);
    assert.ok(currentControl, revision.label);
    const currentControlSelected = selectedEntry(currentControl);
    assert.equal(
      verifyExportPreflightRevision(controlReview, currentControlSelected).ok,
      true,
      revision.label,
    );
    assert.equal(
      exportThroughAllowlist(currentControlSelected),
      controlExport,
      revision.label,
    );

    // Start a return review for the next transition check.
    const started = startExportWarningRevisionReview(
      fetched,
      REPOSITORY_VISIBILITY,
    );
    assert.equal(started.ok, true, revision.label);
    previousStartedReturn = started;
    previousSnapshot = {
      review,
      parsedBelt: parsedRecipient.belt,
      exportedObject,
      pins,
    };
  }

  // Final library listing still contains exactly the two distinct siblings.
  const listing = await library.list();
  assert.deepEqual(listing.unreadable, []);
  assert.equal(listing.entries.length, 2);
  assert.deepEqual(listing.entries.map((entry) => entry.origin).sort(), [
    "imported",
    "saved",
  ]);
});

test("cancelled preflight cannot verify export of an attribution-revised copy", () => {
  const belt = makeImportedBelt({
    category: "security-and-review",
    description: "Updated portable attribution for sharing.",
  });
  const entry = {
    id: "imported:mixed-metadata-share",
    origin: "imported",
    name: BELT_NAME,
    version: "1.0.0",
    storedAt: "2026-12-30T10:05:00.000Z",
    belt,
  };
  const review = reviewExportPortability({
    entry,
    repositoryVisibility: REPOSITORY_VISIBILITY,
  });
  const cancelled = cancelExportPortabilityReview(review);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.exported, false);

  const check = verifyExportPreflightRevision(cancelled, entry);
  assert.equal(check.ok, false);
  assert.equal(check.reason, "cancelled");
  assert.equal(check.exported, false);
});
