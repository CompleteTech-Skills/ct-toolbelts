import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import {
  loadPinnedBelts,
  pinnedInstructions,
} from "../packages/server/src/pinned-load.ts";

const EFFECTIVE_BELTS = [
  "belt-alpha",
  "belt-beta",
  "belt-unavailable",
  "belt-waiting",
];

function sorted(values) {
  return [...values].sort();
}

function sortedByBelt(entries) {
  return [...entries].sort((a, b) => a.belt.localeCompare(b.belt));
}

function item(name) {
  return { kind: "skill", name, shown: name };
}

function deterministicLoad(calls, unavailableMode = "throw") {
  return async function load(belt, options) {
    calls.push({ belt, cause: options.cause });
    if (belt === "belt-waiting") {
      return { status: "waiting", message: "waiting-reason-hidden" };
    }
    if (belt === "belt-unavailable") {
      if (unavailableMode === "refused") {
        return { status: "refused", message: "refused-reason-hidden" };
      }
      throw new Error("unavailable-reason-hidden");
    }
    if (belt === "belt-alpha") {
      return {
        status: "loaded",
        items: [item("shared/member"), item("alpha/unique")],
      };
    }
    if (belt === "belt-beta") {
      return {
        status: "loaded",
        items: [item("shared/member"), item("beta/unique")],
      };
    }
    throw new Error(`unexpected belt: ${belt}`);
  };
}

