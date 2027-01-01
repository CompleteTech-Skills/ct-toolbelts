import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltYaml(name, task) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${name} test belt.`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

async function fixture(t, label) {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), `list-readme-${label}-`),
  );
  const root = await realpath(temporary);
  const folder = path.join(root, "belts");
  await mkdir(folder);
  t.after(() => rm(root, { recursive: true, force: true }));
  return folder;
}

async function build(folder) {
  return buildBeltList(await readBeltFolder(folder));
}

test("README.md is ignored by public list generation without changing belt output", async (t) => {
  const docsOnly = await fixture(t, "docs-only");
  await writeFile(path.join(docsOnly, "README.md"), "# Public belts\n", "utf8");
  const empty = await build(docsOnly);
  assert.equal(empty.ok, true);
  assert.deepEqual(empty.list.belts, []);

  const withoutReadme = await fixture(t, "without-readme");
  const withReadme = await fixture(t, "with-readme");
  const belts = [
    ["alpha.yaml", beltYaml("alpha", "audit dependencies")],
    ["mixed.yaml", beltYaml("mixed", "review release checks")],
  ];
  for (const [name, text] of belts) {
    await writeFile(path.join(withoutReadme, name), text, "utf8");
    await writeFile(path.join(withReadme, name), text, "utf8");
  }
  await writeFile(
    path.join(withReadme, "README.md"),
    "# Updated docs\n",
    "utf8",
  );

  const baseline = await build(withoutReadme);
  const documented = await build(withReadme);
  assert.equal(baseline.ok, true);
  assert.equal(documented.ok, true);
  assert.equal(documented.text, baseline.text);
  assert.deepEqual(
    parsePublicBeltList(documented.text),
    parsePublicBeltList(baseline.text),
  );
  assert.equal(isListCurrent(baseline.text, documented.text), true);

  const committed = baseline.text;
  const changed = beltYaml("alpha", "audit updated dependencies");
  await writeFile(path.join(withReadme, "alpha.yaml"), changed, "utf8");
  const stale = await build(withReadme);
  assert.equal(stale.ok, true);
  assert.equal(isListCurrent(committed, stale.text), false);
  const current = await build(withReadme);
  assert.equal(current.ok, true);
  assert.equal(isListCurrent(current.text, stale.text), true);

  const withoutReadmeAfterChange = await fixture(t, "without-readme-changed");
  await writeFile(
    path.join(withoutReadmeAfterChange, "alpha.yaml"),
    changed,
    "utf8",
  );
  await writeFile(
    path.join(withoutReadmeAfterChange, "mixed.yaml"),
    belts[1][1],
    "utf8",
  );
  const changedBaseline = await build(withoutReadmeAfterChange);
  assert.equal(changedBaseline.ok, true);
  assert.equal(stale.text, changedBaseline.text);
  assert.deepEqual(
    parsePublicBeltList(stale.text),
    parsePublicBeltList(changedBaseline.text),
  );
});

test("README allowance does not admit unexpected files or nonregular entries", async (t) => {
  const unexpected = await fixture(t, "unexpected");
  await writeFile(path.join(unexpected, "README.md"), "# docs\n", "utf8");
  await writeFile(path.join(unexpected, "notes.txt"), "unexpected\n", "utf8");
  await assert.rejects(
    readBeltFolder(unexpected),
    /Unexpected file.*notes\.txt/,
  );

  const directory = await fixture(t, "directory");
  await mkdir(path.join(directory, "README.md"));
  await assert.rejects(readBeltFolder(directory), /Subfolder.*README\.md/);

  const linkFolder = await fixture(t, "symlink");
  const target = path.join(path.dirname(linkFolder), "README-target.md");
  await writeFile(target, "# docs\n", "utf8");
  t.after(() => rm(target, { force: true }));
  await symlink(target, path.join(linkFolder, "README.md"));
  await assert.rejects(readBeltFolder(linkFolder), /Symbolic link.*README\.md/);
});
