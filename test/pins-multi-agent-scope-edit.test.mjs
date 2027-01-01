import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";

const agents = ["claude-code", "codex", "antigravity", "pi"];

async function withFixture(run) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ct-pins-multi-agent-scope-")),
  );
  const settings = join(root, "settings");
  const projectA = join(root, "project-a");
  const projectB = join(root, "project-b");
  try {
    await run({ settings, projectA, projectB });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function reopen(settings, project) {
  return openPinStore(nodePinFile(settings, project));
}

function key(belt, agent, project) {
  return JSON.stringify([belt, agent, project]);
}

async function sessionMatrix(settings, projectA, projectB) {
  const projects = [projectA, projectB, null];
  const result = {};
  for (const agent of agents) {
    result[agent] = {};
    for (const project of projects) {
      result[agent][project ?? "no-project"] = await reopen(
        settings,
        project,
      ).forSession(agent, project);
    }
  }
  return result;
}

function expectedMatrix(projectA, projectB, projectPinAgents, everySession) {
  const result = {};
  for (const agent of agents) {
    result[agent] = {};
    for (const project of [projectA, projectB, null]) {
      const hasProjectPin =
        project !== null &&
        projectPinAgents.includes(agent) &&
        project === projectA;
      result[agent][project ?? "no-project"] =
        hasProjectPin || everySession.includes(agent) ? ["shared-belt"] : [];
    }
  }
  return result;
}

function expectedLabels(
  currentProject,
  projectA,
  projectB,
  projectPinAgents,
  everySession,
) {
  const labels = [];
  for (const agent of agents) {
    if (projectPinAgents.includes(agent)) {
      const scope =
        currentProject !== null && currentProject === projectA
          ? `this project (${projectA})`
          : `other project (${projectA})`;
      labels.push(`shared-belt — ${agent} — ${scope}`);
    }
  }
  for (const agent of agents) {
    if (everySession.includes(agent)) {
      labels.push(`shared-belt — ${agent} — every session`);
    }
  }
  return labels;
}

function assertLabels(html, expected) {
  const actual = [...html.matchAll(/<span>(.*?)<\/span>/g)].map(
    ([, label]) => label,
  );
  assert.deepEqual(actual, expected);
}

test("multi-agent project pins keep independent scope edits across reopened stores", async () => {
  await withFixture(async ({ settings, projectA, projectB }) => {
    const selected = ["codex", "antigravity", "pi"];
    const projectScreen = createPinManagementScreen(
      reopen(settings, projectA),
      {
        belt: "shared-belt",
        madeIn: "codex",
        project: projectA,
      },
    );
    const shared = await projectScreen.actions["pin-save"]({
      scope: ["project"],
      alsoIn: ["antigravity", "pi", "pi", "codex", "antigravity"],
    });
    assert.match(shared.main, /Pin saved\./);

    const afterShared = expectedMatrix(projectA, projectB, selected, []);
    assert.deepEqual(
      await sessionMatrix(settings, projectA, projectB),
      afterShared,
    );
    const reopenedShared = reopen(settings, projectA);
    assert.deepEqual(await reopenedShared.list(), [
      { belt: "shared-belt", agent: "codex", project: projectA },
      { belt: "shared-belt", agent: "antigravity", project: projectA },
      { belt: "shared-belt", agent: "pi", project: projectA },
    ]);
    assertLabels(
      await createPinManagementScreen(reopenedShared, {
        belt: "shared-belt",
        madeIn: "codex",
        project: projectA,
      }).page(),
      expectedLabels(projectA, projectA, projectB, selected, []),
    );

    const onlyCodexScreen = createPinManagementScreen(
      reopen(settings, projectA),
      { belt: "shared-belt", madeIn: "codex", project: projectA },
    );
    await onlyCodexScreen.actions["pin-save"]({
      scope: ["every-session"],
      alsoIn: ["codex", "codex"],
    });
    assert.deepEqual(
      await sessionMatrix(settings, projectA, projectB),
      expectedMatrix(projectA, projectB, selected, ["codex"]),
    );
    assertLabels(
      await createPinManagementScreen(reopen(settings, projectB), {
        belt: "shared-belt",
        madeIn: "codex",
        project: projectB,
      }).page(),
      expectedLabels(projectB, projectA, projectB, selected, ["codex"]),
    );

    const removeProject = createPinManagementScreen(
      reopen(settings, projectB),
      { belt: "shared-belt", madeIn: "codex", project: projectB },
    );
    const removedProject = await removeProject.actions["pin-remove"]({
      pin: [key("shared-belt", "codex", projectA)],
    });
    assert.match(removedProject.main, /other project/);
    assert.deepEqual(
      await sessionMatrix(settings, projectA, projectB),
      expectedMatrix(projectA, projectB, ["antigravity", "pi"], ["codex"]),
    );
    const afterProjectRemoval = reopen(settings, null);
    assert.deepEqual(await afterProjectRemoval.list(), [
      { belt: "shared-belt", agent: "antigravity", project: projectA },
      { belt: "shared-belt", agent: "pi", project: projectA },
      { belt: "shared-belt", agent: "codex", project: null },
    ]);
    assertLabels(
      await createPinManagementScreen(afterProjectRemoval, {
        belt: "shared-belt",
        madeIn: "codex",
        project: null,
      }).page(),
      expectedLabels(
        null,
        projectA,
        projectB,
        ["antigravity", "pi"],
        ["codex"],
      ),
    );

    const removeGlobal = createPinManagementScreen(reopen(settings, null), {
      belt: "shared-belt",
      madeIn: "codex",
      project: null,
    });
    const removedGlobal = await removeGlobal.actions["pin-remove"]({
      pin: [key("shared-belt", "codex", null)],
    });
    assert.match(removedGlobal.main, /every session/);
    assert.deepEqual(
      await sessionMatrix(settings, projectA, projectB),
      expectedMatrix(projectA, projectB, ["antigravity", "pi"], []),
    );
    assertLabels(
      await createPinManagementScreen(reopen(settings, projectA), {
        belt: "shared-belt",
        madeIn: "codex",
        project: projectA,
      }).page(),
      expectedLabels(projectA, projectA, projectB, ["antigravity", "pi"], []),
    );
  });
});
