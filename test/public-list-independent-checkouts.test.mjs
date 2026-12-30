import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function belt({ name, version = "1.0.0", task, mixed = false, skillPath }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${name} supports independent public list checkouts.`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/sample-skills",
    `    path: ${skillPath}`,
    `    commit: ${COMMIT}`,
  ];
  if (mixed) {
    lines.push(
      "  - kind: tool",
      `    server: ${name}-tools`,
      `    package: npm:@example-org/${name}-tools@1.2.3`,
      "    tools:",
      "      - name: check_links",
      `        fingerprint: ${FINGERPRINT}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function initialSources() {
  return new Map([
    [
      "alpha.yaml",
      belt({
        name: "alpha",
        task: "audit dependencies",
        skillPath: "skills/audit",
      }),
    ],
    [
      "mixed.yaml",
      belt({
        name: "mixed",
        task: "check deployment readiness",
        mixed: true,
        skillPath: "skills/deploy-check",
      }),
    ],
    [
      "unicode-skill.yaml",
      belt({
        name: "unicode-skill",
        task: "review documentation quality",
        skillPath: "skills/documentation",
      }),
    ],
  ]);
}

async function makeCheckout(t, label, sources, creationOrder, timeOrder) {
  const temp = await mkdtemp(
    path.join(os.tmpdir(), `public-list-${label}-café-`),
  );
  const root = await realpath(temp);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  for (const name of creationOrder) {
    await writeFile(path.join(beltsFolder, name), sources.get(name), "utf8");
  }
  for (const [index, name] of timeOrder.entries()) {
    const timestamp = new Date(Date.UTC(2020 + index, 0, 1));
    await utimes(path.join(beltsFolder, name), timestamp, timestamp);
  }
  return { root, beltsFolder, indexPath: path.join(beltsFolder, "index.json") };
}

async function buildFrom(checkout) {
  const result = buildBeltList(await readBeltFolder(checkout.beltsFolder));
  assert.equal(result.ok, true);
  return result;
}

function searchableNames(text) {
  const entries = parsePublicBeltList(text);
  const all = entries.map((entry) => entry.name).sort();
  for (const [task, expectedName] of [
    ["audit dependencies", "alpha"],
    ["check deployment readiness", "mixed"],
    ["review documentation quality", "unicode-skill"],
  ]) {
    const result = searchIndex(entries, {
      text: task,
      filters: { kind: "belt" },
    });
    assert.ok(
      result.hits.some(
        (hit) =>
          entries.find((entry) => entry.id === hit.id)?.name === expectedName,
      ),
      `expected ${expectedName} to be searchable for ${task}`,
    );
  }
  return all;
}

test("public list builds and freshness agree across independent checkouts", async (t) => {
  const sourcesA = initialSources();
  const sourcesB = initialSources();
  const namesForward = [...sourcesA.keys()];
  const namesReverse = [...namesForward].reverse();
  const checkoutA = await makeCheckout(
    t,
    "first",
    sourcesA,
    namesForward,
    namesReverse,
  );
  const checkoutB = await makeCheckout(
    t,
    "second",
    sourcesB,
    namesReverse,
    namesForward,
  );
  assert.notEqual(checkoutA.root, checkoutB.root);
  assert.match(checkoutA.root, /café/);
  assert.match(checkoutB.root, /café/);

  const builtA = await buildFrom(checkoutA);
  const builtB = await buildFrom(checkoutB);
  assert.equal(builtA.text, builtB.text);
  await writeFile(checkoutA.indexPath, builtA.text, "utf8");
  await writeFile(checkoutB.indexPath, builtB.text, "utf8");
  assert.equal(
    isListCurrent(await readFile(checkoutA.indexPath, "utf8"), builtB.text),
    true,
  );
  assert.equal(
    isListCurrent(await readFile(checkoutB.indexPath, "utf8"), builtA.text),
    true,
  );

  for (const name of namesForward) {
    await rm(path.join(checkoutA.beltsFolder, name));
    await rm(path.join(checkoutB.beltsFolder, name));
  }
  assert.deepEqual(
    searchableNames(await readFile(checkoutA.indexPath, "utf8")),
    ["alpha", "mixed", "unicode-skill"],
  );

  const addition = belt({
    name: "delta",
    task: "prepare release notes",
    skillPath: "skills/release-notes",
  });
  const revision = belt({
    name: "alpha",
    version: "2.0.0",
    task: "plan rollout steps",
    skillPath: "skills/audit",
  });
  sourcesA.set("delta.yaml", addition);
  sourcesB.set("alpha.yaml", revision);
  await writeFile(
    path.join(checkoutA.beltsFolder, "delta.yaml"),
    addition,
    "utf8",
  );
  await writeFile(
    path.join(checkoutB.beltsFolder, "alpha.yaml"),
    revision,
    "utf8",
  );
  const divergedA = await buildFrom(checkoutA);
  const divergedB = await buildFrom(checkoutB);
  assert.equal(isListCurrent(builtA.text, divergedA.text), false);
  assert.equal(isListCurrent(builtB.text, divergedB.text), false);
  assert.equal(isListCurrent(divergedA.text, divergedB.text), false);
  assert.equal(isListCurrent(divergedB.text, divergedA.text), false);

  await writeFile(
    path.join(checkoutA.beltsFolder, "alpha.yaml"),
    revision,
    "utf8",
  );
  await writeFile(
    path.join(checkoutB.beltsFolder, "delta.yaml"),
    addition,
    "utf8",
  );
  const convergedA = await buildFrom(checkoutA);
  const convergedB = await buildFrom(checkoutB);
  assert.equal(convergedA.text, convergedB.text);
  assert.equal(isListCurrent(divergedA.text, convergedB.text), false);
  assert.equal(isListCurrent(divergedB.text, convergedA.text), false);
  assert.equal(isListCurrent(convergedA.text, convergedB.text), true);
  assert.equal(isListCurrent(convergedB.text, convergedA.text), true);
});
