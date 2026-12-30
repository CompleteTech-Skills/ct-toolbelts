import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { pinSessionComparisonGrid } from "../packages/picker/src/pin-session-comparison-grid.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

async function withStore(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-grid-"));
  const dir = await realpath(raw);
  try {
    return await run(
      openPinStore(nodePinFile(join(dir, "settings"), null)),
      dir,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function html(view) {
  return renderNodes(view.body);
}

test("grid shows effective scopes per exact agent and project before and after project unpin", async () => {
  await withStore(async (store, dir) => {
    const projectA = resolve(join(dir, "alpha"));
    const projectB = resolve(join(dir, "beta"));
    const belt = "team/shared";
    await store.pin({ belt, project: projectA, madeIn: "codex" });
    await store.pin({ belt, project: null, madeIn: "codex" });
    const input = {
      belt,
      agents: ["codex", "claude-code"],
      projects: [
        { label: "Work", path: projectA },
        { label: "Work", path: projectB },
      ],
    };

    const before = html(await pinSessionComparisonGrid(store, input));
    assert.match(before, /<table>/);
    assert.match(before, /<th scope="col">Project<\/th>/);
    assert.match(before, /<th scope="col">Agent<\/th>/);
    assert.match(before, /No project/);
    assert.match(before, /codex/);
    assert.match(before, /claude-code/);
    assert.match(
      before,
      new RegExp(
        `${projectA.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*Project and every session`,
      ),
    );
    assert.match(
      before,
      new RegExp(
        `${projectB.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*Every session`,
      ),
    );
    assert.equal((before.match(/<td>team\/shared<\/td>/g) ?? []).length, 3);
    assert.match(before, /<td>Not pinned<\/td>/);

    assert.equal(
      await store.unpin({ belt, agent: "codex", project: projectA }),
      true,
    );
    const after = html(await pinSessionComparisonGrid(store, input));
    assert.match(
      after,
      new RegExp(
        `${projectA.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*Every session`,
      ),
    );
    assert.match(
      after,
      new RegExp(
        `${projectB.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*Every session`,
      ),
    );
    assert.equal((after.match(/<td>team\/shared<\/td>/g) ?? []).length, 3);
    assert.deepEqual(await store.forSession("codex", projectA), [belt]);
    assert.deepEqual(await store.forSession("codex", null), [belt]);
  });
});

test("unmatched belt has a concise empty state and no table", async () => {
  await withStore(async (store, dir) => {
    const view = await pinSessionComparisonGrid(store, {
      belt: "missing/belt",
      agents: ["pi"],
      projects: [{ label: "Work", path: resolve(join(dir, "project")) }],
    });
    const output = html(view);
    assert.match(output, /This belt is not pinned for these sessions\./);
    assert.doesNotMatch(output, /<table>/);
  });
});

test("normalizes project paths before comparing saved scopes", async () => {
  await withStore(async (store, dir) => {
    const project = resolve(join(dir, "work"));
    const belt = "team/shared";
    await store.pin({ belt, project, madeIn: "codex" });
    await store.pin({ belt, project: null, madeIn: "codex" });
    const output = html(
      await pinSessionComparisonGrid(store, {
        belt,
        agents: ["codex"],
        projects: [
          { label: "Trailing separator", path: `${project}/` },
          { label: "Parent segment", path: join(dir, "nested", "..", "work") },
        ],
      }),
    );
    assert.match(output, /Trailing separator.*Project and every session/);
    assert.match(output, /Parent segment.*Project and every session/);
    assert.equal((output.match(/<td>team\/shared<\/td>/g) ?? []).length, 3);
  });
});
