import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";
import { loadPinnedBelts } from "../packages/server/src/pinned-load.ts";

async function withFixture(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-screen-next-"));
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

function reopenStore(settingsDir, project) {
  return openPinStore(nodePinFile(settingsDir, project));
}

function pinKey(belt, agent, project) {
  return JSON.stringify([belt, agent, project]);
}

async function assertNoProjectWrites(projectDir) {
  const entries = await readdir(projectDir);
  assert.deepEqual(entries, []);
}

async function startFakeSession(settingsDir, agent, project, respond) {
  const store = reopenStore(settingsDir, project);
  const belts = await store.forSession(agent, project);
  const calls = [];
  const result = await loadPinnedBelts({
    belts,
    async load(belt, options) {
      calls.push({
        belt,
        cause: options.cause,
        aborted: options.signal.aborted,
      });
      if (respond) return respond(belt, options);
      return {
        status: "loaded",
        items: [
          { kind: "skill", name: `${belt}-skill`, shown: `${belt}-skill` },
        ],
      };
    },
  });
  return { store, belts, calls, result };
}

test("overlapping project and every-session pins attempt one automatic load, then unpinning one scope keeps the other", async () => {
  await withFixture(async ({ settingsDir, projectA, projectB }) => {
    const screenA = createPinManagementScreen(
      reopenStore(settingsDir, projectA),
      { belt: "team/review", madeIn: "claude-code", project: projectA },
    );

    const projectSave = await screenA.actions["pin-save"]({
      scope: ["project"],
    });
    assert.match(projectSave.main, /Pin saved\./);

    const everySave = await screenA.actions["pin-save"]({
      scope: ["every-session"],
    });
    assert.match(everySave.main, /Pin saved\./);

    const reopenedBeforeUnpin = await reopenStore(settingsDir, projectA).list();
    assert.deepEqual(reopenedBeforeUnpin, [
      { belt: "team/review", agent: "claude-code", project: projectA },
      { belt: "team/review", agent: "claude-code", project: null },
    ]);

    const first = await startFakeSession(settingsDir, "claude-code", projectA);
    assert.deepEqual(first.belts, ["team/review"]);
    assert.deepEqual(first.calls, [
      { belt: "team/review", cause: "automatic", aborted: false },
    ]);
    assert.deepEqual(
      first.result.loaded.map(({ belt }) => belt),
      ["team/review"],
    );
    assert.deepEqual(first.result.notLoaded, []);

    const manageAgainA = createPinManagementScreen(
      reopenStore(settingsDir, projectA),
      { belt: "team/review", madeIn: "claude-code", project: projectA },
    );
    const removeProject = await manageAgainA.actions["pin-remove"]({
      pin: [pinKey("team/review", "claude-code", projectA)],
    });
    assert.match(removeProject.main, /Unpinned team\/review/);

    const afterUnpinA = await startFakeSession(
      settingsDir,
      "claude-code",
      projectA,
    );
    assert.deepEqual(afterUnpinA.belts, ["team/review"]);
    assert.deepEqual(afterUnpinA.calls, [
      { belt: "team/review", cause: "automatic", aborted: false },
    ]);

    const otherProject = await startFakeSession(
      settingsDir,
      "claude-code",
      projectB,
    );
    assert.deepEqual(otherProject.belts, ["team/review"]);
    assert.deepEqual(otherProject.calls, [
      { belt: "team/review", cause: "automatic", aborted: false },
    ]);

    const manageB = createPinManagementScreen(
      reopenStore(settingsDir, projectB),
      { belt: "team/review", madeIn: "claude-code", project: projectB },
    );
    const removeEvery = await manageB.actions["pin-remove"]({
      pin: [pinKey("team/review", "claude-code", null)],
    });
    assert.match(removeEvery.main, /Unpinned team\/review/);

    const noneA = await startFakeSession(settingsDir, "claude-code", projectA);
    const noneB = await startFakeSession(settingsDir, "claude-code", projectB);
    assert.deepEqual(noneA.belts, []);
    assert.deepEqual(noneA.calls, []);
    assert.deepEqual(noneB.belts, []);
    assert.deepEqual(noneB.calls, []);

    assert.deepEqual(await readdir(settingsDir), ["pins.json"]);
    await assertNoProjectWrites(projectA);
    await assertNoProjectWrites(projectB);
  });
});

test("unpinning every-session scope leaves the project pin active only for its project", async () => {
  await withFixture(async ({ settingsDir, projectA, projectB }) => {
    const screen = createPinManagementScreen(
      reopenStore(settingsDir, projectA),
      { belt: "team/docs", madeIn: "antigravity", project: projectA },
    );

    await screen.actions["pin-save"]({ scope: ["project"] });
    await screen.actions["pin-save"]({ scope: ["every-session"] });

    const reopenedScreen = createPinManagementScreen(
      reopenStore(settingsDir, projectA),
      { belt: "team/docs", madeIn: "antigravity", project: projectA },
    );
    const removed = await reopenedScreen.actions["pin-remove"]({
      pin: [pinKey("team/docs", "antigravity", null)],
    });
    assert.match(removed.main, /Unpinned team\/docs/);

    const inProjectA = await startFakeSession(
      settingsDir,
      "antigravity",
      projectA,
    );
    assert.deepEqual(inProjectA.belts, ["team/docs"]);
    assert.deepEqual(inProjectA.calls, [
      { belt: "team/docs", cause: "automatic", aborted: false },
    ]);

    const inProjectB = await startFakeSession(
      settingsDir,
      "antigravity",
      projectB,
    );
    assert.deepEqual(inProjectB.belts, []);
    assert.deepEqual(inProjectB.calls, []);

    await assertNoProjectWrites(projectA);
    await assertNoProjectWrites(projectB);
  });
});

test("explicit additional agent selection applies only to chosen agents and stops after last pin removal", async () => {
  await withFixture(async ({ settingsDir, projectA, projectB }) => {
    const screen = createPinManagementScreen(
      reopenStore(settingsDir, projectA),
      { belt: "team/checks", madeIn: "codex", project: projectA },
    );

    const saved = await screen.actions["pin-save"]({
      scope: ["project"],
      alsoIn: ["pi"],
    });
    assert.match(saved.main, /Pin saved\./);

    const codexSession = await startFakeSession(settingsDir, "codex", projectA);
    const piSession = await startFakeSession(settingsDir, "pi", projectA);
    const claudeSession = await startFakeSession(
      settingsDir,
      "claude-code",
      projectA,
    );
    const antigravitySession = await startFakeSession(
      settingsDir,
      "antigravity",
      projectA,
    );

    assert.deepEqual(codexSession.belts, ["team/checks"]);
    assert.deepEqual(codexSession.calls, [
      { belt: "team/checks", cause: "automatic", aborted: false },
    ]);
    assert.deepEqual(piSession.belts, ["team/checks"]);
    assert.deepEqual(piSession.calls, [
      { belt: "team/checks", cause: "automatic", aborted: false },
    ]);
    assert.deepEqual(claudeSession.belts, []);
    assert.deepEqual(claudeSession.calls, []);
    assert.deepEqual(antigravitySession.belts, []);
    assert.deepEqual(antigravitySession.calls, []);

    const otherProjectPi = await startFakeSession(settingsDir, "pi", projectB);
    assert.deepEqual(otherProjectPi.belts, []);
    assert.deepEqual(otherProjectPi.calls, []);

    const reopenedScreen = createPinManagementScreen(
      reopenStore(settingsDir, projectA),
      { belt: "team/checks", madeIn: "codex", project: projectA },
    );
    await reopenedScreen.actions["pin-remove"]({
      pin: [pinKey("team/checks", "codex", projectA)],
    });

    const codexAfter = await startFakeSession(settingsDir, "codex", projectA);
    const piAfter = await startFakeSession(settingsDir, "pi", projectA);
    assert.deepEqual(codexAfter.belts, []);
    assert.deepEqual(codexAfter.calls, []);
    assert.deepEqual(piAfter.belts, ["team/checks"]);
    assert.deepEqual(piAfter.calls, [
      { belt: "team/checks", cause: "automatic", aborted: false },
    ]);

    await reopenedScreen.actions["pin-remove"]({
      pin: [pinKey("team/checks", "pi", projectA)],
    });

    const piRemoved = await startFakeSession(settingsDir, "pi", projectA);
    assert.deepEqual(piRemoved.belts, []);
    assert.deepEqual(piRemoved.calls, []);

    await assertNoProjectWrites(projectA);
    await assertNoProjectWrites(projectB);
  });
});

test("cancelling on the management screen preserves the saved pin", async () => {
  await withFixture(async ({ settingsDir, projectA }) => {
    const screen = createPinManagementScreen(
      reopenStore(settingsDir, projectA),
      { belt: "team/keep", madeIn: "claude-code", project: projectA },
    );
    await screen.actions["pin-save"]({ scope: ["project"] });

    const reopened = createPinManagementScreen(
      reopenStore(settingsDir, projectA),
      { belt: "team/other", madeIn: "claude-code", project: projectA },
    );
    const cancelled = await reopened.actions["pin-cancel"]({});
    assert.equal(cancelled.announcement, "No changes made.");

    const pins = await reopenStore(settingsDir, projectA).list();
    assert.deepEqual(pins, [
      { belt: "team/keep", agent: "claude-code", project: projectA },
    ]);

    const next = await startFakeSession(settingsDir, "claude-code", projectA);
    assert.deepEqual(next.belts, ["team/keep"]);
    assert.deepEqual(next.calls, [
      { belt: "team/keep", cause: "automatic", aborted: false },
    ]);

    await assertNoProjectWrites(projectA);
  });
});

test("waiting loader result does not lose the saved pin for the next session", async () => {
  await withFixture(async ({ settingsDir, projectA }) => {
    const screen = createPinManagementScreen(
      reopenStore(settingsDir, projectA),
      { belt: "team/approval", madeIn: "codex", project: projectA },
    );
    await screen.actions["pin-save"]({ scope: ["project"] });

    const first = await startFakeSession(
      settingsDir,
      "codex",
      projectA,
      async () => ({ status: "waiting", message: "approval needed" }),
    );
    assert.deepEqual(first.belts, ["team/approval"]);
    assert.deepEqual(first.calls, [
      { belt: "team/approval", cause: "automatic", aborted: false },
    ]);
    assert.deepEqual(first.result.loaded, []);
    assert.deepEqual(first.result.notLoaded, [
      { belt: "team/approval", status: "waiting", reason: "approval needed" },
    ]);

    const stillSaved = await reopenStore(settingsDir, projectA).list();
    assert.deepEqual(stillSaved, [
      { belt: "team/approval", agent: "codex", project: projectA },
    ]);

    const second = await startFakeSession(settingsDir, "codex", projectA);
    assert.deepEqual(second.belts, ["team/approval"]);
    assert.deepEqual(second.calls, [
      { belt: "team/approval", cause: "automatic", aborted: false },
    ]);
    assert.deepEqual(
      second.result.loaded.map(({ belt }) => belt),
      ["team/approval"],
    );
    assert.deepEqual(second.result.notLoaded, []);

    assert.deepEqual(await readdir(settingsDir), ["pins.json"]);
    await assertNoProjectWrites(projectA);
  });
});
