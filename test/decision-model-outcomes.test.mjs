import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  compareDecisionModelOutcomes,
  formatDecisionModelOutcomesMarkdown,
  searchJobsFromFixture,
} from "../experiments/decision-model-outcomes.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const searchJobsFixturePath = path.join(
  __dirname,
  "fixtures",
  "search-jobs.json",
);

const BASE_VERSIONS = {
  toolbelts: "0.1.0",
  index: "1.0.0",
  agent: "agent-a@1.0.0",
  catalog: "synthetic-v1",
};

const ON_VERSIONS = {
  ...BASE_VERSIONS,
  decisionModel: "synthetic-model@1.0.0",
};

async function loadFixture() {
  return JSON.parse(await readFile(searchJobsFixturePath, "utf8"));
}

test("searchJobsFromFixture adapts search-jobs.json into SampleJob entries and validates rightIds", async () => {
  const fixture = await loadFixture();
  const subset = [
    fixture.find((item) => item.id === "none-01"),
    fixture.find((item) => item.id === "one-01"),
    fixture.find((item) => item.id === "several-01"),
  ];

  const jobs = searchJobsFromFixture(subset, {
    "one-01": ["skill:house-style"],
    "several-01": ["tool:test-runner", "skill:release-notes"],
  });

  assert.equal(jobs.length, 3);
  assert.deepEqual(jobs[0], {
    id: "none-01",
    query: subset[0].request,
    rightIds: [],
    wording: "same",
  });
  assert.deepEqual(jobs[1].rightIds, ["skill:house-style"]);
  assert.deepEqual(jobs[2].rightIds, [
    "tool:test-runner",
    "skill:release-notes",
  ]);

  assert.throws(
    () => searchJobsFromFixture([subset[1]], {}),
    /missing rightIds/,
  );
  assert.throws(
    () => searchJobsFromFixture([subset[0]], { "none-01": ["skill:unneeded"] }),
    /must have empty rightIds/,
  );
  assert.throws(
    () => searchJobsFromFixture([subset[1]], { "one-01": [] }),
    /must have non-empty rightIds/,
  );
});

test("correct pick with model usage included exactly once", async () => {
  const fixture = await loadFixture();
  const jobs = searchJobsFromFixture(
    [fixture.find((item) => item.id === "one-01")],
    { "one-01": ["skill:house-style"] },
  );

  const comparison = compareDecisionModelOutcomes(jobs, [
    {
      jobId: "one-01",
      mode: "off",
      versions: BASE_VERSIONS,
      suggestedIds: ["skill:house-style", "skill:extra"],
      loadedIds: ["skill:house-style", "skill:extra"],
      agent: {
        inputTokens: 1000,
        outputTokens: 200,
        costUsd: 0.02,
        elapsedMs: 1500,
      },
    },
    {
      jobId: "one-01",
      mode: "on",
      versions: ON_VERSIONS,
      suggestedIds: ["skill:house-style"],
      loadedIds: ["skill:house-style"],
      agent: {
        inputTokens: 600,
        outputTokens: 150,
        costUsd: 0.012,
        elapsedMs: 1000,
      },
      decisionModel: {
        called: true,
        fellBack: false,
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          estimatedCostUsd: 0.001,
        },
        elapsedMs: 200,
      },
    },
  ]);

  assert.equal(comparison.paired.length, 1);
  assert.equal(comparison.unmatched.length, 0);

  const pair = comparison.paired[0];
  assert.equal(pair.off.pickHit, true);
  assert.equal(pair.off.exactPick, false);
  assert.equal(pair.off.needlessLoadCount, 1);

  assert.equal(pair.on.pickHit, true);
  assert.equal(pair.on.exactPick, true);
  assert.equal(pair.on.needlessLoadCount, 0);
  assert.equal(pair.on.allRightLoaded, true);

  assert.equal(pair.on.agentUsage.totalTokens, 750);
  assert.equal(pair.on.decisionModelUsage.totalTokens, 120);
  assert.equal(pair.on.totalUsage.totalTokens, 870);
  assert.ok(Math.abs(pair.on.totalUsage.costUsd - 0.013) < 1e-12);
  assert.equal(pair.on.totalUsage.elapsedMs, 1200);

  assert.equal(pair.deltas.totalTokens.saving, 330);
  assert.ok(Math.abs(pair.deltas.costUsd.saving - 0.007) < 1e-12);
  assert.equal(pair.deltas.elapsedMs.saving, 300);
  assert.equal(pair.deltas.needlessLoads, -1);
  assert.equal(pair.deltas.exactPickChanged, 1);

  assert.equal(comparison.totals.decisionModelTotalTokens.onTotal, 120);
  assert.equal(comparison.totals.totalTokens.onTotal, 870);
  assert.ok(Math.abs(comparison.totals.costUsd.onTotal - 0.013) < 1e-12);
});

