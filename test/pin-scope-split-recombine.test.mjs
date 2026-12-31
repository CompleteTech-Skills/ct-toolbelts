import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { comparePinnedBeltScopes } from "../packages/core/src/pin-scope-comparison.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";

async function withTempDir(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-scope-split-"));
  const dir = await realpath(raw);
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("narrows an every-session pin to projects and restores its original scope", async () => {
  await withTempDir(async (dir) => {
    const settingsRoot = join(dir, "settings");
    const projectA = resolve(join(dir, "project-a"));
    const projectB = resolve(join(dir, "project-b"));
    const unrelatedProject = resolve(join(dir, "unrelated-project"));
    const belt = "fictional/review";
    const otherAgent = "pi";
    const store = () => openPinStore(nodePinFile(settingsRoot, null));

    await store().pin({
      belt,
      project: null,
      madeIn: "codex",
      alsoIn: [otherAgent],
    });

    async function assertState(expected, expectedScopes) {
      const reopened = store();
      assert.deepEqual(
        await reopened.forSession("codex", projectA),
        expected.a,
      );
      assert.deepEqual(
        await reopened.forSession("codex", projectB),
        expected.b,
      );
      assert.deepEqual(
        await reopened.forSession("codex", unrelatedProject),
        expected.unrelated,
      );
      assert.deepEqual(
        await reopened.forSession("codex", null),
        expected.projectless,
      );
      assert.deepEqual(await reopened.forSession(otherAgent, projectA), [belt]);

      const pins = await reopened.list();
      assert.ok(
        pins.some((pin) => pin.agent === otherAgent && pin.belt === belt),
      );
      assert.deepEqual(
        comparePinnedBeltScopes(pins, "codex", projectA, projectB),
        expectedScopes,
      );
    }

    const broad = {
      a: [belt],
      b: [belt],
      unrelated: [belt],
      projectless: [belt],
    };
    const broadComparison = {
      common: [
        {
          belt,
          leftScopes: [{ project: null }],
          rightScopes: [{ project: null }],
        },
      ],
      leftOnly: [],
      rightOnly: [],
    };
    await assertState(broad, broadComparison);

    await store().pin({ belt, project: projectA, madeIn: "codex" });
    await assertState(broad, {
      common: [
        {
          belt,
          leftScopes: [{ project: null }, { project: projectA }],
          rightScopes: [{ project: null }],
        },
      ],
      leftOnly: [],
      rightOnly: [],
    });

    await store().pin({ belt, project: projectB, madeIn: "codex" });
    await assertState(broad, {
      common: [
        {
          belt,
          leftScopes: [{ project: null }, { project: projectA }],
          rightScopes: [{ project: null }, { project: projectB }],
        },
      ],
      leftOnly: [],
      rightOnly: [],
    });

    await store().unpin({ belt, agent: "codex", project: null });
    await assertState(
      { a: [belt], b: [belt], unrelated: [], projectless: [] },
      {
        common: [
          {
            belt,
            leftScopes: [{ project: projectA }],
            rightScopes: [{ project: projectB }],
          },
        ],
        leftOnly: [],
        rightOnly: [],
      },
    );

    await store().pin({ belt, project: null, madeIn: "codex" });
    await assertState(broad, {
      common: [
        {
          belt,
          leftScopes: [{ project: projectA }, { project: null }],
          rightScopes: [{ project: projectB }, { project: null }],
        },
      ],
      leftOnly: [],
      rightOnly: [],
    });

    await store().unpin({ belt, agent: "codex", project: projectA });
    await assertState(broad, {
      common: [
        {
          belt,
          leftScopes: [{ project: null }],
          rightScopes: [{ project: projectB }, { project: null }],
        },
      ],
      leftOnly: [],
      rightOnly: [],
    });

    await store().unpin({ belt, agent: "codex", project: projectB });
    await assertState(broad, broadComparison);
  });
});
