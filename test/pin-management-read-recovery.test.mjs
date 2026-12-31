import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";

async function withFixture(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-read-recovery-"));
  const root = await realpath(raw);
  const settingsDir = join(root, "settings");
  const projectA = join(root, "project-a");
  const projectB = join(root, "project-b");
  await mkdir(projectA, { recursive: true });
  await mkdir(projectB, { recursive: true });
  try {
    return await run({ root, settingsDir, projectA, projectB });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function controlledPinStore(inner) {
  const failListOn = new Set();
  const counts = { list: 0, pin: 0, unpin: 0, forSession: 0 };

  return {
    counts,
    failListCall(callNumber) {
      failListOn.add(callNumber);
    },
    failNextList() {
      failListOn.add(counts.list + 1);
    },
    async list() {
      counts.list += 1;
      if (failListOn.delete(counts.list)) {
        throw new Error("synthetic pin list read failure");
      }
      return inner.list();
    },
    async pin(options) {
      counts.pin += 1;
      return inner.pin(options);
    },
    async unpin(target) {
      counts.unpin += 1;
      return inner.unpin(target);
    },
    async forSession(agent, project) {
      counts.forSession += 1;
      return inner.forSession(agent, project);
    },
  };
}

function escapeHtml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function pinKey(belt, agent, project) {
  return JSON.stringify([belt, agent, project]);
}

function assertUnavailableList(text) {
  assert.match(text, /unavailable/i);
  assert.match(text, /does not mean/i);
  assert.doesNotMatch(text, /No pins saved\./i);
  assert.equal(
    (text.match(/name="action" value="pin-remove"/g) ?? []).length,
    0,
  );
}

async function assertNoProjectWrites(projectDir) {
  const entries = await readdir(projectDir);
  assert.deepEqual(entries, []);
}

async function seedOtherPins(settingsDir, projectA, projectB) {
  const seed = openPinStore(nodePinFile(settingsDir, projectA));
  await seed.pin({
    belt: "other-project-belt",
    project: projectB,
    madeIn: "claude-code",
  });
  await seed.pin({
    belt: "other-agent-belt",
    project: projectA,
    madeIn: "pi",
  });
  return [
    {
      belt: "other-project-belt",
      agent: "claude-code",
      project: projectB,
    },
    { belt: "other-agent-belt", agent: "pi", project: projectA },
  ];
}

test("failure on opening the list is reported as unavailable, never empty, and recovers on reopen", async () => {
  await withFixture(async ({ settingsDir, projectA, projectB }) => {
    const existing = await seedOtherPins(settingsDir, projectA, projectB);
    const backing = openPinStore(nodePinFile(settingsDir, projectA));
    const store = controlledPinStore(backing);
    const screen = createPinManagementScreen(store, {
      belt: "review-kit",
      madeIn: "claude-code",
      project: projectA,
    });

    store.failNextList();
    const html = await screen.page();
    assertUnavailableList(html);
    assert.deepEqual(store.counts, {
      list: 1,
      pin: 0,
      unpin: 0,
      forSession: 0,
    });
    assert.deepEqual(
      await openPinStore(nodePinFile(settingsDir, projectA)).list(),
      existing,
    );

    const reopened = await screen.page();
    assert.ok(
      reopened.includes(
        `other-project-belt — claude-code — other project (${escapeHtml(projectB)})`,
      ),
    );
    assert.ok(
      reopened.includes(
        `other-agent-belt — pi — this project (${escapeHtml(projectA)})`,
      ),
    );
    assert.equal(
      (reopened.match(/name="action" value="pin-remove"/g) ?? []).length,
      2,
    );
    assert.deepEqual(store.counts, {
      list: 2,
      pin: 0,
      unpin: 0,
      forSession: 0,
    });

    assert.deepEqual(await readdir(settingsDir), ["pins.json"]);
    await assertNoProjectWrites(projectA);
    await assertNoProjectWrites(projectB);
  });
});

test("failure on first refresh after a successful pin keeps confirmation and shows committed pin on reopen without replaying", async () => {
  await withFixture(async ({ settingsDir, projectA, projectB }) => {
    const existing = await seedOtherPins(settingsDir, projectA, projectB);
    const backing = openPinStore(nodePinFile(settingsDir, projectA));
    const store = controlledPinStore(backing);
    const screen = createPinManagementScreen(store, {
      belt: "review-kit",
      madeIn: "claude-code",
      project: projectA,
    });

    await screen.page();
    assert.deepEqual(store.counts, {
      list: 1,
      pin: 0,
      unpin: 0,
      forSession: 0,
    });

    store.failNextList();
    const saved = await screen.actions["pin-save"]({
      scope: ["project"],
      alsoIn: ["codex"],
    });
    assert.match(saved.main, /Pin saved\./);
    assertUnavailableList(saved.main);
    assert.match(saved.announcement ?? "", /Pin saved\./);
    assert.match(saved.announcement ?? "", /unavailable/i);
    assert.deepEqual(store.counts, {
      list: 2,
      pin: 1,
      unpin: 0,
      forSession: 0,
    });

    const expectedAfterSave = [
      ...existing,
      { belt: "review-kit", agent: "claude-code", project: projectA },
      { belt: "review-kit", agent: "codex", project: projectA },
    ];
    assert.deepEqual(
      await openPinStore(nodePinFile(settingsDir, projectA)).list(),
      expectedAfterSave,
    );

    const reopened = await screen.page();
    assert.ok(
      reopened.includes(
        `review-kit — claude-code — this project (${escapeHtml(projectA)})`,
      ),
    );
    assert.ok(
      reopened.includes(
        `review-kit — codex — this project (${escapeHtml(projectA)})`,
      ),
    );
    assert.ok(
      reopened.includes(
        `other-project-belt — claude-code — other project (${escapeHtml(projectB)})`,
      ),
    );
    assert.ok(
      reopened.includes(
        `other-agent-belt — pi — this project (${escapeHtml(projectA)})`,
      ),
    );
    assert.equal(
      (reopened.match(/name="action" value="pin-remove"/g) ?? []).length,
      4,
    );
    assert.deepEqual(store.counts, {
      list: 3,
      pin: 1,
      unpin: 0,
      forSession: 0,
    });

    assert.deepEqual(await readdir(settingsDir), ["pins.json"]);
    await assertNoProjectWrites(projectA);
    await assertNoProjectWrites(projectB);
  });
});

test("failure on first refresh after a successful unpin keeps confirmation and shows removal on reopen without replaying", async () => {
  await withFixture(async ({ settingsDir, projectA, projectB }) => {
    const existing = await seedOtherPins(settingsDir, projectA, projectB);
    const backing = openPinStore(nodePinFile(settingsDir, projectA));
    await backing.pin({
      belt: "review-kit",
      project: projectA,
      madeIn: "claude-code",
    });

    const store = controlledPinStore(backing);
    const screen = createPinManagementScreen(store, {
      belt: "review-kit",
      madeIn: "claude-code",
      project: projectA,
    });

    // Lookup inside pin-remove is list call 1 (succeeds);
    // refresh inside view() after unpin is list call 2 (fails).
    store.failListCall(2);
    const removed = await screen.actions["pin-remove"]({
      pin: [pinKey("review-kit", "claude-code", projectA)],
    });
    assert.match(removed.main, /Unpinned review-kit — claude-code/);
    assertUnavailableList(removed.main);
    assert.match(removed.announcement ?? "", /Unpinned review-kit/);
    assert.match(removed.announcement ?? "", /unavailable/i);
    assert.deepEqual(store.counts, {
      list: 2,
      pin: 0,
      unpin: 1,
      forSession: 0,
    });
    assert.deepEqual(
      await openPinStore(nodePinFile(settingsDir, projectA)).list(),
      existing,
    );

    const reopened = await screen.page();
    assert.doesNotMatch(reopened, /review-kit — claude-code/);
    assert.ok(
      reopened.includes(
        `other-project-belt — claude-code — other project (${escapeHtml(projectB)})`,
      ),
    );
    assert.ok(
      reopened.includes(
        `other-agent-belt — pi — this project (${escapeHtml(projectA)})`,
      ),
    );
    assert.equal(
      (reopened.match(/name="action" value="pin-remove"/g) ?? []).length,
      2,
    );
    assert.deepEqual(store.counts, {
      list: 3,
      pin: 0,
      unpin: 1,
      forSession: 0,
    });

    assert.deepEqual(await readdir(settingsDir), ["pins.json"]);
    await assertNoProjectWrites(projectA);
    await assertNoProjectWrites(projectB);
  });
});

test("failure on reading before unpin refuses removal without modifying saved pins", async () => {
  await withFixture(async ({ settingsDir, projectA, projectB }) => {
    const existing = await seedOtherPins(settingsDir, projectA, projectB);
    const backing = openPinStore(nodePinFile(settingsDir, projectA));
    await backing.pin({
      belt: "review-kit",
      project: projectA,
      madeIn: "claude-code",
    });
    const expected = [
      ...existing,
      { belt: "review-kit", agent: "claude-code", project: projectA },
    ];

    const store = controlledPinStore(backing);
    const screen = createPinManagementScreen(store, {
      belt: "review-kit",
      madeIn: "claude-code",
      project: projectA,
    });

    store.failNextList();
    const result = await screen.actions["pin-remove"]({
      pin: [pinKey("review-kit", "claude-code", projectA)],
    });
    assert.match(result.main, /no pin was removed/i);
    assertUnavailableList(result.main);
    assert.deepEqual(store.counts, {
      list: 1,
      pin: 0,
      unpin: 0,
      forSession: 0,
    });
    assert.deepEqual(
      await openPinStore(nodePinFile(settingsDir, projectA)).list(),
      expected,
    );

    const reopened = await screen.page();
    assert.ok(
      reopened.includes(
        `review-kit — claude-code — this project (${escapeHtml(projectA)})`,
      ),
    );
    assert.ok(
      reopened.includes(
        `other-project-belt — claude-code — other project (${escapeHtml(projectB)})`,
      ),
    );
    assert.ok(
      reopened.includes(
        `other-agent-belt — pi — this project (${escapeHtml(projectA)})`,
      ),
    );
    assert.equal(
      (reopened.match(/name="action" value="pin-remove"/g) ?? []).length,
      3,
    );

    await assertNoProjectWrites(projectA);
    await assertNoProjectWrites(projectB);
  });
});
