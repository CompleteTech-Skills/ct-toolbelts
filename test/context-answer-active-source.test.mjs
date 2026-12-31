import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeContextAnswerActiveSource,
  contextAnswerActiveSourceView,
  resolveProposedContextAnswer,
} from "../packages/picker/src/context-answer-active-source.ts";
import { openContextSizes } from "../packages/core/src/context-size-setting.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const targetKey = { agent: "codex", model: "shared-model" };

function memoryStore(initial) {
  let content = initial === undefined ? undefined : JSON.stringify(initial);
  let reads = 0;
  let writes = 0;
  const file = {
    async read() {
      reads += 1;
      return content;
    },
    async replace(text) {
      writes += 1;
      content = text;
    },
  };
  return {
    store: openContextSizes(file),
    reads: () => reads,
    writes: () => writes,
    raw: () => content,
  };
}

test("classifies intermittent total-only, free-only, and missing reports in chronological order", () => {
  const observations = [
    {
      key: targetKey,
      label: "Start total-only",
      timestamp: "2026-01-01T00:00:00Z",
      phase: "start",
      report: { totalWindow: 128_000, freeSpace: null },
    },
    {
      key: targetKey,
      label: "Mid-session missing",
      timestamp: "2026-01-01T00:05:00Z",
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: null },
      items: [{ id: "skill-1", kind: "skill", tokens: 4_000 }],
    },
    {
      key: targetKey,
      label: "Mid-session free-only",
      timestamp: "2026-01-01T00:10:00Z",
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 50_000 },
      items: [{ id: "skill-1", kind: "skill", tokens: 4_000 }],
    },
    {
      key: targetKey,
      label: "Mid-session total-only",
      timestamp: "2026-01-01T00:15:00Z",
      phase: "mid-session",
      report: { totalWindow: 128_000, freeSpace: null },
      items: [{ id: "skill-1", kind: "skill", tokens: 4_000 }],
    },
    {
      key: targetKey,
      label: "Start free-only falls back to saved window",
      timestamp: "2026-01-01T00:20:00Z",
      phase: "start",
      report: { totalWindow: null, freeSpace: 30_000 },
    },
  ];

  const result = analyzeContextAnswerActiveSource({
    key: targetKey,
    saved: { state: "set", tokens: 64_000 },
    proposed: { tokens: ["96000"] },
    observations,
  });

  assert.deepEqual(
    result.observations.map((entry) => entry.label),
    observations.map((entry) => entry.label),
  );
  assert.deepEqual(
    result.observations.map((entry) => entry.order),
    [0, 1, 2, 3, 4],
  );
  assert.deepEqual(
    result.observations.map((entry) => entry.reportKind),
    ["total-only", "none", "free-only", "total-only", "free-only"],
  );
  assert.deepEqual(
    result.observations.map((entry) => entry.saved.status),
    ["superseded", "active", "superseded", "superseded", "active"],
  );
  assert.deepEqual(
    result.observations.map((entry) => entry.wouldChangeFreeSpace),
    [false, true, false, false, true],
  );

  assert.equal(result.observations[0].saved.basis, "total-window");
  assert.equal(result.observations[0].saved.freeSpaceTokens, 128_000);
  assert.equal(result.observations[1].saved.basis, "user-setting");
  assert.equal(result.observations[1].saved.freeSpaceTokens, 60_000);
  assert.equal(result.observations[1].saved.estimate, true);
  assert.equal(
    result.observations[1].saved.freeSpaceLabel,
    "Free space: 60000 tokens (estimate)",
  );
  assert.equal(result.observations[1].proposed?.freeSpaceTokens, 92_000);
  assert.equal(
    result.observations[1].proposed?.freeSpaceLabel,
    "Free space: 92000 tokens (estimate)",
  );
  assert.equal(result.observations[2].saved.basis, "free-space");
  assert.equal(result.observations[2].saved.freeSpaceTokens, 50_000);
  assert.equal(result.observations[2].saved.availableTokens, 54_000);
  assert.equal(result.observations[3].saved.basis, "total-window");
  assert.equal(result.observations[3].saved.estimate, true);
  assert.equal(result.observations[3].saved.freeSpaceTokens, 124_000);
  assert.equal(
    result.observations[3].saved.freeSpaceLabel,
    "Free space: 124000 tokens (estimate)",
  );
  assert.equal(result.observations[4].saved.basis, "user-setting");
  assert.equal(result.observations[4].saved.freeSpaceTokens, 64_000);
  assert.equal(result.observations[4].proposed?.freeSpaceTokens, 96_000);

  assert.equal(result.summary.activeCount, 2);
  assert.equal(result.summary.supersededCount, 3);
  assert.equal(result.summary.insufficientCount, 0);
  assert.equal(result.summary.affectedCount, 2);
  assert.equal(result.summary.triggersPrompt, false);
  assert.equal(result.summary.writesSettings, false);

  const html = renderNodes(result.nodes);
  assert.match(html, /Free space: 60000 tokens \(estimate\)/);
  assert.match(html, /Free space: 92000 tokens \(estimate\)/);
  assert.match(html, /Free space: 124000 tokens \(estimate\)/);
  assert.match(html, /Free space: 64000 tokens \(estimate\)/);
  assert.match(html, /Free space: 96000 tokens \(estimate\)/);
});

