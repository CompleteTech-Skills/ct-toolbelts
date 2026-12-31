import test from "node:test";
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { reviewPinScopeNamesakeRemoval } from "../packages/picker/src/pin-scope-namesake-projects.ts";

const projectPath = (...parts) => resolve(sep, ...parts);

test("disambiguates two projects sharing several trailing directory names", async () => {
  const alphaPath = projectPath("org", "alpha", "packages", "api", "service");
  const betaPath = projectPath("org", "beta", "packages", "api", "service");
  const pins = [
    { belt: "review", agent: "codex", project: alphaPath },
    { belt: "review", agent: "codex", project: betaPath },
  ];
  const snapshot = structuredClone(pins);

  const review = await reviewPinScopeNamesakeRemoval({
    pins,
    agent: "codex",
    project: alphaPath,
    removing: pins[0],
  });

  const alphaLabel = `project: alpha${sep}packages${sep}api${sep}service`;
  const betaLabel = `project: beta${sep}packages${sep}api${sep}service`;

  assert.equal(review.target.scopeLabel, alphaLabel);
  assert.equal(review.target.fullProjectPath, alphaPath);
  assert.deepEqual(review.target.identity, {
    agent: "codex",
    project: alphaPath,
    scopeKind: "project",
  });
  assert.equal(review.target.presentInSuppliedPins, true);

  assert.equal(review.session.scopeLabel, alphaLabel);
  assert.deepEqual(review.session.identity, {
    agent: "codex",
    project: alphaPath,
    scopeKind: "project",
  });

  assert.deepEqual(review.preview.currentBelts, ["review"]);
  assert.deepEqual(review.preview.nextSessionBelts, []);
  assert.deepEqual(review.belts, [
    {
      belt: "review",
      remainsPinned: false,
      remainingEverySession: false,
      everySessionCoverage: null,
      remainingProjectScopes: [],
    },
  ]);

  assert.equal(review.afterLabels.length, 1);
  assert.equal(review.afterLabels[0].fullProjectPath, betaPath);
  assert.equal(review.afterLabels[0].scopeLabel, "project: service");
  assert.deepEqual(review.labelChanges, [
    {
      pin: { belt: "review", agent: "codex", project: betaPath },
      identity: {
        agent: "codex",
        project: betaPath,
        scopeKind: "project",
      },
      agent: "codex",
      belt: "review",
      fullProjectPath: betaPath,
      previousLabel: betaLabel,
      nextLabel: "project: service",
    },
  ]);

  assert.deepEqual(pins, snapshot);
});

test("keeps identical project paths distinct by agent identity", async () => {
  const sharedPath = projectPath("workspace", "shared", "app");
  const pins = [
    { belt: "lint", agent: "codex", project: sharedPath },
    { belt: "lint", agent: "pi", project: sharedPath },
  ];

  const review = await reviewPinScopeNamesakeRemoval({
    pins,
    agent: "codex",
    project: sharedPath,
    removing: pins[0],
  });

  assert.equal(review.target.agent, "codex");
  assert.equal(review.target.fullProjectPath, sharedPath);
  assert.equal(review.target.scopeLabel, "project: app");
  assert.deepEqual(review.preview.currentBelts, ["lint"]);
  assert.deepEqual(review.preview.nextSessionBelts, []);
  assert.deepEqual(review.labelChanges, []);

  assert.equal(review.unaffectedAgents.length, 1);
  assert.deepEqual(review.unaffectedAgents[0], {
    pin: { belt: "lint", agent: "pi", project: sharedPath },
    identity: {
      agent: "pi",
      project: sharedPath,
      scopeKind: "project",
    },
    agent: "pi",
    belt: "lint",
    scopeLabel: "project: app",
    labelAfterRemoval: "project: app",
    fullProjectPath: sharedPath,
  });
});

