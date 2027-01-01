import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import {
  explainPublicListTaskOrderDrift,
  formatPublicListTaskOrderDrift,
  publicListEntryId,
} from "../packages/core/src/public-list-task-order-drift.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltYaml({
  name,
  version = "1.0.0",
  tasks,
  description = `Synthetic ${name} belt.`,
  category = "testing-and-quality",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
  ];
  if (tasks !== undefined) {
    lines.push("tasks:", ...tasks.map((task) => `  - ${task}`));
  }
  if (category !== undefined) {
    lines.push(`category: ${category}`);
  }
  lines.push(
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "",
  );
  return lines.join("\n");
}

async function makeTempBelts(t) {
  const root = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "public-list-task-order-drift-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const beltsDir = path.join(root, "belts");
  await mkdir(beltsDir);
  return { root, beltsDir };
}

async function buildFrom(beltsDir) {
  const result = buildBeltList(await readBeltFolder(beltsDir));
  assert.equal(
    result.ok,
    true,
    result.ok ? undefined : JSON.stringify(result.problems),
  );
  return result;
}

test("current committed list and CRLF-only line endings report current", async (t) => {
  const { root, beltsDir } = await makeTempBelts(t);
  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({
      name: "alpha",
      tasks: ["review code", "check links"],
    }),
    "utf8",
  );

  const built = await buildFrom(beltsDir);
  const committedPath = path.join(root, "index.json");
  await writeFile(committedPath, built.text, "utf8");
  const committedText = await readFile(committedPath, "utf8");

  assert.equal(isListCurrent(committedText, built.text), true);
  const exact = explainPublicListTaskOrderDrift(committedText, built);
  assert.equal(exact.current, true);
  assert.equal(exact.kind, "current");
  assert.equal(exact.unchangedEntryCount, 1);
  assert.equal(exact.nonTaskDifference, false);
  assert.deepEqual(exact.taskChanges, []);
  assert.deepEqual(exact.addedEntries, []);
  assert.deepEqual(exact.removedEntries, []);
  assert.match(formatPublicListTaskOrderDrift(exact), /current/i);

  const crlf = committedText.replace(/\n/g, "\r\n");
  assert.equal(isListCurrent(crlf, built.text), true);
  const crlfReport = explainPublicListTaskOrderDrift(crlf, built);
  assert.equal(crlfReport.current, true);
  assert.equal(crlfReport.kind, "current");
});

test("insertion at front shifts every later index without reporting surviving order change", async (t) => {
  const { root, beltsDir } = await makeTempBelts(t);
  const beforeTasks = ["audit releases", "check links", "format docs"];
  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({ name: "alpha", version: "1.0.0", tasks: beforeTasks }),
    "utf8",
  );

  const baseline = await buildFrom(beltsDir);
  const committedPath = path.join(root, "index.json");
  await writeFile(committedPath, baseline.text, "utf8");
  const committedText = await readFile(committedPath, "utf8");

  const afterTasks = ["verify signatures", ...beforeTasks];
  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({ name: "alpha", version: "1.0.0", tasks: afterTasks }),
    "utf8",
  );

  const rebuilt = await buildFrom(beltsDir);
  assert.equal(isListCurrent(committedText, rebuilt.text), false);

  const report = explainPublicListTaskOrderDrift(committedText, rebuilt);
  assert.equal(report.current, false);
  assert.equal(report.kind, "drift");
  assert.deepEqual(report.addedEntries, []);
  assert.deepEqual(report.removedEntries, []);
  assert.equal(report.taskChanges.length, 1);

  const change = report.taskChanges[0];
  assert.equal(change.file, "belts/alpha.yaml");
  assert.equal(change.id, publicListEntryId("belts/alpha.yaml"));
  assert.equal(change.versionChanged, false);
  assert.equal(change.beforeVersion, "1.0.0");
  assert.equal(change.afterVersion, "1.0.0");
  assert.deepEqual(change.addedTasks, ["verify signatures"]);
  assert.deepEqual(change.removedTasks, []);
  assert.deepEqual(change.survivingBefore, beforeTasks);
  assert.deepEqual(change.survivingAfter, beforeTasks);
  assert.equal(change.relativeOrderChanged, false);
  assert.deepEqual(change.reorderedPairs, []);
  assert.equal(change.categoryChanged, false);

  const formatted = formatPublicListTaskOrderDrift(report);
  assert.match(formatted, /belts\/alpha\.yaml/);
  assert.match(formatted, /verify signatures/);
  assert.match(formatted, /version unchanged/i);
  assert.doesNotMatch(formatted, /reordered/i);

  // Committed file remains untouched.
  assert.equal(await readFile(committedPath, "utf8"), baseline.text);
});

