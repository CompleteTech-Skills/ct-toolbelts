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

async function withFixture(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-startup-partial-"));
  const root = await realpath(raw);
  const settings = join(root, "settings");
  const projectA = join(root, "project-a");
  const projectB = join(root, "project-b");
  await Promise.all([
    mkdir(settings, { recursive: true }),
    mkdir(projectA, { recursive: true }),
    mkdir(projectB, { recursive: true }),
  ]);
  try {
    return await run({ settings, projectA, projectB });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function reopenStore(settings, project) {
  return openPinStore(nodePinFile(settings, project));
}

test("startup pins retain partial results across projects and store reopen", async () => {
  await withFixture(async ({ settings, projectA, projectB }) => {
    const store = reopenStore(settings, projectA);
    await store.pin({
      belt: "overlap",
      project: projectA,
      madeIn: "codex",
    });
    await store.pin({ belt: "overlap", project: null, madeIn: "codex" });
    await store.pin({ belt: "waiting", project: null, madeIn: "codex" });
    await store.pin({ belt: "failed", project: null, madeIn: "codex" });
    await store.pin({ belt: "later", project: null, madeIn: "codex" });
    await store.pin({ belt: "only-a", project: projectA, madeIn: "codex" });
    await store.pin({ belt: "other-agent", project: null, madeIn: "pi" });

    async function start(project) {
      const reopened = reopenStore(settings, project);
      const belts = await reopened.forSession("codex", project);
      const calls = [];
      const result = await loadPinnedBelts({
        belts,
        async load(belt, options) {
          calls.push({ belt, cause: options.cause });
          if (belt === "waiting") {
            return { status: "waiting", message: "approval is pending" };
          }
          if (belt === "failed") throw new Error("fixture failure");
          return {
            status: "loaded",
            items: [
              {
                kind: "skill",
                name: `${belt}/skill`,
                shown: `${belt}/skill`,
              },
            ],
          };
        },
      });
      return { belts, calls, result };
    }

    const first = await start(projectA);
    assert.deepEqual(first.belts, [
      "overlap",
      "waiting",
      "failed",
      "later",
      "only-a",
    ]);
    assert.deepEqual(
      first.calls,
      first.belts.map((belt) => ({ belt, cause: "automatic" })),
    );
    assert.deepEqual(
      first.result.loaded.map(({ belt }) => belt),
      ["overlap", "later", "only-a"],
    );
    assert.deepEqual(
      first.result.notLoaded.map(({ belt, status }) => [belt, status]),
      [
        ["waiting", "waiting"],
        ["failed", "failed"],
      ],
    );
    const firstInstructions = pinnedInstructions("Init.", first.result);
    assert.ok(firstInstructions.length <= 250);
    assert.match(
      firstInstructions,
      /Already loaded: overlap\/skill, later\/skill, only-a\/skill/,
    );
    assert.match(
      firstInstructions,
      /Not loaded: waiting \(waiting\), failed \(failed\)/,
    );

    const second = await start(projectB);
    assert.deepEqual(second.belts, ["overlap", "waiting", "failed", "later"]);
    assert.deepEqual(
      second.calls,
      second.belts.map((belt) => ({ belt, cause: "automatic" })),
    );
    assert.deepEqual(
      second.result.loaded.map(({ belt }) => belt),
      ["overlap", "later"],
    );
    assert.deepEqual(
      second.result.notLoaded.map(({ belt, status }) => [belt, status]),
      [
        ["waiting", "waiting"],
        ["failed", "failed"],
      ],
    );
    const secondInstructions = pinnedInstructions("Init.", second.result);
    assert.ok(secondInstructions.length <= 250);
    assert.match(
      secondInstructions,
      /Already loaded: overlap\/skill, later\/skill/,
    );
    assert.match(
      secondInstructions,
      /Not loaded: waiting \(waiting\), failed \(failed\)/,
    );
    assert.doesNotMatch(secondInstructions, /only-a|other-agent/);
  });
});
