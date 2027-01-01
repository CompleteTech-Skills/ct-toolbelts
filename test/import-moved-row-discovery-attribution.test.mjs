import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { buildImportDiscoverySiteIndex } from "../packages/picker/src/import-review-by-discovery-site.ts";
import { summarizeImportByProvider } from "../packages/picker/src/import-review-by-provider.ts";
import { compareImportReviewRowMovement } from "../packages/picker/src/import-review-row-movement.ts";
import { buildImportSourceLocations } from "../packages/picker/src/import-review-source-locations.ts";

function skill(owner, name, pin, ...sites) {
  return {
    kind: "skill",
    name,
    repo: `github.com/${owner}/catalog`,
    path: `skills/${name}`,
    commit: pin.repeat(40),
    ...(sites.length ? { found_on: sites } : {}),
  };
}

const guide = skill("alpha", "guide", "a", "skillsdirectory", "skillsmp");
const format = skill("beta", "format", "b", "skillsmp", "skills.sh");
const alpha = skill("alpha", "lint", "c", "agentskill.sh", "skillsmp");
const beta = skill("beta", "lint", "d", "agentskill.sh", "skills.sh");
const unlisted = skill("gamma", "lint", "e");

const checks = {
  kind: "tool",
  server: "checks",
  package: "npm:@example/checks@1.0.0",
  tools: [
    { name: "links", fingerprint: "sha256:" + "1".repeat(64) },
    { name: "images", fingerprint: "sha256:" + "2".repeat(64) },
  ],
};
const original = {
  format_version: 1,
  name: "site-review",
  version: "1.0.0",
  items: [guide, checks, format, alpha, beta, unlisted],
};
const revised = {
  ...original,
  version: "1.1.0",
  items: [
    { ...guide, found_on: ["skillsdirectory", "skills.sh"] },
    {
      ...checks,
      tools: [
        checks.tools[0],
        { name: "titles", fingerprint: "sha256:" + "3".repeat(64) },
        checks.tools[1],
      ],
    },
    format,
    beta,
    alpha,
    unlisted,
  ],
};

async function previewFile(document, fetch) {
  const bytes = Buffer.from(JSON.stringify(document));
  const result = await previewImport(
    { kind: "file", path: "site-review.json" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      fetch,
    },
  );
  assert.equal(result.status, "preview");
  assert.deepEqual(result.belt, document);
  return result;
}

// Count the rows in the original input independently of the preview projection.
function flatten(document) {
  return document.items.flatMap((item, itemIndex) =>
    item.kind === "skill"
      ? [{ ...item, itemIndex, provider: item.repo.split("/")[1] }]
      : item.tools.map(({ name, fingerprint }) => ({
          kind: "tool",
          server: item.server,
          address: item.package,
          tool: name,
          fingerprint,
        })),
  );
}

function assertMovementIdentity(move, row) {
  assert.equal(move.kind, row.kind);
  assert.equal(
    move.identity,
    row.kind === "skill"
      ? `${row.repo}/${row.path}`
      : `${row.server} / ${row.tool}`,
  );
}

function assertAttribution(preview, flat, siteRows) {
  assert.deepEqual(
    preview.rows,
    flat.map(({ itemIndex, found_on, ...row }) => row),
  );

  const skills = [];
  const toolRows = [];
  for (const [rowIndex, entry] of flat.entries()) {
    const { kind, found_on: foundOn = [], ...row } = entry;
    const rowPosition = rowIndex + 1;
    const rowRef = `row-${rowPosition}`;
    if (kind === "tool") {
      toolRows.push({ ...row, rowPosition, rowRef, addressLabel: row.address });
    } else {
      skills.push({
        ...row,
        rowIndex,
        rowPosition,
        rowRef,
        foundOn,
        hasFoundOn: foundOn.length > 0,
        foundOnLabel: foundOn.join(", ") || "Unspecified",
      });
    }
  }

  const locations = buildImportSourceLocations(preview);
  assert.equal(locations.approval, "none");
  assert.equal(locations.totalItems, preview.belt.items.length);
  assert.equal(locations.totalRows, flat.length);
  assert.deepEqual(locations.skills, skills);

  const sites = buildImportDiscoverySiteIndex(preview);
  assert.equal(sites.previewId, locations.previewId);
  assert.equal(sites.totalRows, flat.length);
  const byPosition = new Map(skills.map((s) => [s.rowPosition, s]));
  assert.deepEqual(
    sites.groups,
    siteRows.map(([site, positions]) => ({
      site,
      skills: positions.map((position) => byPosition.get(position)),
    })),
  );

  const providers = summarizeImportByProvider(preview);
  assert.equal(providers.totalRows, flat.length);
  assert.deepEqual(providers.toolServers, [
    { server: checks.server, addresses: [checks.package], rows: toolRows },
  ]);
  const owners = Map.groupBy(skills, (s) => s.provider);
  assert.deepEqual(
    providers.skillOwners,
    Array.from(owners, ([owner, entries]) => ({
      owner,
      repositories: [...new Set(entries.map((s) => s.repo))],
      folders: entries.map((s) => s.path),
      revisions: entries.map((s) => s.commit),
      rows: entries.map(({ rowPosition, rowRef, repo, path, commit }) => ({
        rowPosition,
        rowRef,
        repo,
        folder: path,
        commit,
      })),
    })),
  );
}

test("revised file keeps discovery sites and providers on the right rows through tool expansion and a skill swap", async (t) => {
  const fetch = t.mock.fn(() => assert.fail("File preview must stay offline"));
  const previous = await previewFile(original, fetch);
  const current = await previewFile(revised, fetch);
  const snapshot = structuredClone([previous, current]);

  const before = flatten(original);
  const after = flatten(revised);
  const comparison = compareImportReviewRowMovement(previous, current);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.requiresFullReview, true);
  assert.deepEqual(
    comparison.rows.map(({ previousRow, currentRow, movement }) => [
      previousRow,
      currentRow,
      movement,
    ]),
    [
      [1, 1, "unchanged"], // Only guide's discovery sites changed.
      [2, 2, "unchanged"],
      [3, 4, "offset"],
      [4, 5, "offset"],
      [5, 7, "reordered"],
      [6, 6, "reordered"], // Adding a tool masks beta's move up one place.
      [7, 8, "offset"],
      [null, 3, "added"],
    ],
  );
  for (const move of comparison.rows) {
    if (move.previousRow !== null) {
      assertMovementIdentity(move, before[move.previousRow - 1]);
    }
    assertMovementIdentity(move, after[move.currentRow - 1]);
  }

  assertAttribution(previous, before, [
    ["skillsdirectory", [1]],
    ["skillsmp", [1, 4, 5]],
    ["skills.sh", [4, 6]],
    ["agentskill.sh", [5, 6]],
    [null, [7]],
  ]);
  assertAttribution(current, after, [
    ["skillsdirectory", [1]],
    ["skills.sh", [1, 5, 6]],
    ["skillsmp", [5, 7]],
    ["agentskill.sh", [6, 7]],
    [null, [8]],
  ]);
  assert.deepEqual([previous, current], snapshot);
  assert.equal(fetch.mock.callCount(), 0);
});
