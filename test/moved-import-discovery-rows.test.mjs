import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  compareImportReviewFolderMoves,
  importReviewFolderMovesView,
} from "../packages/picker/src/import-review-folder-moves.ts";
import {
  UNSPECIFIED_FOUND_ON_LABEL,
  buildImportSourceLocations,
  importReviewSourceLocationsView,
} from "../packages/picker/src/import-review-source-locations.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const MOVED_OWNER = "alpha-org";
const MOVED_REPO = `github.com/${MOVED_OWNER}/alpha-skills`;
const MOVED_OLD_PATH = "skills/legacy/site-check";
const MOVED_NEW_PATH = "skills/current/site-check";
const MOVED_COMMIT = "1111111111111111111111111111111111111111";

const NAMESAKE_OWNER = "beta-org";
const NAMESAKE_REPO = `github.com/${NAMESAKE_OWNER}/beta-skills`;
const NAMESAKE_PATH = "catalog/site-check";
const NAMESAKE_COMMIT = "2222222222222222222222222222222222222222";

const TOOL_SERVER = "site-tools";
const TOOL_PACKAGE = "npm:@example-org/site-tools@1.2.3";
const TOOL_ITEMS = [
  { name: "check_links", fingerprint: `sha256:${"a".repeat(64)}` },
  { name: "check_images", fingerprint: `sha256:${"b".repeat(64)}` },
  { name: "check_headers", fingerprint: `sha256:${"c".repeat(64)}` },
];

const INITIAL_MOVED_FOUND_ON = ["skills.sh", "skillsmp"];
const UPDATED_MOVED_FOUND_ON = ["lobehub"];
const NAMESAKE_FOUND_ON = ["skillsdirectory", "awesome-skills"];

function skillItem({ repo, path, commit, name = "site-check", foundOn }) {
  const item = { kind: "skill", name, repo, path, commit };
  if (foundOn !== undefined) item.found_on = foundOn;
  return item;
}

function multiToolItem() {
  return {
    kind: "tool",
    server: TOOL_SERVER,
    package: TOOL_PACKAGE,
    tools: TOOL_ITEMS,
  };
}

function makeBelt(items, version = "1.0.0") {
  return JSON.stringify({
    format_version: 1,
    name: "moved-discovery-belt",
    version,
    description: "Synthetic local import preview for moved discovery rows.",
    items,
  });
}

async function previewLocalText(text, path = "preview.json") {
  const bytes = new TextEncoder().encode(text);
  let fetchCalls = 0;
  const result = await previewImport(
    { kind: "file", path },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        fetchCalls += 1;
        throw new Error("Local preview must never fetch or download.");
      },
    },
  );
  assert.equal(fetchCalls, 0);
  return result;
}

async function previewBelt(items, version, path) {
  const result = await previewLocalText(makeBelt(items, version), path);
  assert.equal(result.status, "preview");
  return result;
}

function byPath(summary) {
  return new Map(summary.skills.map((skill) => [skill.path, skill]));
}