function parseListSection(text, prefix) {
  const start = text.indexOf(prefix);
  if (start === -1) return [];
  const rest = text.slice(start + prefix.length);
  const end = rest.indexOf(".");
  const body = end === -1 ? rest : rest.slice(0, end);
  return body
    .split(", ")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

async function withTempFixture(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-startup-order-"));
  const root = await realpath(raw);
  const settingsFirst = join(root, "settings-first");
  const settingsSecond = join(root, "settings-second");
  const projectA = join(root, "project-a");
  const projectB = join(root, "project-b");
  await Promise.all([
    mkdir(settingsFirst, { recursive: true }),
    mkdir(settingsSecond, { recursive: true }),
    mkdir(projectA, { recursive: true }),
    mkdir(projectB, { recursive: true }),
  ]);
  try {
    return await run({ settingsFirst, settingsSecond, projectA, projectB });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function reopenStore(settings, project) {
  return openPinStore(nodePinFile(settings, project));
}

async function seedTwoEquivalentHistories({
  settingsFirst,
  settingsSecond,
  projectA,
  projectB,
}) {
  const first = reopenStore(settingsFirst, projectA);
  await first.pin({ belt: "belt-waiting", project: null, madeIn: "codex" });
  await first.pin({
    belt: "belt-alpha",
    project: projectA,
    madeIn: "codex",
    alsoIn: ["pi"],
  });
  await first.pin({
    belt: "belt-unavailable",
    project: projectA,
    madeIn: "codex",
  });
  await first.pin({ belt: "belt-beta", project: null, madeIn: "codex" });
  await first.pin({
    belt: "belt-other-project",
    project: projectB,
    madeIn: "codex",
  });
  await first.pin({
    belt: "belt-other-agent",
    project: null,
    madeIn: "pi",
  });
  // Widen belt-alpha to global then remove its project-scoped entry.
  await first.pin({ belt: "belt-alpha", project: null, madeIn: "codex" });
  await first.unpin({ belt: "belt-alpha", agent: "codex", project: projectA });
  // Add and remove an unrelated temporary pin.
  await first.pin({ belt: "belt-temp", project: projectA, madeIn: "codex" });
  await first.unpin({ belt: "belt-temp", agent: "codex", project: projectA });

  const second = reopenStore(settingsSecond, projectA);
  await second.pin({ belt: "belt-beta", project: null, madeIn: "codex" });
  await second.pin({ belt: "belt-alpha", project: null, madeIn: "codex" });
  await second.pin({
    belt: "belt-unavailable",
    project: null,
    madeIn: "codex",
  });
  await second.pin({
    belt: "belt-waiting",
    project: projectA,
    madeIn: "codex",
  });
  await second.pin({
    belt: "belt-other-project",
    project: projectB,
    madeIn: "codex",
  });
  await second.pin({
    belt: "belt-other-agent",
    project: null,
    madeIn: "pi",
  });
  // Narrow belt-unavailable from global to projectA.
  await second.pin({
    belt: "belt-unavailable",
    project: projectA,
    madeIn: "codex",
  });
  await second.unpin({
    belt: "belt-unavailable",
    agent: "codex",
    project: null,
  });
  // Add an overlapping project-scoped pin for belt-beta.
  await second.pin({ belt: "belt-beta", project: projectA, madeIn: "codex" });
  // Add and remove an unrelated temporary pin.
  await second.pin({ belt: "belt-temp", project: null, madeIn: "codex" });
  await second.unpin({ belt: "belt-temp", agent: "codex", project: null });
}

async function runStartup(settings, projectA, unavailableMode = "throw") {
  const reopened = reopenStore(settings, projectA);
  const belts = await reopened.forSession("codex", projectA);
  const calls = [];
  const result = await loadPinnedBelts({
    belts,
    load: deterministicLoad(calls, unavailableMode),
  });
  const instructions = pinnedInstructions("Init.", result);
  return { belts, calls, result, instructions };
}

test("equivalent pin selections in different insertion order produce matching startup membership and outcomes", async () => {
  await withTempFixture(async (fixture) => {
    await seedTwoEquivalentHistories(fixture);

    const first = await runStartup(fixture.settingsFirst, fixture.projectA);
    const second = await runStartup(fixture.settingsSecond, fixture.projectA);

    // Selection order differs, while effective membership matches.
    assert.notDeepEqual(first.belts, second.belts);
    assert.deepEqual(sorted(first.belts), EFFECTIVE_BELTS);
    assert.deepEqual(sorted(second.belts), EFFECTIVE_BELTS);

    for (const run of [first, second]) {
      // Every effective belt is attempted exactly once with automatic cause.
      assert.equal(run.calls.length, EFFECTIVE_BELTS.length);
      assert.deepEqual(
        sorted(run.calls.map(({ belt }) => belt)),
        EFFECTIVE_BELTS,
      );
      for (const call of run.calls) {
        assert.equal(call.cause, "automatic");
      }

      // Loaded belts contain only the two successful belts and their items.
      assert.deepEqual(sorted(run.result.loaded.map(({ belt }) => belt)), [
        "belt-alpha",
        "belt-beta",
      ]);
      const byBelt = new Map(
        run.result.loaded.map(({ belt, items }) => [
          belt,
          sorted(items.map(({ name }) => name)),
        ]),
      );
      assert.deepEqual(byBelt.get("belt-alpha"), [
        "alpha/unique",
        "shared/member",
      ]);
      assert.deepEqual(byBelt.get("belt-beta"), [
        "beta/unique",
        "shared/member",
      ]);

      // Failures remain attached to the exact belt.
      assert.deepEqual(sortedByBelt(run.result.notLoaded), [
        {
          belt: "belt-unavailable",
          status: "failed",
          reason: "Load failed.",
        },
        {
          belt: "belt-waiting",
          status: "waiting",
          reason: "waiting-reason-hidden",
        },
      ]);

      // Instructions stay within budget, list only successful items once,
      // and avoid exposing failure reasons or non-effective belts.
      assert.ok(run.instructions.length <= 250, run.instructions);
      const loadedItems = parseListSection(
        run.instructions,
        "Already loaded: ",
      );
      assert.equal(loadedItems.length, new Set(loadedItems).size);
      assert.deepEqual(sorted(loadedItems), [
        "alpha/unique",
        "beta/unique",
        "shared/member",
      ]);
      const skippedEntries = parseListSection(run.instructions, "Not loaded: ");
      assert.deepEqual(sorted(skippedEntries), [
        "belt-unavailable (failed)",
        "belt-waiting (waiting)",
      ]);
      assert.doesNotMatch(
        run.instructions,
        /waiting-reason-hidden|unavailable-reason-hidden|belt-other-project|belt-other-agent|belt-temp/,
      );
    }

    // Membership comparison is identical across both histories.
    assert.deepEqual(
      sortedByBelt(first.result.loaded),
      sortedByBelt(second.result.loaded),
    );
    assert.deepEqual(
      sortedByBelt(first.result.notLoaded),
      sortedByBelt(second.result.notLoaded),
    );
    assert.deepEqual(
      sorted(parseListSection(first.instructions, "Already loaded: ")),
      sorted(parseListSection(second.instructions, "Already loaded: ")),
    );
    assert.deepEqual(
      sorted(parseListSection(first.instructions, "Not loaded: ")),
      sorted(parseListSection(second.instructions, "Not loaded: ")),
    );
  });
});

test("refused unavailable belt and tight instruction budget stay consistent across insertion orders", async () => {
  await withTempFixture(async (fixture) => {
    await seedTwoEquivalentHistories(fixture);

    const first = await runStartup(
      fixture.settingsFirst,
      fixture.projectA,
      "refused",
    );
    const second = await runStartup(
      fixture.settingsSecond,
      fixture.projectA,
      "refused",
    );

    assert.notDeepEqual(first.belts, second.belts);
    assert.deepEqual(sorted(first.belts), EFFECTIVE_BELTS);
    assert.deepEqual(sorted(second.belts), EFFECTIVE_BELTS);

    const expectedNotLoaded = [
      {
        belt: "belt-unavailable",
        status: "refused",
        reason: "refused-reason-hidden",
      },
      {
        belt: "belt-waiting",
        status: "waiting",
        reason: "waiting-reason-hidden",
      },
    ];
    assert.deepEqual(sortedByBelt(first.result.notLoaded), expectedNotLoaded);
    assert.deepEqual(sortedByBelt(second.result.notLoaded), expectedNotLoaded);

    for (const run of [first, second]) {
      assert.ok(run.calls.every((call) => call.cause === "automatic"));
      const tight = pinnedInstructions("Init.", run.result, 100);
      assert.ok(tight.length <= 100, tight);
      assert.ok(tight.startsWith("Init."));
      assert.match(tight, /Not loaded:/);
      assert.doesNotMatch(
        tight,
        /waiting-reason-hidden|refused-reason-hidden|belt-other-project|belt-other-agent|belt-temp/,
      );
      const tightLoaded = parseListSection(tight, "Already loaded: ");
      for (const name of tightLoaded) {
        assert.ok(
          ["alpha/unique", "beta/unique", "shared/member"].includes(name),
          `unexpected loaded item in tight instructions: ${name}`,
        );
      }
    }
  });
});
