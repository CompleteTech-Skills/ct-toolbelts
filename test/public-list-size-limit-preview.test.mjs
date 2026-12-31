import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { PUBLIC_LIST_MAX_BYTES } from "../packages/core/src/public-list-limit.ts";
import { previewPublicListSizeLimit } from "../packages/core/src/public-list-size-limit-preview.ts";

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
  const target = PUBLIC_LIST_MAX_BYTES;
  let low = 1;
  let high = 10000;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const files = Array.from({ length: middle }, (_, i) =>
      beltFile(`belt-${String(i).padStart(5, "0")}`, undefined),
    );
    const result = buildBeltList(files);
    if (result.ok && Buffer.byteLength(result.text, "utf8") < target) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }

  const files = Array.from({ length: low }, (_, i) =>
    beltFile(`belt-${String(i).padStart(5, "0")}`, undefined),
  );
  const baseResult = buildBeltList(files);
  assert.equal(baseResult.ok, true);
  const baseBytes = Buffer.byteLength(baseResult.text, "utf8");
  const shortfall = target - baseBytes;
  assert.ok(shortfall >= 0 && shortfall <= 500);

  const probe = [...files];
  probe[probe.length - 1] = beltFile(
    `belt-${String(low - 1).padStart(5, "0")}`,
    "x",
  );
  const probeResult = buildBeltList(probe);
  assert.equal(probeResult.ok, true);
  const overhead = Buffer.byteLength(probeResult.text, "utf8") - baseBytes - 1;

  files[files.length - 1] = beltFile(
    `belt-${String(low - 1).padStart(5, "0")}`,
    "x".repeat(shortfall - overhead),
  );
  const exactResult = buildBeltList(files);
  assert.equal(exactResult.ok, true);
  assert.equal(Buffer.byteLength(exactResult.text, "utf8"), target);
  return { files, lastIndex: low - 1, descriptionLength: shortfall - overhead };
}

test("previews an addition that fits without mutating inputs", () => {
  const baseline = [beltFile("alpha", "First belt")];
  const snapshot = structuredClone(baseline);
  const proposed = beltFile("beta", "Second belt");

  const preview = previewPublicListSizeLimit(baseline, proposed, "add");
  assert.deepEqual(baseline, snapshot);

  const baseBuilt = buildBeltList(baseline);
  const candBuilt = buildBeltList([...baseline, proposed]);
  assert.equal(baseBuilt.ok, true);
  assert.equal(candBuilt.ok, true);
  const expectedBase = Buffer.byteLength(baseBuilt.text, "utf8");
  const expectedCand = Buffer.byteLength(candBuilt.text, "utf8");

  assert.equal(preview.status, "fits");
  assert.equal(preview.withinLimit, true);
  assert.equal(preview.mode, "add");
  assert.equal(preview.proposedFile, "belts/beta.yaml");
  assert.equal(preview.limitBytes, PUBLIC_LIST_MAX_BYTES);
  assert.equal(preview.baselineBytes, expectedBase);
  assert.equal(preview.candidateBytes, expectedCand);
  assert.equal(preview.byteDelta, expectedCand - expectedBase);
  assert.equal(preview.remainingBytes, PUBLIC_LIST_MAX_BYTES - expectedCand);
  assert.ok(preview.byteDelta > 0);
});

test("counts multibyte UTF-8 description bytes accurately", () => {
  const baseline = [beltFile("alpha", "Base")];
  const description = "é".repeat(40) + " ".repeat(2) + "🧰".repeat(10);
  const proposed = beltFile("unicode", description);

  const preview = previewPublicListSizeLimit(baseline, proposed, "add");
  const candBuilt = buildBeltList([...baseline, proposed]);
  assert.equal(candBuilt.ok, true);
  const expectedCandBytes = Buffer.byteLength(candBuilt.text, "utf8");

  assert.equal(preview.status, "fits");
  assert.equal(preview.candidateBytes, expectedCandBytes);
  assert.ok(
    expectedCandBytes > candBuilt.text.length,
    "encoded UTF-8 byte count must exceed UTF-16 code-unit length",
  );
  assert.equal(
    preview.remainingBytes,
    PUBLIC_LIST_MAX_BYTES - expectedCandBytes,
  );
});

test("counts JSON-escaped text bytes accurately", () => {
  const baseline = [beltFile("alpha", "Simple")];
  const escapedDescription = 'Check "quotes", \\backslashes\\, and lines.';
  const proposed = beltFile("escaped", escapedDescription);

  const preview = previewPublicListSizeLimit(baseline, proposed, "add");
  const baseBuilt = buildBeltList(baseline);
  const candBuilt = buildBeltList([...baseline, proposed]);
  assert.equal(baseBuilt.ok, true);
  assert.equal(candBuilt.ok, true);

  const expectedBase = Buffer.byteLength(baseBuilt.text, "utf8");
  const expectedCand = Buffer.byteLength(candBuilt.text, "utf8");

  assert.equal(preview.status, "fits");
  assert.equal(preview.candidateBytes, expectedCand);
  assert.equal(preview.byteDelta, expectedCand - expectedBase);
  assert.ok(candBuilt.text.includes('\\"quotes\\"'));
  assert.ok(candBuilt.text.includes("\\\\backslashes\\\\"));
});

