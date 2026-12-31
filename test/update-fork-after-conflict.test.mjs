import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  compareForkAfterConflict,
  forkAfterConflictView,
  saveForkAfterConflict,
} from "../packages/picker/src/update-fork-after-conflict.ts";

const skill = (name, path, commit) => ({
  kind: "skill",
  name,
  repo: "github.com/example/skills",
  path,
  commit,
});

const base = () => ({
  format_version: 1,
  name: "original",
  version: "1.2.0",
  description: "A test belt.",
  license: "CC-BY-4.0",
  tasks: ["test"],
  category: "testing-and-quality",
  items: [skill("base", "base", "a".repeat(40))],
});

function beltText(belt, format) {
  if (format === "json") return JSON.stringify(belt, null, 2);
  const quote = (value) => JSON.stringify(value);
  return [
    `format_version: ${belt.format_version}`,
    `name: ${quote(belt.name)}`,
    `version: ${quote(belt.version)}`,
    `description: ${quote(belt.description)}`,
    `license: ${quote(belt.license)}`,
    "tasks:",
    ...belt.tasks.map((task) => `  - ${quote(task)}`),
    `category: ${quote(belt.category)}`,
    "items:",
    ...belt.items.flatMap((item) => [
      "  - kind: skill",
      `    name: ${quote(item.name)}`,
      `    repo: ${quote(item.repo)}`,
      `    path: ${quote(item.path)}`,
      `    commit: ${quote(item.commit)}`,
    ]),
    "",
  ].join("\n");
}

