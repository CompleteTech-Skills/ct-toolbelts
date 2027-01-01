import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";

const BELT_NAME = "shared-discovery-belt";
const BELT_VERSION = "1.0.0";
const REPO = "github.com/example-org/sample-skills";
const SHARED_DISPLAY_NAME = "shared-display-name";
const ALPHA_PATH = "skills/alpha";
const BETA_PATH = "skills/beta";
const ALPHA_COMMIT = "1a".repeat(20);
const ALPHA_REPIN_COMMIT = "2b".repeat(20);
const BETA_COMMIT = "3c".repeat(20);

function skillKey(skill) {
  return JSON.stringify([skill.repo, skill.path, skill.commit]);
}

function makeSkill({ path, commit, foundOn, name = SHARED_DISPLAY_NAME }) {
  return { name, repo: REPO, path, commit, foundOn };
}

function renderBelt(skills, lineEnding = "\n") {
  const lines = [
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${BELT_VERSION}`,
    'description: "Verify discovery metadata after item permutation"',
    "license: CC-BY-4.0",
    "category: testing-and-quality",
    "items:",
  ];
  for (const skill of skills) {
    lines.push("  - kind: skill");
    lines.push(`    name: ${skill.name}`);
    lines.push(`    repo: ${skill.repo}`);
    lines.push(`    path: ${skill.path}`);
    lines.push(`    commit: ${skill.commit}`);
    if (skill.foundOn !== undefined) {
      lines.push("    found_on:");
      for (const site of skill.foundOn) {
        lines.push(`      - ${site}`);
      }
    }
  }
  lines.push("");
  return lines.join(lineEnding);
}

function readForOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function parseSkills(entry) {
  const parsed = readForOrigin(entry.text, entry.origin);
  assert.equal(parsed.ok, true, `expected readable ${entry.origin} belt`);
  return parsed.belt.items.filter((item) => item.kind === "skill");
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "lib-discovery-perm-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openHandle(root, tick) {
  return openBeltLibrary({
    root,
    read: readForOrigin,
    now: () => new Date(Date.UTC(2026, 11, 31, 12, 0, tick())),
  });
}

async function seedPair(root, tick, savedSkills, importedSkills) {
  const writer = openHandle(root, tick);
  const savedText = renderBelt(savedSkills);
  const importedText = renderBelt(importedSkills);
  const saved = await writer.put(savedText, "saved");
  const imported = await writer.put(importedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(saved.entry.name, imported.entry.name);
  assert.equal(saved.entry.version, imported.entry.version);
  assert.notEqual(saved.entry.id, imported.entry.id);
  return { saved: saved.entry, imported: imported.entry };
}

test("compares swapped equal-name folders and reordered discovery sites across reopened handles", async (t) => {
  const root = await makeRoot(t);
  let seconds = 0;
  const tick = () => seconds++;

  const alphaFoundOn = ["skills.sh", "catalog.example", "registry.example"];
  const alphaReorderedFoundOn = [
    "registry.example",
    "skills.sh",
    "catalog.example",
  ];
  const betaFoundOn = ["directory.example", "index.example"];

  const alpha = makeSkill({
    path: ALPHA_PATH,
    commit: ALPHA_COMMIT,
    foundOn: alphaFoundOn,
  });
  const beta = makeSkill({
    path: BETA_PATH,
    commit: BETA_COMMIT,
    foundOn: betaFoundOn,
  });

  const { saved, imported } = await seedPair(
    root,
    tick,
    [alpha, beta],
    [alpha, beta],
  );

  // Confirm baseline via a second handle.
  const baselineReader = openHandle(root, tick);
  const baseSaved = await baselineReader.get(saved.id);
  const baseImported = await baselineReader.get(imported.id);
  assert.ok(baseSaved && baseImported);
  const baselineDelta = compareLibraryOriginMetadataDelta(
    baseSaved,
    baseImported,
  );
  assert.equal(baselineDelta.status, "same");
  assert.deepEqual(baselineDelta.differences, []);
  assert.deepEqual(baselineDelta.ambiguousSkills, []);

  // Copy 1 (saved): swap item order only, keep found_on unchanged.
  const savedSwappedText = renderBelt([beta, alpha]);
  const savedSwapResult = await baselineReader.replaceIfUnchanged(
    saved.id,
    saved.text,
    savedSwappedText,
    "saved",
  );
  assert.equal(savedSwapResult.status, "stored");

  // Reopen through a new handle between writes.
  const importedEditor = openHandle(root, tick);
  const alphaReordered = makeSkill({
    path: ALPHA_PATH,
    commit: ALPHA_COMMIT,
    foundOn: alphaReorderedFoundOn,
  });
  // Copy 2 (imported): keep item order, reorder only alpha's found_on list.
  const importedReorderedText = renderBelt([alphaReordered, beta]);
  const importedReorderResult = await importedEditor.replaceIfUnchanged(
    imported.id,
    imported.text,
    importedReorderedText,
    "imported",
  );
  assert.equal(importedReorderResult.status, "stored");

  // Verify on two independent handles and against directly parsed records.
  const readerOne = openHandle(root, tick);
  const readerTwo = openHandle(root, tick);
  const [savedOne, importedOne, savedTwo, importedTwo] = await Promise.all([
    readerOne.get(saved.id),
    readerOne.get(imported.id),
    readerTwo.get(saved.id),
    readerTwo.get(imported.id),
  ]);
  assert.deepEqual(savedOne, savedTwo);
  assert.deepEqual(importedOne, importedTwo);
  assert.equal(savedOne.origin, "saved");
  assert.equal(importedOne.origin, "imported");
  assert.equal(savedOne.text, savedSwappedText);
  assert.equal(importedOne.text, importedReorderedText);

  const savedParsed = parseSkills(savedOne);
  const importedParsed = parseSkills(importedOne);
  assert.deepEqual(
    savedParsed.map((s) => s.name),
    [SHARED_DISPLAY_NAME, SHARED_DISPLAY_NAME],
  );
  assert.deepEqual(
    savedParsed.map((s) => s.path),
    [BETA_PATH, ALPHA_PATH],
  );
  assert.deepEqual(
    importedParsed.map((s) => s.path),
    [ALPHA_PATH, BETA_PATH],
  );
  assert.deepEqual(savedParsed[1].found_on, alphaFoundOn);
  assert.deepEqual(importedParsed[0].found_on, alphaReorderedFoundOn);
  assert.deepEqual(savedParsed[0].found_on, betaFoundOn);
  assert.deepEqual(importedParsed[1].found_on, betaFoundOn);

  const savedPath = join(root, `${saved.id}.json`);
  const importedPath = join(root, `${imported.id}.json`);
  const savedBytesBefore = await readFile(savedPath);
  const importedBytesBefore = await readFile(importedPath);

  const delta = compareLibraryOriginMetadataDelta(savedOne, importedOne);
  assert.equal(delta.status, "different");
  assert.deepEqual(delta.ambiguousSkills, []);
  assert.deepEqual(delta.readable, { saved: true, imported: true });
  assert.deepEqual(delta.problems, { saved: [], imported: [] });
  assert.equal(delta.saved.text, savedSwappedText);
  assert.equal(delta.saved.origin, "saved");
  assert.equal(delta.imported.text, importedReorderedText);
  assert.equal(delta.imported.origin, "imported");

  const alphaKey = skillKey(alpha);
  const betaKey = skillKey(beta);
  assert.deepEqual(delta.differences, [
    {
      field: "skills.order",
      kind: "reordered",
      savedPresent: true,
      importedPresent: true,
      saved: [betaKey, alphaKey],
      imported: [alphaKey, betaKey],
    },
    {
      field: `skills[${alphaKey}].found_on`,
      kind: "reordered",
      savedPresent: true,
      importedPresent: true,
      saved: alphaFoundOn,
      imported: alphaReorderedFoundOn,
      added: [],
      removed: [],
    },
  ]);

  // Comparison must not modify either stored envelope.
  assert.deepEqual(await readFile(savedPath), savedBytesBefore);
  assert.deepEqual(await readFile(importedPath), importedBytesBefore);
  const savedEnvelope = JSON.parse(await readFile(savedPath, "utf8"));
  const importedEnvelope = JSON.parse(await readFile(importedPath, "utf8"));
  assert.equal(savedEnvelope.origin, "saved");
  assert.equal(savedEnvelope.text, savedSwappedText);
  assert.equal(importedEnvelope.origin, "imported");
  assert.equal(importedEnvelope.text, importedReorderedText);
});

test("distinguishes reordered discovery sites from additions and removals after item swap", async (t) => {
  const root = await makeRoot(t);
  let seconds = 0;
  const tick = () => seconds++;

  const alphaInitial = makeSkill({
    path: ALPHA_PATH,
    commit: ALPHA_COMMIT,
    foundOn: ["skills.sh", "catalog.example"],
  });
  const betaInitial = makeSkill({
    path: BETA_PATH,
    commit: BETA_COMMIT,
    foundOn: ["directory.example", "index.example"],
  });

  const { saved, imported } = await seedPair(
    root,
    tick,
    [alphaInitial, betaInitial],
    [alphaInitial, betaInitial],
  );

  // Swap item order in saved copy using CRLF line endings.
  const firstReopen = openHandle(root, tick);
  const savedSwappedText = renderBelt([betaInitial, alphaInitial], "\r\n");
  const swapRes = await firstReopen.replaceIfUnchanged(
    saved.id,
    saved.text,
    savedSwappedText,
    "saved",
  );
  assert.equal(swapRes.status, "stored");

  // Reopen through a second handle and change discovery sites independently:
  // alpha is strictly reordered; beta has one removal and one addition.
  const secondReopen = openHandle(root, tick);
  const alphaReordered = makeSkill({
    path: ALPHA_PATH,
    commit: ALPHA_COMMIT,
    foundOn: ["catalog.example", "skills.sh"],
  });
  const betaEdited = makeSkill({
    path: BETA_PATH,
    commit: BETA_COMMIT,
    foundOn: ["index.example", "new-site.example"],
  });
  const importedEditedText = renderBelt([alphaReordered, betaEdited]);
  const editRes = await secondReopen.replaceIfUnchanged(
    imported.id,
    imported.text,
    importedEditedText,
    "imported",
  );
  assert.equal(editRes.status, "stored");

  const verifier = openHandle(root, tick);
  const latestSaved = await verifier.get(saved.id);
  const latestImported = await verifier.get(imported.id);
  assert.equal(latestSaved.text, savedSwappedText);
  assert.equal(latestImported.text, importedEditedText);

  const savedByKey = new Map(
    parseSkills(latestSaved).map((skill) => [skillKey(skill), skill]),
  );
  const importedByKey = new Map(
    parseSkills(latestImported).map((skill) => [skillKey(skill), skill]),
  );

  const alphaKey = skillKey(alphaInitial);
  const betaKey = skillKey(betaInitial);
  const delta = compareLibraryOriginMetadataDelta(latestSaved, latestImported);
  assert.equal(delta.status, "different");
  assert.deepEqual(delta.ambiguousSkills, []);

  const byField = new Map(
    delta.differences.map((entry) => [entry.field, entry]),
  );
  assert.deepEqual(byField.get("skills.order"), {
    field: "skills.order",
    kind: "reordered",
    savedPresent: true,
    importedPresent: true,
    saved: [betaKey, alphaKey],
    imported: [alphaKey, betaKey],
  });
  assert.deepEqual(byField.get(`skills[${alphaKey}].found_on`), {
    field: `skills[${alphaKey}].found_on`,
    kind: "reordered",
    savedPresent: true,
    importedPresent: true,
    saved: savedByKey.get(alphaKey).found_on,
    imported: importedByKey.get(alphaKey).found_on,
    added: [],
    removed: [],
  });
  assert.deepEqual(byField.get(`skills[${betaKey}].found_on`), {
    field: `skills[${betaKey}].found_on`,
    kind: "changed",
    savedPresent: true,
    importedPresent: true,
    saved: savedByKey.get(betaKey).found_on,
    imported: importedByKey.get(betaKey).found_on,
    added: ["new-site.example"],
    removed: ["directory.example"],
  });
  assert.equal(delta.differences.length, 3);
});

test("repinning one equal-name folder never attributes its previous discovery metadata to its sibling", async (t) => {
  const root = await makeRoot(t);
  let seconds = 0;
  const tick = () => seconds++;

  const alphaOriginalFoundOn = [
    "alpha-skills.sh",
    "alpha-catalog.example",
    "alpha-registry.example",
  ];
  const alphaRepinnedFoundOn = ["alpha-repinned.example"];
  const betaOriginalFoundOn = ["beta-directory.example", "beta-index.example"];
  const betaReorderedFoundOn = ["beta-index.example", "beta-directory.example"];

  const alphaOriginal = makeSkill({
    path: ALPHA_PATH,
    commit: ALPHA_COMMIT,
    foundOn: alphaOriginalFoundOn,
  });
  const betaOriginal = makeSkill({
    path: BETA_PATH,
    commit: BETA_COMMIT,
    foundOn: betaOriginalFoundOn,
  });

  const { saved, imported } = await seedPair(
    root,
    tick,
    [alphaOriginal, betaOriginal],
    [alphaOriginal, betaOriginal],
  );

  // Swap order in saved copy.
  const swapHandle = openHandle(root, tick);
  const savedSwappedText = renderBelt([betaOriginal, alphaOriginal]);
  const swapped = await swapHandle.replaceIfUnchanged(
    saved.id,
    saved.text,
    savedSwappedText,
    "saved",
  );
  assert.equal(swapped.status, "stored");

  // Reopen through a second handle, repin only alpha in imported, and reorder
  // only beta's discovery list to confirm sibling metadata stays isolated.
  const repinHandle = openHandle(root, tick);
  const alphaRepinned = makeSkill({
    path: ALPHA_PATH,
    commit: ALPHA_REPIN_COMMIT,
    foundOn: alphaRepinnedFoundOn,
  });
  const betaReordered = makeSkill({
    path: BETA_PATH,
    commit: BETA_COMMIT,
    foundOn: betaReorderedFoundOn,
  });
  const importedRepinnedText = renderBelt([alphaRepinned, betaReordered]);
  const repinned = await repinHandle.replaceIfUnchanged(
    imported.id,
    imported.text,
    importedRepinnedText,
    "imported",
  );
  assert.equal(repinned.status, "stored");

  // Reopen through two handles and confirm both agree on text and origin.
  const handleA = openHandle(root, tick);
  const handleB = openHandle(root, tick);
  const savedA = await handleA.get(saved.id);
  const importedA = await handleA.get(imported.id);
  const savedB = await handleB.get(saved.id);
  const importedB = await handleB.get(imported.id);
  assert.deepEqual(savedA, savedB);
  assert.deepEqual(importedA, importedB);
  assert.equal(savedA.origin, "saved");
  assert.equal(importedA.origin, "imported");
  assert.equal(savedA.text, savedSwappedText);
  assert.equal(importedA.text, importedRepinnedText);

  const savedSkills = parseSkills(savedA);
  const importedSkills = parseSkills(importedA);
  const savedBeta = savedSkills.find((s) => s.path === BETA_PATH);
  const importedBeta = importedSkills.find((s) => s.path === BETA_PATH);
  const savedAlpha = savedSkills.find((s) => s.path === ALPHA_PATH);
  const importedAlpha = importedSkills.find((s) => s.path === ALPHA_PATH);
  assert.equal(savedAlpha.commit, ALPHA_COMMIT);
  assert.equal(importedAlpha.commit, ALPHA_REPIN_COMMIT);
  assert.deepEqual(savedAlpha.found_on, alphaOriginalFoundOn);
  assert.deepEqual(importedAlpha.found_on, alphaRepinnedFoundOn);
  assert.deepEqual(savedBeta.found_on, betaOriginalFoundOn);
  assert.deepEqual(importedBeta.found_on, betaReorderedFoundOn);

  const delta = compareLibraryOriginMetadataDelta(savedA, importedA);
  assert.equal(delta.status, "ambiguous");
  assert.deepEqual(delta.ambiguousSkills, [JSON.stringify([REPO, ALPHA_PATH])]);
  assert.equal(delta.saved.text, savedSwappedText);
  assert.equal(delta.saved.origin, "saved");
  assert.equal(delta.imported.text, importedRepinnedText);
  assert.equal(delta.imported.origin, "imported");

  const betaKey = skillKey(betaOriginal);
  assert.deepEqual(delta.differences, [
    {
      field: `skills[${betaKey}].found_on`,
      kind: "reordered",
      savedPresent: true,
      importedPresent: true,
      saved: betaOriginalFoundOn,
      imported: betaReorderedFoundOn,
      added: [],
      removed: [],
    },
  ]);

  const serializedDifferences = JSON.stringify(delta.differences);
  for (const alphaSite of [...alphaOriginalFoundOn, ...alphaRepinnedFoundOn]) {
    assert.equal(
      serializedDifferences.includes(alphaSite),
      false,
      `alpha discovery site ${alphaSite} must not be attributed to sibling`,
    );
  }
  assert.equal(serializedDifferences.includes(ALPHA_COMMIT), false);
  assert.equal(serializedDifferences.includes(ALPHA_REPIN_COMMIT), false);
});
