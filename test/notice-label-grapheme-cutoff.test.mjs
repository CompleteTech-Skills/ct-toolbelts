import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";

const previousCommit = `0123456789ab${"a".repeat(28)}`;
const currentCommit = `0123456789ab${"b".repeat(28)}`;
const previousFingerprint = `sha256:0123456789ab${"a".repeat(52)}`;
const currentFingerprint = `sha256:0123456789ab${"b".repeat(52)}`;

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemes = (value) =>
  Array.from(segmenter.segment(value), (part) => part.segment);
const roundTrip = (value) =>
  new TextDecoder().decode(new TextEncoder().encode(value));

function warning(
  previousVersion = previousFingerprint,
  currentVersion = currentFingerprint,
) {
  return decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:grapheme-cutoff",
    setting: "one-time-plus-updates",
    itemId: "tool:search",
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:grapheme-cutoff",
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: "tool:search",
      approvedVersion: previousVersion,
    },
  });
}

function assertValidText(value) {
  assert.ok(value.length <= 200, `length ${value.length} exceeded 200`);
  assert.equal(value.includes("\uFFFD"), false);
  assert.equal(roundTrip(value), value);
}

test("short and exactly fitting 200-unit labels are preserved without omission", () => {
  const family = "👨‍👩‍👧‍👦";
  assert.equal(family.length, 11);
  const flag = "🇺🇸";
  assert.equal(flag.length, 4);
  const combining = "e\u0301";
  assert.equal(combining.length, 2);

  const exactLabels = [
    "short-name",
    "café-東京",
    "a".repeat(200),
    `${"a".repeat(198)}😀`,
    `${"a".repeat(198)}${combining}`,
    `${"a".repeat(196)}${flag}`,
    `${"a".repeat(189)}${family}`,
    flag.repeat(50),
  ];

  for (const label of exactLabels) {
    assert.ok(label.length <= 200);
    const notice = createUpdateNotice(warning(), {
      kind: "tool",
      name: label,
      server: label,
      previousFingerprint,
      currentFingerprint,
      changedFields: ["description"],
    });
    assert.equal(notice.name, label);
    assert.equal(notice.server, label);
    assert.equal(notice.name.endsWith("…"), false);
    assert.equal(notice.server.endsWith("…"), false);
    assertValidText(notice.name);
    assertValidText(notice.server);
    assert.equal(Object.isFrozen(notice), true);
  }
});

test("clusters spanning the 200-unit limit are omitted whole with an omission mark", () => {
  const family = "👨‍👩‍👧‍👦";
  const combining = "e\u0301";

  const cases = [
    {
      label: "combining mark at 199..201",
      input: `${"x".repeat(199)}${combining}`,
      expected: `${"x".repeat(199)}…`,
    },
    {
      label: "combining mark at 198..200 with tail",
      input: `${"x".repeat(198)}${combining}z`,
      expected: `${"x".repeat(198)}…`,
    },
    {
      label: "joined emoji spanning 195..206",
      input: `${"x".repeat(195)}${family}`,
      expected: `${"x".repeat(195)}…`,
    },
    {
      label: "joined emoji spanning 190..201",
      input: `${"x".repeat(190)}${family}`,
      expected: `${"x".repeat(190)}…`,
    },
    {
      label: "joined emoji fitting right before omission mark",
      input: `${"x".repeat(188)}${family}tail`,
      expected: `${"x".repeat(188)}${family}…`,
    },
    {
      label: "surrogate pair spanning 199..201",
      input: `${"x".repeat(199)}😀`,
      expected: `${"x".repeat(199)}…`,
    },
    {
      label: "surrogate pair fitting before omission mark",
      input: `${"x".repeat(197)}😀tail`,
      expected: `${"x".repeat(197)}😀…`,
    },
  ];

  for (const item of cases) {
    const notice = createUpdateNotice(warning(previousCommit, currentCommit), {
      kind: "skill",
      name: item.input,
      repository: "example-org/skills",
      previousCommit,
      currentCommit,
    });
    assert.equal(notice.name, item.expected, item.label);
    assertValidText(notice.name);
    assert.equal(roundTrip(notice.text), notice.text);
    assert.equal(notice.text.includes("\uFFFD"), false);
    const expectedClusters = graphemes(item.input);
    const actualClusters = graphemes(notice.name.slice(0, -1));
    assert.deepEqual(
      actualClusters,
      expectedClusters.slice(0, actualClusters.length),
      item.label,
    );
    const expectedUrl = `https://github.com/example-org/skills/compare/${previousCommit}...${currentCommit}`;
    assert.equal(notice.changesUrl, expectedUrl);
    assert.ok(notice.text.includes(`${previousCommit} to ${currentCommit}`));
    assert.ok(notice.text.includes(`Changes: ${expectedUrl}`));
  }
});

