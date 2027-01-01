import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";

const previousFingerprint = `sha256:${"a".repeat(64)}`;
const currentFingerprint = `sha256:${"b".repeat(64)}`;

function warning(
  previousVersion = previousFingerprint,
  currentVersion = currentFingerprint,
) {
  return decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:unicode-boundary",
    setting: "one-time-plus-updates",
    itemId: "tool:search",
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:unicode-boundary",
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: "tool:search",
      approvedVersion: previousVersion,
    },
  });
}

const roundTrip = (value) =>
  new TextDecoder().decode(new TextEncoder().encode(value));

function tool(
  name,
  server = "search-server",
  changedFields = ["description", "café"],
  previous = previousFingerprint,
  current = currentFingerprint,
) {
  return {
    kind: "tool",
    name,
    server,
    previousFingerprint: previous,
    currentFingerprint: current,
    changedFields,
  };
}

test("tool and server labels keep complete characters around the 200 UTF-16-unit cut", () => {
  const cases = [
    { label: "before", prefix: "x".repeat(198), included: true, length: 200 },
    { label: "across", prefix: "x".repeat(199), included: false, length: 199 },
    { label: "after", prefix: "x".repeat(200), included: false, length: 200 },
  ];

  for (const item of cases) {
    for (const field of ["name", "server"]) {
      const source = `${item.prefix}😀tail`;
      const notice = createUpdateNotice(
        warning(),
        tool(
          field === "name" ? source : "search",
          field === "server" ? source : "search-server",
        ),
      );
      const actual = notice[field];
      assert.equal(
        actual,
        `${item.prefix}${item.included ? "😀" : ""}`,
        `${field} ${item.label} boundary`,
      );
      assert.equal(actual.length, item.length);
      assert.equal(roundTrip(actual), actual);
      assert.equal(roundTrip(notice.text), notice.text);
      assert.equal(notice.text.includes("\uFFFD"), false);
    }
  }
});

test("changed fields retain ordinary non-ASCII text and comparison targets stay complete", () => {
  const previousVersion = `sha256:${"0123456789ab"}${"a".repeat(52)}`;
  const currentVersion = `sha256:${"0123456789ab"}${"b".repeat(52)}`;
  const notice = createUpdateNotice(
    warning(previousVersion, currentVersion),
    tool(
      "café",
      "serveur-東京",
      ["description", "résumé", "入力Schema"],
      previousVersion,
      currentVersion,
    ),
  );

  assert.equal(notice.name, "café");
  assert.equal(notice.server, "serveur-東京");
  assert.deepEqual(notice.changedFields, [
    "description",
    "résumé",
    "入力Schema",
  ]);
  assert.equal(notice.previousVersion, previousVersion);
  assert.equal(notice.currentVersion, currentVersion);
  assert.ok(notice.text.includes(`${previousVersion} to ${currentVersion}`));
  assert.ok(
    notice.text.includes("Changed fields: description, résumé, 入力Schema."),
  );
  assert.equal(roundTrip(JSON.stringify(notice)), JSON.stringify(notice));
  assert.equal(roundTrip(notice.text), notice.text);
});

test("skill comparison URLs retain both full commits after label truncation", () => {
  const previousCommit = `0123456789ab${"a".repeat(28)}`;
  const currentCommit = `0123456789ab${"b".repeat(28)}`;
  const name = `${"x".repeat(199)}😀tail`;
  const notice = createUpdateNotice(warning(previousCommit, currentCommit), {
    kind: "skill",
    name,
    repository: "example-org/skills",
    previousCommit,
    currentCommit,
  });
  const expectedUrl = `https://github.com/example-org/skills/compare/${previousCommit}...${currentCommit}`;

  assert.equal(notice.name, "x".repeat(199));
  assert.equal(notice.changesUrl, expectedUrl);
  assert.ok(notice.text.includes(`${previousCommit} to ${currentCommit}`));
  assert.ok(notice.text.includes(`Changes: ${expectedUrl}`));
  assert.equal(roundTrip(JSON.stringify(notice)), JSON.stringify(notice));
});
