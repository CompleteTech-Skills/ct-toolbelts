import assert from "node:assert/strict";
import test from "node:test";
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
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const ALPHA = [
  "format_version: 1",
  "name: alpha",
  "version: 1.0.0",
  "description: Alpha belt for synthetic list tests.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - audit dependencies",
  "  - review accessibility",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  "    name: alpha-skill",
  "    repo: github.com/example-org/synthetic-skills",
  "    path: skills/alpha",
  '    commit: "0123456789abcdef0123456789abcdef01234567"',
  "",
].join("\n");

const ALPHA_REORDERED = [
  "items:",
  "  - path: skills/alpha",
  "    name: alpha-skill",
  "    kind: skill",
  "    repo: github.com/example-org/synthetic-skills",
  '    commit: "0123456789abcdef0123456789abcdef01234567"',
  "category: testing-and-quality",
  "tasks:",
  "  - audit dependencies",
  "  - review accessibility",
  "license: CC-BY-4.0",
  "description: Alpha belt for synthetic list tests.",
  "version: 1.0.0",
  "name: alpha",
  "format_version: 1",
  "",
].join("\n");

const ALPHA_QUOTED = ALPHA.replace("name: alpha", 'name: "alpha"')
  .replace("version: 1.0.0", "version: '1.0.0'")
  .replace(
    "tasks:\n  - audit dependencies",
    'tasks:\n  - "audit dependencies"',
  );

const BRAVO = [
  "format_version: 1",
  "name: bravo",
  "version: 2.0.0",
  "license: CC-BY-4.0",
  "tasks:",
  "  - format documents",
  "category: documents-and-files",
  "items:",
  "  - kind: skill",
  "    name: bravo-skill",
  "    repo: github.com/example-org/synthetic-skills",
  "    path: skills/bravo",
  '    commit: "fedcba9876543210fedcba9876543210fedcba98"',
  "",
].join("\n");

async function buildFrom(folder) {
  const result = buildBeltList(await readBeltFolder(folder));
  assert.equal(result.ok, true);
  return result;
}

function searchableMetadata(text) {
  return parsePublicBeltList(text).map((entry) => ({
    id: entry.id,
    name: entry.name,
    version: entry.version,
    tasks: entry.tasks,
    category: entry.category,
  }));
}

test("formatting drift changes list freshness only when normalized source text changes", async (t) => {
  const raw = await mkdtemp(path.join(os.tmpdir(), "list-formatting-drift-"));
  const root = await realpath(raw);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  const alphaPath = path.join(beltsFolder, "alpha.yaml");
  await writeFile(alphaPath, ALPHA, "utf8");
  await writeFile(path.join(beltsFolder, "bravo.yaml"), BRAVO, "utf8");

  const original = await buildFrom(beltsFolder);
  const originalBytes = original.text;
  const originalMetadata = searchableMetadata(original.text);
  const originalBravo = original.list.belts.find(
    (belt) => belt.file === "belts/bravo.yaml",
  );
  assert.ok(originalBravo);
  assert.deepEqual(
    originalMetadata.map(({ id }) => id),
    [
      'belt:["public-list","belts/alpha.yaml"]',
      'belt:["public-list","belts/bravo.yaml"]',
    ],
  );

  const formattingEdits = [
    ["comment edit", `${ALPHA}# harmless comment\n`],
    ["key reordering", ALPHA_REORDERED],
    ["equivalent quoting", ALPHA_QUOTED],
  ];
  for (const [label, editedSource] of formattingEdits) {
    await t.test(label, async () => {
      await writeFile(alphaPath, editedSource, "utf8");
      const rebuilt = await buildFrom(beltsFolder);
      assert.equal(isListCurrent(originalBytes, rebuilt.text), false);
      assert.deepEqual(searchableMetadata(rebuilt.text), originalMetadata);
      assert.deepEqual(
        rebuilt.list.belts.find((belt) => belt.file === "belts/bravo.yaml"),
        originalBravo,
      );
    });
  }

  await t.test("LF to CRLF is normalized", async () => {
    await writeFile(alphaPath, ALPHA.replaceAll("\n", "\r\n"), "utf8");
    const rebuilt = await buildFrom(beltsFolder);
    assert.equal(rebuilt.text, originalBytes);
    assert.equal(isListCurrent(originalBytes, rebuilt.text), true);
    assert.equal(
      isListCurrent(originalBytes.replaceAll("\n", "\r\n"), rebuilt.text),
      true,
    );
    assert.deepEqual(searchableMetadata(rebuilt.text), originalMetadata);
    assert.deepEqual(
      rebuilt.list.belts.find((belt) => belt.file === "belts/bravo.yaml"),
      originalBravo,
    );
  });

  await t.test("a real source value edit is detected separately", async () => {
    await writeFile(alphaPath, ALPHA.replace("1.0.0", "1.0.1"), "utf8");
    const rebuilt = await buildFrom(beltsFolder);
    assert.equal(isListCurrent(originalBytes, rebuilt.text), false);
    assert.notDeepEqual(searchableMetadata(rebuilt.text), originalMetadata);
  });

  await writeFile(alphaPath, ALPHA, "utf8");
  const restored = await buildFrom(beltsFolder);
  assert.equal(restored.text, originalBytes);
  assert.equal(isListCurrent(originalBytes, restored.text), true);
  assert.deepEqual(await readFile(alphaPath, "utf8"), ALPHA);
});