test("previews a smaller replacement with negative byte delta", () => {
  const baseline = [beltFile("alpha", "x".repeat(200))];
  const proposed = beltFile("alpha", "tiny");

  const preview = previewPublicListSizeLimit(baseline, proposed, "replace");
  assert.equal(preview.status, "fits");
  assert.equal(preview.withinLimit, true);
  assert.equal(preview.mode, "replace");
  assert.equal(preview.proposedFile, "belts/alpha.yaml");
  assert.ok(preview.byteDelta < 0);
  assert.equal(
    preview.candidateBytes,
    preview.baselineBytes + preview.byteDelta,
  );
  assert.equal(
    preview.remainingBytes,
    PUBLIC_LIST_MAX_BYTES - preview.candidateBytes,
  );
});

test("distinguishes replacement from accidental duplicate names", () => {
  const baseline = [beltFile("alpha", "Original")];

  const dupExact = previewPublicListSizeLimit(
    baseline,
    beltFile("alpha", "Duplicate"),
    "add",
  );
  assert.equal(dupExact.status, "invalid-candidate");
  assert.equal(dupExact.mode, "add");
  assert.match(
    dupExact.problems[0].message,
    /clashes with "belts\/alpha\.yaml"/,
  );

  const dupCase = previewPublicListSizeLimit(
    baseline,
    beltFile("Alpha", "Case clash"),
    "add",
  );
  assert.equal(dupCase.status, "invalid-candidate");
  assert.match(
    dupCase.problems[0].message,
    /clashes with "belts\/Alpha\.yaml"/,
  );

  const replaceOk = previewPublicListSizeLimit(
    baseline,
    beltFile("alpha", "Updated"),
    "replace",
  );
  assert.equal(replaceOk.status, "fits");
  assert.equal(replaceOk.mode, "replace");

  const replaceMissing = previewPublicListSizeLimit(
    baseline,
    beltFile("missing", "Does not exist"),
    "replace",
  );
  assert.equal(replaceMissing.status, "invalid-candidate");
  assert.equal(replaceMissing.mode, "replace");
  assert.match(replaceMissing.problems[0].message, /no matching belt exists/i);
});

test("handles exact PUBLIC_LIST_MAX_BYTES boundary and 1-byte overflow", () => {
  const { files, lastIndex, descriptionLength } = makeExactLimitFiles();
  const lastName = `belt-${String(lastIndex).padStart(5, "0")}`;
  const baseline = files.map((file, idx) =>
    idx === lastIndex
      ? beltFile(lastName, "x".repeat(descriptionLength - 1))
      : file,
  );

  const exactFit = previewPublicListSizeLimit(
    baseline,
    beltFile(lastName, "x".repeat(descriptionLength)),
    "replace",
  );
  assert.equal(exactFit.status, "fits");
  assert.equal(exactFit.withinLimit, true);
  assert.equal(exactFit.baselineBytes, PUBLIC_LIST_MAX_BYTES - 1);
  assert.equal(exactFit.candidateBytes, PUBLIC_LIST_MAX_BYTES);
  assert.equal(exactFit.byteDelta, 1);
  assert.equal(exactFit.remainingBytes, 0);

  const oneOver = previewPublicListSizeLimit(
    baseline,
    beltFile(lastName, "x".repeat(descriptionLength + 1)),
    "replace",
  );
  assert.equal(oneOver.status, "exceeds-limit");
  assert.equal(oneOver.withinLimit, false);
  assert.equal(oneOver.baselineBytes, PUBLIC_LIST_MAX_BYTES - 1);
  assert.equal(oneOver.limitBytes, PUBLIC_LIST_MAX_BYTES);
  assert.equal(oneOver.problems[0].file, "belts/index.json");
  assert.match(oneOver.problems[0].message, /5 MiB/);
});

test("preserves builder errors for invalid baseline and invalid candidate", () => {
  const invalidBaseline = [{ name: "broken.yaml", text: "not: [valid" }];
  const proposed = beltFile("beta", "Valid");
  const basePreview = previewPublicListSizeLimit(
    invalidBaseline,
    proposed,
    "add",
  );
  assert.equal(basePreview.status, "invalid-baseline");
  assert.ok(basePreview.problems.length > 0);
  assert.equal(basePreview.problems[0].file, "belts/broken.yaml");

  const validBaseline = [beltFile("alpha", "Valid")];
  const badCandidate = {
    name: "wrong-name.yaml",
    text: beltFile("different", "Mismatch").text,
  };
  const candPreview = previewPublicListSizeLimit(
    validBaseline,
    badCandidate,
    "add",
  );
  assert.equal(candPreview.status, "invalid-candidate");
  assert.ok(typeof candPreview.baselineBytes === "number");
  assert.match(
    candPreview.problems[0].message,
    /Belt name must match its file name\./,
  );

  const badExt = previewPublicListSizeLimit(
    validBaseline,
    { name: "bad.txt", text: "" },
    "replace",
  );
  assert.equal(badExt.status, "invalid-candidate");
  assert.match(
    badExt.problems[0].message,
    /Expected a direct \.yaml belt file/,
  );
});