test("reversal detects every inverted surviving task pair without added or removed tasks", async (t) => {
  const { root, beltsDir } = await makeTempBelts(t);
  const beforeTasks = ["audit releases", "check links", "format docs"];
  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({ name: "alpha", version: "1.0.0", tasks: beforeTasks }),
    "utf8",
  );

  const baseline = await buildFrom(beltsDir);
  const committedPath = path.join(root, "index.json");
  await writeFile(committedPath, baseline.text, "utf8");
  const committedText = await readFile(committedPath, "utf8");

  const afterTasks = [...beforeTasks].reverse();
  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({ name: "alpha", version: "1.0.0", tasks: afterTasks }),
    "utf8",
  );

  const rebuilt = await buildFrom(beltsDir);
  assert.equal(isListCurrent(committedText, rebuilt.text), false);

  const report = explainPublicListTaskOrderDrift(committedText, rebuilt);
  assert.equal(report.current, false);
  assert.equal(report.kind, "drift");
  assert.equal(report.taskChanges.length, 1);

  const change = report.taskChanges[0];
  assert.deepEqual(change.addedTasks, []);
  assert.deepEqual(change.removedTasks, []);
  assert.deepEqual(change.survivingBefore, beforeTasks);
  assert.deepEqual(change.survivingAfter, afterTasks);
  assert.equal(change.relativeOrderChanged, true);
  assert.deepEqual(change.reorderedPairs, [
    { first: "audit releases", second: "check links" },
    { first: "audit releases", second: "format docs" },
    { first: "check links", second: "format docs" },
  ]);
  assert.equal(change.versionChanged, false);
  assert.equal(change.categoryChanged, false);

  const formatted = formatPublicListTaskOrderDrift(report);
  assert.match(formatted, /reordered/i);
  assert.match(formatted, /audit releases/);
  assert.match(formatted, /format docs/);
});

test("multiple belts sharing tasks are paired by existing public identity", async (t) => {
  const { beltsDir } = await makeTempBelts(t);
  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({
      name: "alpha",
      version: "1.0.0",
      tasks: ["share task", "alpha only"],
      category: "testing-and-quality",
    }),
    "utf8",
  );
  await writeFile(
    path.join(beltsDir, "bravo.yaml"),
    beltYaml({
      name: "bravo",
      version: "1.0.0",
      tasks: ["share task", "bravo only"],
      category: "documents-and-files",
    }),
    "utf8",
  );
  await writeFile(
    path.join(beltsDir, "charlie.yaml"),
    beltYaml({
      name: "charlie",
      version: "2.0.0",
      tasks: ["share task", "charlie before"],
      category: "testing-and-quality",
    }),
    "utf8",
  );

  const baseline = await buildFrom(beltsDir);
  const baselineIds = new Map(
    parsePublicBeltList(baseline.text).map((entry) => [entry.name, entry.id]),
  );

  // alpha: reorders shared task and changes category without version bump.
  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({
      name: "alpha",
      version: "1.0.0",
      tasks: ["alpha only", "share task"],
      category: "documents-and-files",
    }),
    "utf8",
  );
  // bravo: untouched.
  // charlie: replaces a task while keeping shared task and version unchanged.
  await writeFile(
    path.join(beltsDir, "charlie.yaml"),
    beltYaml({
      name: "charlie",
      version: "2.0.0",
      tasks: ["share task", "charlie after"],
      category: "testing-and-quality",
    }),
    "utf8",
  );

  const rebuilt = await buildFrom(beltsDir);
  assert.equal(isListCurrent(baseline.text, rebuilt.text), false);

  const report = explainPublicListTaskOrderDrift(baseline.text, rebuilt);
  assert.equal(report.current, false);
  assert.equal(report.kind, "drift");
  assert.equal(report.unchangedEntryCount, 1);
  assert.deepEqual(report.addedEntries, []);
  assert.deepEqual(report.removedEntries, []);
  assert.deepEqual(
    report.taskChanges.map((change) => change.file),
    ["belts/alpha.yaml", "belts/charlie.yaml"],
  );

  const [alpha, charlie] = report.taskChanges;
  assert.equal(alpha.id, baselineIds.get("alpha"));
  assert.equal(alpha.relativeOrderChanged, true);
  assert.equal(alpha.categoryChanged, true);
  assert.equal(alpha.beforeCategory, "testing-and-quality");
  assert.equal(alpha.afterCategory, "documents-and-files");
  assert.equal(alpha.versionChanged, false);

  assert.equal(charlie.id, baselineIds.get("charlie"));
  assert.deepEqual(charlie.addedTasks, ["charlie after"]);
  assert.deepEqual(charlie.removedTasks, ["charlie before"]);
  assert.equal(charlie.relativeOrderChanged, false);
  assert.equal(charlie.categoryChanged, false);
  assert.equal(charlie.versionChanged, false);
});