async function fixture(t, format = "json") {
  const dir = await mkdtemp(join(tmpdir(), "fork-after-conflict-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openBeltLibrary({
    root: join(root, "library"),
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const belt = base();
  const seed = await library.put(beltText(belt, format), "imported");
  assert.equal(seed.status, "stored");
  const gains = [
    skill("alpha", "alpha", "b".repeat(40)),
    skill("beta", "beta", "c".repeat(40)),
  ];
  const reviewed = offerBeltUpdate(seed.entry, belt, gains);
  assert.ok(reviewed);
  const latest = {
    ...belt,
    version: "1.3.0",
    description: "Edited while reviewing.",
  };
  const replaced = await library.put(beltText(latest, format), "imported", {
    replace: true,
  });
  assert.equal(replaced.status, "stored");
  return { belt, gains, library, original: replaced.entry, reviewed };
}

test("compares reviewed gains with the regenerated offer, including absorbed gains", async (t) => {
  for (const absorbed of [[], [0], [0, 1]]) {
    await t.test(`${absorbed.length} gains absorbed`, async (st) => {
      const f = await fixture(st);
      const latestBelt = readBelt(f.original.text, "portable");
      assert.equal(latestBelt.ok, true);
      if (!latestBelt.ok) return;
      const latestWithGains = {
        ...latestBelt.belt,
        items: [...latestBelt.belt.items, ...absorbed.map((i) => f.gains[i])],
      };
      const latestEntryText = JSON.stringify(latestWithGains, null, 2);
      const replaced = await f.library.put(latestEntryText, "imported", {
        replace: true,
      });
      assert.equal(replaced.status, "stored");
      const currentBelt = readBelt(replaced.entry.text, "portable");
      assert.equal(currentBelt.ok, true);
      if (!currentBelt.ok) return;
      const fresh = offerBeltUpdate(replaced.entry, currentBelt.belt, f.gains);
      const comparison = compareForkAfterConflict(
        f.reviewed,
        fresh,
        replaced.entry,
      );
      assert.equal(comparison.status, "ready");
      assert.deepEqual(
        comparison.rows.map((r) => r.status),
        f.gains.map((_, i) =>
          absorbed.includes(i) ? "already-present" : "will-add",
        ),
      );
      assert.deepEqual(
        comparison.rows.map((r) => r.label),
        ["alpha", "beta"],
      );
      const html = renderPage(forkAfterConflictView(comparison));
      assert.match(
        html,
        /already present in the newer original|will be added to the new belt/,
      );
      assert.match(html, /Continue and save as new/);
    });
  }
});

test("requires the fresh comparison to be continued; cancellation has no write", async (t) => {
  const f = await fixture(t);
  const currentBelt = readBelt(f.original.text, "portable");
  assert.equal(currentBelt.ok, true);
  if (!currentBelt.ok) return;
  const fresh = offerBeltUpdate(f.original, currentBelt.belt, f.gains);
  const comparison = compareForkAfterConflict(f.reviewed, fresh, f.original);
  const before = await f.library.get(f.original.id);
  assert.ok(before);
  const cancelled = await saveForkAfterConflict({
    comparison,
    name: "copy",
    continueAfterReview: false,
    library: f.library,
  });
  assert.deepEqual(cancelled, { status: "not-saved" });
  assert.deepEqual(await f.library.get(f.original.id), before);
  assert.equal((await f.library.list()).entries.length, 1);
});

test("shows a concurrent replacement as changed instead of treating it as absorbed", async (t) => {
  const f = await fixture(t);
  const latest = readBelt(f.original.text, "portable");
  assert.equal(latest.ok, true);
  if (!latest.ok) return;
  const replacedBelt = {
    ...latest.belt,
    items: [...latest.belt.items, skill("alpha-new", "alpha", "d".repeat(40))],
  };
  const result = await f.library.put(
    JSON.stringify(replacedBelt, null, 2),
    "imported",
    { replace: true },
  );
  assert.equal(result.status, "stored");
  const parsed = readBelt(result.entry.text, "portable");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const fresh = offerBeltUpdate(result.entry, parsed.belt, f.gains);
  assert.ok(fresh);
  const comparison = compareForkAfterConflict(f.reviewed, fresh, result.entry);
  assert.equal(comparison.status, "ready");
  assert.deepEqual(
    comparison.rows.map((row) => row.status),
    ["changed-in-original", "will-add"],
  );
  const html = renderPage(forkAfterConflictView(comparison));
  assert.match(html, /different version/);
  assert.match(html, /Continue and save as new/);
});

test("saves a reviewed fork without changing the latest original, and reports a new-name collision", async (t) => {
  const f = await fixture(t, "yaml");
  const currentBelt = readBelt(f.original.text, "portable");
  assert.equal(currentBelt.ok, true);
  if (!currentBelt.ok) return;
  const fresh = offerBeltUpdate(f.original, currentBelt.belt, f.gains);
  const comparison = compareForkAfterConflict(f.reviewed, fresh, f.original);
  const beforeText = f.original.text;
  const collision = await saveForkAfterConflict({
    comparison,
    name: "copy",
    continueAfterReview: true,
    library: {
      ...f.library,
      put: async () => ({ status: "exists", entry: f.original }),
    },
  });
  assert.deepEqual(collision, { status: "name-taken" });
  const saved = await saveForkAfterConflict({
    comparison,
    name: "copy",
    continueAfterReview: true,
    library: f.library,
  });
  assert.equal(saved.status, "saved");
  if (saved.status !== "saved") return;
  assert.equal(saved.entry.version, "1.0.0");
  assert.equal((await f.library.get(f.original.id))?.text, beforeText);
  const savedBelt = readBelt(saved.entry.text, "local");
  assert.equal(savedBelt.ok, true);
  if (!savedBelt.ok) return;
  assert.equal(savedBelt.belt.description, "Edited while reviewing.");
  assert.deepEqual(
    savedBelt.belt.items.map((item) => item.name),
    ["base", "alpha", "beta"],
  );
});

test("does not accept an invalid or mismatched fresh offer", async (t) => {
  const f = await fixture(t);
  const current = await f.library.get(f.original.id);
  assert.ok(current);
  const changed = { ...f.reviewed, entry: { ...f.reviewed.entry, text: "{}" } };
  const comparison = compareForkAfterConflict(f.reviewed, changed, current);
  assert.equal(comparison.status, "stale");
  const result = await saveForkAfterConflict({
    comparison,
    name: "copy",
    continueAfterReview: true,
    library: f.library,
  });
  assert.deepEqual(result, { status: "changed" });
  assert.equal((await f.library.list()).entries.length, 1);
});

test("refuses to save when the original changes again after comparison", async (t) => {
  const f = await fixture(t);
  const currentBelt = readBelt(f.original.text, "portable");
  assert.equal(currentBelt.ok, true);
  if (!currentBelt.ok) return;
  const fresh = offerBeltUpdate(f.original, currentBelt.belt, f.gains);
  const comparison = compareForkAfterConflict(f.reviewed, fresh, f.original);
  const changedAgain = {
    ...currentBelt.belt,
    description: "Changed after the comparison.",
  };
  const replacement = await f.library.put(
    JSON.stringify(changedAgain, null, 2),
    "imported",
    { replace: true },
  );
  assert.equal(replacement.status, "stored");
  const result = await saveForkAfterConflict({
    comparison,
    name: "copy",
    continueAfterReview: true,
    library: f.library,
  });
  assert.deepEqual(result, { status: "changed" });
  assert.equal((await f.library.list()).entries.length, 1);
});
