import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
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
import { writeBeltList } from "../packages/core/src/write-belt-list.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltYaml({ name, version = "1.0.0", task, localServer = false }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${task}.`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/recovery-fixtures",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    ...(localServer
      ? [
          "  - kind: tool",
          `    server: ${name}-tools`,
          "    tools:",
          `      - name: inspect_${name}`,
          `        fingerprint: sha256:${"a".repeat(64)}`,
        ]
      : []),
    "",
  ].join("\n");
}

function publicNames(entries, task) {
  const result = searchIndex(entries, {
    filters: { kind: "belt", task },
  });
  const byId = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => byId.get(hit.id)).sort();
}

test("public list diagnostics clear one corrected file at a time and recover", async (t) => {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-diagnostic-recovery-"),
  );
  const root = await realpath(temporary);
  const beltsFolder = path.join(root, "belts");
  const indexPath = path.join(beltsFolder, "index.json");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const valid = new Map([
    ["alpha.yaml", beltYaml({ name: "alpha", task: "audit sample manifests" })],
    ["bravo.yaml", beltYaml({ name: "bravo", task: "format sample reports" })],
    [
      "charlie.yaml",
      beltYaml({
        name: "charlie",
        task: "review sample accessibility",
        localServer: true,
      }).replace(
        "    server: charlie-tools\n",
        "    server: charlie-tools\n    package: npm:@example-org/charlie-tools@1.2.3\n",
      ),
    ],
  ]);
  for (const [name, text] of valid) {
    await writeFile(path.join(beltsFolder, name), text, "utf8");
  }

  const baseline = buildBeltList(await readBeltFolder(beltsFolder));
  assert.equal(baseline.ok, true);
  await writeBeltList(indexPath, baseline.text);
  assert.equal(
    isListCurrent(await readFile(indexPath, "utf8"), baseline.text),
    true,
  );

  await writeFile(
    path.join(beltsFolder, "alpha.yaml"),
    beltYaml({ name: "alpha-renamed", task: "audit sample manifests" }),
    "utf8",
  );
  await writeFile(
    path.join(beltsFolder, "bravo.yaml"),
    beltYaml({
      name: "bravo",
      version: "not-a-version",
      task: "format sample reports",
    }),
    "utf8",
  );
  await writeFile(
    path.join(beltsFolder, "charlie.yaml"),
    beltYaml({
      name: "charlie",
      task: "review sample accessibility",
      localServer: true,
    }),
    "utf8",
  );

  const failedBuild = async () =>
    buildBeltList(await readBeltFolder(beltsFolder));
  let result = await failedBuild();
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map(({ file }) => file),
    ["belts/alpha.yaml", "belts/bravo.yaml", "belts/charlie.yaml"],
  );
  assert.equal(await readFile(indexPath, "utf8"), baseline.text);

  await writeFile(
    path.join(beltsFolder, "alpha.yaml"),
    valid.get("alpha.yaml"),
    "utf8",
  );
  result = await failedBuild();
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map(({ file }) => file),
    ["belts/bravo.yaml", "belts/charlie.yaml"],
  );
  assert.equal(await readFile(indexPath, "utf8"), baseline.text);

  await writeFile(
    path.join(beltsFolder, "bravo.yaml"),
    valid.get("bravo.yaml"),
    "utf8",
  );
  result = await failedBuild();
  assert.equal(result.ok, false);
  assert.deepEqual(
    result.problems.map(({ file }) => file),
    ["belts/charlie.yaml"],
  );
  assert.equal(await readFile(indexPath, "utf8"), baseline.text);

  await writeFile(
    path.join(beltsFolder, "charlie.yaml"),
    valid.get("charlie.yaml"),
    "utf8",
  );
  const recovered = buildBeltList(await readBeltFolder(beltsFolder));
  const clean = buildBeltList(
    [...valid].map(([name, text]) => ({ name, text })),
  );
  assert.equal(recovered.ok, true);
  assert.equal(clean.ok, true);
  assert.equal(recovered.text, clean.text);

  await writeBeltList(indexPath, recovered.text);
  const committed = await readFile(indexPath, "utf8");
  assert.equal(isListCurrent(committed, recovered.text), true);
  const searchable = parsePublicBeltList(committed);
  assert.deepEqual(publicNames(searchable, "audit sample manifests"), [
    "alpha",
  ]);
  assert.deepEqual(publicNames(searchable, "format sample reports"), ["bravo"]);
  assert.deepEqual(publicNames(searchable, "review sample accessibility"), [
    "charlie",
  ]);
});
