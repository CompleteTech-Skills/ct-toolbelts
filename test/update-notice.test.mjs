import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";

const previousCommit = "a".repeat(40);
const currentCommit = "b".repeat(40);
const previousFingerprint = `sha256:${"a".repeat(64)}`;
const currentFingerprint = `sha256:${"b".repeat(64)}`;

function approval(setting, overrides = {}) {
  const scope = setting === "never-ask" ? "belt" : "skill";
  const scopeId = setting === "never-ask" ? "belt:alpha" : "skill:writer";
  const itemId = "skill:writer";
  const evidence = {
    valid: true,
    scope,
    scopeId,
    setting,
    operations: ["download", "load"],
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId, version: previousCommit }] }
      : { itemId, approvedVersion: previousCommit }),
  };
  return decideApproval({
    operation: "load",
    scope,
    scopeId,
    setting,
    tableRowDisclosed: true,
    itemId,
    currentVersion: currentCommit,
    isNewItem: false,
    scan: "passed",
    evidence,
    ...overrides,
  });
}

const skill = {
  kind: "skill",
  name: "writer",
  repository: "CompleteTech-Skills/ct-toolbelts",
  previousCommit,
  currentCommit,
};

test("updates under one-time-plus-updates and never-ask produce notices", () => {
  for (const setting of ["one-time-plus-updates", "never-ask"]) {
    const decision = approval(setting);
    assert.equal(decision.outcome, "soft-warning");
    assert.equal(createUpdateNotice(decision, skill)?.kind, "skill");
  }
});

test("all non-warning decisions return null", () => {
  const oneTime = approval("one-time");
  assert.equal(oneTime.outcome, "approval-required");
  assert.equal(createUpdateNotice(oneTime, skill), null);

  for (const facts of [
    { currentVersion: previousCommit },
    { isNewItem: true },
    { scan: "failed" },
  ]) {
    const decision = approval("one-time-plus-updates", facts);
    assert.notEqual(decision.outcome, "soft-warning");
    assert.equal(createUpdateNotice(decision, skill), null);
  }
});

test("skill notice links the exact repository comparison", () => {
  const notice = createUpdateNotice(approval("one-time-plus-updates"), skill);
  assert.deepEqual(notice, {
    kind: "skill",
    name: "writer",
    server: null,
    previousVersion: previousCommit,
    currentVersion: currentCommit,
    changesUrl: `https://github.com/CompleteTech-Skills/ct-toolbelts/compare/${previousCommit}...${currentCommit}`,
    changedFields: [],
    text: `writer changed from ${previousCommit.slice(0, 12)} to ${currentCommit.slice(0, 12)}. Changes: https://github.com/CompleteTech-Skills/ct-toolbelts/compare/${previousCommit}...${currentCommit}`,
  });
  assert.equal(Object.isFrozen(notice), true);
});

test("tool notice names changed fields and never invents a link", () => {
  const decision = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "one-time-plus-updates",
    tableRowDisclosed: true,
    itemId: "tool:search",
    currentVersion: currentFingerprint,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:alpha",
      setting: "one-time-plus-updates",
      operations: ["download", "load"],
      itemId: "tool:search",
      approvedVersion: previousFingerprint,
    },
  });
  const item = {
    kind: "tool",
    name: "search",
    server: "local-server",
    previousFingerprint,
    currentFingerprint,
    changedFields: ["description", "inputSchema"],
  };
  const notice = createUpdateNotice(decision, item);
  assert.equal(notice.server, "local-server");
  assert.match(notice.text, /local-server/);
  assert.equal(notice.changesUrl, null);
  assert.deepEqual(notice.changedFields, ["description", "inputSchema"]);
  assert.match(notice.text, /Changed fields: description, inputSchema\./);
  assert.doesNotMatch(notice.text, /https?:\/\//);

  const noFields = createUpdateNotice(decision, { ...item, changedFields: [] });
  assert.match(noFields.text, /No comparison is available\./);
});

test("same-name tools identify their sanitized servers", () => {
  const decision = approval("one-time-plus-updates");
  const item = {
    kind: "tool",
    name: "search",
    previousFingerprint,
    currentFingerprint,
  };
  const alpha = createUpdateNotice(decision, {
    ...item,
    server: "alpha\n\u202ehost",
  });
  const beta = createUpdateNotice(decision, { ...item, server: "beta" });
  assert.equal(alpha.server, "alpha  host");
  assert.ok(alpha.text.includes(alpha.server));
  assert.equal(beta.server, "beta");
  assert.ok(beta.text.includes(beta.server));
  assert.notEqual(alpha.text, beta.text);
  assert.ok(Object.isFrozen(alpha));
});

test("skill commits require lowercase for both object ID lengths and positions", () => {
  const decision = approval("one-time-plus-updates");
  for (const length of [40, 64]) {
    const lower = "a".repeat(length);
    const upper = lower.toUpperCase();
    const other = "b".repeat(length);
    for (const [previousCommit, currentCommit] of [
      [upper, other],
      [other, upper],
      [lower, upper],
      [upper, lower],
    ]) {
      assert.throws(
        () =>
          createUpdateNotice(decision, {
            ...skill,
            previousCommit,
            currentCommit,
          }),
        /commit/i,
      );
    }
  }
});

test("hostile names are single-line plain text", () => {
  const notice = createUpdateNotice(approval("one-time-plus-updates"), {
    ...skill,
    name: `evil\n\u202Ename\t${"x".repeat(250)}`,
  });
  assert.ok(notice.name.length <= 200);
  assert.doesNotMatch(notice.name, /[\r\n\u202A-\u202E\u2066-\u2069]/);
  assert.equal(notice.text.includes("\n"), false);
});

test("malformed versions, equal versions, and invalid repositories throw", () => {
  const decision = approval("one-time-plus-updates");
  assert.throws(
    () =>
      createUpdateNotice(decision, {
        ...skill,
        repository: "../repo",
      }),
    /repository/i,
  );
  assert.throws(
    () =>
      createUpdateNotice(decision, {
        ...skill,
        previousCommit: currentCommit,
        currentCommit,
      }),
    /different|equal/i,
  );
  assert.throws(
    () =>
      createUpdateNotice(decision, {
        ...skill,
        currentCommit: "z".repeat(40),
      }),
    /commit/i,
  );
  assert.throws(
    () =>
      createUpdateNotice(decision, {
        kind: "tool",
        name: "search",
        server: "local",
        previousFingerprint,
        currentFingerprint: "sha256:" + "A".repeat(64),
      }),
    /fingerprint/i,
  );
});
