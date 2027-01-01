import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import test from "node:test";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";

const originalBelt = {
  format_version: 1,
  name: "pin-fork-check",
  version: "1.2.0",
  description: "A synthetic belt for pin scope coverage.",
  items: [
    {
      kind: "skill",
      name: "review-guide",
      repo: "github.com/example-org/synthetic-skills",
      path: "skills/review-guide",
      commit: "a".repeat(40),
    },
  ],
};

async function withWorkspace(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-management-fork-"));
  const root = await realpath(raw);
  const settingsRoot = join(root, "settings");
  const libraryRoot = join(root, "library");
  const projectA = join(root, "project-a");
  const projectB = join(root, "project-b");
  await mkdir(projectA);
  await mkdir(projectB);
  try {
    await run({ root, settingsRoot, libraryRoot, projectA, projectB });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function openPins(settingsRoot, project) {
  return openPinStore(nodePinFile(settingsRoot, project));
}

function pinScreen(settingsRoot, belt, madeIn, project) {
  return createPinManagementScreen(openPins(settingsRoot, project), {
    belt,
    madeIn,
    project,
  });
}

function scopePin(belt, agent, project) {
  return JSON.stringify([belt, agent, project]);
}

test("pin management keeps original scopes across a saved-as-new library fork", async (t) => {
  await withWorkspace(
    async ({ settingsRoot, libraryRoot, projectA, projectB }) => {
      let tick = 0;
      const library = openBeltLibrary({
        root: libraryRoot,
        read: (text, origin) =>
          readBelt(text, origin === "saved" ? "local" : "portable"),
        now: () => new Date(Date.UTC(2027, 0, 1, 0, 0, tick++)),
      });
      const addedSkill = {
        kind: "skill",
        name: "release-notes",
        repo: "github.com/example-org/synthetic-skills",
        path: "skills/release-notes",
        commit: "b".repeat(40),
      };
      const storedOriginal = await library.put(
        JSON.stringify(originalBelt),
        "saved",
      );
      assert.equal(storedOriginal.status, "stored");
      const originalId = storedOriginal.entry.id;

      const originalProjectScreen = pinScreen(
        settingsRoot,
        originalId,
        "codex",
        projectA,
      );
      const projectPin = await originalProjectScreen.actions["pin-save"]({
        scope: ["project"],
      });
      assert.match(projectPin.main, /Pin saved\./);

      const originalEveryScreen = pinScreen(
        settingsRoot,
        originalId,
        "antigravity",
        projectA,
      );
      const everySessionPin = await originalEveryScreen.actions["pin-save"]({
        scope: ["every-session"],
      });
      assert.match(everySessionPin.main, /Pin saved\./);

      const parsed = readBelt(storedOriginal.entry.text, "local");
      assert.equal(parsed.ok, true);
      const offer = offerBeltUpdate(storedOriginal.entry, parsed.belt, [
        addedSkill,
      ]);
      assert.ok(offer);
      assert.deepEqual(offer.choices, ["update", "save-as-new", "not-now"]);
      const forkResult = await answerBeltUpdate({
        offer,
        belt: parsed.belt,
        answer: { choice: "save-as-new", name: "pin-fork-check-copy" },
        library,
      });
      assert.equal(forkResult.status, "saved");
      const forkId = forkResult.entry.id;
      assert.notEqual(forkId, originalId);

      const reopenedOriginalScreen = pinScreen(
        settingsRoot,
        originalId,
        "codex",
        projectA,
      );
      const originalHtml = await reopenedOriginalScreen.page();
      assert.match(
        originalHtml,
        new RegExp(`${originalId} — codex — this project`),
      );
      assert.match(
        originalHtml,
        new RegExp(`${originalId} — antigravity — every session`),
      );
      assert.deepEqual(
        await openPins(settingsRoot, projectA).forSession("codex", projectA),
        [originalId],
      );
      assert.deepEqual(
        await openPins(settingsRoot, projectA).forSession("codex", projectB),
        [],
      );
      assert.deepEqual(
        await openPins(settingsRoot, projectA).forSession(
          "antigravity",
          projectA,
        ),
        [originalId],
      );
      assert.deepEqual(
        await openPins(settingsRoot, projectA).forSession(
          "antigravity",
          projectB,
        ),
        [originalId],
      );

      const reopenedForkScreen = pinScreen(
        settingsRoot,
        forkId,
        "codex",
        projectA,
      );
      const forkInitiallyHtml = await reopenedForkScreen.page();
      assert.equal(forkInitiallyHtml.includes(`${forkId} — codex —`), false);
      assert.deepEqual(
        (await openPins(settingsRoot, projectA).list()).filter(
          (pin) => pin.belt === forkId,
        ),
        [],
      );
      assert.deepEqual(await openPins(settingsRoot, projectA).list(), [
        { belt: originalId, agent: "codex", project: resolve(projectA) },
        { belt: originalId, agent: "antigravity", project: null },
      ]);

      const forkProjectScreen = pinScreen(
        settingsRoot,
        forkId,
        "codex",
        projectB,
      );
      const forkPin = await forkProjectScreen.actions["pin-save"]({
        scope: ["project"],
      });
      assert.match(forkPin.main, /Pin saved\./);

      const manageOriginalAgain = pinScreen(
        settingsRoot,
        originalId,
        "codex",
        projectA,
      );
      const removed = await manageOriginalAgain.actions["pin-remove"]({
        pin: [scopePin(originalId, "codex", resolve(projectA))],
      });
      assert.match(removed.main, /Unpinned/);

      const finalOriginalHtml = await pinScreen(
        settingsRoot,
        originalId,
        "codex",
        projectA,
      ).page();
      assert.doesNotMatch(finalOriginalHtml, /codex — this project/);
      assert.match(finalOriginalHtml, /antigravity — every session/);
      const finalForkHtml = await pinScreen(
        settingsRoot,
        forkId,
        "codex",
        projectB,
      ).page();
      assert.match(finalForkHtml, /codex — this project/);

      const reopened = openPins(settingsRoot, projectA);
      const matrix = {
        codexProjectA: await reopened.forSession("codex", projectA),
        codexProjectB: await reopened.forSession("codex", projectB),
        codexEverywhere: await reopened.forSession("codex", null),
        antigravityProjectA: await reopened.forSession("antigravity", projectA),
        antigravityProjectB: await reopened.forSession("antigravity", projectB),
        antigravityEverywhere: await reopened.forSession("antigravity", null),
        piProjectA: await reopened.forSession("pi", projectA),
        claudeProjectB: await reopened.forSession("claude-code", projectB),
      };
      assert.deepEqual(matrix, {
        codexProjectA: [],
        codexProjectB: [forkId],
        codexEverywhere: [],
        antigravityProjectA: [originalId],
        antigravityProjectB: [originalId],
        antigravityEverywhere: [originalId],
        piProjectA: [],
        claudeProjectB: [],
      });
      assert.deepEqual(await reopened.list(), [
        { belt: originalId, agent: "antigravity", project: null },
        { belt: forkId, agent: "codex", project: resolve(projectB) },
      ]);
      await t.test("synthetic project folders were not written", async () => {
        const { readdir } = await import("node:fs/promises");
        assert.deepEqual(await readdir(projectA), []);
        assert.deepEqual(await readdir(projectB), []);
      });
    },
  );
});
