import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/dot-run-paths";
const rootPath = ".";
const nestedPath = "skills..v1/guide...kit";
const repairedPath = "docs..v2/notes...ref";

const fileContents = new Map([
  ["SKILL.md", "Root skill instructions.\n"],
  ["skills..v1/guide...kit/SKILL.md", "Nested dot-run skill instructions.\n"],
  ["docs..v2/notes...ref/SKILL.md", "Repaired dot-run skill instructions.\n"],
]);

const expectedPathMessage =
  "Text does not match the belt format or its limits.";
const expectedPathFix =
  "Use a relative skill folder with nonempty segments; use . for the repository root and do not use . or .. segments.";

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeGitFixture() {
  const trees = {};
  const root = {};

  for (const [path, contents] of fileContents) {
    let dir = root;
    const segments = path.split("/");
    for (const segment of segments.slice(0, -1)) {
      dir[segment] ??= {};
      dir = dir[segment];
    }
    dir[segments.at(-1)] = Buffer.from(contents, "utf8");
  }

  function writeTree(dir) {
    const entries = Object.entries(dir)
      .map(([name, value]) => {
        const isDir = !(value instanceof Uint8Array);
        return {
          mode: isDir ? "40000" : "100644",
          name,
          id: isDir ? writeTree(value) : gitObjectId("blob", value),
        };
      })
      .sort((left, right) => {
        const a = left.mode === "40000" ? `${left.name}/` : left.name;
        const b = right.mode === "40000" ? `${right.name}/` : right.name;
        return Buffer.compare(Buffer.from(a), Buffer.from(b));
      });
    const body = Buffer.concat(
      entries.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const treeId = writeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\ndot-run skill paths\n`,
    "utf8",
  );
  return {
    commit: gitObjectId("commit", commitBody),
    git: { commit: commitBody.toString("base64"), trees },
  };
}

function makeSnapshot(fixture, folder) {
  const prefix = folder === "." ? "" : `${folder}/`;
  const entries = [];
  for (const [path, contents] of fileContents) {
    if (prefix && !path.startsWith(prefix)) continue;
    entries.push({
      path: prefix ? path.slice(prefix.length) : path,
      kind: "file",
      bytes: Buffer.from(contents, "utf8"),
      executable: false,
    });
  }
  return {
    repository,
    folder,
    commit: fixture.commit,
    complete: true,
    git: fixture.git,
    entries,
  };
}

function beltText(firstPath, secondPath, commit) {
  return [
    "format_version: 1",
    "name: dot-run-corrections",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: first-skill",
    `    repo: github.com/${repository}`,
    `    path: ${firstPath}`,
    `    commit: ${commit}`,
    "  - kind: skill",
    "    name: second-skill",
    `    repo: github.com/${repository}`,
    `    path: ${secondPath}`,
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function lineNumberOf(text, needle) {
  const lines = text.split("\n");
  const index = lines.findIndex((line) => line.trim() === needle);
  assert.notEqual(index, -1, `Expected line for ${needle}`);
  return index + 1;
}

async function listCacheEntries(root, current = root) {
  const entries = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) {
      entries.push(...(await listCacheEntries(root, full)));
    } else if (entry.isFile()) {
      entries.push(relative(root, full).split(sep).join("/"));
    } else {
      assert.fail(`Unexpected cache entry: ${entry.name}`);
    }
  }
  return entries.sort();
}

test("path parity holds across single-path belt corrections and reuses cached root files", async (t) => {
  const fixture = makeGitFixture();
  const baseTemp = await realpath(await mkdtemp(join(tmpdir(), "ct-parity-")));
  const cacheRoot = join(baseTemp, "cache");
  t.after(() => rm(baseTemp, { recursive: true, force: true }));

  const readCounts = new Map();
  async function cacheFolder(folder) {
    return cacheSkillFolder({
      repository,
      folder,
      commit: fixture.commit,
      cacheRoot,
      async readSnapshot(identity) {
        readCounts.set(
          identity.folder,
          (readCounts.get(identity.folder) ?? 0) + 1,
        );
        return makeSnapshot(fixture, identity.folder);
      },
    });
  }

  // Step 1: initial valid belt with root (.) and dot-run nested path.
  const initialText = beltText(rootPath, nestedPath, fixture.commit);
  const initialResult = readBelt(initialText, "portable");
  assert.equal(initialResult.ok, true);
  assert.equal(initialResult.belt.items[0].path, rootPath);
  assert.equal(initialResult.belt.items[1].path, nestedPath);

  const initialRootCached = await cacheFolder(initialResult.belt.items[0].path);
  const initialNestedCached = await cacheFolder(
    initialResult.belt.items[1].path,
  );
  assert.deepEqual(initialRootCached.files, [...fileContents.keys()].sort());
  assert.deepEqual(initialNestedCached.files, ["SKILL.md"]);
  assert.equal(
    await readFile(join(initialRootCached.path, "SKILL.md"), "utf8"),
    fileContents.get("SKILL.md"),
  );
  assert.equal(
    await readFile(join(initialNestedCached.path, "SKILL.md"), "utf8"),
    fileContents.get(`${nestedPath}/SKILL.md`),
  );
  assert.equal(readCounts.get(rootPath), 1);
  assert.equal(readCounts.get(nestedPath), 1);

  const inventoryAfterInitial = await listCacheEntries(cacheRoot);

  // Step 2: edit only items[0].path from root (.) to an invalid empty segment.
  const emptySegmentPath = "docs..v2//notes...ref";
  const invalidFirstText = beltText(
    emptySegmentPath,
    nestedPath,
    fixture.commit,
  );
  const invalidFirstResult = readBelt(invalidFirstText, "portable");
  assert.equal(invalidFirstResult.ok, false);
  assert.equal("belt" in invalidFirstResult, false);
  assert.equal(invalidFirstResult.problems.length, 1);
  assert.deepEqual(invalidFirstResult.problems[0], {
    line: lineNumberOf(invalidFirstText, `path: ${emptySegmentPath}`),
    field: "items[0].path",
    message: expectedPathMessage,
    fix: expectedPathFix,
  });

  const sessionToInvalid = compareBeltCorrectionSession(
    initialResult,
    initialText,
    invalidFirstResult,
    invalidFirstText,
  );
  assert.deepEqual(sessionToInvalid.resolved, []);
  assert.deepEqual(sessionToInvalid.remaining, []);
  assert.deepEqual(sessionToInvalid.newlyReported, invalidFirstResult.problems);

  await assert.rejects(() => cacheFolder(emptySegmentPath), {
    message: "Invalid folder identity",
  });
  assert.equal(readCounts.has(emptySegmentPath), false);
  assert.deepEqual(await listCacheEntries(cacheRoot), inventoryAfterInitial);

  // Step 3: repair items[0].path to the valid dot-run nested path.
  const repairedFirstText = beltText(repairedPath, nestedPath, fixture.commit);
  const repairedFirstResult = readBelt(repairedFirstText, "portable");
  assert.equal(repairedFirstResult.ok, true);
  assert.equal(repairedFirstResult.belt.items[0].path, repairedPath);
  assert.equal(repairedFirstResult.belt.items[1].path, nestedPath);

  const sessionToRepaired = compareBeltCorrectionSession(
    invalidFirstResult,
    invalidFirstText,
    repairedFirstResult,
    repairedFirstText,
  );
  assert.deepEqual(sessionToRepaired.resolved, invalidFirstResult.problems);
  assert.deepEqual(sessionToRepaired.remaining, []);
  assert.deepEqual(sessionToRepaired.newlyReported, []);

  const repairedCached = await cacheFolder(
    repairedFirstResult.belt.items[0].path,
  );
  assert.deepEqual(repairedCached.files, ["SKILL.md"]);
  assert.equal(
    await readFile(join(repairedCached.path, "SKILL.md"), "utf8"),
    fileContents.get(`${repairedPath}/SKILL.md`),
  );
  assert.equal(readCounts.get(repairedPath), 1);

  const inventoryAfterRepaired = await listCacheEntries(cacheRoot);

  // Step 4: edit only items[0].path to invalid trailing empty segment "./".
  const trailingEmptyPath = "./";
  const trailingEmptyText = beltText(
    trailingEmptyPath,
    nestedPath,
    fixture.commit,
  );
  const trailingEmptyResult = readBelt(trailingEmptyText, "portable");
  assert.equal(trailingEmptyResult.ok, false);
  assert.equal("belt" in trailingEmptyResult, false);
  assert.equal(trailingEmptyResult.problems.length, 1);
  assert.deepEqual(trailingEmptyResult.problems[0], {
    line: lineNumberOf(trailingEmptyText, `path: ${trailingEmptyPath}`),
    field: "items[0].path",
    message: expectedPathMessage,
    fix: expectedPathFix,
  });

  const sessionToTrailingEmpty = compareBeltCorrectionSession(
    repairedFirstResult,
    repairedFirstText,
    trailingEmptyResult,
    trailingEmptyText,
  );
  assert.deepEqual(sessionToTrailingEmpty.resolved, []);
  assert.deepEqual(sessionToTrailingEmpty.remaining, []);
  assert.deepEqual(
    sessionToTrailingEmpty.newlyReported,
    trailingEmptyResult.problems,
  );

  await assert.rejects(() => cacheFolder(trailingEmptyPath), {
    message: "Invalid folder identity",
  });
  assert.equal(readCounts.has(trailingEmptyPath), false);
  assert.deepEqual(await listCacheEntries(cacheRoot), inventoryAfterRepaired);

  // Step 5: return items[0].path to root (.) and verify reuse of its own cached files.
  const backToRootText = beltText(rootPath, nestedPath, fixture.commit);
  const backToRootResult = readBelt(backToRootText, "portable");
  assert.equal(backToRootResult.ok, true);
  assert.equal(backToRootResult.belt.items[0].path, rootPath);
  assert.equal(backToRootResult.belt.items[1].path, nestedPath);

  const sessionBackToRoot = compareBeltCorrectionSession(
    trailingEmptyResult,
    trailingEmptyText,
    backToRootResult,
    backToRootText,
  );
  assert.deepEqual(sessionBackToRoot.resolved, trailingEmptyResult.problems);
  assert.deepEqual(sessionBackToRoot.remaining, []);
  assert.deepEqual(sessionBackToRoot.newlyReported, []);

  const reusedRootCached = await cacheFolder(
    backToRootResult.belt.items[0].path,
  );
  assert.equal(reusedRootCached.path, initialRootCached.path);
  assert.deepEqual(reusedRootCached.files, initialRootCached.files);
  assert.deepEqual(reusedRootCached.identity, initialRootCached.identity);
  assert.notEqual(reusedRootCached.path, repairedCached.path);
  assert.notEqual(reusedRootCached.path, initialNestedCached.path);
  assert.equal(
    await readFile(join(reusedRootCached.path, "SKILL.md"), "utf8"),
    fileContents.get("SKILL.md"),
  );
  assert.equal(readCounts.get(rootPath), 1);
  assert.equal(readCounts.get(nestedPath), 1);
  assert.equal(readCounts.get(repairedPath), 1);
  assert.deepEqual(await listCacheEntries(cacheRoot), inventoryAfterRepaired);

  // Step 6: edit only items[1].path (nested dot-run) through an empty segment and back.
  const invalidNestedPath = "skills..v1//guide...kit";
  const invalidSecondText = beltText(
    rootPath,
    invalidNestedPath,
    fixture.commit,
  );
  const invalidSecondResult = readBelt(invalidSecondText, "portable");
  assert.equal(invalidSecondResult.ok, false);
  assert.equal("belt" in invalidSecondResult, false);
  assert.equal(invalidSecondResult.problems.length, 1);
  assert.deepEqual(invalidSecondResult.problems[0], {
    line: lineNumberOf(invalidSecondText, `path: ${invalidNestedPath}`),
    field: "items[1].path",
    message: expectedPathMessage,
    fix: expectedPathFix,
  });

  const sessionNestedInvalid = compareBeltCorrectionSession(
    backToRootResult,
    backToRootText,
    invalidSecondResult,
    invalidSecondText,
  );
  assert.deepEqual(sessionNestedInvalid.resolved, []);
  assert.deepEqual(sessionNestedInvalid.remaining, []);
  assert.deepEqual(
    sessionNestedInvalid.newlyReported,
    invalidSecondResult.problems,
  );

  await assert.rejects(() => cacheFolder(invalidNestedPath), {
    message: "Invalid folder identity",
  });
  assert.equal(readCounts.has(invalidNestedPath), false);
  assert.deepEqual(await listCacheEntries(cacheRoot), inventoryAfterRepaired);

  const restoredSecondText = beltText(rootPath, nestedPath, fixture.commit);
  const restoredSecondResult = readBelt(restoredSecondText, "portable");
  assert.equal(restoredSecondResult.ok, true);

  const sessionNestedRestored = compareBeltCorrectionSession(
    invalidSecondResult,
    invalidSecondText,
    restoredSecondResult,
    restoredSecondText,
  );
  assert.deepEqual(
    sessionNestedRestored.resolved,
    invalidSecondResult.problems,
  );
  assert.deepEqual(sessionNestedRestored.remaining, []);
  assert.deepEqual(sessionNestedRestored.newlyReported, []);

  const reusedNestedCached = await cacheFolder(
    restoredSecondResult.belt.items[1].path,
  );
  assert.equal(reusedNestedCached.path, initialNestedCached.path);
  assert.deepEqual(reusedNestedCached.files, initialNestedCached.files);
  assert.equal(readCounts.get(nestedPath), 1);
  assert.deepEqual(await listCacheEntries(cacheRoot), inventoryAfterRepaired);
});
