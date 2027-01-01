import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSearchCutoffStabilityReport,
  compareCutoffStability,
  cutoffStabilityMarkdown,
} from "../experiments/search-cutoff-stability.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

function entry(id, name, description) {
  return { ...SYNTHETIC_INDEX_ENTRIES[0], id, name, description };
}

function job(id, rightIds, wording = "same", query = "amber violet") {
  return { id, rightIds, wording, query };
}

const leaders = ["a", "b", "c", "d"].map((id) => entry(id, "amber violet"));
const tied = [
  ...leaders,
  entry("e", "amber"),
  entry("f", "amber", "longer detail"),
];

test("the same fifth-place exchange loses one hit and gains another, with full result costs", async () => {
  const jobs = [
    job("loss", ["e"]),
    job("gain", ["f"], "different", "violet amber"),
  ];
  const before = structuredClone({ jobs, tied });
  const report = await compareCutoffStability(jobs, tied);
  assert.deepEqual({ jobs, tied }, before);
  assert.deepEqual(
    await compareCutoffStability(jobs, [...tied].reverse()),
    report,
  );

  for (const method of ["index", "plain"]) {
    assert.deepEqual(report.totals[method], {
      cutoffTies: 2,
      stableHits: 0,
      stableMisses: 0,
      unstable: 2,
    });
    for (const row of report.jobs) {
      assert.deepEqual(row[method].tiedIds, ["e", "f"]);
      assert.equal(row[method].outcome, "unstable");
      assert.equal(row.trials.length, 1);
      const [trial] = row.trials;
      assert.equal(trial.tie, "both");
      assert.deepEqual(trial.remap, [
        ["e", "f"],
        ["f", "e"],
      ]);
      const loss = row.id === "loss";
      assert.deepEqual(trial.rightIds, loss ? ["f"] : ["e"]);
      assert.equal(row[method].hit, loss);
      assert.equal(trial[method].hit, !loss);
      assert.equal(trial[method].hitChange, loss ? "loss" : "gain");
      const suffix = method === "index" ? " [skill; writing-and-content]" : "";
      const text = [...leaders.map((entry) => entry.name), "amber"]
        .map((name) => name + suffix)
        .join("\n");
      const extra = method === "index" ? " - longer detail" : ": longer detail";
      const cost = Math.ceil(text.length / 4);
      const afterCost = Math.ceil((text + extra).length / 4);
      assert.equal(row[method].tokens, cost);
      assert.equal(trial[method].tokens, afterCost);
      assert.equal(trial[method].tokenDelta, afterCost - cost);
    }
  }
  assert.equal(report.jobs[1].wording, "different");
  const markdown = cutoffStabilityMarkdown(report);
  assert.ok(markdown.includes("| loss | same | baseline | hit (unstable)"));
  assert.ok(
    markdown.includes("| gain | different | baseline | miss (unstable)"),
  );
  assert.ok(markdown.includes("| both answers-first | hit (gain)"));
  assert.ok(markdown.includes("| both answers-last | miss (loss)"));
});

test("all acceptable answers follow their candidates even when two must leave together", async () => {
  const entries = [
    ...leaders.slice(0, 3),
    ...["d", "e", "f", "g"].map((id) => entry(id, "amber")),
  ];
  const report = await compareCutoffStability(
    [
      job("split", ["d", "f", "absent"]),
      job("two", ["d", "e"]),
      job("enough", ["d", "e", "f"]),
      job("above", ["b", "d"]),
      job("none", ["absent"]),
    ],
    entries,
  );
  for (const method of ["index", "plain"]) {
    assert.deepEqual(
      report.jobs.map((row) => row[method].outcome),
      ["unstable", "unstable", "stable-hit", "stable-hit", "stable-miss"],
    );
    const [row, two] = report.jobs;
    assert.equal(two.trials.length, 1);
    assert.equal(two.trials[0].remap.length, 4);
    assert.equal(two.trials[0][method].hitChange, "loss");
    assert.deepEqual(row[method].tiedIds, ["d", "e", "f", "g"]);
    assert.equal(row.trials.length, 2);
    const last = row.trials.find((trial) => trial.order === "answers-last");
    assert.deepEqual([...last.rightIds].sort(), ["absent", "f", "g"]);
    assert.equal(last[method].hitChange, "loss");
    assert.equal(last[method].tokenDelta, 0);
    assert.deepEqual(report.totals[method], {
      cutoffTies: 5,
      stableHits: 2,
      stableMisses: 1,
      unstable: 2,
    });
  }
});