test("regional flags are never split at the cutoff boundary", () => {
  const us = "🇺🇸";
  const jp = "🇯🇵";

  const exact = createUpdateNotice(warning(), {
    kind: "tool",
    name: us.repeat(50),
    server: jp.repeat(50),
    previousFingerprint,
    currentFingerprint,
    changedFields: ["inputSchema"],
  });
  assert.equal(exact.name, us.repeat(50));
  assert.equal(exact.server, jp.repeat(50));

  const trimmed = createUpdateNotice(warning(), {
    kind: "tool",
    name: us.repeat(51),
    server: `${"s".repeat(198)}${jp}`,
    previousFingerprint,
    currentFingerprint,
    changedFields: ["inputSchema"],
  });
  assert.equal(trimmed.name, `${us.repeat(49)}…`);
  assert.equal(trimmed.server, `${"s".repeat(198)}…`);
  assertValidText(trimmed.name);
  assertValidText(trimmed.server);
  assert.equal(graphemes(trimmed.name.slice(0, -1)).length, 49);
  assert.ok(trimmed.text.includes("Changed fields: inputSchema."));
});

test("a single oversized grapheme cluster reduces to the omission mark within budget", () => {
  const oversized = `e${"\u0301".repeat(250)}`;
  assert.equal(graphemes(oversized).length, 1);
  assert.ok(oversized.length > 200);

  const notice = createUpdateNotice(warning(previousCommit, currentCommit), {
    kind: "skill",
    name: oversized,
    repository: "example-org/skills",
    previousCommit,
    currentCommit,
  });
  assert.equal(notice.name, "…");
  assertValidText(notice.name);
  assert.equal(roundTrip(notice.text), notice.text);
  assert.ok(
    notice.text.includes(
      `… changed from ${previousCommit} to ${currentCommit}.`,
    ),
  );
  assert.equal(
    notice.changesUrl,
    `https://github.com/example-org/skills/compare/${previousCommit}...${currentCommit}`,
  );
});

test("both tool name and server shortened together preserve equal-prefix versions and fields", () => {
  const family = "👨‍👩‍👧‍👦";
  const nameInput = `${"n".repeat(195)}${family}end`;
  const serverInput = `${"s".repeat(198)}🇺🇸end`;

  const notice = createUpdateNotice(warning(), {
    kind: "tool",
    name: nameInput,
    server: serverInput,
    previousFingerprint,
    currentFingerprint,
    changedFields: ["description", "inputSchema"],
  });

  assert.equal(notice.name, `${"n".repeat(195)}…`);
  assert.equal(notice.server, `${"s".repeat(198)}…`);
  assertValidText(notice.name);
  assertValidText(notice.server);
  assert.equal(notice.previousVersion, previousFingerprint);
  assert.equal(notice.currentVersion, currentFingerprint);
  assert.deepEqual(notice.changedFields, ["description", "inputSchema"]);
  assert.equal(notice.changesUrl, null);
  assert.equal(
    notice.text,
    `${notice.name} on server ${notice.server} changed from ${previousFingerprint} to ${currentFingerprint}. Changed fields: description, inputSchema.`,
  );
  assert.equal(roundTrip(notice.text), notice.text);
});

test("non-warning decisions still return null for oversized grapheme labels", () => {
  const oversized = `${"x".repeat(195)}👨‍👩‍👧‍👦🇺🇸e\u0301`;
  const item = {
    kind: "tool",
    name: oversized,
    server: oversized,
    previousFingerprint,
    currentFingerprint,
    changedFields: ["description"],
  };

  for (const overrides of [
    { setting: "one-time" },
    { currentVersion: previousFingerprint },
    { isNewItem: true },
    { scan: "failed" },
  ]) {
    const decision = decideApproval({
      operation: "load",
      scope: "belt",
      scopeId: "belt:grapheme-cutoff",
      setting: "one-time-plus-updates",
      itemId: "tool:search",
      currentVersion: currentFingerprint,
      isNewItem: false,
      scan: "passed",
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: "belt:grapheme-cutoff",
        setting: "one-time-plus-updates",
        operations: ["download", "load"],
        itemId: "tool:search",
        approvedVersion: previousFingerprint,
      },
      ...overrides,
    });
    assert.notEqual(decision.outcome, "soft-warning");
    assert.equal(createUpdateNotice(decision, item), null);
  }
});
