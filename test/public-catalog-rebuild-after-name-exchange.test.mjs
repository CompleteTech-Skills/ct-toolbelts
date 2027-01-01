import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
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
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";

function belt({ name, version, description, task, category, skill, commit }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    ...(category === undefined ? [] : [`category: ${category}`]),
    "items:",
    "  - kind: skill",
    `    name: ${skill}`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${skill}`,
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

const ORIGINAL = [
  {
    name: "alpha",
    version: "1.0.0",
    description: "Alpha catalog description",
    task: "audit dependency graphs",
    category: "software-development",
    skill: "alpha-audit",
    commit: COMMIT_A,
  },
  {
    name: "beta",
    version: "2.0.0",
    description: "Beta catalog description",
    task: "review release manifests",
    skill: "beta-review",
    commit: COMMIT_B,
  },
];

const EXCHANGED = [
  {
    name: "alpha",
    version: "1.1.0",
    description: "Beta catalog description",
    task: "review release manifests",
    skill: "beta-review",
    commit: COMMIT_B,
  },
  {
    name: "beta",
    version: "2.0.0",
    description: "Alpha catalog description",
    task: "audit dependency graphs",
    category: "software-development",
    skill: "alpha-audit",
    commit: COMMIT_A,
  },
];

async function writeFixture(root, folderName, documents, writeOrder) {
  const folder = path.join(root, folderName, "belts");
  await mkdir(folder, { recursive: true });
  for (const name of writeOrder) {
    const document = documents.find((candidate) => candidate.name === name);
    if (document) {
      await writeFile(
        path.join(folder, `${name}.yaml`),
        belt(document),
        "utf8",
      );
    }
  }
  return folder;
}

async function buildFolder(folder, reverse = false) {
  const files = await readBeltFolder(folder);
  const result = buildBeltList(reverse ? files.reverse() : files);
  assert.equal(
    result.ok,
    true,
    result.ok ? undefined : JSON.stringify(result.problems),
  );
  return result;
}

function entryByName(entries, name) {
  const entry = entries.find((candidate) => candidate.name === name);
  assert.ok(entry, `expected parsed entry ${name}`);
  return entry;
}

function matchingNames(entries, query) {
  const labels = new Map(entries.map((entry) => [entry.id, entry.name]));
  return searchIndex(entries, query)
    .hits.map((hit) => labels.get(hit.id))
    .sort();
}

test("public catalog rebuild keeps file identity across belt name content exchange", async (t) => {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-catalog-name-exchange-"),
  );
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));

  const originalFolder = await writeFixture(root, "original", ORIGINAL, [
    "alpha",
    "beta",
  ]);
  const exchangedFolder = await writeFixture(root, "exchanged", EXCHANGED, [
    "beta",
    "alpha",
  ]);
  const removedFolder = await writeFixture(root, "removed", EXCHANGED, [
    "alpha",
    "beta",
  ]);
  await rm(path.join(removedFolder, "alpha.yaml"));

  const original = await buildFolder(originalFolder);
  const exchanged = await buildFolder(exchangedFolder);
  const exchangedReverse = await buildFolder(exchangedFolder, true);
  const removed = await buildFolder(removedFolder, true);

  assert.equal(
    isListCurrent(original.text, exchanged.text),
    false,
    "the prior serialized list is stale",
  );
  assert.deepEqual(
    exchangedReverse.list,
    exchanged.list,
    "reversed input order builds the same list",
  );

  const entries = parsePublicBeltList(exchanged.text);
  assert.deepEqual(
    entries.map(({ id, name, version, description, tasks, category }) => ({
      id,
      name,
      version,
      description,
      tasks: tasks?.value,
      category: category?.value,
    })),
    [
      {
        id: 'belt:["public-list","belts/alpha.yaml"]',
        name: "alpha",
        version: "1.1.0",
        description: "Beta catalog description",
        tasks: [{ verb: "review", object: "release manifests" }],
        category: undefined,
      },
      {
        id: 'belt:["public-list","belts/beta.yaml"]',
        name: "beta",
        version: "2.0.0",
        description: "Alpha catalog description",
        tasks: [{ verb: "audit", object: "dependency graphs" }],
        category: "software-development",
      },
    ],
  );

  for (const name of ["alpha", "beta"]) {
    const document = EXCHANGED.find((candidate) => candidate.name === name);
    const listed = entryByName(entries, name);
    const listedDocument = exchanged.list.belts.find(
      (candidate) => candidate.file === `belts/${name}.yaml`,
    );
    assert.ok(listedDocument);
    assert.equal(listed.name, document.name);
    assert.equal(listed.version, document.version);
    assert.equal(listed.description, document.description);
    assert.deepEqual(listed.tasks?.value, [
      {
        verb: document.task.split(" ")[0],
        object: document.task.split(" ").slice(1).join(" "),
      },
    ]);
    assert.equal(listed.category?.value, document.category);
    assert.deepEqual(listedDocument.belt, {
      format_version: 1,
      name: document.name,
      version: document.version,
      description: document.description,
      license: "CC-BY-4.0",
      tasks: [document.task],
      ...(document.category === undefined
        ? {}
        : { category: document.category }),
      items: [
        {
          kind: "skill",
          name: document.skill,
          repo: "github.com/example-org/synthetic-skills",
          path: `skills/${document.skill}`,
          commit: document.commit,
        },
      ],
    });
  }

  assert.deepEqual(
    matchingNames(entries, {
      text: "audit dependency graphs",
      filters: { kind: "belt" },
    }),
    ["beta"],
  );
  assert.deepEqual(
    matchingNames(entries, {
      text: "review release manifests",
      filters: { kind: "belt" },
    }),
    ["alpha"],
  );
  assert.deepEqual(
    matchingNames(parsePublicBeltList(removed.text), {
      text: "audit dependency graphs",
      filters: { kind: "belt" },
    }),
    ["beta"],
  );
  assert.deepEqual(
    matchingNames(parsePublicBeltList(removed.text), {
      text: "review release manifests",
      filters: { kind: "belt" },
    }),
    [],
    "the surviving entry has no terms from the removed belt file",
  );

  const originalEntries = parsePublicBeltList(original.text);
  for (const name of ["alpha", "beta"]) {
    assert.equal(
      entryByName(originalEntries, name).id,
      entryByName(entries, name).id,
    );
  }
  assert.equal(entryByName(entries, "alpha").version, "1.1.0");
  assert.equal(entryByName(entries, "beta").version, "2.0.0");
  assert.equal(
    await readFile(path.join(exchangedFolder, "alpha.yaml"), "utf8"),
    belt(EXCHANGED[0]),
  );
});
