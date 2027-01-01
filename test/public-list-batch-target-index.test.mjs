import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { PUBLIC_LIST_MAX_BYTES } from "../packages/core/src/public-list-limit.ts";
import { previewCombinedPublicListSizeLimit } from "../packages/core/src/public-list-combined-size-preview.ts";

function beltFile(name, description = "base") {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name.toLowerCase()}`,
      "version: 1.0.0",
      `description: ${JSON.stringify(description)}`,
      "license: CC-BY-4.0",
      "items:",
      "  - kind: skill",
      `    name: ${name.toLowerCase()}`,
      "    repo: github.com/example-org/skills",
      `    path: skills/${name.toLowerCase()}`,
      `    commit: ${"a".repeat(40)}`,
      "",
    ].join("\n"),
  };
}

function bytes(text) {
  return new TextEncoder().encode(text).byteLength;
}

test("indexes a reverse batch of replacements and additions at the byte limit", () => {
  const additions = [
    beltFile("new-one", "追加🌱"),
    beltFile("new-two", "café"),
  ];
  const makeBatch = (count) => {
    const baseline = Array.from({ length: count }, (_, index) =>
      beltFile(`belt-${String(index).padStart(5, "0")}`, `old-${index}`),
    );
    const replacements = baseline
      .slice(-32)
      .toReversed()
      .map((file) => beltFile(file.name.slice(0, -5), "é🧰界"));
    const byTarget = new Map(
      replacements.map((file) => [file.name.toLowerCase(), file]),
    );
    const candidateFiles = baseline.map(
      (file) => byTarget.get(file.name.toLowerCase()) ?? file,
    );
    return { baseline, replacements, candidateFiles };
  };

  const sample = buildBeltList([beltFile("sample")]);
  assert.equal(sample.ok, true);
  const averageEntryBytes =
    bytes(sample.text) - bytes('{\n  "list_version": 1,\n  "belts": []\n}\n');
  let count = Math.min(
    10000,
    Math.max(1, Math.floor(PUBLIC_LIST_MAX_BYTES / averageEntryBytes)),
  );
  let batch = makeBatch(count);
  let initialBuild = buildBeltList([...batch.candidateFiles, ...additions]);
  while (!initialBuild.ok && count > 1) {
    count = Math.max(1, count - 100);
    batch = makeBatch(count);
    initialBuild = buildBeltList([...batch.candidateFiles, ...additions]);
  }
  assert.equal(initialBuild.ok, true);
  for (let adjustment = 0; adjustment < 4; adjustment++) {
    const difference = PUBLIC_LIST_MAX_BYTES - bytes(initialBuild.text);
    if (difference > 500) {
      count = Math.min(
        10000,
        count + Math.max(1, Math.floor(difference / averageEntryBytes)),
      );
    } else if (difference < 0) {
      count = Math.max(
        1,
        count - Math.max(1, Math.ceil(-difference / averageEntryBytes)),
      );
    } else {
      break;
    }
    batch = makeBatch(count);
    initialBuild = buildBeltList([...batch.candidateFiles, ...additions]);
    assert.equal(initialBuild.ok, true);
  }
  const { baseline, replacements } = batch;
  assert.equal(initialBuild.ok, true);
  const padding = PUBLIC_LIST_MAX_BYTES - bytes(initialBuild.text);
  assert.ok(padding > 0 && padding <= 500);
  const targetName = replacements.at(-1).name;
  const paddedTarget = beltFile(
    targetName.slice(0, -5),
    `é🧰界${"x".repeat(padding)}`,
  );
  const exactReplacements = replacements.map((replacement) =>
    replacement.name === targetName ? paddedTarget : replacement,
  );
  const exactByTarget = new Map(
    exactReplacements.map((file) => [file.name.toLowerCase(), file]),
  );
  const exactCandidateFiles = baseline.map(
    (file) => exactByTarget.get(file.name.toLowerCase()) ?? file,
  );
  const exactBuild = buildBeltList([...exactCandidateFiles, ...additions]);
  assert.equal(exactBuild.ok, true);
  assert.equal(bytes(exactBuild.text), PUBLIC_LIST_MAX_BYTES);

  const preview = previewCombinedPublicListSizeLimit(
    baseline,
    additions,
    exactReplacements,
  );
  assert.equal(preview.status, "fits");
  assert.equal(preview.candidateBytes, bytes(exactBuild.text));

  const oneByteOverReplacement = beltFile(
    targetName.slice(0, -5),
    `é🧰界${"x".repeat(padding + 1)}`,
  );
  const over = previewCombinedPublicListSizeLimit(
    baseline,
    additions,
    exactReplacements.map((replacement) =>
      replacement.name === targetName ? oneByteOverReplacement : replacement,
    ),
  );
  assert.equal(over.status, "exceeds-limit");
  assert.equal(over.withinLimit, false);
});

test("attributes case-folded duplicate targets, missing targets, and invalid filenames", () => {
  const baseline = [beltFile("alpha", "original")];
  const caseVariant = previewCombinedPublicListSizeLimit(
    baseline,
    [beltFile("beta", "first")],
    [beltFile("BETA", "second")],
  );
  assert.equal(caseVariant.status, "repeated-target");
  assert.equal(caseVariant.problems[0].file, "belts/BETA.yaml");

  const absent = previewCombinedPublicListSizeLimit(
    baseline,
    [],
    [beltFile("missing", "replacement")],
  );
  assert.equal(absent.status, "missing-replacement");
  assert.equal(absent.problems[0].file, "belts/missing.yaml");

  const invalidName = previewCombinedPublicListSizeLimit(
    baseline,
    [],
    [{ name: "folder/invalid.yaml", text: "invalid" }],
  );
  assert.equal(invalidName.status, "invalid-candidate");
  assert.equal(invalidName.problems[0].file, "belts/folder/invalid.yaml");
});
