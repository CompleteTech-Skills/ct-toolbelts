import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  createSessionAllowances,
  effectiveScan,
  groupFindings,
  pauseScreen,
  resolvePause,
} from "../packages/core/src/flagged-items.ts";

const item = {
  id: "skill:review",
  version: "v1",
  repository: "example-org/skills",
  path: "skills/review",
};
const sha = "a1".repeat(32);
const finding = (overrides = {}) => ({
  scanner: "scanner-a",
  severity: "high",
  type: "secret",
  rule: "key-found",
  file: "src/config.ts",
  line: 8,
  matched: "token = 'sample'",
  message: "Possible credential",
  ...overrides,
});
const report = (overrides = {}) => ({
  evidence: "failed",
  summary: "scan failed",
  findings: [finding()],
  failures: [],
  skillSha256: sha,
  ...overrides,
});
const uncovered = (_finding) => false;

test("groupFindings combines same type, file and line across scanners", () => {
  const groups = groupFindings([
    finding(),
    finding({ scanner: "scanner-b" }),
    finding({ type: "other" }),
    finding({ file: null, scanner: "scanner-c" }),
  ]);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups[0].scanners, ["scanner-a", "scanner-b"]);
  assert.equal(groups[0].findings.length, 2);
  assert.equal(groups[2].file, null);
  assert.equal(groups[2].findings.length, 1);
});

test("same matched text groups when line numbers differ", () => {
  const groups = groupFindings([
    finding({ line: 8 }),
    finding({ scanner: "scanner-b", line: 11 }),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].findings.length, 2);
});

test("remove returns every blocking finding and changes no allowance", () => {
  const session = createSessionAllowances();
  const screen = pauseScreen(item, report(), uncovered, session);
  assert.ok(screen);
  assert.deepEqual(screen.choices, ["remove", "allow-once", "override"]);
  const result = resolvePause(screen, "remove", "person", session);
  assert.equal(result.status, "remove");
  assert.equal(result.covers.length, 1);
  assert.equal(effectiveScan(item, report(), uncovered, session), "failed");
});

test("allow-once covers blockers and scanner failures for this session only", () => {
  const session = createSessionAllowances();
  const scan = report({
    failures: [{ scanner: "scanner-b", reason: "Scanner crashed." }],
  });
  const screen = pauseScreen(item, scan, uncovered, session);
  assert.ok(screen);
  const result = resolvePause(screen, "allow-once", "person", session);
  assert.equal(result.status, "allowed-once");
  assert.equal(result.covers.length, 1);
  assert.equal(effectiveScan(item, scan, uncovered, session), "passed");
  assert.equal(
    effectiveScan(item, scan, uncovered, createSessionAllowances()),
    "failed",
  );
  assert.equal(pauseScreen(item, scan, uncovered, session), null);
});

test("nothing is allowed for good while another scanner could not run", () => {
  const scan = report({
    failures: [{ scanner: "scanner-b", reason: "Scanner crashed." }],
  });
  const session = createSessionAllowances();
  const screen = pauseScreen(item, scan, uncovered, session);
  assert.deepEqual(screen.choices, ["remove", "allow-once"]);
});

test("override covers findings permanently for matching content", () => {
  const session = createSessionAllowances();
  const scan = report();
  const screen = pauseScreen(item, scan, uncovered, session);
  assert.ok(screen);
  assert.deepEqual(screen.choices, ["remove", "allow-once", "override"]);
  const result = resolvePause(screen, "override", "person", session);
  assert.equal(result.status, "override");
  assert.equal(result.covers.length, 1);
  assert.equal(
    effectiveScan(item, scan, (entry) => entry.rule === "key-found", session),
    "passed",
  );
});

test("new session, version, and new finding each pause again", () => {
  const session = createSessionAllowances();
  const scan = report();
  const screen = pauseScreen(item, scan, uncovered, session);
  assert.ok(screen);
  resolvePause(screen, "allow-once", "person", session);
  assert.ok(pauseScreen(item, scan, uncovered, createSessionAllowances()));
  assert.ok(pauseScreen({ ...item, version: "v2" }, scan, uncovered, session));
  assert.ok(
    pauseScreen(
      item,
      report({ findings: [finding({ matched: "different sample" })] }),
      uncovered,
      session,
    ),
  );
});

test("unidentifiable findings cannot be overridden or allowed", () => {
  const session = createSessionAllowances();
  const scan = report({ findings: [finding({ file: "../escape" })] });
  const screen = pauseScreen(item, scan, () => true, session);
  assert.ok(screen);
  assert.equal(screen.blocking.length, 1);
  assert.deepEqual(screen.choices, ["remove"]);
  assert.equal(
    effectiveScan(item, scan, () => true, session),
    "failed",
  );
});

test("folder crash offers only remove", () => {
  const session = createSessionAllowances();
  const scan = report({
    findings: [],
    failures: [{ scanner: "folder", reason: "Skill files could not be read." }],
    skillSha256: "",
  });
  const screen = pauseScreen(item, scan, uncovered, session);
  assert.ok(screen);
  assert.deepEqual(screen.choices, ["remove"]);
  assert.equal(
    resolvePause(screen, "allow-once", "person", session).status,
    "refused",
  );
});

test("agents and choices not offered are refused without changing session", () => {
  const session = createSessionAllowances();
  const screen = pauseScreen(item, report(), uncovered, session);
  assert.ok(screen);
  assert.equal(
    resolvePause(screen, "allow-once", "agent", session).status,
    "refused",
  );
  assert.equal(
    resolvePause(screen, "override", "person", session).status,
    "override",
  );
  const noOverride = pauseScreen(
    item,
    report({ failures: [{ scanner: "x", reason: "crash" }] }),
    uncovered,
    session,
  );
  assert.ok(noOverride);
  assert.equal(
    resolvePause(noOverride, "override", "person", session).status,
    "refused",
  );
});

test("never-ask scopes still pause failed scans through decideApproval", () => {
  for (const scope of ["provider", "source", "organization"]) {
    const result = decideApproval({
      operation: "load",
      scope,
      scopeId: `${scope}:trusted`,
      setting: "never-ask",
      itemId: item.id,
      currentVersion: item.version,
      isNewItem: false,
      scan: "failed",
      evidence: {
        valid: true,
        scope,
        scopeId: `${scope}:trusted`,
        setting: "never-ask",
        operations: ["download", "load"],
      },
    });
    assert.equal(result.outcome, "paused", scope);
  }
});