test("folder move keeps discovery info aligned across tool expansion, found_on edit, and removal", async () => {
  const rev1 = await previewBelt(
    [
      multiToolItem(),
      skillItem({
        repo: MOVED_REPO,
        path: MOVED_OLD_PATH,
        commit: MOVED_COMMIT,
        foundOn: INITIAL_MOVED_FOUND_ON,
      }),
      skillItem({
        repo: NAMESAKE_REPO,
        path: NAMESAKE_PATH,
        commit: NAMESAKE_COMMIT,
        foundOn: NAMESAKE_FOUND_ON,
      }),
    ],
    "1.0.0",
    "rev1.json",
  );
  const rev2 = await previewBelt(
    [
      skillItem({
        repo: NAMESAKE_REPO,
        path: NAMESAKE_PATH,
        commit: NAMESAKE_COMMIT,
        foundOn: NAMESAKE_FOUND_ON,
      }),
      multiToolItem(),
      skillItem({
        repo: MOVED_REPO,
        path: MOVED_NEW_PATH,
        commit: MOVED_COMMIT,
        foundOn: UPDATED_MOVED_FOUND_ON,
      }),
    ],
    "1.0.1",
    "rev2.json",
  );
  const rev3 = await previewBelt(
    [
      skillItem({
        repo: NAMESAKE_REPO,
        path: NAMESAKE_PATH,
        commit: NAMESAKE_COMMIT,
        foundOn: NAMESAKE_FOUND_ON,
      }),
      multiToolItem(),
      skillItem({
        repo: MOVED_REPO,
        path: MOVED_NEW_PATH,
        commit: MOVED_COMMIT,
      }),
    ],
    "1.0.2",
    "rev3.json",
  );

  const snapshots = structuredClone([rev1, rev2, rev3]);

  const loc1 = buildImportSourceLocations(rev1);
  const loc2 = buildImportSourceLocations(rev2);
  const loc3 = buildImportSourceLocations(rev3);
  assert.ok(loc1 && loc2 && loc3);

  for (const summary of [loc1, loc2, loc3]) {
    assert.equal(summary.approval, "none");
    assert.equal(summary.totalItems, 3);
    assert.equal(summary.totalRows, 5);
    assert.equal(summary.skills.length, 2);
  }

  // Revision 1: 3 expanded tool rows shift both skills to rows 4 and 5.
  assert.deepEqual(loc1.skills, [
    {
      itemIndex: 1,
      rowIndex: 3,
      rowPosition: 4,
      rowRef: "row-4",
      name: "site-check",
      provider: MOVED_OWNER,
      repo: MOVED_REPO,
      path: MOVED_OLD_PATH,
      commit: MOVED_COMMIT,
      foundOn: INITIAL_MOVED_FOUND_ON,
      foundOnLabel: "skills.sh, skillsmp",
      hasFoundOn: true,
    },
    {
      itemIndex: 2,
      rowIndex: 4,
      rowPosition: 5,
      rowRef: "row-5",
      name: "site-check",
      provider: NAMESAKE_OWNER,
      repo: NAMESAKE_REPO,
      path: NAMESAKE_PATH,
      commit: NAMESAKE_COMMIT,
      foundOn: NAMESAKE_FOUND_ON,
      foundOnLabel: "skillsdirectory, awesome-skills",
      hasFoundOn: true,
    },
  ]);

  // Revision 2: namesake moves before the tool server (row 1); moved skill stays after it (row 5) with updated found_on.
  assert.deepEqual(loc2.skills, [
    {
      itemIndex: 0,
      rowIndex: 0,
      rowPosition: 1,
      rowRef: "row-1",
      name: "site-check",
      provider: NAMESAKE_OWNER,
      repo: NAMESAKE_REPO,
      path: NAMESAKE_PATH,
      commit: NAMESAKE_COMMIT,
      foundOn: NAMESAKE_FOUND_ON,
      foundOnLabel: "skillsdirectory, awesome-skills",
      hasFoundOn: true,
    },
    {
      itemIndex: 2,
      rowIndex: 4,
      rowPosition: 5,
      rowRef: "row-5",
      name: "site-check",
      provider: MOVED_OWNER,
      repo: MOVED_REPO,
      path: MOVED_NEW_PATH,
      commit: MOVED_COMMIT,
      foundOn: UPDATED_MOVED_FOUND_ON,
      foundOnLabel: "lobehub",
      hasFoundOn: true,
    },
  ]);

  // Revision 3: found_on removed only from the moved skill; namesake keeps its discovery list.
  assert.deepEqual(loc3.skills, [
    {
      itemIndex: 0,
      rowIndex: 0,
      rowPosition: 1,
      rowRef: "row-1",
      name: "site-check",
      provider: NAMESAKE_OWNER,
      repo: NAMESAKE_REPO,
      path: NAMESAKE_PATH,
      commit: NAMESAKE_COMMIT,
      foundOn: NAMESAKE_FOUND_ON,
      foundOnLabel: "skillsdirectory, awesome-skills",
      hasFoundOn: true,
    },
    {
      itemIndex: 2,
      rowIndex: 4,
      rowPosition: 5,
      rowRef: "row-5",
      name: "site-check",
      provider: MOVED_OWNER,
      repo: MOVED_REPO,
      path: MOVED_NEW_PATH,
      commit: MOVED_COMMIT,
      foundOn: [],
      foundOnLabel: UNSPECIFIED_FOUND_ON_LABEL,
      hasFoundOn: false,
    },
  ]);

  // Cross-check rev1 -> rev2 folder move against source locations.
  const move12 = compareImportReviewFolderMoves(rev1, rev2);
  assert.equal(move12.comparison.status, "compared");
  assert.equal(move12.comparison.unchangedCount, 4);
  assert.deepEqual(move12.possibleMoves, [
    {
      repo: MOVED_REPO,
      name: "site-check",
      commit: MOVED_COMMIT,
      previousPath: MOVED_OLD_PATH,
      currentPath: MOVED_NEW_PATH,
    },
  ]);
  const [m12] = move12.possibleMoves;
  const prevRow12 = byPath(loc1).get(m12.previousPath);
  const currRow12 = byPath(loc2).get(m12.currentPath);
  assert.equal(prevRow12.provider, MOVED_OWNER);
  assert.equal(currRow12.provider, MOVED_OWNER);
  assert.equal(prevRow12.commit, m12.commit);
  assert.equal(currRow12.commit, m12.commit);
  assert.deepEqual(prevRow12.foundOn, INITIAL_MOVED_FOUND_ON);
  assert.deepEqual(currRow12.foundOn, UPDATED_MOVED_FOUND_ON);
  assert.equal(byPath(loc2).get(NAMESAKE_PATH).rowPosition, 1);

  // Cross-check rev2 -> rev3: removing found_on does not invent a folder move.
  const move23 = compareImportReviewFolderMoves(rev2, rev3);
  assert.equal(move23.comparison.status, "compared");
  assert.equal(move23.comparison.hasMemberChanges, false);
  assert.equal(move23.comparison.unchangedCount, 5);
  assert.deepEqual(move23.possibleMoves, []);
  assert.equal(
    byPath(loc3).get(MOVED_NEW_PATH).foundOnLabel,
    UNSPECIFIED_FOUND_ON_LABEL,
  );
  assert.equal(byPath(loc3).get(MOVED_NEW_PATH).hasFoundOn, false);
  assert.deepEqual(byPath(loc3).get(NAMESAKE_PATH).foundOn, NAMESAKE_FOUND_ON);

  // Cross-check rev1 -> rev3: move still matches the moved skill with Unspecified discovery.
  const move13 = compareImportReviewFolderMoves(rev1, rev3);
  assert.equal(move13.comparison.status, "compared");
  assert.deepEqual(move13.possibleMoves, [
    {
      repo: MOVED_REPO,
      name: "site-check",
      commit: MOVED_COMMIT,
      previousPath: MOVED_OLD_PATH,
      currentPath: MOVED_NEW_PATH,
    },
  ]);
  const [m13] = move13.possibleMoves;
  const currRow13 = byPath(loc3).get(m13.currentPath);
  assert.equal(currRow13.rowPosition, 5);
  assert.equal(currRow13.rowRef, "row-5");
  assert.equal(currRow13.provider, MOVED_OWNER);
  assert.equal(currRow13.commit, MOVED_COMMIT);
  assert.equal(currRow13.foundOnLabel, UNSPECIFIED_FOUND_ON_LABEL);

  // Verify rendered revision views reflect exact paths, owners, commits, rows, and Unspecified label.
  const html12 = renderNodes(importReviewFolderMovesView(rev1, rev2).body);
  assert.match(html12, /Possible move/);
  for (const token of [
    MOVED_OLD_PATH,
    MOVED_NEW_PATH,
    MOVED_REPO,
    MOVED_COMMIT,
    NAMESAKE_REPO,
    NAMESAKE_PATH,
    NAMESAKE_COMMIT,
  ]) {
    assert.ok(html12.includes(token), `expected ${token} in rev1->rev2 view`);
  }

  const locHtml3 = renderNodes(importReviewSourceLocationsView(rev3).body);
  assert.ok(locHtml3.includes("Row 1 (row-1)"));
  assert.ok(locHtml3.includes("Row 5 (row-5)"));
  assert.ok(locHtml3.includes(UNSPECIFIED_FOUND_ON_LABEL));
  assert.ok(locHtml3.includes(MOVED_OWNER));
  assert.ok(locHtml3.includes(NAMESAKE_OWNER));
  assert.ok(locHtml3.includes(MOVED_COMMIT));
  assert.ok(locHtml3.includes(NAMESAKE_COMMIT));
  for (const stale of [...INITIAL_MOVED_FOUND_ON, ...UPDATED_MOVED_FOUND_ON]) {
    assert.ok(!locHtml3.includes(stale), `unexpected stale site ${stale}`);
  }
  for (const kept of NAMESAKE_FOUND_ON) {
    assert.ok(locHtml3.includes(kept), `expected namesake site ${kept}`);
  }

  assert.deepEqual([rev1, rev2, rev3], snapshots);
});

