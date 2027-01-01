import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { PUBLIC_LIST_MAX_BYTES } from "../packages/core/src/public-list-limit.ts";
import { previewPublicListSizeLimit } from "../packages/core/src/public-list-size-limit-preview.ts";
import { previewCombinedPublicListSizeLimit } from "../packages/core/src/public-list-combined-size-preview.ts";

function beltFile(name, description) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      ...(description === undefined
        ? []
        : [`description: ${JSON.stringify(description)}`]),
      "license: CC-BY-4.0",
      "items:",
      "  - kind: skill",
      `    name: ${name}`,
      "    repo: github.com/example-org/skills",
      `    path: skills/${name}`,
      `    commit: ${"a".repeat(40)}`,
      "",
    ].join("\n"),
  };
}

function makeExactLimitFiles() {
  let low = 1;
  let high = 10000;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const files = Array.from({ length: middle }, (_, index) =>
      beltFile(`belt-${String(index).padStart(5, "0")}`),
    );
    const result = buildBeltList(files);
    if (
      result.ok &&
      Buffer.byteLength(result.text, "utf8") < PUBLIC_LIST_MAX_BYTES
    ) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  const files = Array.from({ length: low }, (_, index) =>
    beltFile(`belt-${String(index).padStart(5, "0")}`),
  );
  const base = buildBeltList(files);
  assert.equal(base.ok, true);
  const shortfall =
    PUBLIC_LIST_MAX_BYTES - Buffer.byteLength(base.text, "utf8");
  const lastIndex = files.length - 1;
  const lastName = `belt-${String(lastIndex).padStart(5, "0")}`;
  const probeFiles = [...files];
  probeFiles[lastIndex] = beltFile(lastName, "x");
  const probe = buildBeltList(probeFiles);
  assert.equal(probe.ok, true);
  const overhead =
    Buffer.byteLength(probe.text, "utf8") -
    Buffer.byteLength(base.text, "utf8") -
    1;
  const descriptionLength = shortfall - overhead;
  files[lastIndex] = beltFile(lastName, "x".repeat(descriptionLength));
  const exact = buildBeltList(files);
  assert.equal(exact.ok, true);
  assert.equal(Buffer.byteLength(exact.text, "utf8"), PUBLIC_LIST_MAX_BYTES);
  return { files, lastIndex, descriptionLength };
}

test("combined additions overflow when each addition fits by itself", () => {
  const { files } = makeExactLimitFiles();
  const baseline = files.slice(0, -2);
  const additions = [
    beltFile("a", "x".repeat(250)),
    beltFile("b", "x".repeat(250)),
  ];

  for (const addition of additions) {
    const individual = previewCombinedPublicListSizeLimit(
      baseline,
      [addition],
      [],
    );
    assert.equal(individual.status, "fits");
  }
  const combined = previewCombinedPublicListSizeLimit(baseline, additions, []);
  assert.equal(combined.status, "exceeds-limit");
  assert.equal(combined.withinLimit, false);
  assert.ok(combined.baselineBytes < PUBLIC_LIST_MAX_BYTES);
});

test("a smaller replacement offsets an addition independent of input order", () => {
  const baseline = [
    beltFile("alpha", "x".repeat(500)),
    beltFile("bravo", "steady"),
  ];
  const addition = beltFile("charlie", "moderate addition");
  const replacement = beltFile("alpha", "tiny");
  const expectedFiles = [replacement, baseline[1], addition];
  const expected = buildBeltList(expectedFiles);
  assert.equal(expected.ok, true);

  const forward = previewCombinedPublicListSizeLimit(
    baseline,
    [addition],
    [replacement],
  );
  const reverse = previewCombinedPublicListSizeLimit(
    [...baseline].reverse(),
    [addition],
    [replacement],
  );
  assert.equal(forward.status, "fits");
  assert.equal(reverse.status, "fits");
  assert.equal(
    forward.candidateBytes,
    Buffer.byteLength(expected.text, "utf8"),
  );
  assert.equal(reverse.candidateBytes, forward.candidateBytes);
  assert.equal(
    forward.byteDelta,
    forward.candidateBytes - forward.baselineBytes,
  );
  assert.equal(
    forward.remainingBytes,
    PUBLIC_LIST_MAX_BYTES - forward.candidateBytes,
  );
});

test("counts multibyte descriptions and agrees with the single edit preview", () => {
  const baseline = [beltFile("alpha", "Base")];
  const addition = beltFile("unicode", "é🧰界".repeat(30));
  const combined = previewCombinedPublicListSizeLimit(baseline, [addition], []);
  const single = previewPublicListSizeLimit(baseline, addition, "add");
  assert.equal(combined.status, "fits");
  assert.equal(single.status, "fits");
  assert.equal(combined.baselineBytes, single.baselineBytes);
  assert.equal(combined.candidateBytes, single.candidateBytes);
  assert.equal(combined.byteDelta, single.byteDelta);
  assert.equal(combined.remainingBytes, single.remainingBytes);
});

test("reports repeated targets, missing replacements, and invalid documents separately", () => {
  const baseline = [beltFile("alpha", "Original")];
  assert.equal(
    previewCombinedPublicListSizeLimit(
      baseline,
      [beltFile("beta")],
      [beltFile("BETA")],
    ).status,
    "repeated-target",
  );
  assert.equal(
    previewCombinedPublicListSizeLimit(baseline, [], [beltFile("missing")])
      .status,
    "missing-replacement",
  );
  const invalid = { name: "beta.yaml", text: "not: [valid" };
  const result = previewCombinedPublicListSizeLimit(baseline, [invalid], []);
  assert.equal(result.status, "invalid-candidate");
  assert.ok(result.problems.length > 0);
  const invalidReplacement = previewCombinedPublicListSizeLimit(
    baseline,
    [],
    [{ name: "broken.txt", text: "invalid" }],
  );
  assert.equal(invalidReplacement.status, "invalid-candidate");
});
