import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";
import { previewPinRemovalProjectImpact } from "../packages/picker/src/pin-removal-project-impact.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const AGENTS = ["claude-code", "codex", "antigravity", "pi"];
const SHARED_BELT = "shared-belt";
const UNRELATED_BELT = "unrelated-belt";

function pinKey(belt, agent, project) {
  return JSON.stringify([belt, agent, project]);
}

function reopen(settingsDir, projectRoot) {
  return openPinStore(nodePinFile(settingsDir, projectRoot));
}

async function withTempFixture(run) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ct-pin-removal-copy-edit-")),
  );
  const settingsDir = join(root, "settings");
  const projectA = resolve(join(root, "projects", "alpha"));
  const projectB = resolve(join(root, "projects", "beta"));
  try {
    await run({ root, settingsDir, projectA, projectB });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function effectiveMatrix(settingsDir, projects) {
  const result = {};
  for (const agent of AGENTS) {
    result[agent] = {};
    for (const [label, projectPath] of projects) {
      const store = reopen(settingsDir, projectPath);
      result[agent][label] = await store.forSession(agent, projectPath);
    }
  }
  return result;
}

test("removal view stays accurate after copying a project pin and editing the second agent scope", async () => {
  await withTempFixture(async ({ root, settingsDir, projectA, projectB }) => {
    const projects = [
      ["alpha", projectA],
      ["beta", projectB],
      ["projectless", null],
    ];

    const initialStore = reopen(settingsDir, projectA);
    // Codex already has an every-session pin for shared-belt.
    await initialStore.pin({
      belt: SHARED_BELT,
      project: null,
      madeIn: "codex",
    });
    // Unrelated scope pins that must remain untouched throughout.
    await initialStore.pin({
      belt: UNRELATED_BELT,
      project: projectB,
      madeIn: "claude-code",
    });
    await initialStore.pin({
      belt: UNRELATED_BELT,
      project: null,
      madeIn: "antigravity",
    });

    // Copy the projectA pin from codex to pi via the pin management screen.
    const screen1 = createPinManagementScreen(reopen(settingsDir, projectA), {
      belt: SHARED_BELT,
      madeIn: "codex",
      project: projectA,
    });
    const saveResult = await screen1.actions["pin-save"]({
      scope: ["project"],
      alsoIn: ["pi"],
    });
    assert.match(saveResult.main, /Pin saved\./);

    // Confirm initial removal view and project impact before the second agent edit.
    const beforeEditPage = await screen1.page();
    assert.match(
      beforeEditPage,
      /Unpin shared-belt for codex \(this project\)/,
    );
    assert.match(beforeEditPage, /Unpin shared-belt for pi \(this project\)/);
    assert.match(
      beforeEditPage,
      /Unpin shared-belt for codex \(every session\)/,
    );

    const stalePiProjectKey = pinKey(SHARED_BELT, "pi", projectA);
    const codexProjectKey = pinKey(SHARED_BELT, "codex", projectA);
    const piBeforeEdit = await previewPinRemovalProjectImpact({
      store: reopen(settingsDir, projectA),
      belt: SHARED_BELT,
      agents: AGENTS,
      projects: [
        { name: "alpha", path: projectA },
        { name: "beta", path: projectB },
      ],
      removals: [{ belt: SHARED_BELT, agent: "pi", project: projectA }],
    });
    assert.deepEqual(
      piBeforeEdit.removalPreview.steps.map((step) => step.redundant),
      [false],
    );
    assert.equal(
      piBeforeEdit.inspectProject("alpha").byAgent.find((a) => a.agent === "pi")
        ?.after,
      false,
    );
    assert.equal(
      piBeforeEdit
        .inspectProject("alpha")
        .byAgent.find((a) => a.agent === "codex")?.afterSource,
      "every-session-and-project-pins",
    );

    // Change pi's project scope through a second screen bound to beta:
    // remove pi's alpha pin and add a beta pin for pi.
    const screen2 = createPinManagementScreen(reopen(settingsDir, projectB), {
      belt: SHARED_BELT,
      madeIn: "pi",
      project: projectB,
    });
    const removedPiAlpha = await screen2.actions["pin-remove"]({
      pin: [stalePiProjectKey],
    });
    assert.match(
      removedPiAlpha.main,
      /Unpinned shared-belt — pi — other project/,
    );
    const addedPiBeta = await screen2.actions["pin-save"]({
      scope: ["project"],
    });
    assert.match(addedPiBeta.main, /Pin saved\./);

    // Revisit the original screen action for pi's alpha pin (now stale).
    const pinsBeforeStaleRetry = await reopen(settingsDir, projectA).list();
    const staleRetry = await screen1.actions["pin-remove"]({
      pin: [stalePiProjectKey],
    });
    assert.match(staleRetry.main, /That pin is no longer available\./);
    assert.deepEqual(
      await reopen(settingsDir, projectA).list(),
      pinsBeforeStaleRetry,
    );

    // Preview removing codex's redundant alpha pin after pi's scope change.
    const redundantImpact = await previewPinRemovalProjectImpact({
      store: reopen(settingsDir, projectA),
      belt: SHARED_BELT,
      agents: AGENTS,
      projects: [
        { name: "alpha", path: projectA },
        { name: "beta", path: projectB },
      ],
      removals: [{ belt: SHARED_BELT, agent: "codex", project: projectA }],
    });
    assert.deepEqual(
      redundantImpact.removalPreview.steps.map((step) => step.redundant),
      [true],
    );

    const beforeGrid = renderNodes(redundantImpact.sessionGrid.before.body);
    const afterGrid = renderNodes(redundantImpact.sessionGrid.after.body);
    assert.match(beforeGrid, /Project and every session/);
    assert.match(afterGrid, /Every session/);
    assert.match(afterGrid, /pi/);

    // Compare displayed project impact against a newly opened store before actual removal.
    const beforeMatrix = await effectiveMatrix(settingsDir, projects);
    for (const agentImpact of redundantImpact.agents) {
      for (const projectImpact of agentImpact.projects) {
        const expected =
          beforeMatrix[agentImpact.agent][projectImpact.name].includes(
            SHARED_BELT,
          );
        assert.equal(projectImpact.before, expected);
      }
    }

    // Remove codex's redundant project pin through the original screen.
    const removedCodexAlpha = await screen1.actions["pin-remove"]({
      pin: [codexProjectKey],
    });
    assert.match(
      removedCodexAlpha.main,
      /Unpinned shared-belt — codex — this project/,
    );

    // Compare displayed after-impact with effective pins from a newly opened store.
    const afterMatrix = await effectiveMatrix(settingsDir, projects);
    for (const agentImpact of redundantImpact.agents) {
      for (const projectImpact of agentImpact.projects) {
        const expected =
          afterMatrix[agentImpact.agent][projectImpact.name].includes(
            SHARED_BELT,
          );
        assert.equal(projectImpact.after, expected);
      }
    }

    // Verify broader coverage for codex is preserved and pi reflects its new beta scope.
    assert.deepEqual(afterMatrix, {
      "claude-code": {
        alpha: [],
        beta: [UNRELATED_BELT],
        projectless: [],
      },
      codex: {
        alpha: [SHARED_BELT],
        beta: [SHARED_BELT],
        projectless: [SHARED_BELT],
      },
      antigravity: {
        alpha: [UNRELATED_BELT],
        beta: [UNRELATED_BELT],
        projectless: [UNRELATED_BELT],
      },
      pi: {
        alpha: [],
        beta: [SHARED_BELT],
        projectless: [],
      },
    });

    // Open a projectless context screen and verify project scope is denied with no side effects.
    const pinsBeforeProjectless = await reopen(settingsDir, null).list();
    const projectlessScreen = createPinManagementScreen(
      reopen(settingsDir, null),
      {
        belt: SHARED_BELT,
        madeIn: "pi",
        project: null,
      },
    );
    const projectlessPage = await projectlessScreen.page();
    assert.match(projectlessPage, /Project scope is unavailable/);
    assert.match(projectlessPage, /This project \(unavailable\)/);
    const deniedProjectSave = await projectlessScreen.actions["pin-save"]({
      scope: ["project"],
    });
    assert.match(
      deniedProjectSave.main,
      /Project scope is unavailable; no pin was saved\./,
    );
    assert.deepEqual(
      await reopen(settingsDir, null).list(),
      pinsBeforeProjectless,
    );

    // Cancel a subsequent edit in the projectless context and confirm nothing changes.
    const cancelResult = await projectlessScreen.actions["pin-cancel"]({});
    assert.equal(cancelResult.announcement, "No changes made.");
    assert.deepEqual(
      await reopen(settingsDir, null).list(),
      pinsBeforeProjectless,
    );

    // Confirm final stored pins contain no redundant codex alpha pin and retain unrelated scopes.
    assert.deepEqual(await reopen(settingsDir, null).list(), [
      { belt: SHARED_BELT, agent: "codex", project: null },
      { belt: UNRELATED_BELT, agent: "claude-code", project: projectB },
      { belt: UNRELATED_BELT, agent: "antigravity", project: null },
      { belt: SHARED_BELT, agent: "pi", project: projectB },
    ]);

    // Confirm only settingsDir/pins.json was created and no agent/project directories exist.
    assert.deepEqual(await readdir(root), ["settings"]);
    assert.deepEqual(await readdir(settingsDir), ["pins.json"]);
  });
});
