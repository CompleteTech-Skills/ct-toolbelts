import assert from "node:assert/strict";
import test from "node:test";
import { indexNoticeDefinitionChanges } from "../packages/picker/src/notice-definition-change-frequency.ts";

function tool(name, server, previousVersion, currentVersion, changedFields) {
  return {
    kind: "tool",
    name,
    server,
    previousVersion,
    currentVersion,
    changesUrl: null,
    changedFields,
    text: `${name} changed`,
  };
}

const skill = {
  kind: "skill",
  name: "guide",
  server: null,
  previousVersion: "a".repeat(40),
  currentVersion: "b".repeat(40),
  changesUrl: "https://example.test/changes",
  changedFields: [],
  text: "guide changed",
};

test("indexes each recognized changed field once and preserves warning positions", () => {
  const warnings = [
    tool("lookup", "alpha", "old-a", "new-a", [
      "inputSchema",
      "outputSchema",
      "inputSchema",
      "description",
      "annotations",
    ]),
    skill,
    tool("lookup", "beta", "old-b", "new-b", ["inputSchema"]),
    tool("lookup", "alpha", "new-a", "old-a", ["inputSchema"]),
  ];

  const index = indexNoticeDefinitionChanges(warnings);
  assert.deepEqual(
    index.inputSchema.entries.map((entry) => entry.warningIndex),
    [0, 2, 3],
  );
  assert.deepEqual(
    index.outputSchema.entries.map((entry) => entry.warningIndex),
    [0],
  );
  assert.deepEqual(
    index.description.entries.map((entry) => entry.warningIndex),
    [0],
  );
  assert.deepEqual(
    index.annotations.entries.map((entry) => entry.warningIndex),
    [0],
  );
  assert.deepEqual(index.unavailable.entries, []);
  assert.equal(index.inputSchema.entries[0].server, "alpha");
  assert.equal(index.inputSchema.entries[1].server, "beta");
  assert.equal(index.inputSchema.entries[0].previousFingerprint, "old-a");
  assert.equal(index.inputSchema.entries[2].currentFingerprint, "old-a");
  assert.equal(index.inputSchema.count, 3);
  assert.equal(index.inputSchema.entries[0].warningText, warnings[0].text);
});

test("puts absent or unknown field details in unavailable without losing them", () => {
  const warnings = [
    tool("one", "server", "before", "after", []),
    tool("two", "server", "before-2", "after-2", [
      "vendor detail",
      "vendor detail",
    ]),
  ];

  const index = indexNoticeDefinitionChanges(warnings);
  assert.deepEqual(
    index.unavailable.entries.map(({ warningIndex, fields }) => ({
      warningIndex,
      fields,
    })),
    [
      { warningIndex: 0, fields: [] },
      { warningIndex: 1, fields: ["vendor detail"] },
    ],
  );
  assert.equal(index.unavailable.count, 2);
  assert.equal(index.unavailable.entries[0].warningText, warnings[0].text);
});

test("returns empty sections for missing input and ignores skill notices", () => {
  const index = indexNoticeDefinitionChanges([skill]);
  for (const section of Object.values(index)) {
    assert.deepEqual(section, { count: 0, entries: [] });
  }
  assert.deepEqual(indexNoticeDefinitionChanges(null).inputSchema.entries, []);
});
