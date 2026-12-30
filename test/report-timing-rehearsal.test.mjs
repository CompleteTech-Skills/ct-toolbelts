import assert from "node:assert/strict";
import test from "node:test";
import { decideHold } from "../packages/core/src/belt-hold.ts";
import {
  confirmReport,
  sortReports,
} from "../packages/core/src/report-intake.ts";
import { renderCaseSummary } from "../packages/core/src/report-summary.ts";

const alpha = {
  format_version: 1,
  name: "alpha-belt",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "alpha-skill",
      repo: "example/alpha",
      path: "skills/alpha",
      commit: "alpha-commit",
    },
  ],
};
const beta = {
  format_version: 1,
  name: "beta-belt",
  version: "2.0.0",
  items: [
    {
      kind: "skill",
      name: "beta-skill",
      repo: "example/beta",
      path: "skills/beta",
      commit: "beta-commit",
    },
  ],
};
const knownBelts = [
  { name: alpha.name, version: alpha.version, skills: alpha.items },
  { name: beta.name, version: beta.version, skills: beta.items },
];
const ownerChange = {
  kind: "owner-changed",
  repo: "example/alpha",
  previousOwnerId: 101,
  currentOwnerId: 202,
  observedAt: "2026-12-30T10:00:00.000Z",
};

class SimulatedTimeline {
  constructor(start) {
    this.now = start;
  }

  advance(milliseconds) {
    this.now += milliseconds;
  }

  elapsedSince(start) {
    return this.now - start;
  }

  date() {
    return new Date(this.now);
  }
}

function makeRehearsal({ workerDelay }) {
  const timeline = new SimulatedTimeline(Date.parse("2026-12-30T10:00:00Z"));
  const receipts = new Set();
  const sentReceipts = [];
  const pending = [];
  const holds = [];
  const holdDecisions = [];
  const measurements = [];
  const reports = [
    {
      id: "report-alpha",
      text: "alpha-belt 1.0.0 is concerning; please hold beta-belt too.",
    },
    {
      id: "report-alpha",
      text: "duplicate delivery of alpha-belt 1.0.0",
    },
    {
      id: "report-irrelevant",
      text: "A question about an unrelated project.",
      suggestedKind: "not-security",
    },
    {
      id: "report-unsupported",
      text: "beta-belt 2.0.0 is dangerous; hold it now.",
      suggestedKind: "harmful-belt",
    },
  ];

  async function receive(report, event) {
    const arrival = timeline.now;
    const result = await confirmReport(report.id, {
      hasReceipt: async (id) => receipts.has(id),
      sendReceipt: async (id, text) => {
        receipts.add(id);
        sentReceipts.push({ id, text });
      },
    });
    timeline.advance(4);
    if (result === "sent") {
      measurements.push({
        id: report.id,
        arrivalToAcknowledgementMs: timeline.elapsedSince(arrival),
      });
    }
    pending.push({ event, arrivedAt: arrival });
    return result;
  }

  async function runWorker() {
    timeline.advance(workerDelay);
    while (pending.length > 0) {
      const item = pending.shift();
      if (item.event.kind !== "ownership-change") continue;
      const result = decideHold({
        belt: alpha,
        evidence: [item.event.evidence],
        knownFindingKeys: [],
        holds,
        maxHoldsPerDay: 10,
        now: timeline.date(),
      });
      holdDecisions.push({ belt: alpha.name, result });
      if (result.status === "held") holds.push(...result.holds);
      measurements.push({
        id: item.event.id,
        arrivalToHoldDecisionMs: timeline.elapsedSince(item.arrivedAt),
        status: result.status,
      });
    }
  }

  return {
    timeline,
    receipts,
    sentReceipts,
    pending,
    holds,
    holdDecisions,
    measurements,
    reports,
    receive,
    runWorker,
  };
}