test("shortens surviving label after removing a neighboring pin without losing identity", async () => {
  const neighborPath = projectPath("workspace", "alpha", "checkout");
  const survivingPath = projectPath("workspace", "alpha", "nested", "checkout");
  const pins = [
    { belt: "ship", agent: "codex", project: neighborPath },
    { belt: "ship", agent: "codex", project: survivingPath },
    { belt: "ship", agent: "codex", project: null },
  ];

  const review = await reviewPinScopeNamesakeRemoval({
    pins,
    agent: "codex",
    project: survivingPath,
    removing: pins[0],
  });

  assert.equal(review.target.scopeLabel, `project: alpha${sep}checkout`);
  assert.equal(review.target.fullProjectPath, neighborPath);
  assert.equal(review.session.scopeLabel, `project: nested${sep}checkout`);
  assert.equal(review.session.project, survivingPath);

  assert.equal(review.belts.length, 1);
  assert.equal(review.belts[0].belt, "ship");
  assert.equal(review.belts[0].remainsPinned, true);
  assert.equal(review.belts[0].remainingEverySession, true);
  assert.deepEqual(review.belts[0].everySessionCoverage, {
    kind: "every-session",
    project: null,
    scopeLabel: "every session",
  });
  assert.deepEqual(review.belts[0].remainingProjectScopes, [
    {
      kind: "project",
      identity: {
        agent: "codex",
        project: survivingPath,
        scopeKind: "project",
      },
      agent: "codex",
      project: survivingPath,
      fullProjectPath: survivingPath,
      scopeLabel: `project: nested${sep}checkout`,
      labelAfterRemoval: "project: checkout",
    },
  ]);

  assert.deepEqual(review.labelChanges, [
    {
      pin: { belt: "ship", agent: "codex", project: survivingPath },
      identity: {
        agent: "codex",
        project: survivingPath,
        scopeKind: "project",
      },
      agent: "codex",
      belt: "ship",
      fullProjectPath: survivingPath,
      previousLabel: `project: nested${sep}checkout`,
      nextLabel: "project: checkout",
    },
  ]);
});

test("shows remaining every-session coverage separately when removing a project pin", async () => {
  const namedEverySession = projectPath("workspace", "every session");
  const pins = [
    { belt: "shared", agent: "codex", project: null },
    { belt: "shared", agent: "codex", project: namedEverySession },
  ];

  const review = await reviewPinScopeNamesakeRemoval({
    pins,
    agent: "codex",
    project: namedEverySession,
    removing: pins[1],
  });

  assert.equal(review.target.scopeLabel, "project: every session");
  assert.equal(review.target.fullProjectPath, namedEverySession);
  assert.deepEqual(review.preview.currentBelts, ["shared"]);
  assert.deepEqual(review.preview.nextSessionBelts, ["shared"]);
  assert.deepEqual(review.belts, [
    {
      belt: "shared",
      remainsPinned: true,
      remainingEverySession: true,
      everySessionCoverage: {
        kind: "every-session",
        project: null,
        scopeLabel: "every session",
      },
      remainingProjectScopes: [],
    },
  ]);
});

test("handles removing an absent pin without changing labels or supplied records", async () => {
  const existingPath = projectPath("workspace", "only", "app");
  const missingPath = projectPath("workspace", "other", "app");
  const pins = [{ belt: "core", agent: "codex", project: existingPath }];
  const snapshot = structuredClone(pins);

  const review = await reviewPinScopeNamesakeRemoval({
    pins,
    agent: "codex",
    project: existingPath,
    removing: { belt: "core", agent: "codex", project: missingPath },
  });

  assert.equal(review.target.presentInSuppliedPins, false);
  assert.equal(review.target.fullProjectPath, missingPath);
  assert.equal(review.target.scopeLabel, `project: ${missingPath}`);
  assert.deepEqual(review.labelChanges, []);
  assert.deepEqual(review.preview.currentBelts, ["core"]);
  assert.deepEqual(review.preview.nextSessionBelts, ["core"]);
  assert.deepEqual(pins, snapshot);
});
