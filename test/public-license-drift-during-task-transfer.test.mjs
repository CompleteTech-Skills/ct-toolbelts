import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { comparePublicListAuthorChange } from "../packages/core/src/public-list-author-change.ts";
import { comparePublicListLicenseDrift } from "../packages/core/src/public-list-license-drift.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function belt({ name, license, tasks }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    ...(license === undefined ? [] : [`license: ${JSON.stringify(license)}`]),
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: software-development",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "",
  ];
  return lines.join("\n");
}

async function writeBelts(folder, documents) {
  await mkdir(folder);
  for (const [name, document] of Object.entries(documents)) {
    await writeFile(path.join(folder, `${name}.yaml`), document, "utf8");
  }
}

async function buildSnapshot(folder, reverse = false) {
  const all = await readBeltFolder(folder);
  const selected = reverse ? [...all].reverse() : all;
  const built = buildBeltList(selected);
  assert.equal(
    built.ok,
    true,
    built.ok
      ? ""
      : built.problems
          .map(({ file, message }) => `${file}: ${message}`)
          .join("\n"),
  );
  const parsed = parsePublicBeltList(built.text);
  assert.deepEqual(
    parsed.map((entry) => entry.name),
    built.list.belts.map((entry) => entry.belt.name),
  );
  return built;
}

test("concurrent task transfers preserve license identity, coverage, and byte freshness", async (t) => {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-license-task-transfer-"),
  );
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));

  const previousFolder = path.join(root, "previous");
  const currentFolder = path.join(root, "current");
  await writeBelts(previousFolder, {
    alpha: belt({
      name: "alpha",
      license: "CC-BY-4.0",
      tasks: ["compile assets", "shared task", "retire package"],
    }),
    bravo: belt({
      name: "bravo",
      license: "CC-BY-4.0",
      tasks: ["validate builds", "shared task"],
    }),
    charlie: belt({
      name: "charlie",
      license: "CC-BY-4.0",
      tasks: ["shared task"],
    }),
  });
  await writeBelts(currentFolder, {
    alpha: belt({
      name: "alpha",
      license: "CC-BY-4.0",
      tasks: ["validate builds", "shared task", "publish docs"],
    }),
    bravo: belt({
      name: "bravo",
      license: "CC-BY-4.0",
      tasks: ["compile assets", "shared task"],
    }),
    charlie: belt({
      name: "charlie",
      license: "CC-BY-4.0",
      tasks: ["shared task"],
    }),
  });

  const previous = await buildSnapshot(previousFolder);
  const current = await buildSnapshot(currentFolder);
  const previousReversed = await buildSnapshot(previousFolder, true);
  const currentReversed = await buildSnapshot(currentFolder, true);

  assert.equal(previous.text, previousReversed.text);
  assert.equal(current.text, currentReversed.text);
  assert.deepEqual(
    comparePublicListAuthorChange(previous.text, current.text),
    comparePublicListAuthorChange(previousReversed.text, currentReversed.text),
  );
  assert.deepEqual(
    comparePublicListLicenseDrift(previous.list, current.list),
    comparePublicListLicenseDrift(previousReversed.list, currentReversed.list),
  );

  const taskChanges = comparePublicListAuthorChange(
    previous.text,
    current.text,
  ).tasks;
  assert.deepEqual(taskChanges.moved, [
    {
      term: "compile assets",
      beforeFiles: ["belts/alpha.yaml"],
      afterFiles: ["belts/bravo.yaml"],
      removedFrom: ["belts/alpha.yaml"],
      addedTo: ["belts/bravo.yaml"],
    },
    {
      term: "validate builds",
      beforeFiles: ["belts/bravo.yaml"],
      afterFiles: ["belts/alpha.yaml"],
      removedFrom: ["belts/bravo.yaml"],
      addedTo: ["belts/alpha.yaml"],
    },
  ]);
  assert.deepEqual(taskChanges.lost, [
    {
      term: "retire package",
      beforeFiles: ["belts/alpha.yaml"],
      afterFiles: [],
      removedFrom: ["belts/alpha.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(taskChanges.reduced, []);
  assert.deepEqual(taskChanges.expanded, []);
  assert.deepEqual(taskChanges.gained, [
    {
      term: "publish docs",
      beforeFiles: [],
      afterFiles: ["belts/alpha.yaml"],
      removedFrom: [],
      addedTo: ["belts/alpha.yaml"],
    },
  ]);
  assert.equal(taskChanges.unchangedCount, 1);

  // Public belt validation currently requires CC-BY-4.0. Model the prior
  // declaration change on the already built list data while keeping both
  // source folders valid public belt fixtures.
  const previousLicenseSnapshot = structuredClone(previous.list);
  previousLicenseSnapshot.belts.find(
    (entry) => entry.belt.name === "alpha",
  ).belt.license = "CC-BY-4.0 with synthetic prior text";
  assert.deepEqual(
    comparePublicListLicenseDrift(previousLicenseSnapshot, current.list),
    [
      {
        beltName: "alpha",
        change: "changed",
        previous: {
          version: "1.0.0",
          license: "CC-BY-4.0 with synthetic prior text",
        },
        current: { version: "1.0.0", license: "CC-BY-4.0" },
      },
    ],
  );

  assert.equal(previous.list.belts.length, current.list.belts.length);
  assert.equal(
    previous.list.belts.reduce(
      (sum, entry) => sum + (entry.belt.tasks?.length ?? 0),
      0,
    ),
    current.list.belts.reduce(
      (sum, entry) => sum + (entry.belt.tasks?.length ?? 0),
      0,
    ),
  );
  assert.equal(isListCurrent(previous.text, current.text), false);
});