test("counts needless loads from actual load records separately from suggestions", async () => {
  const fixture = await loadFixture();
  const jobs = searchJobsFromFixture(
    [
      fixture.find((item) => item.id === "none-01"),
      fixture.find((item) => item.id === "one-02"),
    ],
    {
      "none-01": [],
      "one-02": ["skill:release-notes"],
    },
  );

  const comparison = compareDecisionModelOutcomes(jobs, [
    {
      jobId: "none-01",
      mode: "off",
      versions: BASE_VERSIONS,
      suggestedIds: [],
      loadedIds: [],
      agent: {
        inputTokens: 100,
        outputTokens: 50,
        costUsd: 0.001,
        elapsedMs: 300,
      },
    },
    {
      jobId: "none-01",
      mode: "on",
      versions: ON_VERSIONS,
      // Model correctly suggested nothing, yet an unrelated item was actually loaded.
      suggestedIds: [],
      loadedIds: ["skill:unexpected"],
      agent: {
        inputTokens: 120,
        outputTokens: 60,
        costUsd: 0.002,
        elapsedMs: 350,
      },
      decisionModel: {
        called: true,
        fellBack: false,
        usage: {
          inputTokens: 40,
          outputTokens: 10,
          estimatedCostUsd: 0.0005,
        },
        elapsedMs: 80,
      },
    },
    {
      jobId: "one-02",
      mode: "off",
      versions: BASE_VERSIONS,
      // Suggested wrong item alongside right item, but only the right item was actually loaded.
      suggestedIds: ["skill:wrong-suggestion", "skill:release-notes"],
      loadedIds: ["skill:release-notes"],
      agent: {
        inputTokens: 200,
        outputTokens: 40,
        costUsd: 0.003,
        elapsedMs: 400,
      },
    },
    {
      jobId: "one-02",
      mode: "on",
      versions: ON_VERSIONS,
      // Suggested only right item, yet actual load record includes an unnecessary item.
      suggestedIds: ["skill:release-notes"],
      loadedIds: ["skill:release-notes", "tool:unneeded"],
      agent: {
        inputTokens: 210,
        outputTokens: 40,
        costUsd: 0.003,
        elapsedMs: 420,
      },
      decisionModel: {
        called: true,
        fellBack: false,
        usage: {
          inputTokens: 50,
          outputTokens: 5,
          estimatedCostUsd: 0.0004,
        },
        elapsedMs: 90,
      },
    },
  ]);

  const nonePair = comparison.paired.find((p) => p.jobId === "none-01");
  assert.equal(nonePair.on.exactPick, true);
  assert.equal(nonePair.on.pickHit, true);
  assert.deepEqual(nonePair.on.needlessLoadIds, ["skill:unexpected"]);
  assert.equal(nonePair.on.needlessLoadCount, 1);

  const onePair = comparison.paired.find((p) => p.jobId === "one-02");
  assert.equal(onePair.off.exactPick, false);
  assert.deepEqual(onePair.off.suggestedWrongIds, ["skill:wrong-suggestion"]);
  assert.equal(onePair.off.needlessLoadCount, 0);

  assert.equal(onePair.on.exactPick, true);
  assert.equal(onePair.on.needlessLoadCount, 1);
  assert.deepEqual(onePair.on.needlessLoadIds, ["tool:unneeded"]);

  assert.equal(comparison.totals.offNeedlessLoads, 0);
  assert.equal(comparison.totals.onNeedlessLoads, 2);
});

