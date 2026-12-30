import assert from "node:assert/strict";
import test from "node:test";
import {
  agreeToOnlineScans,
  onlineScanProblem,
  planOnlineScan,
  runOnlineScan,
} from "../packages/core/src/online-scan-consent.ts";

const scanner = {
  id: "snyk-agent-scan",
  name: "Snyk Agent Scan",
  destination: "Snyk",
};
const files = [
  { path: "SKILL.md", bytes: 120 },
  { path: "references/guide.md", bytes: 80 },
];
const item = (overrides = {}) => ({
  kind: "skill",
  id: "example-skill",
  visibility: "public",
  files,
  ...overrides,
});
const consentFor = (overrides = {}) => ({
  ...agreeToOnlineScans(scanner, {
    actor: "user",
    privateSkills: false,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  }),
  ...overrides,
});

test("consent is user-only and records scanner, destination and time", () => {
  assert.throws(
    () =>
      agreeToOnlineScans(scanner, {
        actor: "agent",
        privateSkills: true,
        now: () => new Date("2026-12-30T12:00:00.000Z"),
      }),
    /user/i,
  );
  assert.throws(
    () =>
      agreeToOnlineScans(scanner, {
        actor: "skill",
        privateSkills: false,
        now: () => new Date(),
      }),
    /user/i,
  );
  assert.throws(
    () =>
      agreeToOnlineScans(scanner, {
        actor: "belt-file",
        privateSkills: false,
        now: () => new Date(),
      }),
    /user/i,
  );
  assert.deepEqual(
    agreeToOnlineScans(scanner, {
      actor: "user",
      privateSkills: true,
      now: () => new Date("2026-12-30T12:00:00.000Z"),
    }),
    {
      scanner: scanner.id,
      destination: scanner.destination,
      privateSkills: true,
      agreedAt: "2026-12-30T12:00:00.000Z",
    },
  );
});

test("asks before sending and names every file, size and destination", () => {
  const plan = planOnlineScan(scanner, item(), null);
  assert.equal(plan.status, "ask");
  assert.equal(plan.scanner, scanner.name);
  assert.equal(plan.destination, scanner.destination);
  assert.equal(plan.item, "example-skill");
  assert.deepEqual(plan.files, files);
  assert.equal(plan.totalBytes, 200);
  assert.match(plan.text, /SKILL\.md.*120/i);
  assert.match(plan.text, /references\/guide\.md.*80/i);
  assert.match(plan.text, /200 bytes/i);
  assert.match(plan.text, /Snyk Agent Scan/);
  assert.match(plan.text, /Snyk/);
});

test("changed scanner or destination requires fresh consent", () => {
  const consent = consentFor();
  assert.equal(
    planOnlineScan({ ...scanner, id: "other" }, item(), consent).status,
    "ask",
  );
  const changedDestination = planOnlineScan(
    { ...scanner, destination: "another service" },
    item(),
    consent,
  );
  assert.equal(changedDestination.status, "ask");
  assert.match(changedDestination.text, /another service/);
});

test("private and unknown skills stay held without separate private consent", () => {
  const consent = consentFor();
  for (const visibility of ["private", "unknown"]) {
    const plan = planOnlineScan(scanner, item({ visibility }), consent);
    assert.equal(plan.status, "not-sent");
    assert.match(plan.reason, /not scanned by Snyk Agent Scan/i);
    assert.doesNotMatch(plan.reason, /pass/i);
  }
  assert.equal(
    planOnlineScan(
      scanner,
      item({ visibility: "private" }),
      consentFor({ privateSkills: true }),
    ).status,
    "send",
  );
});

test("tools are never sent because scanning them can start MCP servers", () => {
  const plan = planOnlineScan(scanner, item({ kind: "tool" }), consentFor());
  assert.equal(plan.status, "not-sent");
  assert.match(plan.reason, /tool/i);
  assert.match(plan.reason, /MCP/i);
});

test("runOnlineScan invokes send only for a send plan and at most once", async () => {
  let calls = 0;
  const send = async () => {
    calls += 1;
    return "report";
  };
  assert.deepEqual(
    await runOnlineScan(
      {
        status: "ask",
        scanner: "Snyk",
        destination: "Snyk",
        item: "x",
        files,
        totalBytes: 200,
        text: "ask",
      },
      send,
    ),
    {
      sent: false,
      reason: "Consent is required before scanning.",
    },
  );
  assert.deepEqual(
    await runOnlineScan(
      { status: "not-sent", item: "x", reason: "held" },
      send,
    ),
    {
      sent: false,
      reason: "held",
    },
  );
  assert.equal(calls, 0);
  assert.deepEqual(await runOnlineScan({ status: "send", item: "x" }, send), {
    sent: true,
    value: "report",
  });
  assert.equal(calls, 1);
});

test("daily usage limit pauses the item without exposing scanner output", () => {
  const problem = onlineScanProblem({
    exitCode: 1,
    stdout: "Daily usage LIMIT reached: account-specific details",
    stderr: "",
    timedOut: false,
    networkBlocked: false,
  });
  assert.equal(problem.kind, "limit-reached");
  assert.equal(problem.pause, true);
  assert.match(problem.message, /paused/i);
  assert.match(problem.message, /limit resets/i);
  assert.match(problem.message, /another scanner/i);
  assert.doesNotMatch(problem.message, /account-specific/);
  assert.equal(
    onlineScanProblem({
      exitCode: 0,
      stdout: "clean",
      stderr: "",
      timedOut: false,
      networkBlocked: false,
    }),
    null,
  );
});
