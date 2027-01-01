import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { PUBLIC_LIST_MAX_BYTES } from "../packages/core/src/public-list-limit.ts";
import { previewCombinedPublicListSizeLimit } from "../packages/core/src/public-list-combined-size-preview.ts";
import { explainParallelPublicListEdits } from "../packages/core/src/public-list-parallel-edits.ts";

const encoder = new TextEncoder();

function utf8Bytes(text) {
  return encoder.encode(text).byteLength;
}

function beltFile(
  name,
  { version = "1.0.0", description, commit = "a".repeat(40), eol = "\n" } = {},
) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    ...(description === undefined
      ? []
      : [`description: ${JSON.stringify(description)}`]),
    "license: CC-BY-4.0",
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
    "",
  ];
  return {
    name: `${name}.yaml`,
    text: lines.join(eol),
  };
}

function buildSnapshot(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function createBaselineNearLimit(headroomBytes) {
  let low = 3;
  let high = 10000;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const files = Array.from({ length: middle }, (_, index) =>
      beltFile(`belt-${String(index).padStart(5, "0")}`),
    );
    const built = buildBeltList(files);
    if (built.ok && utf8Bytes(built.text) < PUBLIC_LIST_MAX_BYTES) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }

  let files = Array.from({ length: low }, (_, index) =>
    beltFile(`belt-${String(index).padStart(5, "0")}`),
  );
  let built = buildSnapshot(files);
  let targetShortfall =
    PUBLIC_LIST_MAX_BYTES - headroomBytes - utf8Bytes(built.text);

  while (targetShortfall < 100 && files.length > 3) {
    files = files.slice(0, -1);
    built = buildSnapshot(files);
    targetShortfall =
      PUBLIC_LIST_MAX_BYTES - headroomBytes - utf8Bytes(built.text);
  }

  const probeIndex = files.length - 1;
  const probeName = `belt-${String(probeIndex).padStart(5, "0")}`;
  const probeFiles = [...files];
  probeFiles[probeIndex] = beltFile(probeName, { description: "x" });
  const probe = buildSnapshot(probeFiles);
  const overhead = utf8Bytes(probe.text) - utf8Bytes(built.text) - 1;

  // Distribute shortfall across trailing padding belts, staying within the
  // documented 500 Unicode code point description limit on every belt.
  let padCursor = files.length - 1;
  let remaining = targetShortfall;
  while (remaining > 0 && padCursor >= 2) {
    const maxChunk = 450;
    const chunk =
      remaining - overhead > maxChunk ? maxChunk : remaining - overhead;
    assert.ok(chunk >= 1 && chunk <= 500, `Invalid padding chunk: ${chunk}`);
    const padName = `belt-${String(padCursor).padStart(5, "0")}`;
    files[padCursor] = beltFile(padName, {
      description: "x".repeat(chunk),
    });
    const nextBuilt = buildSnapshot(files);
    remaining =
      PUBLIC_LIST_MAX_BYTES - headroomBytes - utf8Bytes(nextBuilt.text);
    padCursor -= 1;
  }

  const exact = buildSnapshot(files);
  assert.equal(
    utf8Bytes(exact.text),
    PUBLIC_LIST_MAX_BYTES - headroomBytes,
    "Baseline should sit at the requested byte headroom below PUBLIC_LIST_MAX_BYTES",
  );

  // Reserve two untouched belts before the padding belts for current-only
  // growth (description <= 500 code points) and shared identical edits.
  const targetIndex = padCursor;
  const sharedIndex = padCursor - 1;
  const padIndex = files.length - 1;

  return {
    files,
    built: exact,
    overhead,
    targetIndex,
    targetName: `belt-${String(targetIndex).padStart(5, "0")}`,
    sharedIndex,
    sharedName: `belt-${String(sharedIndex).padStart(5, "0")}`,
    padIndex,
    padName: `belt-${String(padIndex).padStart(5, "0")}`,
  };
}

// Construct the ~5 MiB synthetic baseline once and clone per test to keep runs fast and deterministic.
const NEAR_LIMIT_HEADROOM = 700;
const BASE_FIXTURE = createBaselineNearLimit(NEAR_LIMIT_HEADROOM);

function cloneFiles(files) {
  return files.map((file) => ({ name: file.name, text: file.text }));
}

function measureAdditionDelta(baselineFiles, addition) {
  const preview = previewCombinedPublicListSizeLimit(
    baselineFiles,
    [addition],
    [],
  );
  assert.equal(preview.status, "fits");
  return preview.byteDelta;
}