test("ambiguous folder moves emit no move hint and never borrow an earlier found_on attribution", async () => {
  const previous = await previewBelt(
    [
      multiToolItem(),
      skillItem({
        repo: MOVED_REPO,
        path: "skills/old-a",
        commit: MOVED_COMMIT,
        foundOn: ["skills.sh"],
      }),
      skillItem({
        repo: MOVED_REPO,
        path: "skills/old-b",
        commit: MOVED_COMMIT,
        foundOn: ["skillsmp"],
      }),
    ],
    "1.0.0",
    "ambiguous-prev.json",
  );
  const current = await previewBelt(
    [
      multiToolItem(),
      skillItem({
        repo: MOVED_REPO,
        path: "skills/new-x",
        commit: MOVED_COMMIT,
        foundOn: ["lobehub"],
      }),
      skillItem({
        repo: MOVED_REPO,
        path: "skills/new-y",
        commit: MOVED_COMMIT,
      }),
    ],
    "1.0.1",
    "ambiguous-curr.json",
  );

  const prevLoc = buildImportSourceLocations(previous);
  const currLoc = buildImportSourceLocations(current);
  assert.ok(prevLoc && currLoc);
  assert.equal(prevLoc.totalRows, 5);
  assert.equal(currLoc.totalRows, 5);

  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    current,
  );
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.removed.length, 2);
  assert.equal(comparison.added.length, 2);
  assert.deepEqual(possibleMoves, []);

  assert.deepEqual(
    currLoc.skills.map(
      ({ rowPosition, path, provider, commit, foundOn, foundOnLabel }) => ({
        rowPosition,
        path,
        provider,
        commit,
        foundOn,
        foundOnLabel,
      }),
    ),
    [
      {
        rowPosition: 4,
        path: "skills/new-x",
        provider: MOVED_OWNER,
        commit: MOVED_COMMIT,
        foundOn: ["lobehub"],
        foundOnLabel: "lobehub",
      },
      {
        rowPosition: 5,
        path: "skills/new-y",
        provider: MOVED_OWNER,
        commit: MOVED_COMMIT,
        foundOn: [],
        foundOnLabel: UNSPECIFIED_FOUND_ON_LABEL,
      },
    ],
  );

  const html = renderNodes(importReviewFolderMovesView(previous, current).body);
  assert.doesNotMatch(html, /Possible move/);
  const currLocHtml = renderNodes(
    importReviewSourceLocationsView(current).body,
  );
  assert.ok(currLocHtml.includes("Row 4 (row-4)"));
  assert.ok(currLocHtml.includes("Row 5 (row-5)"));
  assert.ok(currLocHtml.includes("lobehub"));
  assert.ok(currLocHtml.includes(UNSPECIFIED_FOUND_ON_LABEL));
  assert.ok(!currLocHtml.includes("skills.sh"));
  assert.ok(!currLocHtml.includes("skillsmp"));
});

