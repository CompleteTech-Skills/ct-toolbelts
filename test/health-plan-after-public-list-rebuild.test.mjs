import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { checkBeltHealthBatch } from "../packages/core/src/broken-belt-health-batch.ts";
import { planBrokenBeltReports } from "../packages/core/src/broken-belts.ts";

const SHARED_MISSING_SHA = "1".repeat(40);
const FIXED_SHA = "2".repeat(40);
const MOVED_SHA = "3".repeat(40);
const UNCHECKED_SHA = "4".repeat(40);
const GOOD_SHA = "5".repeat(40);

const SHARED_REPO = "github.com/example-org/shared-skills";
const MOVED_REPO = "github.com/example-org/moved-skills";
const UNCHECKED_REPO = "github.com/example-org/unchecked-skills";
const HEALTHY_REPO = "github.com/example-org/healthy-skills";

function formatBeltYaml({ name, version, description, items, eol = "\n" }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check a project",
    "category: web",
    "items:",
  ];
  for (const item of items) {
    lines.push(
      "  - kind: skill",
      `    name: ${item.name}`,
      `    repo: ${item.repo}`,
      `    path: ${item.path}`,
      `    commit: "${item.commit}"`,
    );
  }
  lines.push("");
  return lines.join(eol);
}

async function withTempDir(fn) {
  const raw = await mkdtemp(path.join(os.tmpdir(), "ct-health-rebuild-"));
  const dir = await realpath(raw);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function makeSyntheticHealthChecker(calls) {
  const facts = new Map([
    [
      JSON.stringify([SHARED_REPO, SHARED_MISSING_SHA]),
      { status: "unknown", reason: "not-found" },
    ],
    [
      JSON.stringify([SHARED_REPO, FIXED_SHA]),
      { status: "member", branch: "main", tip: FIXED_SHA },
    ],
    [
      JSON.stringify([MOVED_REPO, MOVED_SHA]),
      { status: "unknown", reason: "moved" },
    ],
    [
      JSON.stringify([UNCHECKED_REPO, UNCHECKED_SHA]),
      { status: "unknown", reason: "rate-limited" },
    ],
    [
      JSON.stringify([HEALTHY_REPO, GOOD_SHA]),
      { status: "member", branch: "main", tip: GOOD_SHA },
    ],
  ]);

  return async (repo, commit) => {
    const key = JSON.stringify([repo, commit]);
    calls.push({ repo, commit });
    const fact = facts.get(key);
    if (!fact) {
      throw new Error(`Unexpected synthetic health lookup: ${key}`);
    }
    return { ...fact };
  };
}

async function rebuildCollection(dir) {
  const files = await readBeltFolder(dir);
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  return built;
}

test("rebuilding public belt collection after fixing and removing a shared missing pin updates report plan without mutation or stale carryover", async () => {
  await withTempDir(async (dir) => {
    const sharedMissingItem = {
      name: "shared-guide",
      repo: SHARED_REPO,
      path: "skills/shared-guide",
      commit: SHARED_MISSING_SHA,
    };
    const healthyNoteItem = {
      name: "healthy-note",
      repo: HEALTHY_REPO,
      path: "skills/healthy-note",
      commit: GOOD_SHA,
    };
    const movedItem = {
      name: "moved-checker",
      repo: MOVED_REPO,
      path: "skills/moved-checker",
      commit: MOVED_SHA,
    };
    const uncheckedItem = {
      name: "unchecked-folder",
      repo: UNCHECKED_REPO,
      path: "skills/unchecked-folder",
      commit: UNCHECKED_SHA,
    };

    await writeFile(
      path.join(dir, "alpha-fix.yaml"),
      formatBeltYaml({
        name: "alpha-fix",
        version: "1.0.0",
        description: "Belt whose shared missing pin will be fixed",
        items: [sharedMissingItem],
      }),
      "utf8",
    );
    await writeFile(
      path.join(dir, "beta-remove.yaml"),
      formatBeltYaml({
        name: "beta-remove",
        version: "1.0.0",
        description: "Belt whose shared missing pin will be removed",
        items: [sharedMissingItem, healthyNoteItem],
        eol: "\r\n",
      }),
      "utf8",
    );
    await writeFile(
      path.join(dir, "gamma-moved.yaml"),
      formatBeltYaml({
        name: "gamma-moved",
        version: "1.0.0",
        description: "Belt with a moved repository and an unchecked folder",
        items: [movedItem, uncheckedItem],
      }),
      "utf8",
    );
    await writeFile(
      path.join(dir, "delta-unchecked.yaml"),
      formatBeltYaml({
        name: "delta-unchecked",
        version: "1.0.0",
        description: "Belt with only an unchecked folder",
        items: [uncheckedItem],
      }),
      "utf8",
    );

    const initialBuilt = await rebuildCollection(dir);
    const initialCalls = [];
    const initialHealth = await checkBeltHealthBatch(
      initialBuilt.list.belts.map((entry) => entry.belt),
      makeSyntheticHealthChecker(initialCalls),
    );
    const initialHealthSnapshot = JSON.stringify(initialHealth);
    const initialPlan = planBrokenBeltReports(initialHealth);
    const initialPlanSnapshot = JSON.stringify(initialPlan);
    const initialListSnapshot = JSON.stringify(initialBuilt.list);

    assert.equal(JSON.stringify(initialHealth), initialHealthSnapshot);
    assert.equal(
      initialCalls.filter(
        (c) => c.repo === SHARED_REPO && c.commit === SHARED_MISSING_SHA,
      ).length,
      1,
    );
    assert.equal(
      initialCalls.filter(
        (c) => c.repo === UNCHECKED_REPO && c.commit === UNCHECKED_SHA,
      ).length,
      1,
    );

    assert.deepEqual(
      initialPlan.reports.map((report) => report.belt),
      ["alpha-fix", "beta-remove", "gamma-moved"],
    );
    assert.deepEqual(initialPlan.unchecked, [
      { belt: "delta-unchecked", unchecked: 1 },
    ]);
    assert.deepEqual(initialPlan.reports[0].broken, [
      {
        name: "shared-guide",
        repo: SHARED_REPO,
        path: "skills/shared-guide",
        commit: SHARED_MISSING_SHA,
        reason: "not-found",
      },
    ]);
    assert.deepEqual(initialPlan.reports[1].broken, [
      {
        name: "shared-guide",
        repo: SHARED_REPO,
        path: "skills/shared-guide",
        commit: SHARED_MISSING_SHA,
        reason: "not-found",
      },
    ]);
    assert.deepEqual(initialPlan.reports[2].broken, [
      {
        name: "moved-checker",
        repo: MOVED_REPO,
        path: "skills/moved-checker",
        commit: MOVED_SHA,
        reason: "moved",
      },
    ]);
    assert.equal(initialPlan.reports[2].unchecked, 1);

    // Contributor 1 fixes the shared pin in alpha-fix.yaml.
    await writeFile(
      path.join(dir, "alpha-fix.yaml"),
      formatBeltYaml({
        name: "alpha-fix",
        version: "1.0.1",
        description: "Belt whose shared missing pin will be fixed",
        items: [{ ...sharedMissingItem, commit: FIXED_SHA }],
      }),
      "utf8",
    );
    // Contributor 2 removes the affected item from beta-remove.yaml.
    await writeFile(
      path.join(dir, "beta-remove.yaml"),
      formatBeltYaml({
        name: "beta-remove",
        version: "1.0.1",
        description: "Belt whose shared missing pin will be removed",
        items: [healthyNoteItem],
        eol: "\r\n",
      }),
      "utf8",
    );

    const rebuilt = await rebuildCollection(dir);
    assert.notEqual(rebuilt.text, initialBuilt.text);
    assert.equal(JSON.stringify(initialBuilt.list), initialListSnapshot);

    const rebuiltCalls = [];
    const rebuiltHealth = await checkBeltHealthBatch(
      rebuilt.list.belts.map((entry) => entry.belt),
      makeSyntheticHealthChecker(rebuiltCalls),
    );
    const rebuiltHealthSnapshot = JSON.stringify(rebuiltHealth);
    const rebuiltPlan = planBrokenBeltReports(rebuiltHealth);

    assert.equal(JSON.stringify(rebuiltHealth), rebuiltHealthSnapshot);
    assert.equal(
      rebuiltCalls.some((c) => c.commit === SHARED_MISSING_SHA),
      false,
    );
    assert.equal(
      rebuiltCalls.filter(
        (c) => c.repo === SHARED_REPO && c.commit === FIXED_SHA,
      ).length,
      1,
    );

    // Earlier snapshots remain untouched.
    assert.equal(JSON.stringify(initialHealth), initialHealthSnapshot);
    assert.equal(JSON.stringify(initialPlan), initialPlanSnapshot);

    // Only gamma-moved remains broken; alpha-fix and beta-remove are cleared.
    assert.deepEqual(
      rebuiltPlan.reports.map((report) => report.belt),
      ["gamma-moved"],
    );
    assert.deepEqual(rebuiltPlan.unchecked, [
      { belt: "delta-unchecked", unchecked: 1 },
    ]);

    const gammaReport = rebuiltPlan.reports[0];
    assert.equal(gammaReport.title, "Broken belt: gamma-moved");
    assert.equal(gammaReport.unchecked, 1);
    assert.deepEqual(gammaReport.broken, [
      {
        name: "moved-checker",
        repo: MOVED_REPO,
        path: "skills/moved-checker",
        commit: MOVED_SHA,
        reason: "moved",
      },
    ]);
    assert.ok(gammaReport.body.includes("<!-- broken-belt:gamma-moved -->"));
    assert.ok(gammaReport.body.includes("found 1 broken skill item(s)"));
    assert.ok(gammaReport.body.includes("path `skills/moved-checker`"));
    assert.ok(gammaReport.body.includes(`commit \`${MOVED_SHA}\``));
    assert.ok(gammaReport.body.includes("`moved`"));
    assert.ok(
      gammaReport.body.includes(
        "1 skill item(s) were unchecked and are not counted as broken.",
      ),
    );
    assert.equal(gammaReport.body.includes("skills/unchecked-folder"), false);
    assert.equal(gammaReport.body.includes("skills/shared-guide"), false);
    assert.equal(gammaReport.body.includes(SHARED_MISSING_SHA), false);
    assert.equal(gammaReport.body.includes("alpha-fix"), false);
    assert.equal(gammaReport.body.includes("beta-remove"), false);
    assert.equal(gammaReport.body.includes("delta-unchecked"), false);
  });
});

test("mutating a rebuilt report plan does not mutate the earlier snapshot or underlying health facts", async () => {
  await withTempDir(async (dir) => {
    const movedItem = {
      name: "moved-skill",
      repo: MOVED_REPO,
      path: "skills/moved-skill",
      commit: MOVED_SHA,
    };
    const uncheckedItem = {
      name: "unchecked-skill",
      repo: UNCHECKED_REPO,
      path: "skills/unchecked-skill",
      commit: UNCHECKED_SHA,
    };

    await writeFile(
      path.join(dir, "kept-moved.yaml"),
      formatBeltYaml({
        name: "kept-moved",
        version: "1.0.0",
        description: "Belt retaining a moved repository finding",
        items: [movedItem],
      }),
      "utf8",
    );
    await writeFile(
      path.join(dir, "kept-unchecked.yaml"),
      formatBeltYaml({
        name: "kept-unchecked",
        version: "1.0.0",
        description: "Belt retaining only unchecked evidence",
        items: [uncheckedItem],
      }),
      "utf8",
    );

    const firstBuilt = await rebuildCollection(dir);
    const firstHealth = await checkBeltHealthBatch(
      firstBuilt.list.belts.map((entry) => entry.belt),
      makeSyntheticHealthChecker([]),
    );
    const firstPlan = planBrokenBeltReports(firstHealth);
    const firstHealthSnapshot = JSON.stringify(firstHealth);
    const firstPlanSnapshot = JSON.stringify(firstPlan);

    const secondBuilt = await rebuildCollection(dir);
    const secondHealth = await checkBeltHealthBatch(
      secondBuilt.list.belts.map((entry) => entry.belt),
      makeSyntheticHealthChecker([]),
    );
    const secondPlan = planBrokenBeltReports(secondHealth);

    // Mutate the rebuilt plan aggressively to ensure nothing is aliased.
    secondPlan.reports[0].broken[0].path = "skills/mutated";
    secondPlan.reports[0].broken[0].commit = FIXED_SHA;
    secondPlan.unchecked[0].unchecked = 99;

    assert.equal(
      JSON.stringify(secondHealth[0].broken[0].path),
      '"skills/moved-skill"',
    );
    assert.equal(
      JSON.stringify(secondHealth[0].broken[0].commit),
      JSON.stringify(MOVED_SHA),
    );
    assert.equal(JSON.stringify(firstHealth), firstHealthSnapshot);
    assert.equal(JSON.stringify(firstPlan), firstPlanSnapshot);
  });
});
