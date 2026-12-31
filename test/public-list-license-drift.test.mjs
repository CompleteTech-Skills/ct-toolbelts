import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readBeltFolder } from "../packages/core/src/belt-list.ts";
import { comparePublicListLicenseDrift } from "../packages/core/src/public-list-license-drift.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function belt(name, version, license, { comment = "" } = {}) {
  return [
    `format_version: 1`,
    `name: ${name}`,
    `version: ${version}`,
    `license: ${JSON.stringify(license)}`,
    `items:`,
    `  - kind: skill`,
    `    name: ${name}-skill`,
    `    repo: github.com/example-org/synthetic-skills`,
    `    path: skills/${name}`,
    `    commit: ${COMMIT}`,
    comment,
    "",
  ].join("\n");
}

async function buildSnapshot(folder) {
  const files = await readBeltFolder(folder);
  const belts = files.map(({ name, text }) => {
    const parsed = readBelt(text, "portable");
    assert.equal(parsed.ok, true);
    return {
      file: `belts/${name}`,
      sha256: "synthetic-license-drift-fixture",
      belt: parsed.belt,
    };
  });
  return { list_version: 1, belts };
}

async function writeBelts(folder, files) {
  for (const [name, text] of Object.entries(files)) {
    await writeFile(path.join(folder, `${name}.yaml`), text, "utf8");
  }
}

test("license drift reports exact declaration changes, additions, and removals", async (t) => {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-list-license-drift-"),
  );
  const root = await realpath(raw);
  const previousFolder = path.join(root, "previous");
  const currentFolder = path.join(root, "current");
  await mkdir(previousFolder);
  await mkdir(currentFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeBelts(previousFolder, {
    alpha: belt("alpha", "1.0.0", "Custom License  ©"),
    bravo: belt("bravo", "2.0.0", "Shared License"),
    charlie: belt("charlie", "3.0.0", "Removed License"),
    delta: belt("delta", "4.0.0", "Stable License"),
    echo: belt("echo", "5.0.0", "Shared License"),
  });
  await writeBelts(currentFolder, {
    echo: belt("echo", "5.0.0", "Shared License"),
    delta: belt("delta", "4.1.0", "Stable License"),
    bravo: belt("bravo", "2.1.0", "Shared License"),
    foxtrot: belt("foxtrot", "1.0.0", "New License"),
    alpha: belt("alpha", "1.0.0", "A different declared text"),
  });

  const previous = await buildSnapshot(previousFolder);
  const current = await buildSnapshot(currentFolder);
  assert.deepEqual(comparePublicListLicenseDrift(previous, current), [
    {
      beltName: "alpha",
      change: "changed",
      previous: { version: "1.0.0", license: "Custom License  ©" },
      current: { version: "1.0.0", license: "A different declared text" },
    },
    {
      beltName: "charlie",
      change: "removed",
      previous: { version: "3.0.0", license: "Removed License" },
    },
    {
      beltName: "foxtrot",
      change: "added",
      current: { version: "1.0.0", license: "New License" },
    },
  ]);
});

test("source formatting and file order do not create license drift", async (t) => {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "public-list-license-format-"),
  );
  const root = await realpath(raw);
  const previousFolder = path.join(root, "previous");
  const currentFolder = path.join(root, "current");
  await mkdir(previousFolder);
  await mkdir(currentFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeBelts(previousFolder, {
    alpha: belt("alpha", "1.0.0", "Same License"),
    bravo: belt("bravo", "1.0.0", "Same License"),
  });
  await writeBelts(currentFolder, {
    bravo: belt("bravo", "1.0.0", "Same License", { comment: "# source note" }),
    alpha: belt("alpha", "1.0.0", "Same License", {
      comment: "# reordered files",
    }),
  });

  assert.deepEqual(
    comparePublicListLicenseDrift(
      await buildSnapshot(previousFolder),
      await buildSnapshot(currentFolder),
    ),
    [],
  );
});
