import test from "node:test";
import assert from "node:assert/strict";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkPublicBelt,
  checkPublicBeltIndex,
  isPublicBeltDirectoryEntry,
  isPublicBeltFileName,
  PUBLIC_BELT_LICENSE,
} from "../packages/core/src/public-belt-file.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const beltsDir = join(root, "belts");
const validBelt = `format_version: 1\nname: example\nversion: "1.0.0"\nlicense: CC-BY-4.0\nitems:\n  - kind: tool\n    server: example\n    url: https://example.org/mcp\n    tools:\n      - name: inspect\n        fingerprint: sha256:${"a".repeat(64)}\n`;

test("accepts a valid public belt", () => {
  const result = checkPublicBelt("example.yaml", validBelt);
  assert.equal(PUBLIC_BELT_LICENSE, "CC-BY-4.0");
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.belt.name, "example");
});

test("refuses a missing or different licence", () => {
  for (const text of [
    validBelt.replace("license: CC-BY-4.0\n", ""),
    validBelt.replace("CC-BY-4.0", "MIT"),
  ]) {
    const result = checkPublicBelt("example.yaml", text);
    assert.equal(result.ok, false);
    if (!result.ok)
      assert.ok(result.problems.some((p) => p.field === "license"));
  }
});

test("refuses a belt name that differs from its file name", () => {
  const result = checkPublicBelt("Example.yaml", validBelt);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.problems.some((p) => p.field === "name"));
});

test("reports both the licence and name when both are wrong", () => {
  const text = validBelt.replace("license: CC-BY-4.0\n", "");
  const result = checkPublicBelt("different.yaml", text);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(
      result.problems.map((problem) => problem.field),
      ["license", "name"],
    );
    assert.deepEqual(
      result.problems.map((problem) => problem.line),
      [1, 2],
    );
    assert.ok(result.problems.every((problem) => problem.fix.length > 0));
  }
});

test("returns portable reader problems for a server without an address", () => {
  const text = validBelt.replace("    url: https://example.org/mcp\n", "");
  const result = checkPublicBelt("example.yaml", text);
  assert.equal(result.ok, false);
  if (!result.ok)
    assert.ok(result.problems.some((p) => p.field === "items[0]"));
});

test("accepts only safe direct lowercase YAML file names", () => {
  for (const name of ["a.yaml", "a.b_2-X.yaml", "A.yaml"])
    assert.equal(isPublicBeltFileName(name), true);
  for (const name of [
    "a.YAML",
    ".yaml",
    "-a.yaml",
    "a b.yaml",
    "a.yaml/child",
    "dir/a.yaml",
    "dir\\a.yaml",
    `${"a".repeat(65)}.yaml`,
  ]) {
    assert.equal(isPublicBeltFileName(name), false, name);
    assert.equal(checkPublicBelt(name, validBelt).ok, false);
  }
});

test("checks an optional public belt index against files in its folder", () => {
  const beltFiles = new Set(["example.yaml"]);
  assert.equal(checkPublicBeltIndex(undefined, beltFiles), true);
  assert.equal(
    checkPublicBeltIndex(
      '{"list_version":1,"belts":[{"file":"belts/example.yaml","sha256":"abc","belt":{}}]}',
      beltFiles,
    ),
    true,
  );
  assert.equal(
    checkPublicBeltIndex(
      '{"list_version":1,"belts":[{"file":"belts/missing.yaml"}]}',
      beltFiles,
    ),
    false,
  );
  assert.equal(
    checkPublicBeltIndex(
      '{"list_version":2,"belts":[{"file":"belts/example.yaml"}]}',
      beltFiles,
    ),
    false,
  );
  assert.equal(
    checkPublicBeltIndex(
      '{"list_version":1,"belts":["example.yaml"]}',
      beltFiles,
    ),
    false,
  );
  assert.equal(checkPublicBeltIndex('["example.yaml"]', beltFiles), false);
  assert.equal(checkPublicBeltIndex("{not json}", beltFiles), false);
  assert.equal(
    checkPublicBeltIndex(
      '{"list_version":1,"belts":[{"file":"belts/../example.yaml"}]}',
      beltFiles,
    ),
    false,
  );
});

test("allows only the generated index and documented belt folder files", () => {
  assert.equal(isPublicBeltDirectoryEntry("index.json"), true);
  assert.equal(isPublicBeltDirectoryEntry("LICENSING.md"), true);
  assert.equal(isPublicBeltDirectoryEntry("README.md"), true);
  assert.equal(isPublicBeltDirectoryEntry("extra.json"), false);
  assert.equal(isPublicBeltDirectoryEntry("nested/index.json"), false);
});

test("every belts entry is a licence document or a valid public belt", async () => {
  const entries = await readdir(beltsDir, { withFileTypes: true });
  const beltFiles = new Set(
    entries.map((entry) => entry.name).filter(isPublicBeltFileName),
  );
  const index = entries.find((entry) => entry.name === "index.json");
  assert.equal(
    checkPublicBeltIndex(
      index ? await readFile(join(beltsDir, "index.json"), "utf8") : undefined,
      beltFiles,
    ),
    true,
  );
  for (const entry of entries) {
    assert.equal(entry.isSymbolicLink(), false, `${entry.name} is a link`);
    assert.equal(entry.isDirectory(), false, `${entry.name} is a subfolder`);
    assert.equal(entry.isFile(), true, `${entry.name} is not a file`);
    assert.equal(isPublicBeltDirectoryEntry(entry.name), true, entry.name);
    if (entry.name === "LICENSING.md" || entry.name === "README.md") continue;
    if (entry.name === "index.json") continue;
    assert.equal(isPublicBeltFileName(entry.name), true, entry.name);
    const details = await lstat(join(beltsDir, entry.name));
    assert.equal(details.isSymbolicLink(), false, entry.name);
    const result = checkPublicBelt(
      entry.name,
      await readFile(join(beltsDir, entry.name), "utf8"),
    );
    assert.equal(result.ok, true, JSON.stringify(result));
  }
});

test("keeps the MIT code licence and identifies CC BY 4.0 in both folders", async () => {
  const mit = await readFile(join(root, "LICENSE"), "utf8");
  assert.match(mit, /^MIT License\r?\n/);
  assert.match(mit, /Permission is hereby granted, free of charge/);
  for (const file of ["belts/LICENSING.md", "docs/LICENSING.md"]) {
    const text = await readFile(join(root, file), "utf8");
    assert.match(text, /CC BY 4\.0/);
    assert.match(text, /\]\(\.\.\/LICENSE\)/);
  }
});
