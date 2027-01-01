import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { explainParallelPublicListEdits } from "../packages/core/src/public-list-parallel-edits.ts";

function beltYaml(
  name,
  {
    version = "1.0.0",
    description,
    commit = "a".repeat(40),
    taskLine = `check ${name}`,
    comment,
  } = {},
) {
  return [
    ...(comment ? [`# ${comment}`] : []),
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    ...(description ? [`description: ${description}`] : []),
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${taskLine}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    `    repo: github.com/example/${name}`,
    `    path: skills/${name}`,
    `    commit: "${commit}"`,
    "",
  ].join("\n");
}

function buildOk(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function entryByFile(built, file) {
  const entry = built.list.belts.find((item) => item.file === file);
  assert.ok(entry, `Missing ${file} in built belt list`);
  return entry;
}

test("distinguishes byte differences from semantic agreement for equivalent task edits", () => {
  const baseFiles = [{ name: "alpha.yaml", text: beltYaml("alpha") }];
  const currentFiles = [
    {
      name: "alpha.yaml",
      text: beltYaml("alpha", {
        comment: "current contributor reformatted task",
        taskLine: '"audit website links"',
      }),
    },
  ];
  const proposalFiles = [
    {
      name: "alpha.yaml",
      text: beltYaml("alpha", {
        comment: "proposal contributor used single quotes",
        taskLine: "'audit website links'",
      }),
    },
  ];

  const baseBuilt = buildOk(baseFiles);
  const currentBuilt = buildOk(currentFiles);
  const proposalBuilt = buildOk(proposalFiles);

  const currentEntry = entryByFile(currentBuilt, "belts/alpha.yaml");
  const proposalEntry = entryByFile(proposalBuilt, "belts/alpha.yaml");
  assert.deepEqual(currentEntry.belt, proposalEntry.belt);
  assert.notEqual(currentEntry.sha256, proposalEntry.sha256);
  assert.equal(isListCurrent(baseBuilt.text, currentBuilt.text), false);
  assert.equal(isListCurrent(baseBuilt.text, proposalBuilt.text), false);
  assert.equal(isListCurrent(proposalBuilt.text, currentBuilt.text), false);

  const forward = explainParallelPublicListEdits({
    baseText: baseBuilt.text,
    currentFiles,
    proposalFiles,
  });

  assert.equal(forward.status, "stale");
  assert.equal(forward.stale, true);
  assert.equal(forward.currentOnly.length, 0);
  assert.equal(forward.proposalOnly.length, 0);
  assert.equal(forward.identicalEdits.length, 0);
  assert.equal(forward.deleteVsEdit.length, 0);
  assert.equal(forward.restoredDeletions.length, 0);
  assert.equal(forward.competingEdits.length, 1);

  const alpha = forward.competingEdits[0];
  assert.equal(alpha.file, "belts/alpha.yaml");
  assert.equal(alpha.currentChange, "changed");
  assert.equal(alpha.proposalChange, "changed");
  assert.equal(alpha.sourceDigestChanged, true);
  assert.equal(alpha.beltChange, "text-only");
  assert.equal(alpha.digestOnly, true);
  assert.equal(alpha.sameVersion, true);
  assert.equal(alpha.pinChanged, false);
  assert.equal(alpha.currentDetail?.beltChange, "metadata");
  assert.equal(alpha.proposalDetail?.beltChange, "metadata");
  assert.equal(alpha.currentDetail?.pinChanged, false);
  assert.equal(alpha.proposalDetail?.pinChanged, false);
  assert.equal(alpha.currentDetail?.currentSha256, currentEntry.sha256);
  assert.equal(alpha.proposalDetail?.currentSha256, proposalEntry.sha256);

  const reversed = explainParallelPublicListEdits({
    baseText: baseBuilt.text,
    currentFiles: proposalFiles,
    proposalFiles: currentFiles,
  });

  assert.equal(reversed.status, "stale");
  assert.equal(reversed.stale, true);
  assert.equal(reversed.competingEdits.length, 1);
  const reversedAlpha = reversed.competingEdits[0];
  assert.equal(reversedAlpha.file, "belts/alpha.yaml");
  assert.equal(reversedAlpha.sourceDigestChanged, true);
  assert.equal(reversedAlpha.beltChange, "text-only");
  assert.equal(reversedAlpha.digestOnly, true);
  assert.equal(reversedAlpha.sameVersion, true);
  assert.equal(reversedAlpha.pinChanged, false);
  assert.equal(
    reversedAlpha.currentDetail?.currentSha256,
    proposalEntry.sha256,
  );
  assert.equal(
    reversedAlpha.proposalDetail?.currentSha256,
    currentEntry.sha256,
  );
});

test("mixed parallel edits preserve semantic agreement, identical edit, removal, and pin conflict", () => {
  const baseFiles = [
    { name: "alpha.yaml", text: beltYaml("alpha") },
    { name: "bravo.yaml", text: beltYaml("bravo") },
    { name: "charlie.yaml", text: beltYaml("charlie") },
    { name: "delta.yaml", text: beltYaml("delta") },
  ];

  const sharedBravoEdit = beltYaml("bravo", {
    description: "Shared bravo update.",
  });

  const currentFiles = [
    {
      name: "alpha.yaml",
      text: beltYaml("alpha", {
        comment: "current comment above task edit",
        taskLine: '"audit website links"',
      }),
    },
    { name: "bravo.yaml", text: sharedBravoEdit },
    {
      name: "delta.yaml",
      text: beltYaml("delta", {
        version: "1.1.0",
        commit: "b".repeat(40),
      }),
    },
  ];

  const proposalFiles = [
    {
      name: "alpha.yaml",
      text: beltYaml("alpha", {
        comment: "proposal comment above task edit",
        taskLine: "'audit website links'",
      }),
    },
    { name: "bravo.yaml", text: sharedBravoEdit },
    { name: "charlie.yaml", text: beltYaml("charlie") },
    {
      name: "delta.yaml",
      text: beltYaml("delta", {
        version: "1.2.0",
        commit: "c".repeat(40),
      }),
    },
  ];

  const baseSnapshot = structuredClone(baseFiles);
  const currentSnapshot = structuredClone(currentFiles);
  const proposalSnapshot = structuredClone(proposalFiles);

  const baseBuilt = buildOk(baseFiles);
  const currentBuilt = buildOk(currentFiles);
  const proposalBuilt = buildOk(proposalFiles);

  // Separate freshness comparisons against base and each other.
  assert.equal(isListCurrent(baseBuilt.text, currentBuilt.text), false);
  assert.equal(isListCurrent(baseBuilt.text, proposalBuilt.text), false);
  assert.equal(isListCurrent(proposalBuilt.text, currentBuilt.text), false);
  assert.equal(isListCurrent(currentBuilt.text, proposalBuilt.text), false);

  const currentAlpha = entryByFile(currentBuilt, "belts/alpha.yaml");
  const proposalAlpha = entryByFile(proposalBuilt, "belts/alpha.yaml");
  const currentBravo = entryByFile(currentBuilt, "belts/bravo.yaml");
  const proposalBravo = entryByFile(proposalBuilt, "belts/bravo.yaml");
  const baseCharlie = entryByFile(baseBuilt, "belts/charlie.yaml");
  const currentDelta = entryByFile(currentBuilt, "belts/delta.yaml");
  const proposalDelta = entryByFile(proposalBuilt, "belts/delta.yaml");

  assert.deepEqual(currentAlpha.belt, proposalAlpha.belt);
  assert.notEqual(currentAlpha.sha256, proposalAlpha.sha256);
  assert.equal(currentBravo.sha256, proposalBravo.sha256);
  assert.notEqual(currentDelta.sha256, proposalDelta.sha256);

  const forward = explainParallelPublicListEdits({
    baseText: baseBuilt.text,
    currentFiles,
    proposalFiles,
  });

  assert.equal(forward.status, "stale");
  assert.equal(forward.stale, true);
  assert.equal(forward.currentChanges.status, "changed");
  assert.equal(forward.proposalChanges.status, "changed");
  assert.deepEqual(
    forward.currentChanges.removed.map((entry) => entry.file),
    ["belts/charlie.yaml"],
  );
  assert.deepEqual(forward.proposalChanges.removed, []);

  // Identical edit to bravo.yaml
  assert.equal(forward.identicalEdits.length, 1);
  assert.equal(forward.identicalEdits[0]?.file, "belts/bravo.yaml");
  assert.equal(forward.identicalEdits[0]?.change, "changed");
  assert.equal(forward.identicalEdits[0]?.digestOnly, false);
  assert.equal(forward.identicalEdits[0]?.sha256, currentBravo.sha256);
  assert.equal(forward.identicalEdits[0]?.detail?.beltChange, "metadata");

  // One-sided removal of charlie.yaml
  assert.deepEqual(forward.currentOnly, [
    {
      file: "belts/charlie.yaml",
      currentChange: "removed",
      proposalChange: "unchanged",
      proposalRestoresDeletedBelt: true,
      digestOnly: false,
      sha256: baseCharlie.sha256,
    },
  ]);
  assert.deepEqual(forward.proposalOnly, []);
  assert.deepEqual(forward.restoredDeletions, ["belts/charlie.yaml"]);
  assert.deepEqual(forward.deleteVsEdit, []);

  // Competing edits: alpha.yaml (digest-only vs each other) and delta.yaml (real pin conflict)
  assert.deepEqual(
    forward.competingEdits.map((entry) => entry.file),
    ["belts/alpha.yaml", "belts/delta.yaml"],
  );

  const forwardAlpha = forward.competingEdits[0];
  assert.equal(forwardAlpha.sourceDigestChanged, true);
  assert.equal(forwardAlpha.beltChange, "text-only");
  assert.equal(forwardAlpha.digestOnly, true);
  assert.equal(forwardAlpha.currentVersion, "1.0.0");
  assert.equal(forwardAlpha.proposalVersion, "1.0.0");
  assert.equal(forwardAlpha.sameVersion, true);
  assert.equal(forwardAlpha.pinChanged, false);
  assert.equal(forwardAlpha.currentDetail?.beltChange, "metadata");
  assert.equal(forwardAlpha.proposalDetail?.beltChange, "metadata");
  assert.equal(forwardAlpha.currentDetail?.currentSha256, currentAlpha.sha256);
  assert.equal(
    forwardAlpha.proposalDetail?.currentSha256,
    proposalAlpha.sha256,
  );

  const forwardDelta = forward.competingEdits[1];
  assert.equal(forwardDelta.sourceDigestChanged, true);
  assert.equal(forwardDelta.beltChange, "items-and-metadata");
  assert.equal(forwardDelta.digestOnly, false);
  assert.equal(forwardDelta.currentVersion, "1.1.0");
  assert.equal(forwardDelta.proposalVersion, "1.2.0");
  assert.equal(forwardDelta.sameVersion, false);
  assert.equal(forwardDelta.pinChanged, true);
  assert.equal(forwardDelta.currentDetail?.currentVersion, "1.1.0");
  assert.equal(forwardDelta.proposalDetail?.currentVersion, "1.2.0");
  assert.equal(forwardDelta.currentDetail?.currentSha256, currentDelta.sha256);
  assert.equal(
    forwardDelta.proposalDetail?.currentSha256,
    proposalDelta.sha256,
  );
  assert.equal(forwardDelta.currentDetail?.pinChanged, true);
  assert.equal(forwardDelta.proposalDetail?.pinChanged, true);

  // Reverse current and proposal and verify attribution swaps cleanly.
  const reversed = explainParallelPublicListEdits({
    baseText: baseBuilt.text,
    currentFiles: proposalFiles,
    proposalFiles: currentFiles,
  });

  assert.equal(reversed.status, "stale");
  assert.equal(reversed.stale, true);
  assert.deepEqual(reversed.currentChanges, forward.proposalChanges);
  assert.deepEqual(reversed.proposalChanges, forward.currentChanges);

  // Identical edit remains identical with the same digest.
  assert.deepEqual(reversed.identicalEdits, forward.identicalEdits);

  // One-sided removal now belongs to proposalOnly and does not flag restoredDeletions.
  assert.deepEqual(reversed.currentOnly, []);
  assert.deepEqual(reversed.proposalOnly, [
    {
      file: "belts/charlie.yaml",
      currentChange: "unchanged",
      proposalChange: "removed",
      digestOnly: false,
      sha256: baseCharlie.sha256,
    },
  ]);
  assert.deepEqual(reversed.restoredDeletions, []);
  assert.deepEqual(reversed.deleteVsEdit, []);

  // Competing edits preserve classification and swap side details and versions.
  assert.deepEqual(
    reversed.competingEdits.map((entry) => entry.file),
    ["belts/alpha.yaml", "belts/delta.yaml"],
  );

  const reversedAlpha = reversed.competingEdits[0];
  assert.equal(reversedAlpha.sourceDigestChanged, true);
  assert.equal(reversedAlpha.beltChange, "text-only");
  assert.equal(reversedAlpha.digestOnly, true);
  assert.equal(reversedAlpha.pinChanged, false);
  assert.equal(
    reversedAlpha.currentDetail?.currentSha256,
    proposalAlpha.sha256,
  );
  assert.equal(
    reversedAlpha.proposalDetail?.currentSha256,
    currentAlpha.sha256,
  );

  const reversedDelta = reversed.competingEdits[1];
  assert.equal(reversedDelta.sourceDigestChanged, true);
  assert.equal(reversedDelta.beltChange, "items-and-metadata");
  assert.equal(reversedDelta.digestOnly, false);
  assert.equal(reversedDelta.currentVersion, "1.2.0");
  assert.equal(reversedDelta.proposalVersion, "1.1.0");
  assert.equal(reversedDelta.sameVersion, false);
  assert.equal(reversedDelta.pinChanged, true);
  assert.equal(reversedDelta.currentDetail?.currentVersion, "1.2.0");
  assert.equal(reversedDelta.proposalDetail?.currentVersion, "1.1.0");
  assert.equal(
    reversedDelta.currentDetail?.currentSha256,
    proposalDelta.sha256,
  );
  assert.equal(
    reversedDelta.proposalDetail?.currentSha256,
    currentDelta.sha256,
  );

  // Inputs remain untouched (no conflict resolution or mutation).
  assert.deepEqual(baseFiles, baseSnapshot);
  assert.deepEqual(currentFiles, currentSnapshot);
  assert.deepEqual(proposalFiles, proposalSnapshot);
});
