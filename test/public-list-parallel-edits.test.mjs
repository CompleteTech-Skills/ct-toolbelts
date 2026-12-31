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
    task = `check ${name}`,
  } = {},
) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    ...(description ? [`description: ${description}`] : []),
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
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

function snapshot(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.text;
}

test("classifies current-only, proposal-only, identical, and competing edits", () => {
  const baseFiles = [
    { name: "alpha.yaml", text: beltYaml("alpha") },
    { name: "bravo.yaml", text: beltYaml("bravo") },
    { name: "charlie.yaml", text: beltYaml("charlie") },
    { name: "delta.yaml", text: beltYaml("delta") },
  ];
  const baseText = snapshot(baseFiles);

  const currentFiles = [
    {
      name: "alpha.yaml",
      text: beltYaml("alpha", { version: "1.1.0", commit: "b".repeat(40) }),
    },
    { name: "bravo.yaml", text: beltYaml("bravo") },
    {
      name: "charlie.yaml",
      text: beltYaml("charlie", { description: "Same edit by both." }),
    },
    {
      name: "delta.yaml",
      text: beltYaml("delta", { commit: "c".repeat(40) }),
    },
  ];

  const proposalFiles = [
    { name: "alpha.yaml", text: beltYaml("alpha") },
    {
      name: "bravo.yaml",
      text: beltYaml("bravo", { description: "Proposal-only note." }),
    },
    {
      name: "charlie.yaml",
      text: beltYaml("charlie", { description: "Same edit by both." }),
    },
    {
      name: "delta.yaml",
      text: beltYaml("delta", { commit: "d".repeat(40) }),
    },
  ];

  const result = explainParallelPublicListEdits({
    baseText,
    currentFiles,
    proposalFiles,
  });

  assert.equal(result.status, "stale");
  assert.equal(result.stale, true);
  assert.deepEqual(
    result.currentOnly.map((entry) => entry.file),
    ["belts/alpha.yaml"],
  );
  assert.equal(result.currentOnly[0]?.currentChange, "changed");
  assert.equal(result.currentOnly[0]?.digestOnly, false);
  assert.equal(
    result.currentOnly[0]?.currentDetail?.beltChange,
    "items-and-metadata",
  );
  assert.equal(result.currentOnly[0]?.currentDetail?.pinChanged, true);

  assert.deepEqual(
    result.proposalOnly.map((entry) => entry.file),
    ["belts/bravo.yaml"],
  );
  assert.equal(result.proposalOnly[0]?.proposalChange, "changed");
  assert.equal(result.proposalOnly[0]?.digestOnly, false);
  assert.equal(result.proposalOnly[0]?.proposalDetail?.beltChange, "metadata");

  assert.deepEqual(
    result.identicalEdits.map((entry) => entry.file),
    ["belts/charlie.yaml"],
  );
  assert.equal(result.identicalEdits[0]?.change, "changed");

  assert.deepEqual(
    result.competingEdits.map((entry) => entry.file),
    ["belts/delta.yaml"],
  );
  assert.equal(result.competingEdits[0]?.beltChange, "items");
  assert.equal(result.competingEdits[0]?.digestOnly, false);
  assert.equal(result.competingEdits[0]?.pinChanged, true);
  assert.deepEqual(result.deleteVsEdit, []);
  assert.deepEqual(result.restoredDeletions, []);
});

test("preserves distinction between digest-only changes and changed belt data", () => {
  const baseFiles = [
    { name: "note.yaml", text: beltYaml("note") },
    { name: "pin.yaml", text: beltYaml("pin") },
  ];
  const baseText = snapshot(baseFiles);

  const currentFiles = [
    { name: "note.yaml", text: `# current comment\n${beltYaml("note")}` },
    { name: "pin.yaml", text: `# current comment\n${beltYaml("pin")}` },
  ];
  const proposalFiles = [
    { name: "note.yaml", text: `# proposal comment\n${beltYaml("note")}` },
    { name: "pin.yaml", text: beltYaml("pin", { commit: "f".repeat(40) }) },
  ];

  const result = explainParallelPublicListEdits({
    baseText,
    currentFiles,
    proposalFiles,
  });

  assert.equal(result.status, "stale");
  const note = result.competingEdits.find(
    (entry) => entry.file === "belts/note.yaml",
  );
  assert.ok(note);
  assert.equal(note.sourceDigestChanged, true);
  assert.equal(note.beltChange, "text-only");
  assert.equal(note.digestOnly, true);
  assert.equal(note.pinChanged, false);

  const pin = result.competingEdits.find(
    (entry) => entry.file === "belts/pin.yaml",
  );
  assert.ok(pin);
  assert.equal(pin.sourceDigestChanged, true);
  assert.equal(pin.beltChange, "items");
  assert.equal(pin.digestOnly, false);
  assert.equal(pin.pinChanged, true);
  assert.equal(pin.currentDetail?.beltChange, "text-only");
  assert.equal(pin.proposalDetail?.beltChange, "items");
});