test("whole entries appearing and disappearing are separated from task drift", async (t) => {
  const { beltsDir } = await makeTempBelts(t);
  await writeFile(
    path.join(beltsDir, "keep.yaml"),
    beltYaml({ name: "keep", tasks: ["keep task"] }),
    "utf8",
  );
  await writeFile(
    path.join(beltsDir, "old.yaml"),
    beltYaml({ name: "old", tasks: ["shared task", "old task"] }),
    "utf8",
  );

  const baseline = await buildFrom(beltsDir);
  await rm(path.join(beltsDir, "old.yaml"));
  await writeFile(
    path.join(beltsDir, "new.yaml"),
    beltYaml({ name: "new", tasks: ["shared task", "new task"] }),
    "utf8",
  );

  const rebuilt = await buildFrom(beltsDir);
  assert.equal(isListCurrent(baseline.text, rebuilt.text), false);

  const report = explainPublicListTaskOrderDrift(baseline.text, rebuilt);
  assert.equal(report.current, false);
  assert.equal(report.kind, "drift");
  assert.deepEqual(report.taskChanges, []);
  assert.equal(report.unchangedEntryCount, 1);
  assert.deepEqual(
    report.addedEntries.map((entry) => ({ id: entry.id, file: entry.file })),
    [{ id: publicListEntryId("belts/new.yaml"), file: "belts/new.yaml" }],
  );
  assert.deepEqual(
    report.removedEntries.map((entry) => ({ id: entry.id, file: entry.file })),
    [{ id: publicListEntryId("belts/old.yaml"), file: "belts/old.yaml" }],
  );
});

test("formatting-only and unrelated byte differences are not attributed to tasks", async (t) => {
  const { beltsDir } = await makeTempBelts(t);
  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({ name: "alpha", tasks: ["check links", "format docs"] }),
    "utf8",
  );

  const built = await buildFrom(beltsDir);

  // Minified JSON with identical parsed content.
  const minified = `${JSON.stringify(built.list)}\n`;
  assert.equal(isListCurrent(minified, built.text), false);
  const formatReport = explainPublicListTaskOrderDrift(minified, built);
  assert.equal(formatReport.current, false);
  assert.equal(formatReport.kind, "non-task-difference");
  assert.equal(formatReport.nonTaskDifference, true);
  assert.deepEqual(formatReport.taskChanges, []);
  assert.deepEqual(formatReport.addedEntries, []);
  assert.deepEqual(formatReport.removedEntries, []);
  assert.equal(formatReport.unchangedEntryCount, 1);
  assert.match(formatPublicListTaskOrderDrift(formatReport), /not task/i);

  // Description-only change (unrelated metadata).
  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({
      name: "alpha",
      tasks: ["check links", "format docs"],
      description: "Updated synthetic description only.",
    }),
    "utf8",
  );
  const rebuilt = await buildFrom(beltsDir);
  assert.equal(isListCurrent(built.text, rebuilt.text), false);
  const descReport = explainPublicListTaskOrderDrift(built.text, rebuilt);
  assert.equal(descReport.current, false);
  assert.equal(descReport.kind, "non-task-difference");
  assert.equal(descReport.nonTaskDifference, true);
  assert.deepEqual(descReport.taskChanges, []);
});

test("invalid committed list and failed buildBeltList report unreadable without throwing", async (t) => {
  const { beltsDir } = await makeTempBelts(t);
  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({ name: "alpha", tasks: ["check links"] }),
    "utf8",
  );

  const built = await buildFrom(beltsDir);
  const badJson = explainPublicListTaskOrderDrift("{not valid json", built);
  assert.equal(badJson.current, false);
  assert.equal(badJson.kind, "unreadable");
  assert.equal(badJson.source, "committed");

  const dupList = JSON.stringify({
    list_version: 1,
    belts: [built.list.belts[0], built.list.belts[0]],
  });
  const dupReport = explainPublicListTaskOrderDrift(dupList, built);
  assert.equal(dupReport.current, false);
  assert.equal(dupReport.kind, "unreadable");
  assert.equal(dupReport.source, "committed");

  const failedBuild = buildBeltList([
    { name: "bad name.txt", text: "invalid" },
  ]);
  assert.equal(failedBuild.ok, false);
  const badBuildReport = explainPublicListTaskOrderDrift(
    built.text,
    failedBuild,
  );
  assert.equal(badBuildReport.current, false);
  assert.equal(badBuildReport.kind, "unreadable");
  assert.equal(badBuildReport.source, "built");
});

test("task change with a belt version bump is clearly distinguished from unchanged version", async (t) => {
  const { beltsDir } = await makeTempBelts(t);
  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({ name: "alpha", version: "1.0.0", tasks: ["old task"] }),
    "utf8",
  );
  const baseline = await buildFrom(beltsDir);

  await writeFile(
    path.join(beltsDir, "alpha.yaml"),
    beltYaml({ name: "alpha", version: "1.1.0", tasks: ["new task"] }),
    "utf8",
  );
  const rebuilt = await buildFrom(beltsDir);
  const report = explainPublicListTaskOrderDrift(baseline.text, rebuilt);
  assert.equal(report.kind, "drift");
  assert.equal(report.taskChanges.length, 1);
  assert.equal(report.taskChanges[0].versionChanged, true);
  assert.equal(report.taskChanges[0].beforeVersion, "1.0.0");
  assert.equal(report.taskChanges[0].afterVersion, "1.1.0");
});
