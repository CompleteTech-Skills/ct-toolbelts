import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { checkPublicBelt } from "../packages/core/src/public-belt-file.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function mixedBelt(name, { extraLines = [], packageOrigin = false } = {}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "license: CC-BY-4.0",
    ...extraLines,
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "  - kind: tool",
    `    server: ${name}-tools`,
    ...(packageOrigin
      ? [`    package: npm:@example-org/${name}-tools@1.0.0`]
      : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ].join("\n");
}

function expectedProblems(files) {
  return files.flatMap(({ name, text }) => {
    const result = checkPublicBelt(name.slice(0, -5), text);
    assert.equal(result.ok, false, `${name} should have a portability problem`);
    return result.problems.map((problem) => ({
      file: `belts/${name}`,
      message: `line ${problem.line} (${problem.field}): ${problem.message}${problem.fix ? ` ${problem.fix}` : ""}`,
    }));
  });
}

test("public list attributes identical portability fields to the right files through repair and restore", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-diagnostic-attribution-"),
  );
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));

  const originalFiles = [
    {
      name: "alpha.yaml",
      text: mixedBelt("alpha", {
        extraLines: ["description: Alpha synthetic belt"],
        packageOrigin: true,
      }),
    },
    {
      name: "bravo.yaml",
      text: mixedBelt("bravo", {
        extraLines: [
          "description: Bravo synthetic belt",
          "tasks:",
          "  - check a local project",
        ],
        packageOrigin: true,
      }),
    },
    {
      name: "charlie.yaml",
      text: mixedBelt("charlie", { packageOrigin: true }),
    },
  ];
  const original = buildBeltList(originalFiles);
  assert.equal(original.ok, true);

  const folder = path.join(root, "belts");
  await mkdir(folder);
  for (const file of originalFiles) {
    await writeFile(path.join(folder, file.name), file.text, "utf8");
  }

  const initialFiles = originalFiles.map((file) => ({
    ...file,
    text:
      file.name === "charlie.yaml"
        ? file.text
        : file.text.replace(
            `    package: npm:@example-org/${file.name.slice(0, -5)}-tools@1.0.0\n`,
            "",
          ),
  }));
  for (const file of initialFiles) {
    await writeFile(path.join(folder, file.name), file.text, "utf8");
  }

  const alphaRead = readBelt(initialFiles[0].text, "local");
  const bravoRead = readBelt(initialFiles[1].text, "local");
  const charlieRead = readBelt(initialFiles[2].text, "local");
  assert.equal(alphaRead.ok, true);
  assert.equal(bravoRead.ok, true);
  assert.equal(charlieRead.ok, true);

  const failingFiles = await readBeltFolder(folder);
  const failed = buildBeltList(failingFiles);
  assert.equal(failed.ok, false);
  assert.equal("list" in failed, false);
  assert.equal("text" in failed, false);
  assert.deepEqual(failed.problems, expectedProblems(initialFiles.slice(0, 2)));
  assert.deepEqual(
    failed.problems.map(({ file }) => file),
    ["belts/alpha.yaml", "belts/bravo.yaml"],
  );
  assert.notEqual(
    readBelt(initialFiles[0].text, "portable").problems[0].line,
    readBelt(initialFiles[1].text, "portable").problems[0].line,
  );

  const shuffledFailure = buildBeltList([...failingFiles].reverse());
  assert.deepEqual(shuffledFailure, failed);

  const repairedAlpha = {
    ...initialFiles[0],
    text: initialFiles[0].text.replace(
      "    server: alpha-tools\n",
      "    server: alpha-tools\n    package: npm:@example-org/alpha-tools@1.0.0\n",
    ),
  };
  await writeFile(path.join(folder, repairedAlpha.name), repairedAlpha.text);
  const afterOneRepairFiles = await readBeltFolder(folder);
  const afterOneRepair = buildBeltList(afterOneRepairFiles);
  assert.equal(afterOneRepair.ok, false);
  assert.equal("list" in afterOneRepair, false);
  assert.equal("text" in afterOneRepair, false);
  assert.deepEqual(
    afterOneRepair.problems,
    expectedProblems([initialFiles[1]]),
  );
  assert.deepEqual(
    buildBeltList([...afterOneRepairFiles].reverse()),
    afterOneRepair,
  );

  for (const file of originalFiles) {
    await writeFile(path.join(folder, file.name), file.text, "utf8");
  }
  const restored = buildBeltList(await readBeltFolder(folder));
  assert.deepEqual(restored, original);
});