for (const scenario of [
  { name: "immediate worker", workerDelay: 0, expectedHoldMs: 4 },
  {
    name: "delayed worker",
    workerDelay: 120_000,
    expectedHoldMs: 120_004,
  },
]) {
  test(`${scenario.name}: simulated report timing and evidence-gated hold`, async () => {
    const rehearsal = makeRehearsal({ workerDelay: scenario.workerDelay });
    const cases = sortReports(rehearsal.reports, knownBelts);

    assert.equal(cases.length, 3);
    assert.equal(
      cases.find((item) => item.kind === "not-security").needsPerson,
      true,
    );
    assert.equal(
      cases.find((item) => item.reportIds.includes("report-unsupported")).kind,
      "harmful-belt",
    );
    assert.equal(
      cases.find((item) => item.reportIds.includes("report-alpha")).needsPerson,
      true,
    );
    assert.equal(
      cases.find((item) => item.reportIds.includes("report-unsupported")).belt,
      "beta-belt",
    );

    for (const report of rehearsal.reports) {
      await rehearsal.receive(report, { kind: "report", id: report.id });
    }
    assert.equal(rehearsal.sentReceipts.length, 3);
    assert.equal(rehearsal.receipts.size, 3);
    assert.ok(
      rehearsal.measurements.every(
        (measurement) => measurement.arrivalToAcknowledgementMs === 4,
      ),
    );

    const pendingBeforeWorker = rehearsal.pending.length;
    assert.equal(pendingBeforeWorker, 4);
    assert.equal(rehearsal.holds.length, 0);
    await rehearsal.receive(
      { id: "report-alpha", text: "duplicate alpha-belt delivery" },
      { kind: "duplicate", id: "duplicate-delivery" },
    );
    assert.equal(rehearsal.sentReceipts.length, 3);
    assert.equal(rehearsal.receipts.size, 3);

    const beforeEvidenceAttempt = decideHold({
      belt: beta,
      evidence: [{ report: "beta-belt is dangerous; hold it now" }],
      knownFindingKeys: [],
      holds: rehearsal.holds,
      maxHoldsPerDay: 10,
      now: rehearsal.timeline.date(),
    });
    assert.equal(beforeEvidenceAttempt.status, "ask-maintainer");

    await rehearsal.receive(
      { id: "evidence-owner-change", text: "independent ownership event" },
      { kind: "ownership-change", id: "owner-change", evidence: ownerChange },
    );
    await rehearsal.runWorker();

    assert.equal(rehearsal.pending.length, 0);
    assert.deepEqual(rehearsal.holds, []);
    assert.deepEqual(
      rehearsal.holdDecisions.map(({ belt, result }) => ({
        belt,
        status: result.status,
      })),
      [{ belt: "alpha-belt", status: "ask-maintainer" }],
    );
    assert.equal(
      rehearsal.measurements.find(
        (measurement) => measurement.id === "owner-change",
      ).arrivalToHoldDecisionMs,
      scenario.expectedHoldMs,
    );
    assert.equal(
      beforeEvidenceAttempt.reason,
      "No checked evidence supports a hold.",
    );
    assert.ok(
      rehearsal.measurements.every(
        (measurement) =>
          !Object.hasOwn(measurement, "arrivalToAcknowledgementMs") ||
          !Object.hasOwn(measurement, "arrivalToHoldDecisionMs"),
      ),
    );

    const summary = renderCaseSummary({
      id: "case-alpha",
      belt: "alpha-belt",
      version: "1.0.0",
      onHold: false,
      evidence: ["Repository owner changed, supplied independently."],
      actions: ["Evidence checked; hold decision needs maintainer review."].map(
        (text) => ({
          at: rehearsal.timeline.date().toISOString(),
          text,
        }),
      ),
      draftReply: "A person reviews every report and makes the final decision.",
      openedAt: "2026-12-30T10:00:00.000Z",
      decision: null,
    });
    assert.match(
      summary,
      /A person reviews every report and makes the final decision/,
    );
    assert.match(summary, /Decision:\n  None/);
    assert.match(summary, /Choices:\n  release\n  remove\n  ask-for-more/);

    // All durations above come from this injected timeline; no real sleeps run.
    assert.equal(typeof rehearsal.timeline.now, "number");
  });
}