test("distinguishes reported zero free space from unknown free space", () => {
  const result = analyzeContextAnswerActiveSource({
    key: targetKey,
    saved: { state: "skipped" },
    proposed: { state: "set", tokens: 32_000 },
    observations: [
      {
        key: targetKey,
        label: "Reported zero",
        phase: "mid-session",
        report: { totalWindow: null, freeSpace: 0 },
        items: [{ id: "skill-1", kind: "skill", tokens: 2_500 }],
      },
      {
        key: targetKey,
        label: "Missing report while skipped",
        phase: "mid-session",
        report: { totalWindow: null, freeSpace: null },
      },
    ],
  });

  const [zeroEntry, unknownEntry] = result.observations;
  assert.equal(zeroEntry.saved.status, "superseded");
  assert.equal(zeroEntry.saved.freeSpaceTokens, 0);
  assert.equal(zeroEntry.saved.isReportedZero, true);
  assert.equal(zeroEntry.saved.isUnknown, false);
  assert.equal(zeroEntry.saved.freeSpaceState, "reported-zero");
  assert.equal(zeroEntry.saved.freeSpaceLabel, "Free space: 0 tokens");
  assert.equal(zeroEntry.wouldChangeFreeSpace, false);

  assert.equal(unknownEntry.saved.status, "insufficient");
  assert.equal(unknownEntry.saved.freeSpaceTokens, null);
  assert.equal(unknownEntry.saved.isReportedZero, false);
  assert.equal(unknownEntry.saved.isUnknown, true);
  assert.equal(unknownEntry.saved.freeSpaceState, "unknown");
  assert.equal(unknownEntry.saved.freeSpaceLabel, "Free space not known");
  assert.equal(unknownEntry.proposed?.status, "active");
  assert.equal(unknownEntry.proposed?.freeSpaceTokens, 32_000);
  assert.equal(unknownEntry.wouldChangeFreeSpace, true);

  assert.equal(result.summary.reportedZeroCount, 1);
  assert.equal(result.summary.unknownCount, 1);
  assert.equal(result.summary.insufficientCount, 1);

  const html = renderNodes(result.nodes);
  assert.match(html, /Free space: 0 tokens \(reported zero\)/);
  assert.match(html, /Free space not known/);
  assert.match(html, /Free space: 32000 tokens \(estimate\)/);
});

test("isolates repeated model names across different agents", () => {
  const result = analyzeContextAnswerActiveSource({
    key: { agent: "codex", model: "same-model" },
    saved: { state: "set", tokens: 64_000 },
    observations: [
      {
        key: { agent: "claude", model: "same-model" },
        label: "Other agent report",
        phase: "start",
        report: { totalWindow: 200_000, freeSpace: null },
      },
      {
        key: { agent: "codex", model: "same-model" },
        label: "Target agent report",
        phase: "start",
        report: { totalWindow: null, freeSpace: null },
      },
      {
        key: { agent: "codex", model: "other-model" },
        label: "Other model report",
        phase: "mid-session",
        report: { totalWindow: null, freeSpace: 10_000 },
      },
    ],
  });

  assert.equal(result.observations.length, 1);
  assert.equal(result.ignoredObservations, 2);
  assert.equal(result.summary.ignoredOtherKeys, 2);
  assert.equal(result.observations[0].label, "Target agent report");
  assert.equal(result.observations[0].saved.status, "active");
  assert.equal(result.observations[0].saved.freeSpaceTokens, 64_000);

  const html = renderNodes(result.nodes);
  assert.doesNotMatch(html, /Other agent report/);
  assert.doesNotMatch(html, /Other model report/);
  assert.match(html, /2 reports for other agents or models were excluded/);
});