test("reports delete versus edit explicitly in both directions", () => {
  const baseFiles = [
    { name: "current-deleted.yaml", text: beltYaml("current-deleted") },
    { name: "proposal-deleted.yaml", text: beltYaml("proposal-deleted") },
  ];
  const baseText = snapshot(baseFiles);

  const currentFiles = [
    {
      name: "proposal-deleted.yaml",
      text: beltYaml("proposal-deleted", { description: "Edited in current." }),
    },
  ];
  const proposalFiles = [
    {
      name: "current-deleted.yaml",
      text: beltYaml("current-deleted", { commit: "b".repeat(40) }),
    },
  ];

  const result = explainParallelPublicListEdits({
    baseText,
    currentFiles,
    proposalFiles,
  });

  assert.equal(result.status, "stale");
  assert.deepEqual(
    result.deleteVsEdit.map((entry) => ({
      file: entry.file,
      deletedBy: entry.deletedBy,
      editedBy: entry.editedBy,
      proposalRestoresDeletedBelt: entry.proposalRestoresDeletedBelt,
    })),
    [
      {
        file: "belts/current-deleted.yaml",
        deletedBy: "current",
        editedBy: "proposal",
        proposalRestoresDeletedBelt: true,
      },
      {
        file: "belts/proposal-deleted.yaml",
        deletedBy: "proposal",
        editedBy: "current",
        proposalRestoresDeletedBelt: false,
      },
    ],
  );
  assert.deepEqual(result.restoredDeletions, ["belts/current-deleted.yaml"]);
});

test("detects simultaneous additions and identical names at different revisions", () => {
  const baseText = snapshot([]);

  const currentFiles = [
    { name: "same-add.yaml", text: beltYaml("same-add") },
    {
      name: "shared-name.yaml",
      text: beltYaml("shared-name", {
        version: "1.0.0",
        commit: "1".repeat(40),
      }),
    },
  ];
  const proposalFiles = [
    { name: "same-add.yaml", text: beltYaml("same-add") },
    {
      name: "shared-name.yaml",
      text: beltYaml("shared-name", {
        version: "2.0.0",
        commit: "2".repeat(40),
      }),
    },
  ];

  const result = explainParallelPublicListEdits({
    baseText,
    currentFiles,
    proposalFiles,
  });

  assert.equal(result.status, "stale");
  assert.deepEqual(
    result.identicalEdits.map((entry) => ({
      file: entry.file,
      change: entry.change,
    })),
    [{ file: "belts/same-add.yaml", change: "added" }],
  );
  assert.deepEqual(
    result.competingEdits.map((entry) => ({
      file: entry.file,
      currentChange: entry.currentChange,
      proposalChange: entry.proposalChange,
      currentVersion: entry.currentVersion,
      proposalVersion: entry.proposalVersion,
      sameVersion: entry.sameVersion,
      pinChanged: entry.pinChanged,
    })),
    [
      {
        file: "belts/shared-name.yaml",
        currentChange: "added",
        proposalChange: "added",
        currentVersion: "1.0.0",
        proposalVersion: "2.0.0",
        sameVersion: false,
        pinChanged: true,
      },
    ],
  );
});

test("normalizes CRLF line endings without reporting false staleness", () => {
  const alphaLf = beltYaml("alpha");
  const baseText = snapshot([{ name: "alpha.yaml", text: alphaLf }]);
  const currentFiles = [
    { name: "alpha.yaml", text: alphaLf.replaceAll("\n", "\r\n") },
  ];
  const proposalFiles = [{ name: "alpha.yaml", text: alphaLf }];

  const result = explainParallelPublicListEdits({
    baseText,
    currentFiles,
    proposalFiles,
  });

  assert.equal(result.status, "in-sync");
  assert.equal(result.stale, false);
  assert.deepEqual(result.currentOnly, []);
  assert.deepEqual(result.proposalOnly, []);
  assert.deepEqual(result.identicalEdits, []);
  assert.deepEqual(result.competingEdits, []);
  assert.deepEqual(result.deleteVsEdit, []);
});

