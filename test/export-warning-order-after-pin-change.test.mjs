import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import { reviewExportPortability } from "../packages/picker/src/export-portability-preflight.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { buildExportWarningManifestOrder } from "../packages/picker/src/export-warning-manifest-order.ts";
import { compareExportWarningVersions } from "../packages/picker/src/export-warning-version-comparison.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);

const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_2_NEW = `sha256:${"9".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;
const FP_5 = `sha256:${"5".repeat(64)}`;
const FP_5_NEW = `sha256:${"8".repeat(64)}`;
const FP_6 = `sha256:${"6".repeat(64)}`;
const FP_7 = `sha256:${"7".repeat(64)}`;
const FP_8 = `sha256:${"d".repeat(64)}`;
const FP_9 = `sha256:${"e".repeat(64)}`;

const PUBLIC_REPO = "github.com/example-org/public-skills";
const PRIVATE_REPO = "github.com/example-org/private-skills";
const PORTABLE_PKG = "npm:@example-org/portable-multi@1.0.0";
const PORTABLE_URL = "https://mcp.example.org/portable-url";
const SUPPLIED_URL = "https://mcp.example.org/local-one";

const VISIBILITY = {
  [PUBLIC_REPO]: "public",
  [PRIVATE_REPO]: "private",
};

const ALLOWED_ROOT_KEYS = new Set([
  "format_version",
  "name",
  "version",
  "description",
  "license",
  "tasks",
  "category",
  "items",
]);
const ALLOWED_SKILL_KEYS = new Set([
  "kind",
  "name",
  "repo",
  "path",
  "commit",
  "found_on",
]);
const ALLOWED_SERVER_KEYS = new Set([
  "kind",
  "server",
  "package",
  "url",
  "tools",
]);
const ALLOWED_TOOL_KEYS = new Set(["name", "fingerprint"]);

function assertOnlyPortableFields(text, label) {
  const raw = JSON.parse(text);
  assert.equal(
    typeof raw === "object" && raw !== null && !Array.isArray(raw),
    true,
    `${label}: root must be an object`,
  );
  for (const key of Object.keys(raw)) {
    assert.equal(
      ALLOWED_ROOT_KEYS.has(key),
      true,
      `${label}: unexpected root field "${key}"`,
    );
  }
  for (const forbidden of ["id", "origin", "storedAt", "format", "text"]) {
    assert.equal(
      Object.hasOwn(raw, forbidden),
      false,
      `${label}: library field "${forbidden}" must not leave the library`,
    );
  }
  for (const [index, item] of raw.items.entries()) {
    if (item.kind === "skill") {
      for (const key of Object.keys(item)) {
        assert.equal(
          ALLOWED_SKILL_KEYS.has(key),
          true,
          `${label}: unexpected skill field "${key}" at items[${index}]`,
        );
      }
    } else if (item.kind === "tool") {
      for (const key of Object.keys(item)) {
        assert.equal(
          ALLOWED_SERVER_KEYS.has(key),
          true,
          `${label}: unexpected tool server field "${key}" at items[${index}]`,
        );
      }
      for (const [toolIndex, tool] of item.tools.entries()) {
        for (const key of Object.keys(tool)) {
          assert.equal(
            ALLOWED_TOOL_KEYS.has(key),
            true,
            `${label}: unexpected tool field "${key}" at items[${index}].tools[${toolIndex}]`,
          );
        }
      }
    } else {
      assert.fail(`${label}: unexpected item kind at items[${index}]`);
    }
  }
}

function serializeBelt(belt) {
  return `${JSON.stringify(belt, null, 2)}\n`;
}

function parseBelt(text, mode) {
  const parsed = readBelt(text, mode);
  assert.equal(parsed.ok, true, `expected valid ${mode} belt text`);
  if (!parsed.ok) throw new Error("unexpected parse failure");
  return parsed.belt;
}

function toSelectedEntry(entry) {
  return {
    id: entry.id,
    origin: entry.origin,
    name: entry.name,
    version: entry.version,
    storedAt: entry.storedAt,
    belt: parseBelt(entry.text, "local"),
  };
}

function makeInitialBelt() {
  return {
    format_version: 1,
    name: "order-pin-change",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "portable-multi",
        package: PORTABLE_PKG,
        tools: [
          { name: "alpha", fingerprint: FP_1 },
          { name: "beta", fingerprint: FP_2 },
          { name: "gamma", fingerprint: FP_3 },
        ],
      },
      {
        kind: "tool",
        server: "local-one",
        tools: [
          { name: "scan_one", fingerprint: FP_4 },
          { name: "lint_one", fingerprint: FP_5 },
        ],
      },
      {
        kind: "skill",
        name: "public-check",
        repo: PUBLIC_REPO,
        path: "skills/check",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "portable-url",
        url: PORTABLE_URL,
        tools: [
          { name: "shared_op", fingerprint: FP_6 },
          { name: "tail_op", fingerprint: FP_7 },
        ],
      },
      {
        kind: "tool",
        server: "local-two",
        tools: [
          { name: "shared_op", fingerprint: FP_8 },
          { name: "export_local", fingerprint: FP_9 },
        ],
      },
      {
        kind: "skill",
        name: "private-audit",
        repo: PRIVATE_REPO,
        path: "skills/audit",
        commit: COMMIT_B,
      },
    ],
  };
}

function makeReorderedOnlyBelt() {
  const base = makeInitialBelt();
  return {
    ...base,
    items: [
      base.items[3], // portable-url (2 tools)
      base.items[4], // local-two (2 tools)
      base.items[5], // private-audit
      base.items[0], // portable-multi (3 tools)
      base.items[2], // public-check
      base.items[1], // local-one (2 tools)
    ],
  };
}

function makeRevisedBelt() {
  const reordered = makeReorderedOnlyBelt();
  return {
    ...reordered,
    version: "1.1.0",
    items: reordered.items.map((item) => {
      if (item.kind === "skill" && item.name === "public-check") {
        return { ...item, commit: COMMIT_C };
      }
      if (item.kind === "tool" && item.server === "portable-multi") {
        return {
          ...item,
          tools: item.tools.map((tool) =>
            tool.name === "beta" ? { ...tool, fingerprint: FP_2_NEW } : tool,
          ),
        };
      }
      if (item.kind === "tool" && item.server === "local-one") {
        return {
          ...item,
          tools: item.tools.map((tool) =>
            tool.name === "lint_one"
              ? { ...tool, fingerprint: FP_5_NEW }
              : tool,
          ),
        };
      }
      return item;
    }),
  };
}

function makeSuppliedAddressBelt() {
  const revised = makeRevisedBelt();
  return {
    ...revised,
    version: "1.2.0",
    items: revised.items.map((item) =>
      item.kind === "tool" && item.server === "local-one"
        ? { ...item, url: SUPPLIED_URL }
        : item,
    ),
  };
}

function emptyCrosscheck(overrides = {}) {
  return {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: [],
    ...overrides,
  };
}

function verifyManifestAgainstParsedBelt(manifest, parsedBelt) {
  for (const row of manifest) {
    const item = parsedBelt.items[row.itemIndex];
    assert.ok(item, `manifest row itemIndex ${row.itemIndex} must exist`);
    if (row.kind === "skill") {
      assert.equal(item.kind, "skill");
      assert.equal(item.name, row.name);
      assert.equal(item.repo, row.repo);
      assert.equal(item.path, row.path);
      assert.equal(item.commit, row.version);
    } else {
      assert.equal(item.kind, "tool");
      assert.equal(item.server, row.server);
      const tool = item.tools.find(
        (candidate) =>
          candidate.name === row.name && candidate.fingerprint === row.version,
      );
      assert.ok(
        tool,
        `expected tool ${row.server}/${row.name} at items[${row.itemIndex}]`,
      );
    }
  }
}

function matchWarningToSourcePosition(warning, parsedBelt) {
  if (warning.code === "non_portable_server_origin") {
    const index = parsedBelt.items.findIndex(
      (item) => item.kind === "tool" && item.server === warning.server,
    );
    assert.ok(index >= 0, `server warning ${warning.server} not found`);
    const item = parsedBelt.items[index];
    assert.deepEqual(
      warning.affectedTools,
      item.tools.map((tool) => tool.name),
    );
    return {
      itemPosition: index + 1,
      affectedToolPositions: item.tools.map((_, toolIdx) => toolIdx + 1),
    };
  }
  const index = parsedBelt.items.findIndex(
    (item) =>
      item.kind === "skill" &&
      item.name === warning.skillName &&
      item.repo === warning.repo &&
      item.path === warning.path &&
      item.commit === warning.commit,
  );
  assert.ok(index >= 0, `skill warning ${warning.skillName} not found`);
  return { itemPosition: index + 1, affectedToolPositions: [] };
}

async function makeTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "export-warning-order-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openLibrary(root, timestamps) {
  let step = 0;
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(timestamps[Math.min(step++, timestamps.length - 1)]),
  });
}

test("revision changing pins and moving addressless servers preserves warning positions across crosscheck, manifest, and second export", async (t) => {
  const root = await makeTempRoot(t);
  const library = openLibrary(root, [
    "2026-12-30T10:00:00.000Z",
    "2026-12-30T11:00:00.000Z",
    "2026-12-30T12:00:00.000Z",
  ]);

  // Step 1: store initial local belt with multi-tool portable servers before addressless ones.
  const initialStored = await library.put(
    serializeBelt(makeInitialBelt()),
    "saved",
  );
  assert.equal(initialStored.status, "stored");

  const initialEntry = toSelectedEntry(
    await library.get(initialStored.entry.id),
  );
  assert.equal(
    readBelt(serializeBelt(initialEntry.belt), "portable").ok,
    false,
  );

  const initialReview = reviewExportPortability({
    entry: initialEntry,
    repositoryVisibility: VISIBILITY,
  });
  assert.equal(initialReview.status, "warnings");
  const initialManifest = buildExportWarningManifestOrder(
    initialEntry,
    initialReview,
  );
  const initialLocated = locateExportWarningsInSelectedBelt(
    initialReview,
    initialEntry,
  );
  assert.equal(initialLocated.status, "matched");
  assert.deepEqual(
    initialLocated.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.affectedToolPositions,
    ]),
    [
      [2, "non_portable_server_origin", [1, 2]],
      [5, "non_portable_server_origin", [1, 2]],
      [6, "private_repository_skill", []],
    ],
  );
  // Multi-tool server at items[0] produces 3 manifest rows, so row index diverges from itemIndex.
  assert.equal(initialManifest.length, 11);
  assert.equal(initialManifest[3].itemIndex, 1);
  verifyManifestAgainstParsedBelt(initialManifest, initialEntry.belt);

  // Step 2: pure reorder changes item positions with zero pin or origin diffs.
  const reorderedBelt = parseBelt(
    serializeBelt(makeReorderedOnlyBelt()),
    "local",
  );
  assert.deepEqual(
    crosscheckExportPins(initialEntry.belt, reorderedBelt),
    emptyCrosscheck({ localServers: ["local-one", "local-two"] }),
  );
  const reorderedEntry = { ...initialEntry, belt: reorderedBelt };
  const reorderedReview = reviewExportPortability({
    entry: reorderedEntry,
    repositoryVisibility: VISIBILITY,
  });
  const reorderedLocated = locateExportWarningsInSelectedBelt(
    reorderedReview,
    reorderedEntry,
  );
  assert.equal(reorderedLocated.status, "matched");
  assert.deepEqual(
    reorderedLocated.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.warning.code === "non_portable_server_origin"
        ? loc.warning.server
        : loc.warning.skillName,
    ]),
    [
      [2, "non_portable_server_origin", "local-two"],
      [3, "private_repository_skill", "private-audit"],
      [6, "non_portable_server_origin", "local-one"],
    ],
  );

  // Step 3: replace with a revision that both changes exact pins and moves addressless servers.
  const revisedReplaced = await library.replaceIfUnchanged(
    initialStored.entry.id,
    initialStored.entry.text,
    serializeBelt(makeRevisedBelt()),
    "saved",
  );
  assert.equal(revisedReplaced.status, "stored");

  const revisedReader = openLibrary(root, ["2026-12-30T11:30:00.000Z"]);
  const revisedStored = await revisedReader.get(initialStored.entry.id);
  assert.ok(revisedStored);
  const revisedEntry = toSelectedEntry(revisedStored);

  // Old review must be stale against the revised entry.
  const staleFromInitial = locateExportWarningsInSelectedBelt(
    initialReview,
    revisedEntry,
  );
  assert.equal(staleFromInitial.status, "stale");
  assert.deepEqual(staleFromInitial.locations, []);

  // Independently parse emitted belt text from the revision.
  const revisedEmittedText = serializeBelt(revisedEntry.belt);
  assertOnlyPortableFields(revisedEmittedText, "revised export");
  const revisedParsed = parseBelt(revisedEmittedText, "local");

  const revisedCrosscheck = crosscheckExportPins(
    initialEntry.belt,
    revisedParsed,
  );
  assert.deepEqual(
    revisedCrosscheck,
    emptyCrosscheck({
      matches: false,
      changedCommits: [{ repo: PUBLIC_REPO, path: "skills/check" }],
      changedFingerprints: [
        { server: "local-one", tool: "lint_one" },
        { server: "portable-multi", tool: "beta" },
      ],
      localServers: ["local-one", "local-two"],
    }),
  );

  const revisedReview = reviewExportPortability({
    entry: revisedEntry,
    repositoryVisibility: VISIBILITY,
  });
  const revisedManifest = buildExportWarningManifestOrder(
    revisedEntry,
    revisedReview,
  );
  verifyManifestAgainstParsedBelt(revisedManifest, revisedParsed);

  // Cross-check export-pin-crosscheck output against manifest built from the same export.
  const manifestLocalServers = [
    ...new Set(
      revisedManifest
        .filter(
          (row) =>
            row.kind === "tool" &&
            row.warning?.code === "non_portable_server_origin",
        )
        .map((row) => row.server),
    ),
  ].sort();
  assert.deepEqual(manifestLocalServers, revisedCrosscheck.localServers);

  // Confirm changed fingerprints are distinguishable from pure relocation.
  for (const changed of revisedCrosscheck.changedFingerprints) {
    const manifestRow = revisedManifest.find(
      (row) =>
        row.kind === "tool" &&
        row.server === changed.server &&
        row.name === changed.tool,
    );
    assert.ok(
      manifestRow,
      `manifest row for ${changed.server}/${changed.tool}`,
    );
    if (changed.server === "portable-multi") {
      assert.equal(manifestRow.warning, undefined);
      assert.equal(manifestRow.version, FP_2_NEW);
      assert.equal(manifestRow.itemIndex, 3);
    } else if (changed.server === "local-one") {
      assert.equal(manifestRow.warning?.code, "non_portable_server_origin");
      assert.equal(manifestRow.version, FP_5_NEW);
      assert.equal(manifestRow.itemIndex, 5);
    }
  }
  const localTwoRows = revisedManifest.filter(
    (row) => row.kind === "tool" && row.server === "local-two",
  );
  assert.ok(localTwoRows.every((row) => row.itemIndex === 1));
  assert.ok(
    localTwoRows.every(
      (row) => row.warning?.code === "non_portable_server_origin",
    ),
  );
  assert.equal(
    revisedCrosscheck.changedFingerprints.some(
      (entry) => entry.server === "local-two",
    ),
    false,
  );

  // Match every warning to its independently parsed source position.
  const revisedLocated = locateExportWarningsInSelectedBelt(
    revisedReview,
    revisedEntry,
  );
  assert.equal(revisedLocated.status, "matched");
  assert.deepEqual(
    revisedLocated.locations.map((loc) => ({
      itemPosition: loc.itemPosition,
      affectedToolPositions: loc.affectedToolPositions,
    })),
    revisedReview.warnings.map((warning) =>
      matchWarningToSourcePosition(warning, revisedParsed),
    ),
  );
  assert.deepEqual(
    revisedLocated.locations.map((loc) => loc.itemPosition),
    [2, 3, 6],
  );

  // Revision comparison keeps all three warnings (none lost by resolution).
  const firstToRevised = compareExportWarningVersions(
    initialReview,
    revisedReview,
  );
  assert.equal(firstToRevised.status, "comparable");
  assert.equal(firstToRevised.counts.lostByResolution, 0);
  assert.equal(firstToRevised.counts.serversGainedPortableOrigin, 0);
  assert.equal(firstToRevised.counts.introduced, 0);

  // Step 4: second export after supplying an address for local-one.
  const secondReplaced = await library.replaceIfUnchanged(
    initialStored.entry.id,
    revisedStored.text,
    serializeBelt(makeSuppliedAddressBelt()),
    "saved",
  );
  assert.equal(secondReplaced.status, "stored");

  const secondStoredPath = join(root, `${initialStored.entry.id}.json`);
  const rawStoredJson = await readFile(secondStoredPath, "utf8");
  const secondStored = await revisedReader.get(initialStored.entry.id);
  assert.ok(secondStored);
  const secondEntry = toSelectedEntry(secondStored);
  const secondEmittedText = serializeBelt(secondEntry.belt);
  assertOnlyPortableFields(secondEmittedText, "second export");
  const secondParsed = parseBelt(secondEmittedText, "local");

  const secondCrosscheck = crosscheckExportPins(revisedParsed, secondParsed);
  assert.deepEqual(
    secondCrosscheck,
    emptyCrosscheck({
      matches: false,
      changedServerOrigins: [
        { server: "local-one", from: "local", to: "url", change: "added" },
      ],
      localServers: ["local-two"],
    }),
  );
  assert.equal(
    JSON.stringify(secondCrosscheck).includes(SUPPLIED_URL),
    false,
    "crosscheck result must not echo server URLs",
  );

  const secondReview = reviewExportPortability({
    entry: secondEntry,
    repositoryVisibility: VISIBILITY,
  });
  const secondManifest = buildExportWarningManifestOrder(
    secondEntry,
    secondReview,
  );
  verifyManifestAgainstParsedBelt(secondManifest, secondParsed);

  const secondLocated = locateExportWarningsInSelectedBelt(
    secondReview,
    secondEntry,
  );
  assert.equal(secondLocated.status, "matched");
  assert.deepEqual(
    secondLocated.locations.map((loc) => [
      loc.itemPosition,
      loc.warning.code,
      loc.warning.code === "non_portable_server_origin"
        ? loc.warning.server
        : loc.warning.skillName,
      loc.affectedToolPositions,
    ]),
    [
      [2, "non_portable_server_origin", "local-two", [1, 2]],
      [3, "private_repository_skill", "private-audit", []],
    ],
  );
  assert.deepEqual(
    secondLocated.locations.map((loc) => ({
      itemPosition: loc.itemPosition,
      affectedToolPositions: loc.affectedToolPositions,
    })),
    secondReview.warnings.map((warning) =>
      matchWarningToSourcePosition(warning, secondParsed),
    ),
  );

  // Confirm local-one has no remaining warning in the manifest or rendered output.
  assert.ok(
    secondManifest
      .filter((row) => row.kind === "tool" && row.server === "local-one")
      .every((row) => row.warning === undefined),
  );
  const rendered = renderPage(renderExportWarningItemLocations(secondLocated));
  assert.match(rendered, /Belt item 2:.*local-two/);
  assert.match(rendered, /Belt item 3:.*private-audit/);
  assert.doesNotMatch(rendered, /local-one/);
  assert.doesNotMatch(rendered, /mcp\.example\.org/);
  assert.doesNotMatch(rendered, /portable-multi@1\.0\.0/);

  const revisedToSecond = compareExportWarningVersions(
    revisedReview,
    secondReview,
  );
  assert.equal(revisedToSecond.status, "comparable");
  assert.equal(revisedToSecond.counts.lost, 1);
  assert.equal(revisedToSecond.counts.lostByResolution, 1);
  assert.equal(revisedToSecond.counts.serversGainedPortableOrigin, 1);
  assert.equal(revisedToSecond.counts.introduced, 0);
  assert.deepEqual(
    revisedToSecond.lostWarnings.map((warning) => [
      warning.server,
      warning.reason,
    ]),
    [["local-one", "origin_became_portable"]],
  );

  // Confirm stored library file remained intact and separate from the emitted portable belt.
  assert.equal(await readFile(secondStoredPath, "utf8"), rawStoredJson);
  assert.notEqual(secondEmittedText, rawStoredJson);
});