test("records fallback runs while still accounting for decision model usage", async () => {
  const fixture = await loadFixture();
  const jobs = searchJobsFromFixture(
    [
      fixture.find((item) => item.id === "one-03"),
      fixture.find((item) => item.id === "one-04"),
    ],
    {
      "one-03": ["tool:screenshot"],
      "one-04": ["tool:pdf-extract"],
    },
  );

  const comparison = compareDecisionModelOutcomes(jobs, [
    {
      jobId: "one-03",
      mode: "off",
      versions: BASE_VERSIONS,
      suggestedIds: ["tool:screenshot"],
      loadedIds: ["tool:screenshot"],
      agent: {
        inputTokens: 300,
        outputTokens: 50,
        costUsd: 0.005,
        elapsedMs: 500,
      },
    },
    {
      jobId: "one-03",
      mode: "on",
      versions: ON_VERSIONS,
      suggestedIds: ["tool:screenshot"],
      loadedIds: ["tool:screenshot"],
      agent: {
        inputTokens: 300,
        outputTokens: 50,
        costUsd: 0.005,
        elapsedMs: 500,
      },
      // Called the model, then fell back due to low confidence.
      decisionModel: {
        called: true,
        fellBack: true,
        fallbackReason: "low-confidence",
        usage: {
          inputTokens: 80,
          outputTokens: 10,
          estimatedCostUsd: 0.0008,
        },
        elapsedMs: 150,
      },
    },
    {
      jobId: "one-04",
      mode: "off",
      versions: BASE_VERSIONS,
      suggestedIds: ["tool:pdf-extract"],
      loadedIds: ["tool:pdf-extract"],
      agent: {
        inputTokens: 200,
        outputTokens: 40,
        costUsd: 0.004,
        elapsedMs: 400,
      },
    },
    {
      jobId: "one-04",
      mode: "on",
      versions: ON_VERSIONS,
      suggestedIds: ["tool:pdf-extract"],
      loadedIds: ["tool:pdf-extract"],
      agent: {
        inputTokens: 200,
        outputTokens: 40,
        costUsd: 0.004,
        elapsedMs: 400,
      },
      // Offline before send: not called, so decision model usage is genuinely zero.
      decisionModel: {
        called: false,
        fellBack: true,
        fallbackReason: "offline",
      },
    },
  ]);

  assert.equal(comparison.totals.fallbacks, 2);

  const lowConf = comparison.paired.find((p) => p.jobId === "one-03");
  assert.equal(lowConf.on.fellBack, true);
  assert.equal(lowConf.on.fallbackReason, "low-confidence");
  assert.equal(lowConf.on.decisionModelUsage.totalTokens, 90);
  assert.equal(lowConf.on.totalUsage.totalTokens, 440);
  assert.equal(lowConf.deltas.totalTokens.saving, -90);
  assert.ok(Math.abs(lowConf.deltas.costUsd.saving - -0.0008) < 1e-12);

  const offline = comparison.paired.find((p) => p.jobId === "one-04");
  assert.equal(offline.on.fellBack, true);
  assert.equal(offline.on.decisionModelCalled, false);
  assert.equal(offline.on.decisionModelUsage.totalTokens, 0);
  assert.equal(offline.on.decisionModelUsage.costUsd, 0);
  assert.equal(offline.on.decisionModelUsage.elapsedMs, 0);
  assert.equal(offline.deltas.totalTokens.saving, 0);
});

test("distinguishes missing measurements from zero in totals and markdown", async () => {
  const fixture = await loadFixture();
  const jobs = searchJobsFromFixture(
    [
      fixture.find((item) => item.id === "one-05"),
      fixture.find((item) => item.id === "one-06"),
    ],
    {
      "one-05": ["skill:naming-rules"],
      "one-06": ["tool:contrast"],
    },
  );

  const comparison = compareDecisionModelOutcomes(jobs, [
    {
      jobId: "one-05",
      mode: "off",
      versions: BASE_VERSIONS,
      suggestedIds: ["skill:naming-rules"],
      loadedIds: ["skill:naming-rules"],
      agent: {
        inputTokens: 100,
        outputTokens: 0,
        costUsd: 0,
        elapsedMs: 250,
      },
    },
    {
      jobId: "one-05",
      mode: "on",
      versions: ON_VERSIONS,
      suggestedIds: ["skill:naming-rules"],
      loadedIds: ["skill:naming-rules"],
      agent: {
        inputTokens: 80,
        outputTokens: 0,
        costUsd: 0,
        elapsedMs: 200,
      },
      decisionModel: {
        called: true,
        fellBack: false,
        usage: {
          inputTokens: 30,
          outputTokens: null,
          estimatedCostUsd: null,
        },
        elapsedMs: null,
      },
    },
    {
      jobId: "one-06",
      mode: "off",
      versions: BASE_VERSIONS,
      suggestedIds: ["tool:contrast"],
      loadedIds: ["tool:contrast"],
      agent: {
        inputTokens: 50,
        outputTokens: 10,
        costUsd: 0.001,
        elapsedMs: 100,
      },
    },
    {
      jobId: "one-06",
      mode: "on",
      versions: ON_VERSIONS,
      suggestedIds: ["tool:contrast"],
      loadedIds: ["tool:contrast"],
      agent: {
        inputTokens: 40,
        outputTokens: 10,
        costUsd: 0.0008,
        elapsedMs: 90,
      },
      decisionModel: {
        called: true,
        fellBack: false,
        usage: {
          inputTokens: 5,
          outputTokens: 0,
          estimatedCostUsd: 0,
        },
        elapsedMs: 10,
      },
    },
  ]);

  const missingPair = comparison.paired.find((p) => p.jobId === "one-05");
  // Measured zeros stay 0.
  assert.equal(missingPair.off.agentUsage.outputTokens, 0);
  assert.equal(missingPair.off.agentUsage.costUsd, 0);
  // Missing measurements stay null and propagate to totals/deltas.
  assert.equal(missingPair.on.decisionModelUsage.outputTokens, null);
  assert.equal(missingPair.on.decisionModelUsage.totalTokens, null);
  assert.equal(missingPair.on.totalUsage.totalTokens, null);
  assert.equal(missingPair.on.totalUsage.costUsd, null);
  assert.equal(missingPair.on.totalUsage.elapsedMs, null);
  assert.equal(missingPair.deltas.totalTokens.saving, null);
  assert.equal(missingPair.deltas.costUsd.saving, null);

  assert.equal(comparison.totals.totalTokens.offTotal, null);
  assert.equal(comparison.totals.totalTokens.onTotal, null);
  assert.equal(comparison.totals.totalTokens.saving, null);
  assert.equal(comparison.totals.totalTokens.observedPairs, 1);
  assert.equal(comparison.totals.totalTokens.missingPairs, 1);

  assert.equal(comparison.totals.costUsd.saving, null);
  assert.equal(comparison.totals.elapsedMs.saving, null);

  // Input tokens are observed for both pairs.
  assert.equal(comparison.totals.inputTokens.missingPairs, 0);
  assert.equal(comparison.totals.inputTokens.offTotal, 150);
  assert.equal(comparison.totals.inputTokens.onTotal, 155);
  assert.equal(comparison.totals.inputTokens.saving, -5);

  const md = formatDecisionModelOutcomesMarkdown(comparison);
  assert.match(md, /missing/);
  assert.match(md, /incomplete \(1\/2 missing\)/);
  assert.match(md, /\$0\.000000/);
});

