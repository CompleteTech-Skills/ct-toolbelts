import test from "node:test";
import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import { reviewPinScopeNamesakeRemoval } from "../packages/picker/src/pin-scope-namesake-projects.ts";

const projectPath = (...parts) => resolve(sep, ...parts);

function makeScenario() {
  const alphaPath = projectPath("org", "alpha", "packages", "api", "service");
  const betaPath = projectPath("org", "beta", "packages", "api", "service");
  const otherPath = projectPath("org", "gamma", "renamed", "worker");
  const pins = [
    { belt: "review", agent: "codex", project: alphaPath },
    { belt: "review", agent: "codex", project: betaPath },
    { belt: "review", agent: "codex", project: null },
    { belt: "review", agent: "pi", project: betaPath },
  ];
  return {
    alphaPath,
    betaPath,
    otherPath,
    input: {
      pins,
      agent: "codex",
      project: alphaPath,
      removing: pins[0],
    },
  };
}

test("keeps a pending removal review tied to the snapshot taken at call time", async () => {
  const { alphaPath, betaPath, otherPath, input } = makeScenario();
  const baseline = makeScenario().input;

  const expected = await reviewPinScopeNamesakeRemoval(baseline);
  const pending = reviewPinScopeNamesakeRemoval(input);

  // Mutate the caller's input before the preview resolves:
  // change a project, mutate and replace the target, switch agents,
  // change the current session, and reorder the pins list.
  input.pins[0].project = otherPath;
  input.pins[1].project = projectPath("org", "delta", "other", "app");
  input.removing = input.pins[3];
  input.agent = "pi";
  input.project = otherPath;
  input.pins.reverse();

  const review = await pending;

  const alphaLabel = `project: alpha${sep}packages${sep}api${sep}service`;
  const betaLabel = `project: beta${sep}packages${sep}api${sep}service`;

  // Full result matches the unchanged baseline.
  assert.deepEqual(review, expected);

  // Explicit checks across paths, short labels, effective memberships, and coverage.
  assert.equal(review.target.agent, "codex");
  assert.equal(review.target.belt, "review");
  assert.equal(review.target.fullProjectPath, alphaPath);
  assert.equal(review.target.scopeLabel, alphaLabel);
  assert.equal(review.target.presentInSuppliedPins, true);

  assert.equal(review.session.agent, "codex");
  assert.equal(review.session.project, alphaPath);
  assert.equal(review.session.scopeLabel, alphaLabel);

  assert.deepEqual(review.preview.currentBelts, ["review"]);
  assert.deepEqual(review.preview.nextSessionBelts, ["review"]);
  assert.deepEqual(review.belts, [
    {
      belt: "review",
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

  assert.deepEqual(
    review.beforeLabels.map((row) => ({
      agent: row.agent,
      belt: row.belt,
      fullProjectPath: row.fullProjectPath,
      scopeLabel: row.scopeLabel,
    })),
    [
      {
        agent: "codex",
        belt: "review",
        fullProjectPath: alphaPath,
        scopeLabel: alphaLabel,
      },
      {
        agent: "codex",
        belt: "review",
        fullProjectPath: betaPath,
        scopeLabel: betaLabel,
      },
      {
        agent: "codex",
        belt: "review",
        fullProjectPath: null,
        scopeLabel: "every session",
      },
      {
        agent: "pi",
        belt: "review",
        fullProjectPath: betaPath,
        scopeLabel: betaLabel,
      },
    ],
  );

  assert.deepEqual(review.labelChanges, [
    {
      pin: { belt: "review", agent: "codex", project: betaPath },
      identity: { agent: "codex", project: betaPath, scopeKind: "project" },
      agent: "codex",
      belt: "review",
      fullProjectPath: betaPath,
      previousLabel: betaLabel,
      nextLabel: "project: service",
    },
    {
      pin: { belt: "review", agent: "pi", project: betaPath },
      identity: { agent: "pi", project: betaPath, scopeKind: "project" },
      agent: "pi",
      belt: "review",
      fullProjectPath: betaPath,
      previousLabel: betaLabel,
      nextLabel: "project: service",
    },
  ]);

  assert.deepEqual(review.unaffectedAgents, [
    {
      pin: { belt: "review", agent: "pi", project: betaPath },
      identity: { agent: "pi", project: betaPath, scopeKind: "project" },
      agent: "pi",
      belt: "review",
      scopeLabel: betaLabel,
      labelAfterRemoval: "project: service",
      fullProjectPath: betaPath,
    },
  ]);

  // A subsequent review reflects the edits.
  const mutatedReview = await reviewPinScopeNamesakeRemoval(input);
  assert.equal(mutatedReview.session.agent, "pi");
  assert.equal(mutatedReview.session.project, otherPath);
  assert.equal(mutatedReview.target.agent, "pi");
  assert.equal(mutatedReview.target.fullProjectPath, betaPath);
  assert.equal(mutatedReview.target.presentInSuppliedPins, true);
  assert.equal(mutatedReview.preview.currentBelts.length, 0);
  assert.equal(mutatedReview.preview.nextSessionBelts.length, 0);
  assert.deepEqual(mutatedReview.labelChanges, []);
  assert.equal(mutatedReview.unaffectedAgents.length, 3);
});

test("copies target values when removing is also an element of pins", async () => {
  const { alphaPath, betaPath, otherPath, input } = makeScenario();
  const baseline = makeScenario().input;

  assert.equal(input.removing, input.pins[0]);

  const expected = await reviewPinScopeNamesakeRemoval(baseline);
  const pending = reviewPinScopeNamesakeRemoval(input);

  // Mutate the shared element in place without replacing input.removing.
  input.pins[0].belt = "other-belt";
  input.pins[0].agent = "pi";
  input.pins[0].project = otherPath;

  const review = await pending;
  assert.deepEqual(review, expected);
  assert.equal(review.target.belt, "review");
  assert.equal(review.target.agent, "codex");
  assert.equal(review.target.fullProjectPath, alphaPath);
  assert.equal(review.target.presentInSuppliedPins, true);
  assert.equal(
    review.beforeLabels.some((row) => row.fullProjectPath === betaPath),
    true,
  );
});