test("flags a proposal that inadvertently restores a belt deleted in current", () => {
  const baseFiles = [
    { name: "kept.yaml", text: beltYaml("kept") },
    { name: "retired.yaml", text: beltYaml("retired") },
  ];
  const baseText = snapshot(baseFiles);

  const currentFiles = [{ name: "kept.yaml", text: beltYaml("kept") }];
  const proposalFiles = [
    { name: "kept.yaml", text: beltYaml("kept") },
    { name: "retired.yaml", text: beltYaml("retired") },
    { name: "added.yaml", text: beltYaml("added") },
  ];

  const result = explainParallelPublicListEdits({
    baseText,
    currentFiles,
    proposalFiles,
  });

  assert.equal(result.status, "stale");
  assert.deepEqual(result.currentOnly, [
    {
      file: "belts/retired.yaml",
      currentChange: "removed",
      proposalChange: "unchanged",
      proposalRestoresDeletedBelt: true,
      digestOnly: false,
      sha256: JSON.parse(baseText).belts.find(
        (entry) => entry.file === "belts/retired.yaml",
      ).sha256,
    },
  ]);
  assert.deepEqual(result.restoredDeletions, ["belts/retired.yaml"]);
  assert.deepEqual(
    result.proposalOnly.map((entry) => entry.file),
    ["belts/added.yaml"],
  );
});

test("rebuilt list combining independent edits passes isListCurrent", () => {
  const baseFiles = [
    { name: "alpha.yaml", text: beltYaml("alpha") },
    { name: "bravo.yaml", text: beltYaml("bravo") },
  ];
  const baseText = snapshot(baseFiles);

  const currentFiles = [
    { name: "alpha.yaml", text: beltYaml("alpha", { commit: "b".repeat(40) }) },
    { name: "bravo.yaml", text: beltYaml("bravo") },
  ];
  const proposalFiles = [
    { name: "alpha.yaml", text: beltYaml("alpha") },
    { name: "bravo.yaml", text: beltYaml("bravo", { version: "1.2.0" }) },
  ];

  const diagnosis = explainParallelPublicListEdits({
    baseText,
    currentFiles,
    proposalFiles,
  });
  assert.equal(diagnosis.status, "stale");
  assert.equal(diagnosis.competingEdits.length, 0);
  assert.equal(diagnosis.deleteVsEdit.length, 0);

  const rebuilt = buildBeltList([
    { name: "alpha.yaml", text: beltYaml("alpha", { commit: "b".repeat(40) }) },
    { name: "bravo.yaml", text: beltYaml("bravo", { version: "1.2.0" }) },
  ]);
  const rebuiltReversed = buildBeltList([
    { name: "bravo.yaml", text: beltYaml("bravo", { version: "1.2.0" }) },
    { name: "alpha.yaml", text: beltYaml("alpha", { commit: "b".repeat(40) }) },
  ]);
  assert.equal(rebuilt.ok, true);
  assert.equal(rebuiltReversed.ok, true);
  assert.equal(isListCurrent(rebuilt.text, rebuiltReversed.text), true);
  assert.equal(isListCurrent(snapshot(proposalFiles), rebuilt.text), false);
});

test("reports invalid base or source snapshots without claiming in-sync", () => {
  const malformedBase = explainParallelPublicListEdits({
    baseText: "{not json",
    currentFiles: [],
    proposalFiles: [],
  });
  assert.equal(malformedBase.status, "invalid");
  assert.equal(malformedBase.stale, false);

  const invalidCurrent = explainParallelPublicListEdits({
    baseText: snapshot([]),
    currentFiles: [{ name: "broken.yaml", text: "format_version: 2\n" }],
    proposalFiles: [],
  });
  assert.equal(invalidCurrent.status, "invalid");
  assert.equal(invalidCurrent.stale, false);

  const invalidProposal = explainParallelPublicListEdits({
    baseText: snapshot([]),
    currentFiles: [],
    proposalFiles: [{ name: "broken.yaml", text: "format_version: 2\n" }],
  });
  assert.equal(invalidProposal.status, "invalid");
  assert.equal(invalidProposal.stale, false);
});

test("reports identical edits in-sync when both sides converge to the same list", () => {
  const baseFiles = [{ name: "alpha.yaml", text: beltYaml("alpha") }];
  const baseText = snapshot(baseFiles);
  const edited = beltYaml("alpha", { version: "1.0.1" });

  const result = explainParallelPublicListEdits({
    baseText,
    currentFiles: [{ name: "alpha.yaml", text: edited }],
    proposalFiles: [
      { name: "alpha.yaml", text: edited.replaceAll("\n", "\r\n") },
    ],
  });

  assert.equal(result.status, "in-sync");
  assert.equal(result.stale, false);
  assert.equal(result.identicalEdits.length, 1);
  assert.equal(result.identicalEdits[0]?.file, "belts/alpha.yaml");
  assert.equal(result.identicalEdits[0]?.change, "changed");
  assert.deepEqual(result.competingEdits, []);
});
