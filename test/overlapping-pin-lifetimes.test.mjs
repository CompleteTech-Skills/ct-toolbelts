import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";

async function withFixture(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-overlap-pins-"));
  const dir = await realpath(raw);
  const settingsDir = join(dir, "settings");
  const projectA = join(dir, "project-a");
  const projectB = join(dir, "project-b");
  await mkdir(projectA);
  await mkdir(projectB);
  try {
    return await run({
      dir,
      settingsDir,
      projectA: resolve(projectA),
      projectB: resolve(projectB),
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function snapshot(store, projectA, projectB) {
  return {
    list: await store.list(),
    claudeA: await store.forSession("claude-code", projectA),
    claudeB: await store.forSession("claude-code", projectB),
    claudeGlobal: await store.forSession("claude-code", null),
    codexA: await store.forSession("codex", projectA),
    codexB: await store.forSession("codex", projectB),
    codexGlobal: await store.forSession("codex", null),
    piA: await store.forSession("pi", projectA),
    piB: await store.forSession("pi", projectB),
    piGlobal: await store.forSession("pi", null),
  };
}

function assertUnique(belts) {
  assert.equal(new Set(belts).size, belts.length);
}

test("overlapping global and project pins keep order and isolate removal across agents and siblings", async () => {
  await withFixture(async ({ settingsDir, projectA, projectB }) => {
    const store1 = openPinStore(nodePinFile(settingsDir, projectA));

    // Step 1: record project pins for claude-code and overlapping pins for codex.
    await store1.pin({
      belt: "belt-a-first",
      project: projectA,
      madeIn: "claude-code",
    });
    await store1.pin({
      belt: "shared-belt",
      project: projectA,
      madeIn: "claude-code",
    });
    await store1.pin({
      belt: "shared-belt",
      project: projectB,
      madeIn: "claude-code",
    });
    await store1.pin({
      belt: "belt-b-only",
      project: projectB,
      madeIn: "claude-code",
    });
    await store1.pin({
      belt: "shared-belt",
      project: projectA,
      madeIn: "codex",
    });
    await store1.pin({
      belt: "codex-only-a",
      project: projectA,
      madeIn: "codex",
    });
    await store1.pin({
      belt: "shared-belt",
      project: null,
      madeIn: "codex",
    });
    await store1.pin({
      belt: "codex-b-first",
      project: projectB,
      madeIn: "codex",
    });

    const projectPinsOnly = [
      { belt: "belt-a-first", agent: "claude-code", project: projectA },
      { belt: "shared-belt", agent: "claude-code", project: projectA },
      { belt: "shared-belt", agent: "claude-code", project: projectB },
      { belt: "belt-b-only", agent: "claude-code", project: projectB },
      { belt: "shared-belt", agent: "codex", project: projectA },
      { belt: "codex-only-a", agent: "codex", project: projectA },
      { belt: "shared-belt", agent: "codex", project: null },
      { belt: "codex-b-first", agent: "codex", project: projectB },
    ];

    const step1 = await snapshot(store1, projectA, projectB);
    assert.deepEqual(step1.list, projectPinsOnly);
    assert.deepEqual(step1.claudeA, ["belt-a-first", "shared-belt"]);
    assert.deepEqual(step1.claudeB, ["shared-belt", "belt-b-only"]);
    assert.deepEqual(step1.claudeGlobal, []);
    assert.deepEqual(step1.codexA, ["shared-belt", "codex-only-a"]);
    assert.deepEqual(step1.codexB, ["shared-belt", "codex-b-first"]);
    assert.deepEqual(step1.codexGlobal, ["shared-belt"]);
    assert.deepEqual(step1.piA, []);
    assert.deepEqual(step1.piB, []);
    assert.deepEqual(step1.piGlobal, []);

    // Step 2: add a global pin for the same belt after the project pins.
    await store1.pin({
      belt: "shared-belt",
      project: null,
      madeIn: "claude-code",
    });

    const withGlobal = [
      ...projectPinsOnly,
      { belt: "shared-belt", agent: "claude-code", project: null },
    ];

    const step2 = await snapshot(store1, projectA, projectB);
    assert.deepEqual(step2.list, withGlobal);
    assert.deepEqual(step2.claudeA, ["belt-a-first", "shared-belt"]);
    assert.deepEqual(step2.claudeB, ["shared-belt", "belt-b-only"]);
    assert.deepEqual(step2.claudeGlobal, ["shared-belt"]);
    assert.deepEqual(step2.codexA, ["shared-belt", "codex-only-a"]);
    assert.deepEqual(step2.codexB, ["shared-belt", "codex-b-first"]);
    assert.deepEqual(step2.codexGlobal, ["shared-belt"]);
    assert.deepEqual(step2.piA, []);
    assert.deepEqual(step2.piB, []);
    assert.deepEqual(step2.piGlobal, []);
    for (const belts of [
      step2.claudeA,
      step2.claudeB,
      step2.claudeGlobal,
      step2.codexA,
      step2.codexB,
      step2.codexGlobal,
    ]) {
      assertUnique(belts);
    }

    // Step 3: reopen from the disposable fixture file and verify persistence.
    const store2 = openPinStore(nodePinFile(settingsDir, projectB));
    const step3 = await snapshot(store2, projectA, projectB);
    assert.deepEqual(step3, step2);

    const pinsPath = join(settingsDir, "pins.json");
    const saved = JSON.parse(await readFile(pinsPath, "utf8"));
    assert.equal(saved.format, 1);
    assert.deepEqual(saved.pins, withGlobal);

    // Step 4: remove only the global scope for claude-code, then repeat removal.
    assert.equal(
      await store2.unpin({
        belt: "shared-belt",
        agent: "claude-code",
        project: null,
      }),
      true,
    );
    const afterGlobalRemovalRaw = await readFile(pinsPath, "utf8");
    assert.equal(
      await store2.unpin({
        belt: "shared-belt",
        agent: "claude-code",
        project: null,
      }),
      false,
    );
    assert.equal(await readFile(pinsPath, "utf8"), afterGlobalRemovalRaw);

    const store3 = openPinStore(nodePinFile(settingsDir, null));
    const step4 = await snapshot(store3, projectA, projectB);
    assert.deepEqual(step4.list, projectPinsOnly);
    assert.deepEqual(step4.claudeA, ["belt-a-first", "shared-belt"]);
    assert.deepEqual(step4.claudeB, ["shared-belt", "belt-b-only"]);
    assert.deepEqual(step4.claudeGlobal, []);
    assert.deepEqual(step4.codexA, ["shared-belt", "codex-only-a"]);
    assert.deepEqual(step4.codexB, ["shared-belt", "codex-b-first"]);
    assert.deepEqual(step4.codexGlobal, ["shared-belt"]);
    assert.deepEqual(step4.piA, []);
    assert.deepEqual(step4.piB, []);
    assert.deepEqual(step4.piGlobal, []);

    // Step 5: remove only projectA's scope for claude-code, then repeat removal.
    assert.equal(
      await store3.unpin({
        belt: "shared-belt",
        agent: "claude-code",
        project: projectA,
      }),
      true,
    );
    const afterProjectARemovalRaw = await readFile(pinsPath, "utf8");
    assert.equal(
      await store3.unpin({
        belt: "shared-belt",
        agent: "claude-code",
        project: projectA,
      }),
      false,
    );
    assert.equal(await readFile(pinsPath, "utf8"), afterProjectARemovalRaw);

    const surviving = projectPinsOnly.filter(
      (entry) =>
        !(
          entry.belt === "shared-belt" &&
          entry.agent === "claude-code" &&
          entry.project === projectA
        ),
    );
    const store4 = openPinStore(nodePinFile(settingsDir, projectA));
    const step5 = await snapshot(store4, projectA, projectB);
    assert.deepEqual(step5.list, surviving);
    assert.deepEqual(step5.claudeA, ["belt-a-first"]);
    assert.deepEqual(step5.claudeB, ["shared-belt", "belt-b-only"]);
    assert.deepEqual(step5.claudeGlobal, []);
    assert.deepEqual(step5.codexA, ["shared-belt", "codex-only-a"]);
    assert.deepEqual(step5.codexB, ["shared-belt", "codex-b-first"]);
    assert.deepEqual(step5.codexGlobal, ["shared-belt"]);
    assert.deepEqual(step5.piA, []);
    assert.deepEqual(step5.piB, []);
    assert.deepEqual(step5.piGlobal, []);

    // Step 6: confirm neither project folder was written to.
    assert.deepEqual(await readdir(projectA), []);
    assert.deepEqual(await readdir(projectB), []);
  });
});

test("removing an earlier global pin lets the surviving project pin keep its recorded position", async () => {
  await withFixture(async ({ settingsDir, projectA, projectB }) => {
    const store = openPinStore(nodePinFile(settingsDir, null));

    await store.pin({
      belt: "overlap",
      project: null,
      madeIn: "claude-code",
    });
    await store.pin({
      belt: "later-belt",
      project: projectA,
      madeIn: "claude-code",
    });
    await store.pin({
      belt: "overlap",
      project: projectA,
      madeIn: "claude-code",
    });
    await store.pin({
      belt: "overlap",
      project: null,
      madeIn: "codex",
    });

    assert.deepEqual(await store.forSession("claude-code", projectA), [
      "overlap",
      "later-belt",
    ]);
    assert.deepEqual(await store.forSession("claude-code", projectB), [
      "overlap",
    ]);
    assert.deepEqual(await store.forSession("codex", projectB), ["overlap"]);

    assert.equal(
      await store.unpin({
        belt: "overlap",
        agent: "claude-code",
        project: null,
      }),
      true,
    );
    assert.equal(
      await store.unpin({
        belt: "overlap",
        agent: "claude-code",
        project: null,
      }),
      false,
    );

    const reopened = openPinStore(nodePinFile(settingsDir, projectB));
    assert.deepEqual(await reopened.forSession("claude-code", projectA), [
      "later-belt",
      "overlap",
    ]);
    assert.deepEqual(await reopened.forSession("claude-code", projectB), []);
    assert.deepEqual(await reopened.forSession("claude-code", null), []);
    assert.deepEqual(await reopened.forSession("codex", projectB), ["overlap"]);
    assert.deepEqual(await readdir(projectA), []);
    assert.deepEqual(await readdir(projectB), []);
  });
});
