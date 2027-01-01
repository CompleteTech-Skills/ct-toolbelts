import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { checkPublicBelt } from "../packages/core/src/public-belt-file.ts";
import { PUBLIC_LIST_MAX_BYTES } from "../packages/core/src/public-list-limit.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { previewCombinedPublicListSizeLimit } from "../packages/core/src/public-list-combined-size-preview.ts";

const PER_FILE_MAX_BYTES = 256 * 1024;
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const TARGET_HEADROOM = 120;

const ESCAPE_RICH_CHUNK = 'q"s\\n\nt\tr\r\b\f\u0007é界🧰';

function utf8Bytes(text) {
  return Buffer.byteLength(text, "utf8");
}

function repeatToCodePoints(chunk, count) {
  const unit = [...chunk];
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.push(unit[i % unit.length]);
  }
  return out.join("");
}

function beltFile(name, description, itemCount = 1) {
  const items = Array.from({ length: itemCount }, (_, index) => [
    "  - kind: skill",
    `    name: ${name}-${index}`,
    "    repo: github.com/example-org/skills",
    `    path: skills/${name}-${index}`,
    `    commit: ${index % 2 === 0 ? COMMIT_A : COMMIT_B}`,
  ]).flat();

  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      `description: ${JSON.stringify(description)}`,
      "license: CC-BY-4.0",
      "items:",
      ...items,
      "",
    ].join("\n"),
  };
}

function assertValidSourceFile(file) {
  assert.ok(
    utf8Bytes(file.text) <= PER_FILE_MAX_BYTES,
    `${file.name} should stay within the 256 KiB per-file limit`,
  );
  const checked = checkPublicBelt(file.name, file.text);
  assert.equal(checked.ok, true, `${file.name} should be a valid public belt`);
  const single = buildBeltList([file]);
  assert.equal(
    single.ok,
    true,
    `${file.name} should build on its own within the list limit`,
  );
}

function applyReplacements(baselineFiles, replacements) {
  const byLowerStem = new Map(
    replacements.map((file) => [
      file.name.slice(0, -".yaml".length).toLowerCase(),
      file,
    ]),
  );
  return baselineFiles.map((file) => {
    const stem = file.name.slice(0, -".yaml".length).toLowerCase();
    return byLowerStem.get(stem) ?? file;
  });
}