test("independent parallel edits that each fit individually overflow together", () => {
  const baseFiles = cloneFiles(BASE_FIXTURE.files);
  const baseText = BASE_FIXTURE.built.text;
  const targetName = BASE_FIXTURE.targetName;
  const targetIndex = BASE_FIXTURE.targetIndex;

  // Proposal-only addition (~450-550 bytes) fits comfortably within the 700-byte headroom.
  const proposalAddition = beltFile("proposal-added", {
    description: "Added independently in proposal",
  });
  const proposalDelta = measureAdditionDelta(baseFiles, proposalAddition);
  assert.ok(proposalDelta > 300 && proposalDelta < NEAR_LIMIT_HEADROOM);

  // Current-only replacement grows the target belt so it fits alone,
  // yet leaves fewer bytes than proposalDelta.
  const desiredGrowth = NEAR_LIMIT_HEADROOM - Math.floor(proposalDelta / 2);
  const currentDescriptionLength = Math.min(
    490,
    desiredGrowth - BASE_FIXTURE.overhead,
  );
  assert.ok(currentDescriptionLength > 0 && currentDescriptionLength <= 500);
  const currentReplacement = beltFile(targetName, {
    version: "1.1.0",
    description: "c".repeat(currentDescriptionLength),
  });

  const currentFiles = cloneFiles(baseFiles);
  currentFiles[targetIndex] = currentReplacement;
  const proposalFiles = [...cloneFiles(baseFiles), proposalAddition];

  const baseSnapshot = structuredClone(baseFiles);
  const currentSnapshot = structuredClone(currentFiles);
  const proposalSnapshot = structuredClone(proposalFiles);

  // Both sides fit individually against the shared baseline.
  const currentSolo = previewCombinedPublicListSizeLimit(
    baseFiles,
    [],
    [currentReplacement],
  );
  assert.equal(currentSolo.status, "fits");
  assert.equal(currentSolo.withinLimit, true);
  assert.ok(currentSolo.remainingBytes < proposalDelta);

  const proposalSolo = previewCombinedPublicListSizeLimit(
    baseFiles,
    [proposalAddition],
    [],
  );
  assert.equal(proposalSolo.status, "fits");
  assert.equal(proposalSolo.withinLimit, true);

  // Explain parallel edits without mutating inputs or resolving conflicts.
  const explanation = explainParallelPublicListEdits({
    baseText,
    currentFiles,
    proposalFiles,
  });
  assert.equal(explanation.status, "stale");
  assert.equal(explanation.stale, true);
  assert.deepEqual(
    explanation.currentOnly.map((entry) => ({
      file: entry.file,
      currentChange: entry.currentChange,
      proposalChange: entry.proposalChange,
      digestOnly: entry.digestOnly,
    })),
    [
      {
        file: `belts/${targetName}.yaml`,
        currentChange: "changed",
        proposalChange: "unchanged",
        digestOnly: false,
      },
    ],
  );
  assert.deepEqual(
    explanation.proposalOnly.map((entry) => ({
      file: entry.file,
      currentChange: entry.currentChange,
      proposalChange: entry.proposalChange,
      digestOnly: entry.digestOnly,
    })),
    [
      {
        file: "belts/proposal-added.yaml",
        currentChange: "unchanged",
        proposalChange: "added",
        digestOnly: false,
      },
    ],
  );
  assert.deepEqual(explanation.identicalEdits, []);
  assert.deepEqual(explanation.competingEdits, []);
  assert.deepEqual(explanation.deleteVsEdit, []);
  assert.deepEqual(explanation.restoredDeletions, []);

  // Apply the identified proposal-only addition onto current sources via combined size preview.
  const currentBuilt = buildSnapshot(currentFiles);
  const combinedPreview = previewCombinedPublicListSizeLimit(
    currentFiles,
    [proposalAddition],
    [],
  );
  assert.equal(combinedPreview.status, "exceeds-limit");
  assert.equal(combinedPreview.withinLimit, false);
  assert.equal(combinedPreview.limitBytes, PUBLIC_LIST_MAX_BYTES);
  assert.equal(combinedPreview.baselineBytes, utf8Bytes(currentBuilt.text));

  // Compare combined size preview directly with a full build.
  const fullBuild = buildBeltList([...currentFiles, proposalAddition]);
  assert.equal(fullBuild.ok, false);
  assert.deepEqual(combinedPreview.problems, fullBuild.problems);

  // Inputs remain untouched in memory.
  assert.deepEqual(baseFiles, baseSnapshot);
  assert.deepEqual(currentFiles, currentSnapshot);
  assert.deepEqual(proposalFiles, proposalSnapshot);
});

