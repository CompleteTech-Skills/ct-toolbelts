import test from "node:test";
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { reviewPinScopeNamesakeRemoval } from "../packages/picker/src/pin-scope-namesake-projects.ts";
import { previewPinRemovalProjectImpact } from "../packages/picker/src/pin-removal-project-impact.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const projectPath = (...parts) => resolve(sep, ...parts);

const alphaPath = projectPath(
  "synthetic",
  "alpha",
  "packages",
  "api",
  "service",
);
const betaPath = projectPath("synthetic", "beta", "packages", "api", "service");
const alphaLabel = `project: alpha${sep}packages${sep}api${sep}service`;
const betaLabel = `project: beta${sep}packages${sep}api${sep}service`;

const TARGET_BELT = "shared-belt";
const UNRELATED_BELT = "unrelated-belt";

function createMemoryStore(initialPins) {
  let contents = JSON.stringify({ format: 1, pins: initialPins });
  let writes = 0;
  const store = openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      writes += 1;
      contents = next;
    },
  });
  return {
    store,
    writes: () => writes,
  };
}

function sameProject(a, b) {
  if (a === null || b === null) return a === b;
  const left = resolve(a);
  const right = resolve(b);
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function sessionBeltsFromPreview(preview, agent, project) {
  const entry = preview.finalCoverage.find(
    (item) => item.agent === agent && sameProject(item.project, project),
  );
  assert.ok(entry, `missing finalCoverage for ${agent} / ${String(project)}`);
  return entry.belts;
}

function sessionEntry(preview, agent, project) {
  const entry = preview.sessions.find(
    (item) => item.agent === agent && sameProject(item.project, project),
  );
  assert.ok(entry, `missing session for ${agent} / ${String(project)}`);
  return entry;
}

function projectImpactByPath(impact, agent, targetPath) {
  const agentRow = impact.agents.find((entry) => entry.agent === agent);
  assert.ok(agentRow, `missing agent impact for ${agent}`);
  const projectRow = agentRow.projects.find((entry) =>
    sameProject(entry.path, targetPath),
  );
  assert.ok(projectRow, `missing project impact for ${agent} / ${targetPath}`);
  return projectRow;
}

test("compares namesake project review with multi-project removal impact across every intermediate step", async () => {
  const everySessionPin = { belt: TARGET_BELT, agent: "codex", project: null };
  const alphaCodexPin = {
    belt: TARGET_BELT,
    agent: "codex",
    project: alphaPath,
  };
  const betaPiPin = { belt: TARGET_BELT, agent: "pi", project: betaPath };
  const unrelatedCodexPin = {
    belt: UNRELATED_BELT,
    agent: "codex",
    project: alphaPath,
  };
  const unrelatedPiPin = {
    belt: UNRELATED_BELT,
    agent: "pi",
    project: null,
  };

  const initialPins = [
    everySessionPin,
    alphaCodexPin,
    betaPiPin,
    unrelatedCodexPin,
    unrelatedPiPin,
  ];
  const initialSnapshot = structuredClone(initialPins);

  const previewSource = createMemoryStore(initialPins);
  const oracle = createMemoryStore(initialPins);
  const removals = [everySessionPin, alphaCodexPin];
  const projects = [
    { name: "Alpha service", path: alphaPath },
    { name: "Beta service", path: betaPath },
  ];
  const agents = ["codex", "pi"];
  const allScopes = [null, alphaPath, betaPath];

  // Record step-0 effective belt sets from the separate oracle store.
  const oracleStep0 = new Map();
  for (const agent of agents) {
    for (const scope of allScopes) {
      oracleStep0.set(
        `${agent}|${scope}`,
        await oracle.store.forSession(agent, scope),
      );
    }
  }

  // Run multi-project removal impact preview for [broad pin, specific pin].
  const impact = await previewPinRemovalProjectImpact({
    store: previewSource.store,
    belt: TARGET_BELT,
    agents,
    projects,
    removals,
  });

  // Verify step-0 availability in preview matches oracle.
  for (const agent of agents) {
    for (const scope of allScopes) {
      const session = sessionEntry(impact.removalPreview, agent, scope);
      const step0 = session.steps.find((s) => s.step === 0);
      assert.ok(step0);
      assert.equal(
        step0.available,
        oracleStep0.get(`${agent}|${scope}`).includes(TARGET_BELT),
      );
      assert.equal(session.initiallyAvailable, step0.available);
    }
  }

  // Step 1: review namesake removal for the broad every-session pin against initial pins.
  const reviewStep1Alpha = await reviewPinScopeNamesakeRemoval({
    pins: initialPins,
    agent: "codex",
    project: alphaPath,
    removing: everySessionPin,
  });
  const reviewStep1Beta = await reviewPinScopeNamesakeRemoval({
    pins: initialPins,
    agent: "codex",
    project: betaPath,
    removing: everySessionPin,
  });

  // Disambiguating labels match full project identities before removal.
  assert.equal(reviewStep1Alpha.target.scopeLabel, "every session");
  assert.equal(reviewStep1Alpha.target.fullProjectPath, null);
  assert.equal(reviewStep1Alpha.target.presentInSuppliedPins, true);
  assert.equal(reviewStep1Alpha.session.scopeLabel, alphaLabel);
  assert.equal(reviewStep1Alpha.session.project, alphaPath);
  assert.equal(reviewStep1Beta.session.scopeLabel, betaLabel);
  assert.equal(reviewStep1Beta.session.project, betaPath);

  const step1AlphaBelt = reviewStep1Alpha.belts.find(
    (entry) => entry.belt === TARGET_BELT,
  );
  assert.ok(step1AlphaBelt);
  assert.equal(step1AlphaBelt.remainsPinned, true);
  assert.equal(step1AlphaBelt.remainingEverySession, false);
  assert.equal(step1AlphaBelt.everySessionCoverage, null);
  assert.deepEqual(step1AlphaBelt.remainingProjectScopes, [
    {
      kind: "project",
      identity: { agent: "codex", project: alphaPath, scopeKind: "project" },
      agent: "codex",
      project: alphaPath,
      fullProjectPath: alphaPath,
      scopeLabel: alphaLabel,
      labelAfterRemoval: alphaLabel,
    },
  ]);
  // Removing the broad pin leaves both project pins present, so no label changes yet.
  assert.deepEqual(reviewStep1Alpha.labelChanges, []);

  // Unaffected agent (pi) retains its disambiguated beta project identity.
  const piStep1Row = reviewStep1Alpha.unaffectedAgents.find(
    (row) => row.agent === "pi" && row.belt === TARGET_BELT,
  );
  assert.deepEqual(piStep1Row, {
    pin: betaPiPin,
    identity: { agent: "pi", project: betaPath, scopeKind: "project" },
    agent: "pi",
    belt: TARGET_BELT,
    scopeLabel: betaLabel,
    labelAfterRemoval: betaLabel,
    fullProjectPath: betaPath,
  });

  // Apply step 1 to the separate oracle store and verify every intermediate effective belt set.
  assert.equal(await oracle.store.unpin(everySessionPin), true);
  const pinsAfterStep1 = await oracle.store.list();

  const oracleStep1 = new Map();
  for (const agent of agents) {
    for (const scope of allScopes) {
      const belts = await oracle.store.forSession(agent, scope);
      oracleStep1.set(`${agent}|${scope}`, belts);
      const session = sessionEntry(impact.removalPreview, agent, scope);
      const step1 = session.steps.find((s) => s.step === 1);
      assert.ok(step1);
      assert.equal(step1.available, belts.includes(TARGET_BELT));
    }
  }

  assert.deepEqual(
    reviewStep1Alpha.preview.currentBelts,
    oracleStep0.get(`codex|${alphaPath}`),
  );
  assert.deepEqual(
    reviewStep1Alpha.preview.nextSessionBelts,
    oracleStep1.get(`codex|${alphaPath}`),
  );
  assert.deepEqual(
    reviewStep1Beta.preview.currentBelts,
    oracleStep0.get(`codex|${betaPath}`),
  );
  assert.deepEqual(
    reviewStep1Beta.preview.nextSessionBelts,
    oracleStep1.get(`codex|${betaPath}`),
  );

  // Step 1 in multi-project impact preview reports loss of codex every-session and beta coverage.
  assert.equal(impact.removalPreview.steps[0].removed, true);
  assert.equal(impact.removalPreview.steps[0].redundant, false);
  assert.deepEqual(impact.removalPreview.steps[0].lostSessions, [
    { agent: "codex", project: null },
    { agent: "codex", project: betaPath },
  ]);

  // Step 2: review namesake removal for the specific alpha project pin against pins after step 1.
  const reviewStep2Alpha = await reviewPinScopeNamesakeRemoval({
    pins: pinsAfterStep1,
    agent: "codex",
    project: alphaPath,
    removing: alphaCodexPin,
  });

  assert.equal(reviewStep2Alpha.target.scopeLabel, alphaLabel);
  assert.equal(reviewStep2Alpha.target.fullProjectPath, alphaPath);
  assert.equal(reviewStep2Alpha.target.presentInSuppliedPins, true);
  assert.deepEqual(reviewStep2Alpha.target.identity, {
    agent: "codex",
    project: alphaPath,
    scopeKind: "project",
  });

  const step2AlphaBelt = reviewStep2Alpha.belts.find(
    (entry) => entry.belt === TARGET_BELT,
  );
  assert.ok(step2AlphaBelt);
  assert.equal(step2AlphaBelt.remainsPinned, false);
  assert.equal(step2AlphaBelt.remainingEverySession, false);
  assert.deepEqual(step2AlphaBelt.remainingProjectScopes, []);

  // After removing codex's alpha pin, pi's beta pin is still there and unrelated codex alpha pin keeps alpha present.
  // Because unrelatedCodexPin still references alphaPath, betaPath keeps its disambiguated label.
  assert.deepEqual(reviewStep2Alpha.labelChanges, []);
  const piStep2Row = reviewStep2Alpha.unaffectedAgents.find(
    (row) => row.agent === "pi" && row.belt === TARGET_BELT,
  );
  assert.deepEqual(piStep2Row, {
    pin: betaPiPin,
    identity: { agent: "pi", project: betaPath, scopeKind: "project" },
    agent: "pi",
    belt: TARGET_BELT,
    scopeLabel: betaLabel,
    labelAfterRemoval: betaLabel,
    fullProjectPath: betaPath,
  });

  // Apply step 2 to the separate oracle store and verify final effective belt sets match preview.
  assert.equal(await oracle.store.unpin(alphaCodexPin), true);

  for (const agent of agents) {
    for (const scope of allScopes) {
      const belts = await oracle.store.forSession(agent, scope);
      const session = sessionEntry(impact.removalPreview, agent, scope);
      const step2 = session.steps.find((s) => s.step === 2);
      assert.ok(step2);
      assert.equal(step2.available, belts.includes(TARGET_BELT));
      assert.deepEqual(
        sessionBeltsFromPreview(impact.removalPreview, agent, scope),
        belts,
      );
    }
  }

  assert.deepEqual(
    reviewStep2Alpha.preview.currentBelts,
    oracleStep1.get(`codex|${alphaPath}`),
  );
  assert.deepEqual(
    reviewStep2Alpha.preview.nextSessionBelts,
    await oracle.store.forSession("codex", alphaPath),
  );

  // Unrelated coverage stayed intact for both agents across all scopes.
  assert.ok(
    (await oracle.store.forSession("codex", alphaPath)).includes(
      UNRELATED_BELT,
    ),
  );
  assert.ok(
    (await oracle.store.forSession("pi", null)).includes(UNRELATED_BELT),
  );
  assert.ok(
    (await oracle.store.forSession("pi", betaPath)).includes(UNRELATED_BELT),
  );
  assert.ok(
    (await oracle.store.forSession("pi", betaPath)).includes(TARGET_BELT),
  );

  // Confirm per-agent project impact summary and sources.
  assert.deepEqual(projectImpactByPath(impact, "codex", alphaPath), {
    name: "Alpha service",
    path: alphaPath,
    before: true,
    after: false,
    beforeSource: "every-session-and-project-pins",
    afterSource: null,
    beforeProjectPin: true,
    afterProjectPin: false,
  });
  assert.deepEqual(projectImpactByPath(impact, "codex", betaPath), {
    name: "Beta service",
    path: betaPath,
    before: true,
    after: false,
    beforeSource: "every-session",
    afterSource: null,
    beforeProjectPin: false,
    afterProjectPin: false,
  });
  assert.deepEqual(projectImpactByPath(impact, "pi", alphaPath), {
    name: "Alpha service",
    path: alphaPath,
    before: false,
    after: false,
    beforeSource: null,
    afterSource: null,
    beforeProjectPin: false,
    afterProjectPin: false,
  });
  assert.deepEqual(projectImpactByPath(impact, "pi", betaPath), {
    name: "Beta service",
    path: betaPath,
    before: true,
    after: true,
    beforeSource: "project-pins",
    afterSource: "project-pins",
    beforeProjectPin: true,
    afterProjectPin: true,
  });

  // Reverse the project order and verify equivalent impact and intact unrelated coverage.
  const reversedImpact = await previewPinRemovalProjectImpact({
    store: previewSource.store,
    belt: TARGET_BELT,
    agents,
    projects: [...projects].reverse(),
    removals,
  });

  for (const agent of agents) {
    for (const targetPath of [alphaPath, betaPath]) {
      assert.deepEqual(
        projectImpactByPath(reversedImpact, agent, targetPath),
        projectImpactByPath(impact, agent, targetPath),
      );
    }
    for (const scope of allScopes) {
      assert.deepEqual(
        sessionBeltsFromPreview(reversedImpact.removalPreview, agent, scope),
        sessionBeltsFromPreview(impact.removalPreview, agent, scope),
      );
    }
  }
  assert.deepEqual(
    reversedImpact.removalPreview.steps,
    impact.removalPreview.steps,
  );

  // Confirm rendered session grids reflect before/after state.
  const beforeGrid = renderNodes(impact.sessionGrid.before.body);
  const afterGrid = renderNodes(impact.sessionGrid.after.body);
  assert.match(beforeGrid, /Project and every session/);
  assert.match(afterGrid, /Not pinned/);
  assert.match(afterGrid, /pi/);

  // Reversing the specific removal restores alpha coverage for codex in preview only.
  const restoredPreview = await impact.reverseRemoval(alphaCodexPin);
  assert.equal(
    projectImpactByPath(restoredPreview, "codex", alphaPath).after,
    true,
  );
  assert.equal(
    projectImpactByPath(restoredPreview, "codex", alphaPath).afterSource,
    "project-pins",
  );
  assert.equal(
    projectImpactByPath(restoredPreview, "codex", betaPath).after,
    false,
  );

  // Neither preview mutated the source in-memory store or input pin list.
  assert.equal(previewSource.writes(), 0);
  assert.deepEqual(await previewSource.store.list(), initialSnapshot);
  assert.deepEqual(initialPins, initialSnapshot);
});

test("shortens surviving namesake label when removing the only pin on the other project", async () => {
  const everySessionPin = { belt: TARGET_BELT, agent: "codex", project: null };
  const alphaCodexPin = {
    belt: TARGET_BELT,
    agent: "codex",
    project: alphaPath,
  };
  const betaPiPin = { belt: TARGET_BELT, agent: "pi", project: betaPath };
  const pins = [everySessionPin, alphaCodexPin, betaPiPin];
  const snapshot = structuredClone(pins);

  const afterBroad = pins.filter((pin) => pin !== everySessionPin);
  const review = await reviewPinScopeNamesakeRemoval({
    pins: afterBroad,
    agent: "codex",
    project: alphaPath,
    removing: alphaCodexPin,
  });

  assert.equal(review.target.scopeLabel, alphaLabel);
  assert.equal(review.target.fullProjectPath, alphaPath);
  assert.deepEqual(review.preview.currentBelts, [TARGET_BELT]);
  assert.deepEqual(review.preview.nextSessionBelts, []);
  assert.deepEqual(review.labelChanges, [
    {
      pin: betaPiPin,
      identity: { agent: "pi", project: betaPath, scopeKind: "project" },
      agent: "pi",
      belt: TARGET_BELT,
      fullProjectPath: betaPath,
      previousLabel: betaLabel,
      nextLabel: "project: service",
    },
  ]);
  assert.deepEqual(review.unaffectedAgents, [
    {
      pin: betaPiPin,
      identity: { agent: "pi", project: betaPath, scopeKind: "project" },
      agent: "pi",
      belt: TARGET_BELT,
      scopeLabel: betaLabel,
      labelAfterRemoval: "project: service",
      fullProjectPath: betaPath,
    },
  ]);
  assert.deepEqual(pins, snapshot);
});
