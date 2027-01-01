import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  buildImportSourceLocations,
  importReviewSourceLocationsView,
} from "../packages/picker/src/import-review-source-locations.ts";
import {
  compareImportPreviewFiles,
  importReviewFileComparisonView,
} from "../packages/picker/src/import-review-file-comparison.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_B_CHANGED = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function belt(items, version = "1.0.0") {
  return `format_version: 1
name: shared-local-belt
version: ${version}
description: Synthetic side-by-side discovery ownership fixture.
items:
${items
  .map(
    (item) => `  - kind: skill
    name: shared-skill
    repo: ${item.repo}
    path: ${item.path}
    commit: ${item.commit}
    found_on:
${item.sites.map((site) => `      - ${site}`).join("\n")}`,
  )
  .join("\n")}
`;
}

function fileDeps(text, { fail = false } = {}) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      if (fail) {
        const error = new Error("Synthetic replacement file is missing.");
        error.code = "ENOENT";
        throw error;
      }
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      throw new Error("Local file previews must never fetch remotely.");
    },
  };
}

async function preview(path, text, options) {
  return previewImport({ kind: "file", path }, fileDeps(text, options));
}

const FOLDER_A = {
  repo: "github.com/alpha-org/alpha-skills",
  path: "skills/one",
  commit: COMMIT_A,
  sites: ["skills.sh", "skillsmp"],
};
const FOLDER_B = {
  repo: "github.com/beta-org/beta-skills",
  path: "tools/shared-skill",
  commit: COMMIT_B,
  sites: ["lobehub", "skillsdirectory"],
};

test("compared local previews keep discovery sites attached to their own folder pins through retry", async () => {
  const left = {
    label: "folder-a/belt.yaml",
    result: await preview("folder-a/belt.yaml", belt([FOLDER_A, FOLDER_B])),
  };
  const movedB = {
    ...FOLDER_B,
    commit: COMMIT_B_CHANGED,
    sites: FOLDER_A.sites,
  };
  const movedA = { ...FOLDER_A, sites: FOLDER_B.sites };
  const rightPath = "folder-b/belt.yaml";
  const right = {
    label: rightPath,
    result: await preview(rightPath, belt([movedB, movedA], "1.0.1")),
  };

  assert.equal(left.result.status, "preview");
  assert.equal(right.result.status, "preview");
  const leftSnapshot = structuredClone(left.result);
  const rightSnapshot = structuredClone(right.result);

  const leftLocations = buildImportSourceLocations(left.result);
  const rightLocations = buildImportSourceLocations(right.result);
  assert.deepEqual(
    leftLocations.skills.map(({ provider, path, commit, foundOn }) => [
      provider,
      path,
      commit,
      foundOn,
    ]),
    [
      ["alpha-org", "skills/one", COMMIT_A, ["skills.sh", "skillsmp"]],
      [
        "beta-org",
        "tools/shared-skill",
        COMMIT_B,
        ["lobehub", "skillsdirectory"],
      ],
    ],
  );
  assert.deepEqual(
    rightLocations.skills.map(({ provider, path, commit, foundOn }) => [
      provider,
      path,
      commit,
      foundOn,
    ]),
    [
      [
        "beta-org",
        "tools/shared-skill",
        COMMIT_B_CHANGED,
        ["skills.sh", "skillsmp"],
      ],
      ["alpha-org", "skills/one", COMMIT_A, ["lobehub", "skillsdirectory"]],
    ],
  );

  const comparison = compareImportPreviewFiles(left, right);
  assert.equal(comparison.status, "compared");
  assert.deepEqual(
    rightLocations.skills.map(({ path }) => path),
    [FOLDER_B.path, FOLDER_A.path],
  );
  assert.deepEqual(comparison.folderPins.onlyLeft, [
    {
      name: "shared-skill",
      repo: FOLDER_B.repo,
      path: FOLDER_B.path,
      commit: COMMIT_B,
    },
  ]);
  assert.deepEqual(comparison.folderPins.onlyRight, [
    {
      name: "shared-skill",
      repo: FOLDER_B.repo,
      path: FOLDER_B.path,
      commit: COMMIT_B_CHANGED,
    },
  ]);

  const comparisonHtml = renderPage(
    importReviewFileComparisonView(left, right),
  );
  assert.match(comparisonHtml, /github\.com\/alpha-org\/alpha-skills/);
  assert.match(comparisonHtml, /github\.com\/beta-org\/beta-skills/);
  assert.match(comparisonHtml, /skills\/one/);
  assert.match(comparisonHtml, /tools\/shared-skill/);
  assert.ok(comparisonHtml.includes(COMMIT_A));
  assert.ok(comparisonHtml.includes(COMMIT_B));
  assert.ok(comparisonHtml.includes(COMMIT_B_CHANGED));

  for (const [entry, expectedSites] of [
    [left, ["skills.sh", "skillsmp", "lobehub", "skillsdirectory"]],
    [right, ["skills.sh", "skillsmp", "lobehub", "skillsdirectory"]],
  ]) {
    const html = renderPage(importReviewSourceLocationsView(entry.result));
    for (const site of expectedSites) assert.ok(html.includes(site));
  }
  assert.deepEqual(left.result, leftSnapshot);
  assert.deepEqual(right.result, rightSnapshot);

  const failedReplacement = {
    label: rightPath,
    result: await preview(rightPath, "", { fail: true }),
  };
  assert.equal(failedReplacement.result.status, "failed");
  assert.equal(
    compareImportPreviewFiles(left, failedReplacement).status,
    "unavailable",
  );
  assert.deepEqual(left.result, leftSnapshot);
  assert.equal(buildImportSourceLocations(failedReplacement.result), null);

  const retry = {
    label: rightPath,
    result: await preview(rightPath, belt([movedB, movedA], "1.0.1")),
  };
  assert.equal(retry.result.status, "preview");
  assert.equal(compareImportPreviewFiles(left, retry).status, "compared");
  assert.deepEqual(buildImportSourceLocations(left.result), leftLocations);
  assert.deepEqual(left.result, leftSnapshot);
  assert.deepEqual(right.result, rightSnapshot);
});