test("smaller multibyte replacement fits with proposal addition and matches full build and freshness", () => {
  const baseFiles = cloneFiles(BASE_FIXTURE.files);
  const targetName = BASE_FIXTURE.targetName;
  const targetIndex = BASE_FIXTURE.targetIndex;

  const currentReplacement = beltFile(targetName, {
    version: "1.1.0",
    description: "c".repeat(450),
  });
  const currentFiles = cloneFiles(baseFiles);
  currentFiles[targetIndex] = currentReplacement;
  const currentBuilt = buildSnapshot(currentFiles);

  const proposalAddition = beltFile("proposal-added", {
    description: "Proposal addition paired with multibyte shrink",
  });
  const proposalFiles = [...cloneFiles(baseFiles), proposalAddition];
  const proposalBuilt = buildSnapshot(proposalFiles);

  // Confirm the addition alone overflows on top of current sources.
  assert.equal(
    previewCombinedPublicListSizeLimit(currentFiles, [proposalAddition], [])
      .status,
    "exceeds-limit",
  );

  // Smaller replacement uses multibyte UTF-8 characters (UTF-8 bytes > UTF-16 length).
  const multibyteDescription = "café 🧰 界";
  assert.ok(utf8Bytes(multibyteDescription) > multibyteDescription.length);
  const smallerMultibyteReplacement = beltFile(targetName, {
    version: "1.2.0",
    description: multibyteDescription,
  });

  const combinedPreview = previewCombinedPublicListSizeLimit(
    currentFiles,
    [proposalAddition],
    [smallerMultibyteReplacement],
  );
  assert.equal(combinedPreview.status, "fits");
  assert.equal(combinedPreview.withinLimit, true);
  assert.equal(combinedPreview.limitBytes, PUBLIC_LIST_MAX_BYTES);
  assert.equal(combinedPreview.baselineBytes, utf8Bytes(currentBuilt.text));

  const combinedFiles = cloneFiles(currentFiles);
  combinedFiles[targetIndex] = smallerMultibyteReplacement;
  combinedFiles.push(proposalAddition);

  const fullBuild = buildSnapshot(combinedFiles);
  const reversedBuild = buildSnapshot([...combinedFiles].reverse());
  const fullBytes = utf8Bytes(fullBuild.text);

  assert.equal(combinedPreview.candidateBytes, fullBytes);
  assert.equal(
    combinedPreview.byteDelta,
    fullBytes - utf8Bytes(currentBuilt.text),
  );
  assert.equal(
    combinedPreview.remainingBytes,
    PUBLIC_LIST_MAX_BYTES - fullBytes,
  );
  assert.ok(combinedPreview.remainingBytes >= 0);

  // Verify canonical freshness against both orderings and older snapshots.
  assert.equal(isListCurrent(fullBuild.text, reversedBuild.text), true);
  assert.equal(isListCurrent(fullBuild.text, fullBuild.text), true);
  assert.equal(isListCurrent(currentBuilt.text, fullBuild.text), false);
  assert.equal(isListCurrent(proposalBuilt.text, fullBuild.text), false);
});