function buildScenario() {
  const largeEscaped = repeatToCodePoints(ESCAPE_RICH_CHUNK, 320);
  const smallEscaped = repeatToCodePoints(ESCAPE_RICH_CHUNK, 12);

  const alphaBase = beltFile("alpha", smallEscaped);
  const bravoBase = beltFile("bravo", largeEscaped);
  const fillerDesc = repeatToCodePoints(ESCAPE_RICH_CHUNK, 400);
  const fillerItemCount = 10;

  // Measure the base and a single filler entry to jump directly to the right count.
  const baseOnly = buildBeltList([alphaBase, bravoBase]);
  assert.equal(baseOnly.ok, true);
  const sampleFiller = beltFile("filler-0000", fillerDesc, fillerItemCount);
  const baseWithOne = buildBeltList([alphaBase, bravoBase, sampleFiller]);
  assert.equal(baseWithOne.ok, true);
  const fillerStride = utf8Bytes(baseWithOne.text) - utf8Bytes(baseOnly.text);
  const baseBytes = utf8Bytes(baseOnly.text);

  // Reserve space for a tuner belt so we can absorb any exact shortfall.
  const targetBaseline = PUBLIC_LIST_MAX_BYTES - TARGET_HEADROOM;
  const tunerBase = beltFile("tuner", "t", 1);
  const baseWithTuner = buildBeltList([alphaBase, bravoBase, tunerBase]);
  assert.equal(baseWithTuner.ok, true);
  const tunerBaseBytes = utf8Bytes(baseWithTuner.text) - baseBytes;

  let fillerCount = Math.floor(
    (targetBaseline - baseBytes - tunerBaseBytes) / fillerStride,
  );
  // Ensure we leave at least 10 bytes and at most 450 bytes for tuner's ASCII pad.
  while (
    targetBaseline - baseBytes - tunerBaseBytes - fillerCount * fillerStride <
    10
  ) {
    fillerCount -= 1;
  }

  const fillers = Array.from({ length: fillerCount }, (_, index) =>
    beltFile(
      `filler-${String(index).padStart(4, "0")}`,
      fillerDesc,
      fillerItemCount,
    ),
  );
  let remaining =
    targetBaseline -
    utf8Bytes(
      buildBeltList([alphaBase, bravoBase, tunerBase, ...fillers]).text,
    );

  // Add small tuner items if remaining exceeds a single 500-char description.
  let tunerItemCount = 1;
  if (remaining > 400) {
    const tunerTwo = beltFile("tuner", "t", 2);
    const itemStride =
      utf8Bytes(
        buildBeltList([alphaBase, bravoBase, tunerTwo, ...fillers]).text,
      ) -
      utf8Bytes(
        buildBeltList([alphaBase, bravoBase, tunerBase, ...fillers]).text,
      );
    const extraItems = Math.floor(remaining / itemStride);
    tunerItemCount += extraItems;
    const tunedBase = beltFile("tuner", "t", tunerItemCount);
    remaining =
      targetBaseline -
      utf8Bytes(
        buildBeltList([alphaBase, bravoBase, tunedBase, ...fillers]).text,
      );
  }

  assert.ok(remaining >= 0 && remaining < 499, `remaining=${remaining}`);
  const tuner = beltFile("tuner", `t${"p".repeat(remaining)}`, tunerItemCount);

  const baseline = [alphaBase, bravoBase, tuner, ...fillers];
  const baselineBuilt = buildBeltList(baseline);
  assert.equal(baselineBuilt.ok, true);
  assert.equal(
    utf8Bytes(baselineBuilt.text),
    PUBLIC_LIST_MAX_BYTES - TARGET_HEADROOM,
  );

  // Exchange the escape-rich multibyte descriptions simultaneously, adding
  // trailing ASCII characters to alpha's replacement to straddle the exact limit.
  const exactAlpha = beltFile(
    "alpha",
    `${largeEscaped}${"x".repeat(TARGET_HEADROOM)}`,
  );
  const belowAlpha = beltFile(
    "alpha",
    `${largeEscaped}${"x".repeat(TARGET_HEADROOM - 1)}`,
  );
  const overAlpha = beltFile(
    "alpha",
    `${largeEscaped}${"x".repeat(TARGET_HEADROOM + 1)}`,
  );
  const bravoReplacement = beltFile("bravo", smallEscaped);

  return {
    baseline,
    baselineBuilt,
    largeEscaped,
    smallEscaped,
    exactAlpha,
    belowAlpha,
    overAlpha,
    bravoReplacement,
  };
}