test("model overhead reverses an apparent agent-only saving", async () => {
  const fixture = await loadFixture();
  const jobs = searchJobsFromFixture(
    [fixture.find((item) => item.id === "several-01")],
    { "several-01": ["tool:test-runner", "skill:release-notes"] },
  );

  const comparison = compareDecisionModelOutcomes(jobs, [
    {
      jobId: "several-01",
      mode: "off",
      versions: BASE_VERSIONS,
      suggestedIds: ["tool:test-runner", "skill:release-notes", "skill:extra"],
      loadedIds: ["tool:test-runner", "skill:release-notes", "skill:extra"],
      agent: {
        inputTokens: 1000,
        outputTokens: 200,
        costUsd: 0.01,
        elapsedMs: 1000,
      },
    },
    {
      jobId: "several-01",
      mode: "on",
      versions: ON_VERSIONS,
      suggestedIds: ["tool:test-runner", "skill:release-notes"],
      loadedIds: ["tool:test-runner", "skill:release-notes"],
      agent: {
        inputTokens: 900,
        outputTokens: 180,
        costUsd: 0.009,
        elapsedMs: 900,
      },
      // Decision model overhead is larger than the agent-only reduction.
      decisionModel: {
        called: true,
        fellBack: false,
        usage: {
          inputTokens: 200,
          outputTokens: 50,
          estimatedCostUsd: 0.003,
        },
        elapsedMs: 250,
      },
    },
  ]);

  // Agent-only numbers look like a saving.
  assert.equal(comparison.totals.agentTotalTokens.saving, 120);
  assert.ok(Math.abs(comparison.totals.agentCostUsd.saving - 0.001) < 1e-12);
  assert.equal(comparison.totals.agentElapsedMs.saving, 100);

  // Including the decision model's own usage/cost/time reverses every saving.
  assert.equal(comparison.totals.totalTokens.saving, -130);
  assert.ok(Math.abs(comparison.totals.costUsd.saving - -0.002) < 1e-12);
  assert.equal(comparison.totals.elapsedMs.saving, -150);
});