test("shared identical edit is neither silently omitted nor double applied", () => {
  const baseFiles = cloneFiles(BASE_FIXTURE.files);
  const baseText = BASE_FIXTURE.built.text;
  const sharedName = BASE_FIXTURE.sharedName;
  const sharedIndex = BASE_FIXTURE.sharedIndex;
  const targetName = BASE_FIXTURE.padName;
  const targetIndex = BASE_FIXTURE.padIndex;

  const sharedDescription = "Shared edit café 🧰";
  const currentSharedEdit = beltFile(sharedName, {
    version: "1.1.0",
    description: sharedDescription,
    eol: "\n",
  });
  const proposalSharedEdit = beltFile(sharedName, {
    version: "1.1.0",
    description: sharedDescription,
    eol: "\r\n",
  });

  // Shrink the padded belt so the combined result fits alongside the shared edit
  // and proposal addition.
  const currentReplacement = beltFile(targetName, {
    version: "1.1.0",
    description: "small",
  });
  const proposalAddition = beltFile("proposal-added", {
    description: "Independent proposal belt",
  });

  const currentFiles = cloneFiles(baseFiles);
  currentFiles[sharedIndex] = currentSharedEdit;
  currentFiles[targetIndex] = currentReplacement;

  const proposalFiles = cloneFiles(baseFiles);
  proposalFiles[sharedIndex] = proposalSharedEdit;
  proposalFiles.push(proposalAddition);

  const explanation = explainParallelPublicListEdits({
    baseText,
    currentFiles,
    proposalFiles,
  });
  assert.equal(explanation.status, "stale");
  assert.equal(explanation.stale, true);
  assert.deepEqual(
    explanation.identicalEdits.map((entry) => ({
      file: entry.file,
      change: entry.change,
      digestOnly: entry.digestOnly,
    })),
    [
      {
        file: `belts/${sharedName}.yaml`,
        change: "changed",
        digestOnly: false,
      },
    ],
  );
  assert.deepEqual(
    explanation.currentOnly.map((entry) => entry.file),
    [`belts/${targetName}.yaml`],
  );
  assert.deepEqual(
    explanation.proposalOnly.map((entry) => entry.file),
    ["belts/proposal-added.yaml"],
  );
  assert.deepEqual(explanation.competingEdits, []);
  assert.deepEqual(explanation.deleteVsEdit, []);

  // Applying only the proposal-only addition onto current sources preserves the
  // shared identical edit exactly once and matches the full build byte-for-byte.
  const preview = previewCombinedPublicListSizeLimit(
    currentFiles,
    [proposalAddition],
    [],
  );
  assert.equal(preview.status, "fits");
  assert.equal(preview.withinLimit, true);

  const combinedFiles = [...currentFiles, proposalAddition];
  const fullBuild = buildSnapshot(combinedFiles);
  const fullBytes = utf8Bytes(fullBuild.text);
  assert.equal(preview.candidateBytes, fullBytes);
  assert.equal(preview.remainingBytes, PUBLIC_LIST_MAX_BYTES - fullBytes);

  const sharedEntries = fullBuild.list.belts.filter(
    (entry) => entry.file === `belts/${sharedName}.yaml`,
  );
  assert.equal(sharedEntries.length, 1);
  assert.equal(sharedEntries[0].belt.version, "1.1.0");
  assert.equal(sharedEntries[0].belt.description, sharedDescription);
  assert.equal(fullBuild.list.belts.length, baseFiles.length + 1);

  // Mistakenly trying to re-apply the shared identical edit as an addition is refused,
  // never silently double-applied.
  const doubleApply = previewCombinedPublicListSizeLimit(
    currentFiles,
    [proposalSharedEdit, proposalAddition],
    [],
  );
  assert.equal(doubleApply.status, "invalid-candidate");
  assert.ok(doubleApply.problems.length > 0);
  assert.ok(
    doubleApply.problems.some((problem) =>
      /clashes.*ignoring case/i.test(problem.message),
    ),
  );
});

test("competing edit on the same belt is reported without automatic conflict resolution", () => {
  const baseFiles = cloneFiles(BASE_FIXTURE.files);
  const baseText = BASE_FIXTURE.built.text;
  const targetName = BASE_FIXTURE.targetName;
  const targetIndex = BASE_FIXTURE.targetIndex;

  const currentFiles = cloneFiles(baseFiles);
  currentFiles[targetIndex] = beltFile(targetName, {
    version: "1.1.0",
    description: "Current edit",
    commit: "b".repeat(40),
  });

  const proposalFiles = cloneFiles(baseFiles);
  proposalFiles[targetIndex] = beltFile(targetName, {
    version: "1.2.0",
    description: "Proposal edit",
    commit: "c".repeat(40),
  });

  const currentSnapshot = structuredClone(currentFiles);
  const proposalSnapshot = structuredClone(proposalFiles);

  const explanation = explainParallelPublicListEdits({
    baseText,
    currentFiles,
    proposalFiles,
  });
  assert.equal(explanation.status, "stale");
  assert.equal(explanation.competingEdits.length, 1);
  assert.equal(explanation.competingEdits[0].file, `belts/${targetName}.yaml`);
  assert.equal(explanation.competingEdits[0].pinChanged, true);
  assert.equal(explanation.competingEdits[0].sameVersion, false);

  assert.deepEqual(currentFiles, currentSnapshot);
  assert.deepEqual(proposalFiles, proposalSnapshot);
});