test("simultaneous escape-rich multibyte exchange straddles the exact public list limit", () => {
  const {
    baseline,
    baselineBuilt,
    largeEscaped,
    smallEscaped,
    exactAlpha,
    belowAlpha,
    overAlpha,
    bravoReplacement,
  } = buildScenario();

  const baselineBytes = utf8Bytes(baselineBuilt.text);
  assert.equal(baselineBytes, PUBLIC_LIST_MAX_BYTES - TARGET_HEADROOM);

  for (const file of [
    baseline[0],
    baseline[1],
    baseline.at(-1),
    exactAlpha,
    belowAlpha,
    overAlpha,
    bravoReplacement,
  ]) {
    assertValidSourceFile(file);
  }

  // Applying only alpha's replacement exceeds the aggregate limit alone.
  const alphaOnlyPreview = previewCombinedPublicListSizeLimit(
    baseline,
    [],
    [exactAlpha],
  );
  assert.equal(alphaOnlyPreview.status, "exceeds-limit");
  assert.equal(alphaOnlyPreview.withinLimit, false);
  assert.equal(alphaOnlyPreview.limitBytes, PUBLIC_LIST_MAX_BYTES);
  assert.equal(alphaOnlyPreview.baselineBytes, baselineBytes);
  assert.equal("candidateBytes" in alphaOnlyPreview, false);
  assert.equal("byteDelta" in alphaOnlyPreview, false);
  assert.equal("remainingBytes" in alphaOnlyPreview, false);
  assert.equal("list" in alphaOnlyPreview, false);
  assert.equal("text" in alphaOnlyPreview, false);
  assert.equal(alphaOnlyPreview.problems.length, 1);
  assert.equal(alphaOnlyPreview.problems[0].file, "belts/index.json");
  assert.match(alphaOnlyPreview.problems[0].message, /exceeds.*5 MiB/i);

  const alphaOnlyBuilt = buildBeltList(
    applyReplacements(baseline, [exactAlpha]),
  );
  assert.equal(alphaOnlyBuilt.ok, false);
  assert.equal("list" in alphaOnlyBuilt, false);
  assert.equal("text" in alphaOnlyBuilt, false);
  assert.deepEqual(alphaOnlyBuilt.problems, alphaOnlyPreview.problems);

  // Applying only bravo's replacement shrinks the list and stays well within limit.
  const bravoOnlyPreview = previewCombinedPublicListSizeLimit(
    baseline,
    [],
    [bravoReplacement],
  );
  assert.equal(bravoOnlyPreview.status, "fits");
  assert.equal(bravoOnlyPreview.withinLimit, true);
  assert.ok(bravoOnlyPreview.byteDelta < 0);
  assert.ok(bravoOnlyPreview.remainingBytes > TARGET_HEADROOM);

  // One ASCII byte below the exact limit.
  const belowReplacements = [belowAlpha, bravoReplacement];
  const belowPreview = previewCombinedPublicListSizeLimit(
    baseline,
    [],
    belowReplacements,
  );
  const belowBuilt = buildBeltList(
    applyReplacements(baseline, belowReplacements),
  );
  assert.equal(belowBuilt.ok, true);
  assert.equal(belowPreview.status, "fits");
  assert.equal(belowPreview.withinLimit, true);
  assert.equal(belowPreview.limitBytes, PUBLIC_LIST_MAX_BYTES);
  assert.equal(belowPreview.baselineBytes, baselineBytes);
  assert.equal(belowPreview.candidateBytes, PUBLIC_LIST_MAX_BYTES - 1);
  assert.equal(belowPreview.candidateBytes, utf8Bytes(belowBuilt.text));
  assert.equal(belowPreview.byteDelta, TARGET_HEADROOM - 1);
  assert.equal(belowPreview.remainingBytes, 1);

  // Exactly at the limit.
  const exactReplacements = [exactAlpha, bravoReplacement];
  const exactPreview = previewCombinedPublicListSizeLimit(
    baseline,
    [],
    exactReplacements,
  );
  const exactBuilt = buildBeltList(
    applyReplacements(baseline, exactReplacements),
  );
  assert.equal(exactBuilt.ok, true);
  assert.equal(exactPreview.status, "fits");
  assert.equal(exactPreview.withinLimit, true);
  assert.equal(exactPreview.limitBytes, PUBLIC_LIST_MAX_BYTES);
  assert.equal(exactPreview.baselineBytes, baselineBytes);
  assert.equal(exactPreview.candidateBytes, PUBLIC_LIST_MAX_BYTES);
  assert.equal(exactPreview.candidateBytes, utf8Bytes(exactBuilt.text));
  assert.equal(exactPreview.byteDelta, TARGET_HEADROOM);
  assert.equal(exactPreview.remainingBytes, 0);

  // One ASCII byte over the exact limit produces no usable partial list.
  const overReplacements = [overAlpha, bravoReplacement];
  const overPreview = previewCombinedPublicListSizeLimit(
    baseline,
    [],
    overReplacements,
  );
  const overBuilt = buildBeltList(
    applyReplacements(baseline, overReplacements),
  );
  assert.equal(overPreview.status, "exceeds-limit");
  assert.equal(overPreview.withinLimit, false);
  assert.equal(overPreview.limitBytes, PUBLIC_LIST_MAX_BYTES);
  assert.equal(overPreview.baselineBytes, baselineBytes);
  assert.equal("candidateBytes" in overPreview, false);
  assert.equal("byteDelta" in overPreview, false);
  assert.equal("remainingBytes" in overPreview, false);
  assert.equal("list" in overPreview, false);
  assert.equal("text" in overPreview, false);
  assert.equal(overPreview.problems.length, 1);
  assert.equal(overPreview.problems[0].file, "belts/index.json");
  assert.match(overPreview.problems[0].message, /exceeds.*5 MiB/i);
  assert.equal(overBuilt.ok, false);
  assert.equal("list" in overBuilt, false);
  assert.equal("text" in overBuilt, false);
  assert.deepEqual(overBuilt.problems, overPreview.problems);

  // Stable output under input permutations for baseline and replacements.
  const reversedBaseline = [...baseline].reverse();
  const rotatedBaseline = [...baseline.slice(2), baseline[1], baseline[0]];
  const reversedExact = [...exactReplacements].reverse();
  const reversedOver = [...overReplacements].reverse();

  const exactPermutedPreview = previewCombinedPublicListSizeLimit(
    reversedBaseline,
    [],
    reversedExact,
  );
  assert.deepEqual(exactPermutedPreview, exactPreview);

  const exactRotatedPreview = previewCombinedPublicListSizeLimit(
    rotatedBaseline,
    [],
    reversedExact,
  );
  assert.deepEqual(exactRotatedPreview, exactPreview);

  const exactPermutedBuilt = buildBeltList(
    applyReplacements(reversedBaseline, reversedExact),
  );
  assert.equal(exactPermutedBuilt.ok, true);
  assert.equal(exactPermutedBuilt.text, exactBuilt.text);

  const overPermutedPreview = previewCombinedPublicListSizeLimit(
    reversedBaseline,
    [],
    reversedOver,
  );
  assert.deepEqual(overPermutedPreview, overPreview);

  // Agreement with consumer parser for accepted lists.
  const baselineEntries = parsePublicBeltList(baselineBuilt.text);
  const belowEntries = parsePublicBeltList(belowBuilt.text);
  const exactEntries = parsePublicBeltList(exactBuilt.text);
  const permutedExactEntries = parsePublicBeltList(exactPermutedBuilt.text);

  assert.equal(baselineEntries.length, baseline.length);
  assert.equal(belowEntries.length, baseline.length);
  assert.equal(exactEntries.length, baseline.length);
  assert.deepEqual(permutedExactEntries, exactEntries);

  const byName = (entries) =>
    new Map(entries.map((entry) => [entry.name, entry]));
  const baseByName = byName(baselineEntries);
  const belowByName = byName(belowEntries);
  const exactByName = byName(exactEntries);

  assert.equal(baseByName.get("alpha").description, smallEscaped);
  assert.equal(baseByName.get("bravo").description, largeEscaped);

  assert.equal(
    belowByName.get("alpha").description,
    `${largeEscaped}${"x".repeat(TARGET_HEADROOM - 1)}`,
  );
  assert.equal(belowByName.get("bravo").description, smallEscaped);

  assert.equal(
    exactByName.get("alpha").description,
    `${largeEscaped}${"x".repeat(TARGET_HEADROOM)}`,
  );
  assert.equal(exactByName.get("bravo").description, smallEscaped);
});