test("clearing a draft resets comparison cleanly without error or stale estimates", () => {
  for (const cleared of [
    undefined,
    null,
    {},
    { tokens: [] },
    { tokens: [""] },
    { tokens: ["   "] },
  ]) {
    const resolved = resolveProposedContextAnswer(cleared);
    assert.equal(resolved.status, "none");
    assert.equal(resolved.answer, null);
    assert.equal(resolved.message, null);

    const report = analyzeContextAnswerActiveSource({
      key: targetKey,
      saved: { state: "set", tokens: 64_000 },
      proposed: cleared,
      observations: [
        {
          key: targetKey,
          phase: "start",
          report: { totalWindow: null, freeSpace: null },
        },
      ],
    });
    assert.equal(report.proposed.status, "none");
    assert.equal(report.observations[0].proposed, null);
    assert.equal(report.observations[0].wouldChangeFreeSpace, false);
    assert.equal(report.summary.affectedCount, 0);
    assert.doesNotMatch(renderNodes(report.nodes), /Proposed free space/);
  }
});

test("invalid drafts are flagged without fabricating estimates or mutating saved state", () => {
  const saved = Object.freeze({ state: "set", tokens: 64_000 });
  const report = analyzeContextAnswerActiveSource({
    key: targetKey,
    saved,
    proposed: { tokens: ["500"] },
    observations: [
      {
        key: targetKey,
        phase: "start",
        report: { totalWindow: null, freeSpace: null },
      },
    ],
  });

  assert.equal(report.proposed.status, "invalid");
  assert.equal(report.proposed.answer, null);
  assert.equal(report.observations[0].proposed, null);
  assert.equal(report.observations[0].wouldChangeFreeSpace, false);
  assert.equal(report.saved.tokens, 64_000);
  assert.match(renderNodes(report.nodes), /Proposed draft ignored/);
});

test("reading active-source history never triggers a second prompt or writes settings", async () => {
  const keyText = JSON.stringify([targetKey.agent, targetKey.model]);
  const backing = memoryStore({ [keyText]: "skipped" });
  const saved = await backing.store.get(targetKey);
  assert.deepEqual(saved, { state: "skipped" });
  const readsBefore = backing.reads();
  const writesBefore = backing.writes();
  const rawBefore = backing.raw();

  const view = contextAnswerActiveSourceView({
    key: targetKey,
    saved,
    proposed: { tokens: ["128000"] },
    observations: [
      {
        key: targetKey,
        phase: "start",
        report: { totalWindow: null, freeSpace: null },
      },
      {
        key: targetKey,
        phase: "mid-session",
        report: { totalWindow: null, freeSpace: null },
      },
    ],
  });

  assert.equal(backing.reads(), readsBefore);
  assert.equal(backing.writes(), writesBefore);
  assert.equal(backing.raw(), rawBefore);
  assert.equal(view.announcement, null);
  const page = renderPage(view);
  assert.doesNotMatch(page, /<form\b/);
  assert.match(
    page,
    /never triggers a second prompt and never writes settings/,
  );
  assert.match(page, /Free space not known/);
  assert.match(page, /Free space: 128000 tokens \(estimate\)/);
});

test("does not mutate input observations and rejects blank keys", () => {
  const observations = [
    Object.freeze({
      key: Object.freeze({ ...targetKey }),
      phase: "start",
      report: Object.freeze({ totalWindow: null, freeSpace: null }),
    }),
  ];
  const snapshot = structuredClone(observations);

  analyzeContextAnswerActiveSource({
    key: targetKey,
    saved: { state: "unasked" },
    observations,
  });

  assert.deepEqual(observations, snapshot);
  assert.throws(
    () =>
      analyzeContextAnswerActiveSource({
        key: { agent: " ", model: "m" },
        saved: { state: "unasked" },
        observations: [],
      }),
    TypeError,
  );
});
