import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { previewPinEffectiveScope } from "../packages/picker/src/pin-effective-scope.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { previewPinProjectScopeExceptions } from "../packages/picker/src/pin-project-scope-exceptions.ts";

const teamAApp = resolve("/workspace/team-a/app");
const teamBApp = resolve("/workspace/team-b/app");
const teamCOther = resolve("/workspace/team-c/other");

function pin(belt, agent, project) {
  return { belt, agent, project };
}

test("multiple explicit projects including identical final directory names stay distinct", async () => {
  const pins = [
    pin("kit", "codex", null),
    pin("kit", "codex", teamAApp),
    pin("kit", "codex", teamBApp),
    pin("other", "codex", teamCOther),
  ];
  const original = structuredClone(pins);

  const preview = await previewPinProjectScopeExceptions({
    pins,
    agent: "codex",
    belt: "kit",
  });

  assert.deepEqual(pins, original);
  assert.equal(preview.hasEverySessionPin, true);
  assert.deepEqual(
    preview.keptProjects.map((entry) => entry.project),
    [teamAApp, teamBApp].sort(),
  );
  for (const entry of preview.keptProjects) {
    assert.equal(entry.remainsPinned, true);
    assert.deepEqual(entry.remainingScopes, [
      { kind: "project", project: entry.project },
    ]);
  }
  assert.deepEqual(
    preview.droppedProjects.map((entry) => entry.project),
    [teamCOther],
  );
  assert.deepEqual(preview.everySessionNextSessionBelts, []);
  assert.match(preview.effectElsewhere, /2 explicit project pins keep it/);
  assert.match(preview.effectElsewhere, /1 other listed project loses it/);
  assert.match(preview.effectElsewhere, /Projectless sessions/);

  const html = renderPage(preview.view);
  assert.ok(html.includes(teamAApp));
  assert.ok(html.includes(teamBApp));
  assert.ok(html.includes(teamCOther));
  assert.ok(!html.includes("<form"));
  assert.ok(!html.includes("<button"));
  assert.ok(!html.includes('name="action"'));
  assert.match(html, /No pin has been removed/);
});

test("different agent with the same belt does not keep or affect the selected agent", async () => {
  const pins = [
    pin("kit", "codex", null),
    pin("kit", "pi", teamAApp),
    pin("kit", "pi", null),
  ];

  const preview = await previewPinProjectScopeExceptions({
    pins,
    agent: "codex",
    belt: "kit",
  });

  assert.equal(preview.hasEverySessionPin, true);
  assert.deepEqual(preview.keptProjects, []);
  assert.deepEqual(preview.droppedProjects, []);
  assert.deepEqual(preview.everySessionNextSessionBelts, []);
  assert.deepEqual(preview.unaffectedAgents, [
    pin("kit", "pi", teamAApp),
    pin("kit", "pi", null),
  ]);
  assert.match(preview.effectElsewhere, /No explicit project pins keep it/);
  assert.match(preview.effectElsewhere, /other agents are unchanged/);
});

test("unrelated belts remain unaffected in both project and every-session scopes", async () => {
  const pins = [
    pin("kit", "codex", null),
    pin("docs", "codex", null),
    pin("kit", "codex", teamAApp),
    pin("lint", "codex", teamAApp),
    pin("lint", "codex", teamBApp),
  ];

  const preview = await previewPinProjectScopeExceptions({
    pins,
    agent: "codex",
    belt: "kit",
  });

  assert.deepEqual(
    preview.keptProjects.map((entry) => entry.project),
    [teamAApp],
  );
  assert.deepEqual(preview.keptProjects[0].nextSessionBelts, [
    "docs",
    "kit",
    "lint",
  ]);
  assert.deepEqual(
    preview.droppedProjects.map((entry) => entry.project),
    [teamBApp],
  );
  assert.deepEqual(preview.droppedProjects[0].nextSessionBelts, [
    "docs",
    "lint",
  ]);
  assert.deepEqual(preview.everySessionNextSessionBelts, ["docs"]);
});

test("repeated input rows are deduplicated and removing the global pin matches effective scope", async () => {
  const globalRow = pin("kit", "codex", null);
  const pins = [
    globalRow,
    { ...globalRow },
    pin("kit", "codex", teamAApp),
    pin("kit", "codex", teamAApp),
    pin("kit", "codex", teamBApp),
    pin("other", "codex", null),
  ];

  const preview = await previewPinProjectScopeExceptions({
    pins,
    agent: "codex",
    belt: "kit",
  });

  assert.deepEqual(
    preview.keptProjects.map((entry) => entry.project),
    [teamAApp, teamBApp].sort(),
  );
  assert.deepEqual(preview.droppedProjects, []);

  // Compare directly against previewPinEffectiveScope on a copied array minus the global row.
  const withoutGlobal = pins
    .filter(
      (entry) =>
        !(
          entry.agent === "codex" &&
          entry.belt === "kit" &&
          entry.project === null
        ),
    )
    .map((entry) => ({ ...entry }));

  for (const project of [teamAApp, teamBApp, null]) {
    const direct = await previewPinEffectiveScope({
      pins: withoutGlobal,
      agent: "codex",
      project,
      removing: pin("nonexistent", "codex", project),
    });
    if (project === null) {
      assert.deepEqual(
        preview.everySessionNextSessionBelts,
        direct.nextSessionBelts,
      );
    } else {
      const matched = preview.keptProjects.find(
        (entry) => entry.project === project,
      );
      assert.ok(matched);
      assert.deepEqual(matched.nextSessionBelts, direct.nextSessionBelts);
    }
  }
});

test("belt pinned only globally has no surviving project exceptions", async () => {
  const pins = [pin("global-only", "codex", null)];

  const preview = await previewPinProjectScopeExceptions({
    pins,
    agent: "codex",
    belt: "global-only",
  });

  assert.equal(preview.hasEverySessionPin, true);
  assert.deepEqual(preview.keptProjects, []);
  assert.deepEqual(preview.droppedProjects, []);
  assert.deepEqual(preview.everySessionNextSessionBelts, []);
  assert.match(preview.effectElsewhere, /No explicit project pins keep it/);
  assert.match(preview.effectElsewhere, /Projectless sessions/);

  const html = renderPage(preview.view);
  assert.ok(!html.includes("<form"));
  assert.ok(!html.includes("<button"));
});

test("missing every-session pin reports no effect elsewhere", async () => {
  const pins = [pin("kit", "codex", teamAApp)];

  const preview = await previewPinProjectScopeExceptions({
    pins,
    agent: "codex",
    belt: "kit",
  });

  assert.equal(preview.hasEverySessionPin, false);
  assert.deepEqual(
    preview.keptProjects.map((entry) => entry.project),
    [teamAApp],
  );
  assert.match(preview.effectElsewhere, /No every-session pin/);
});
