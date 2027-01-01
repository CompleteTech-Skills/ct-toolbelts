import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

function beltYaml({ name, task, description = `${name} starting belt.` }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    '    commit: "0123456789abcdef0123456789abcdef01234567"',
    "",
  ].join("\n");
}

function build(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result;
}

test("independent public list rebuilds go stale and merge deterministically", () => {
  const startingFolder = [
    {
      name: "alpha.yaml",
      text: beltYaml({ name: "alpha", task: "starting alpha task" }),
    },
    {
      name: "bravo.yaml",
      text: beltYaml({ name: "bravo", task: "starting bravo task" }),
    },
    {
      name: "cache-kit.yaml",
      text: beltYaml({ name: "cache-kit", task: "starting cache task" }),
    },
  ];

  const contributorA = [
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        task: "edit alpha by contributor A",
        description: "Contributor A edited alpha.",
      }),
    },
    {
      name: "audit-kit.yaml",
      text: beltYaml({ name: "audit-kit", task: "add audit kit capability" }),
    },
  ];
  const contributorB = [
    {
      name: "bravo.yaml",
      text: beltYaml({
        name: "bravo",
        task: "edit bravo by contributor B",
        description: "Contributor B edited bravo.",
      }),
    },
    {
      name: "cache-kits.yaml",
      text: beltYaml({
        name: "cache-kits",
        task: "add similar cache capability",
      }),
    },
  ];

  const sourceByName = new Map(startingFolder.map((file) => [file.name, file]));
  const aByName = new Map(contributorA.map((file) => [file.name, file]));
  const bByName = new Map(contributorB.map((file) => [file.name, file]));
  const sideA = [
    ...startingFolder
      .filter(({ name }) => name !== "cache-kit.yaml")
      .map(({ name }) => aByName.get(name) ?? sourceByName.get(name)),
    ...contributorA.filter(({ name }) => !sourceByName.has(name)),
  ];
  const sideB = [
    ...startingFolder.map(
      ({ name }) => bByName.get(name) ?? sourceByName.get(name),
    ),
    ...contributorB.filter(({ name }) => !sourceByName.has(name)),
  ];

  const sideAList = build(sideA);
  const sideBList = build(sideB);
  const combinedFolder = [
    ...startingFolder
      .filter(({ name }) => name !== "cache-kit.yaml")
      .map(
        ({ name }) =>
          aByName.get(name) ?? bByName.get(name) ?? sourceByName.get(name),
      ),
    ...contributorA.filter(({ name }) => !sourceByName.has(name)),
    ...contributorB.filter(({ name }) => !sourceByName.has(name)),
  ];

  const firstOrder = build(combinedFolder);
  const reverseOrder = build([...combinedFolder].reverse());
  assert.equal(isListCurrent(sideAList.text, firstOrder.text), false);
  assert.equal(isListCurrent(sideBList.text, firstOrder.text), false);
  assert.equal(firstOrder.text, reverseOrder.text);

  const entries = parsePublicBeltList(firstOrder.text);
  assert.deepEqual(
    entries.map(({ id }) => id),
    ["alpha", "audit-kit", "bravo", "cache-kits"].map(
      (name) => `belt:${JSON.stringify(["public-list", `belts/${name}.yaml`])}`,
    ),
  );
  assert.equal(new Set(entries.map(({ id }) => id)).size, entries.length);
  assert.deepEqual(
    Object.fromEntries(entries.map(({ name, tasks }) => [name, tasks?.value])),
    {
      alpha: [{ verb: "edit", object: "alpha by contributor A" }],
      "audit-kit": [{ verb: "add", object: "audit kit capability" }],
      bravo: [{ verb: "edit", object: "bravo by contributor B" }],
      "cache-kits": [{ verb: "add", object: "similar cache capability" }],
    },
  );
  assert.equal(
    entries.some(({ name }) => name === "cache-kit"),
    false,
  );
});