test("unmatched jobs and version mismatches are excluded from aggregates and savings", async () => {
  const fixture = await loadFixture();
  const jobs = searchJobsFromFixture(
    [
      fixture.find((item) => item.id === "one-07"),
      fixture.find((item) => item.id === "one-08"),
    ],
    {
      "one-07": ["tool:issues"],
      "one-08": ["skill:incident"],
    },
  );

  const comparison = compareDecisionModelOutcomes(jobs, [
    // Paired job
    {
      jobId: "one-07",
      mode: "off",
      versions: BASE_VERSIONS,
      suggestedIds: ["tool:issues"],
      loadedIds: ["tool:issues"],
      agent: {
        inputTokens: 500,
        outputTokens: 100,
        costUsd: 0.01,
        elapsedMs: 600,
      },
    },
    {
      jobId: "one-07",
      mode: "on",
      versions: ON_VERSIONS,
      suggestedIds: ["tool:issues"],
      loadedIds: ["tool:issues"],
      agent: {
        inputTokens: 450,
        outputTokens: 100,
        costUsd: 0.009,
        elapsedMs: 550,
      },
      decisionModel: {
        called: true,
        fellBack: false,
        usage: {
          inputTokens: 20,
          outputTokens: 5,
          estimatedCostUsd: 0.0005,
        },
        elapsedMs: 50,
      },
    },
    // Unmatched due to different index version between off and on.
    {
      jobId: "one-08",
      mode: "off",
      versions: { ...BASE_VERSIONS, index: "1.0.0" },
      suggestedIds: ["skill:incident", "skill:extra"],
      loadedIds: ["skill:incident", "skill:extra"],
      agent: {
        inputTokens: 9000,
        outputTokens: 1000,
        costUsd: 1.0,
        elapsedMs: 9000,
      },
    },
    {
      jobId: "one-08",
      mode: "on",
      versions: { ...ON_VERSIONS, index: "2.0.0" },
      suggestedIds: ["skill:incident"],
      loadedIds: ["skill:incident"],
      agent: {
        inputTokens: 100,
        outputTokens: 10,
        costUsd: 0.001,
        elapsedMs: 100,
      },
      decisionModel: {
        called: true,
        fellBack: false,
        usage: {
          inputTokens: 10,
          outputTokens: 0,
          estimatedCostUsd: 0.0001,
        },
        elapsedMs: 10,
      },
    },
  ]);

  assert.equal(comparison.paired.length, 1);
  assert.equal(comparison.unmatched.length, 2);
  assert.equal(comparison.totals.pairedJobs, 1);
  assert.equal(comparison.totals.unmatchedJobs, 2);

  // Huge savings on mismatched one-08 must NOT inflate totals.
  assert.equal(comparison.totals.totalTokens.offTotal, 600);
  assert.equal(comparison.totals.totalTokens.onTotal, 575);
  assert.equal(comparison.totals.totalTokens.saving, 25);
  assert.equal(comparison.totals.offNeedlessLoads, 0);

  const md = formatDecisionModelOutcomesMarkdown(comparison);
  assert.match(md, /missing-model-on/);
  assert.match(md, /missing-model-off/);
  assert.match(md, /index=1\.0\.0/);
  assert.match(md, /index=2\.0\.0/);
});

test("rejects invalid inputs, duplicate outcomes, unknown jobs, and off runs with model calls", () => {
  const jobs = [
    {
      id: "job|1\nline",
      query: "Check style",
      rightIds: ["skill:a"],
      wording: "same",
    },
  ];
  const validOff = {
    jobId: "job|1\nline",
    mode: "off",
    versions: BASE_VERSIONS,
    suggestedIds: ["skill:a"],
    loadedIds: ["skill:a"],
    agent: { inputTokens: 10, outputTokens: 5, costUsd: 0, elapsedMs: 10 },
  };

  assert.throws(
    () => compareDecisionModelOutcomes([], []),
    /jobs must not be empty/,
  );
  assert.throws(
    () =>
      compareDecisionModelOutcomes(jobs, [
        { ...validOff, jobId: "does-not-exist" },
      ]),
    /unknown job id/,
  );
  assert.throws(
    () => compareDecisionModelOutcomes(jobs, [validOff, validOff]),
    /duplicate off outcome/,
  );
  assert.throws(
    () =>
      compareDecisionModelOutcomes(jobs, [
        {
          ...validOff,
          decisionModel: { called: true, fellBack: false },
        },
      ]),
    /must not mark decisionModel\.called/,
  );
  assert.throws(
    () =>
      compareDecisionModelOutcomes(jobs, [
        {
          ...validOff,
          agent: { ...validOff.agent, costUsd: -1 },
        },
      ]),
    /finite non-negative/,
  );
  assert.throws(
    () =>
      compareDecisionModelOutcomes(jobs, [
        {
          ...validOff,
          agent: { ...validOff.agent, inputTokens: Number.NaN },
        },
      ]),
    /finite non-negative/,
  );

  // Markdown escapes pipes and newlines in job ids.
  const comparison = compareDecisionModelOutcomes(jobs, [validOff]);
  const md = formatDecisionModelOutcomesMarkdown(comparison);
  assert.ok(md.includes("job\\|1 line"));
  assert.ok(!md.includes("job|1\nline"));
});
