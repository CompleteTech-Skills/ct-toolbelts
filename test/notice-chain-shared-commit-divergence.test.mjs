import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { renderNoticeChainLocalEvidenceSection } from "../packages/picker/src/notice-chain-local-evidence.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repository = "example-org/shared-commit-divergence";
const alphaFolder = "skills/alpha";
const betaFolder = "skills/beta";
const softWarning = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function makeRevision(folderFiles, parent, timestamp) {
  const trees = {};
  const saveTree = (entries) => {
    const sorted = [...entries].sort(([modeA, nameA], [modeB, nameB]) => {
      const left = Buffer.from(nameA + (modeA === "40000" ? "/" : ""));
      const right = Buffer.from(nameB + (modeB === "40000" ? "/" : ""));
      return Buffer.compare(left, right);
    });
    const bytes = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  };

  const root = new Map();
  for (const [path, files] of Object.entries(folderFiles)) {
    for (const [name, bytes] of Object.entries(files)) {
      const parts = `${path}/${name}`.split("/");
      let entries = root;
      for (const part of parts.slice(0, -1)) {
        if (!entries.has(part)) entries.set(part, new Map());
        entries = entries.get(part);
      }
      entries.set(parts.at(-1), bytes);
    }
  }

  const buildTree = (entries) =>
    saveTree(
      [...entries].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, objectId("blob", value)],
      ),
    );

  const rootTree = buildTree(root);
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\n${parentLine}author Fixture <fixture@example.invalid> ${timestamp} +0000\ncommitter Fixture <fixture@example.invalid> ${timestamp} +0000\n\nsynthetic revision ${timestamp}\n`,
  );
  const commit = objectId("commit", commitBytes);
  const snapshots = new Map(
    Object.entries(folderFiles).map(([pinFolder, files]) => [
      pinFolder,
      {
        repository,
        folder: pinFolder,
        commit,
        complete: true,
        git: { commit: commitBytes.toString("base64"), trees },
        entries: Object.entries(files).map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes,
        })),
      },
    ]),
  );
  return { commit, snapshots };
}

function makeNoticeRow(name, folder, previousCommit, currentCommit, operation) {
  const notice = createUpdateNotice(softWarning, {
    kind: "skill",
    name,
    repository,
    previousCommit,
    currentCommit,
  });
  return { notice, repository, folder, operation };
}

const hrefs = (html) =>
  [...html.matchAll(/<a [^>]*href="([^"]*)"[^>]*>/g)].map((match) =>
    match[1].replaceAll("&amp;", "&"),
  );

function topLevelStepRows(html) {
  const olStart = html.indexOf("<ol>");
  const olEnd = html.lastIndexOf("</ol>");
  assert.ok(olStart !== -1 && olEnd > olStart, "expected ordered list");
  const body = html.slice(olStart + "<ol>".length, olEnd);
  const rows = [];
  let depth = 0;
  let start = -1;
  const tagPattern = /<li(?:\s[^>]*)?>|<\/li>/g;
  for (const match of body.matchAll(tagPattern)) {
    if (match[0].startsWith("</li")) {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        rows.push(body.slice(start, match.index + match[0].length));
        start = -1;
      }
    } else {
      if (depth === 0) start = match.index;
      depth += 1;
    }
  }
  return rows;
}

test("shared-commit skills keep divergent folder evidence, reversal gaps, and operations distinct before and after pin recovery", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "notice-chain-shared-commit-divergence-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const revA = makeRevision(
    {
      [alphaFolder]: {
        "SKILL.md": Buffer.from("alpha v1\n"),
        "notes.txt": Buffer.from("shared baseline\n"),
      },
      [betaFolder]: {
        "SKILL.md": Buffer.from("beta v1\n"),
        "notes.txt": Buffer.from("shared baseline\n"),
      },
    },
    undefined,
    1700002101,
  );
  const revB = makeRevision(
    {
      [alphaFolder]: {
        "SKILL.md": Buffer.from("alpha v2\n"),
        "notes.txt": Buffer.from("shared baseline\n"),
        "extra.txt": Buffer.from("added only in alpha\n"),
      },
      [betaFolder]: {
        "SKILL.md": Buffer.from("beta v1\n"),
        "notes.txt": Buffer.from("shared baseline\n"),
      },
    },
    revA.commit,
    1700002102,
  );

  const populate = (revision, folder) =>
    cacheSkillFolder({
      ...revision.snapshots.get(folder),
      cacheRoot,
      readSnapshot: async (identity) => {
        assert.deepEqual(identity, {
          repository,
          folder,
          commit: revision.commit,
        });
        return revision.snapshots.get(folder);
      },
    });

  // Cache both folders at revA, but only alpha at revB so beta lacks the intermediate pin.
  await populate(revA, alphaFolder);
  await populate(revA, betaFolder);
  await populate(revB, alphaFolder);

  const inputs = [
    makeNoticeRow("alpha-skill", alphaFolder, revA.commit, revB.commit, "load"),
    makeNoticeRow("beta-skill", betaFolder, revA.commit, revB.commit, "load"),
    makeNoticeRow("alpha-skill", alphaFolder, revA.commit, revB.commit, "scan"),
    makeNoticeRow("alpha-skill", alphaFolder, revB.commit, revA.commit, "load"),
    makeNoticeRow("beta-skill", betaFolder, revB.commit, revA.commit, "load"),
  ];
  const snapshotBefore = JSON.stringify(inputs);
  const expectedUrls = inputs.map(({ notice }) => notice.changesUrl);

  // Confirm the three forward notices genuinely share the exact same comparison link.
  assert.equal(expectedUrls[0], expectedUrls[1]);
  assert.equal(expectedUrls[0], expectedUrls[2]);
  assert.equal(expectedUrls[3], expectedUrls[4]);
  assert.notEqual(expectedUrls[0], expectedUrls[3]);

  const htmlBefore = renderNodes([
    await renderNoticeChainLocalEvidenceSection({
      inputs,
      cacheRoot,
    }),
  ]);
  const rowsBefore = topLevelStepRows(htmlBefore);
  assert.equal(rowsBefore.length, 5);
  assert.deepEqual(hrefs(htmlBefore), expectedUrls);
  assert.doesNotMatch(htmlBefore, /<button|<form/i);
  assert.equal(JSON.stringify(inputs), snapshotBefore);

  // Step 1 alpha (load): changed evidence with exact versions and link.
  assert.match(rowsBefore[0], /Step 1: alpha-skill/);
  assert.match(rowsBefore[0], /operation: <code>load<\/code>/);
  assert.match(rowsBefore[0], new RegExp(revA.commit));
  assert.match(rowsBefore[0], new RegExp(revB.commit));
  assert.deepEqual(hrefs(rowsBefore[0]), [expectedUrls[0]]);
  assert.match(rowsBefore[0], /1 added, 1 edited/);
  assert.match(rowsBefore[0], /extra\.txt/);
  assert.match(rowsBefore[0], /SKILL\.md/);
  assert.doesNotMatch(rowsBefore[0], /unavailable|not cached/i);

  // Step 1 beta (load): same link as alpha, but missing intermediate pin revB.
  assert.match(rowsBefore[1], /Step 1: beta-skill/);
  assert.match(rowsBefore[1], /operation: <code>load<\/code>/);
  assert.match(rowsBefore[1], new RegExp(revA.commit));
  assert.match(rowsBefore[1], new RegExp(revB.commit));
  assert.deepEqual(hrefs(rowsBefore[1]), [expectedUrls[1]]);
  assert.match(rowsBefore[1], /Local folder evidence unavailable\./);
  assert.match(rowsBefore[1], new RegExp(`not cached: ${revB.commit}`));
  assert.doesNotMatch(rowsBefore[1], /extra\.txt|1 added|1 edited/);

  // Step 1 alpha (scan): shares comparison link with alpha load, remains separate row.
  assert.match(rowsBefore[2], /Step 1: alpha-skill/);
  assert.match(rowsBefore[2], /operation: <code>scan<\/code>/);
  assert.deepEqual(hrefs(rowsBefore[2]), [expectedUrls[2]]);
  assert.match(rowsBefore[2], /1 added, 1 edited/);
  assert.doesNotMatch(rowsBefore[2], /returns to an earlier version/i);

  // Step 2 alpha (load): reversal with both pins cached shows removed/edited evidence.
  assert.match(rowsBefore[3], /Step 2: alpha-skill/);
  assert.match(rowsBefore[3], /operation: <code>load<\/code>/);
  assert.match(rowsBefore[3], new RegExp(revB.commit));
  assert.match(rowsBefore[3], new RegExp(revA.commit));
  assert.deepEqual(hrefs(rowsBefore[3]), [expectedUrls[3]]);
  assert.match(rowsBefore[3], /returns to an earlier version/i);
  assert.match(rowsBefore[3], /1 removed, 1 edited/);
  assert.match(rowsBefore[3], /extra\.txt/);
  assert.match(rowsBefore[3], /SKILL\.md/);

  // Step 2 beta (load): reversal flagged, intermediate pin revB still missing.
  assert.match(rowsBefore[4], /Step 2: beta-skill/);
  assert.match(rowsBefore[4], /operation: <code>load<\/code>/);
  assert.match(rowsBefore[4], new RegExp(revB.commit));
  assert.match(rowsBefore[4], new RegExp(revA.commit));
  assert.deepEqual(hrefs(rowsBefore[4]), [expectedUrls[4]]);
  assert.match(rowsBefore[4], /returns to an earlier version/i);
  assert.match(rowsBefore[4], /Local folder evidence unavailable\./);
  assert.match(rowsBefore[4], new RegExp(`not cached: ${revB.commit}`));
  assert.doesNotMatch(rowsBefore[4], /extra\.txt|1 removed|1 edited/);

  // Now populate the missing intermediate pin for beta at revB and render again.
  await populate(revB, betaFolder);

  const htmlAfter = renderNodes([
    await renderNoticeChainLocalEvidenceSection({
      inputs,
      cacheRoot,
    }),
  ]);
  const rowsAfter = topLevelStepRows(htmlAfter);
  assert.equal(rowsAfter.length, 5);
  assert.deepEqual(hrefs(htmlAfter), expectedUrls);
  assert.doesNotMatch(htmlAfter, /<button|<form/i);
  assert.equal(JSON.stringify(inputs), snapshotBefore);

  // Alpha's rows across both operations are completely unchanged.
  assert.equal(rowsAfter[0], rowsBefore[0]);
  assert.equal(rowsAfter[2], rowsBefore[2]);
  assert.equal(rowsAfter[3], rowsBefore[3]);

  // Beta's forward and reversal rows now resolve to unchanged folder evidence.
  assert.match(rowsAfter[1], /Step 1: beta-skill/);
  assert.match(rowsAfter[1], /Folder unchanged in cached snapshots\./);
  assert.match(
    rowsAfter[1],
    new RegExp(
      `No changes inside folder ${betaFolder} between cached snapshots ${revA.commit} and ${revB.commit}`,
    ),
  );
  assert.doesNotMatch(rowsAfter[1], /unavailable|not cached|extra\.txt/i);
  assert.deepEqual(hrefs(rowsAfter[1]), [expectedUrls[1]]);

  assert.match(rowsAfter[4], /Step 2: beta-skill/);
  assert.match(rowsAfter[4], /returns to an earlier version/i);
  assert.match(rowsAfter[4], /Folder unchanged in cached snapshots\./);
  assert.match(
    rowsAfter[4],
    new RegExp(
      `No changes inside folder ${betaFolder} between cached snapshots ${revB.commit} and ${revA.commit}`,
    ),
  );
  assert.doesNotMatch(rowsAfter[4], /unavailable|not cached|extra\.txt/i);
  assert.deepEqual(hrefs(rowsAfter[4]), [expectedUrls[4]]);
});