test("a name outranks a description only in the index and both methods see the same copy", async () => {
  const entries = [
    ...leaders,
    entry("e", "sample", "amber"),
    entry("f", "amber"),
  ];
  const report = await compareCutoffStability(
    [job("plain|win\r\ncase", ["e"])],
    entries,
  );
  const [row] = report.jobs;
  assert.deepEqual(row.index.tiedIds, []);
  assert.equal(row.index.outcome, "stable-miss");
  assert.equal(row.plain.outcome, "unstable");
  assert.equal(row.worse, true);
  const [trial] = row.trials;
  assert.equal(trial.tie, "plain");
  assert.equal(trial.index.hitChange, "same");
  assert.equal(trial.index.tokenDelta, 0);
  assert.equal(trial.plain.hitChange, "loss");
  assert.ok(trial.plain.tokenDelta < 0);
  const markdown = cutoffStabilityMarkdown(report);
  assert.match(markdown, /HOLD pending #186.*#83/);
  assert.match(markdown, /synthetic/i);
  assert.match(markdown, /estimated.*tokens/i);
  assert.ok(markdown.includes("plain\\|win case"));
  assert.match(markdown, /stable-miss/);
  assert.match(markdown, /unstable/);
  assert.match(markdown, /Index worse/i);
});

test("the index alone can tie at the cutoff and a stable miss can still change cost", async () => {
  const entries = [
    ...leaders,
    entry("e", "amber"),
    entry("f", "ambers", "longer detail"),
  ];
  const {
    jobs: [gain, miss],
  } = await compareCutoffStability(
    [job("gain", ["f"]), job("miss", ["missing"])],
    entries,
  );
  assert.equal(gain.index.outcome, "unstable");
  assert.equal(gain.plain.outcome, "stable-miss");
  assert.equal(gain.trials[0].tie, "index");
  assert.equal(gain.trials[0].index.hitChange, "gain");
  assert.equal(miss.index.outcome, "stable-miss");
  assert.ok(miss.trials[0].index.tokenDelta > 0);
  assert.equal(miss.trials[0].plain.tokenDelta, 0);
});

test("unequal scores, ties entirely above fifth and empty lists need no exchanges", async () => {
  const words = "amber violet jade bronze quartz indigo".split(" ");
  const entries = words.map((_, i) =>
    entry(String(i), words.slice(i).join(" ")),
  );
  const report = await compareCutoffStability(
    [
      job("sixth", ["5"], "same", words.join(" ")),
      job("short", ["0"], "different", "jade"),
      job("empty", ["1"], "same", "blue"),
    ],
    entries,
  );
  for (const row of report.jobs) assert.deepEqual(row.trials, []);
  for (const method of ["index", "plain"]) {
    assert.deepEqual(report.totals[method], {
      cutoffTies: 0,
      stableHits: 1,
      stableMisses: 2,
      unstable: 0,
    });
    assert.equal(report.jobs[2][method].tokens, 0);
  }
  await assert.rejects(
    compareCutoffStability([job("duplicate", ["a"])], [...tied, tied[0]]),
    /duplicate/i,
  );
  await assert.rejects(
    compareCutoffStability([job("invalid", [])], tied),
    /empty rightIds/,
  );
});

test("the shared synthetic baseline retains every searchable job and excludes no-search", async () => {
  const report = await buildSearchCutoffStabilityReport();
  assert.deepEqual(report.totals.baseline, {
    jobs: 21,
    indexHits: 21,
    plainHits: 21,
    indexTokens: 2617,
    plainTokens: 1778,
  });
  for (const method of ["index", "plain"]) {
    const cutoffTies = method === "index" ? 4 : 8;
    assert.deepEqual(report.totals[method], {
      cutoffTies,
      stableHits: 21,
      stableMisses: 0,
      unstable: 0,
    });
    const changed = report.jobs.filter((row) =>
      row.trials.some((trial) => trial[method].tokenDelta !== 0),
    );
    assert.equal(changed.length, cutoffTies);
  }
  const samples = SEARCH_CHOICE_SAMPLES.filter(
    (s) => s.expectedIntent !== "no-search",
  );
  assert.deepEqual(
    report.jobs.map((row) => row.id),
    samples.map((s) => s.id),
  );
  assert.equal(
    report.jobs.filter((row) => row.wording === "different").length,
    7,
  );
  assert.ok(report.jobs.every((row) => row.worse));
  const markdown = cutoffStabilityMarkdown(report);
  for (const { id } of samples) assert.ok(markdown.includes(id));
});