test("invalid replacement yields no move hint, no source locations, and no borrowed attribution", async () => {
  const previous = await previewBelt(
    [
      multiToolItem(),
      skillItem({
        repo: MOVED_REPO,
        path: MOVED_OLD_PATH,
        commit: MOVED_COMMIT,
        foundOn: INITIAL_MOVED_FOUND_ON,
      }),
    ],
    "1.0.0",
    "valid-prev.json",
  );
  const snapshot = structuredClone(previous);

  const invalid = await previewLocalText(
    JSON.stringify({
      format_version: 1,
      name: "broken-replacement",
      version: "1.0.1",
      items: [
        skillItem({
          repo: MOVED_REPO,
          path: MOVED_NEW_PATH,
          commit: "not-a-commit",
          foundOn: UPDATED_MOVED_FOUND_ON,
        }),
      ],
    }),
    "invalid-curr.json",
  );
  assert.equal(invalid.status, "invalid");

  assert.equal(buildImportSourceLocations(invalid), null);
  const { comparison, possibleMoves } = compareImportReviewFolderMoves(
    previous,
    invalid,
  );
  assert.equal(comparison.status, "unavailable");
  assert.equal(comparison.reason, "current-not-preview");
  assert.deepEqual(possibleMoves, []);

  const moveHtml = renderNodes(
    importReviewFolderMovesView(previous, invalid).body,
  );
  assert.match(moveHtml, /Comparison unavailable/);
  assert.doesNotMatch(moveHtml, /Possible move/);
  for (const leaked of [
    MOVED_OLD_PATH,
    MOVED_COMMIT,
    ...INITIAL_MOVED_FOUND_ON,
  ]) {
    assert.ok(!moveHtml.includes(leaked), `unexpected leaked value ${leaked}`);
  }

  const locHtml = renderNodes(importReviewSourceLocationsView(invalid).body);
  assert.doesNotMatch(locHtml, /Discovery and provider locations/);
  for (const leaked of [
    MOVED_OLD_PATH,
    MOVED_COMMIT,
    ...INITIAL_MOVED_FOUND_ON,
  ]) {
    assert.ok(!locHtml.includes(leaked), `unexpected leaked value ${leaked}`);
  }

  assert.deepEqual(previous, snapshot);
});
