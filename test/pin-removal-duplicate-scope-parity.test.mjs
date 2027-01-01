import test from "node:test";
import assert from "node:assert/strict";
import { join, resolve, sep } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { previewPinRemovalEffective } from "../packages/picker/src/pin-removal-effective-preview.ts";
import { previewPinRemovalSequence } from "../packages/picker/src/pin-removal-sequence-preview.ts";

const projectA = resolve("/workspace/project-a");
const projectB = resolve("/workspace/project-b");
const projectADot = join(projectA, ".");
const projectASubParent = join(projectA, "nested", "..");
const projectATrailing = `${projectA}${sep}`;

function normalizePin(pin) {
  return {
    belt: pin.belt,
    agent: pin.agent,
    project: pin.project === null ? null : resolve(pin.project),
  };
}

function sameProject(left, right) {
  if (left === null || right === null) return left === right;
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function memoryPinStore(initialPins) {
  let raw = JSON.stringify({ format: 1, pins: initialPins });
  return openPinStore({
    async read() {
      return raw;
    },
    async replace(next) {
      raw = next;
    },
  });
}

async function assertEffectiveMatchesStoreAndSequence({
  pins,
  removing,
  contexts,
  agents,
  projects,
}) {
  const pinsBefore = structuredClone(pins);
  const removingBefore = structuredClone(removing);
  const contextsBefore = structuredClone(contexts);

  const preview = previewPinRemovalEffective({ pins, removing, contexts });

  assert.deepEqual(pins, pinsBefore, "pins input must remain unchanged");
  assert.deepEqual(
    removing,
    removingBefore,
    "removing input must remain unchanged",
  );
  assert.deepEqual(
    contexts,
    contextsBefore,
    "contexts input must remain unchanged",
  );

  const liveStore = memoryPinStore(pins);
  const beforeSessions = new Map();
  for (const ctx of contexts) {
    beforeSessions.set(ctx, await liveStore.forSession(ctx.agent, ctx.project));
  }
  const removed = await liveStore.unpin(removing);
  const afterPins = await liveStore.list();
  const afterSessions = new Map();
  for (const ctx of contexts) {
    afterSessions.set(ctx, await liveStore.forSession(ctx.agent, ctx.project));
  }

  assert.deepEqual(preview.remainingPins.map(normalizePin), afterPins);
  assert.deepEqual(
    preview.unaffectedAgentPins.map(normalizePin),
    afterPins.filter((pin) => pin.agent !== removing.agent),
  );

  const sequenceStore = memoryPinStore(pins);
  const sequence = await previewPinRemovalSequence({
    store: sequenceStore,
    belt: removing.belt,
    agents,
    projects,
    removals: [removing],
  });

  assert.equal(sequence.steps.length, 1);
  assert.equal(sequence.steps[0].removed, removed);

  const expectedLost = [];
  for (const ctxPreview of preview.contexts) {
    const ctx = contexts.find(
      (candidate) =>
        candidate.agent === ctxPreview.agent &&
        candidate.project === ctxPreview.project,
    );
    const before = beforeSessions.get(ctx);
    const after = afterSessions.get(ctx);
    const afterSet = new Set(after);
    const expectedNoLonger = before.filter((belt) => !afterSet.has(belt));

    assert.deepEqual(ctxPreview.currentBelts, before);
    assert.deepEqual(ctxPreview.nextSessionBelts, after);
    assert.deepEqual(ctxPreview.noLongerStarts, expectedNoLonger);

    if (expectedNoLonger.includes(removing.belt)) {
      expectedLost.push({
        agent: ctx.agent,
        project: ctx.project === null ? null : resolve(ctx.project),
      });
    }

    const seqSession = sequence.sessions.find(
      (session) =>
        session.agent === ctx.agent &&
        sameProject(session.project, ctx.project),
    );
    assert.ok(seqSession, "sequence must include context session");
    assert.equal(seqSession.initiallyAvailable, before.includes(removing.belt));
    assert.equal(seqSession.steps[1].available, after.includes(removing.belt));

    const seqCoverage = sequence.finalCoverage.find(
      (entry) =>
        entry.agent === ctx.agent && sameProject(entry.project, ctx.project),
    );
    assert.ok(seqCoverage, "sequence must include final coverage");
    assert.deepEqual(seqCoverage.belts, after);
  }

  for (const lost of expectedLost) {
    assert.ok(
      sequence.steps[0].lostSessions.some(
        (entry) =>
          entry.agent === lost.agent &&
          sameProject(entry.project, lost.project),
      ),
      "sequence lostSessions must contain every context that lost the belt",
    );
  }
  assert.equal(sequence.steps[0].lostSessions.length, expectedLost.length);
  assert.equal(sequence.steps[0].redundant, expectedLost.length === 0);

  return { preview, removed, sequence };
}

test("removes all repeated exact rows for project and global scopes", async () => {
  const pins = [
    { belt: "alpha", agent: "codex", project: projectA },
    { belt: "keep-first", agent: "codex", project: projectA },
    { belt: "alpha", agent: "codex", project: projectA },
    { belt: "alpha", agent: "pi", project: projectA },
    { belt: "keep-global", agent: "codex", project: null },
  ];
  const contexts = [
    { agent: "codex", project: projectA },
    { agent: "codex", project: projectB },
    { agent: "codex", project: null },
    { agent: "pi", project: projectA },
  ];

  const { preview, removed } = await assertEffectiveMatchesStoreAndSequence({
    pins,
    removing: { belt: "alpha", agent: "codex", project: projectA },
    contexts,
    agents: ["codex", "pi"],
    projects: [projectA, projectB],
  });

  assert.equal(removed, true);
  assert.deepEqual(preview.remainingPins, [
    { belt: "keep-first", agent: "codex", project: projectA },
    { belt: "alpha", agent: "pi", project: projectA },
    { belt: "keep-global", agent: "codex", project: null },
  ]);
  assert.deepEqual(preview.contexts[0].noLongerStarts, ["alpha"]);
  assert.deepEqual(preview.contexts[0].nextSessionBelts, [
    "keep-first",
    "keep-global",
  ]);
  assert.deepEqual(preview.contexts[3].nextSessionBelts, ["alpha"]);
});

test("removes all equivalent absolute project path spellings together", async () => {
  const pins = [
    { belt: "dup", agent: "codex", project: projectA },
    { belt: "other", agent: "codex", project: projectB },
    { belt: "dup", agent: "codex", project: projectADot },
    { belt: "dup", agent: "codex", project: projectASubParent },
    { belt: "dup", agent: "codex", project: projectATrailing },
    { belt: "dup", agent: "claude-code", project: projectASubParent },
  ];
  const contexts = [
    { agent: "codex", project: projectA },
    { agent: "codex", project: projectB },
    { agent: "codex", project: null },
    { agent: "claude-code", project: projectA },
  ];

  const { preview, removed } = await assertEffectiveMatchesStoreAndSequence({
    pins,
    removing: { belt: "dup", agent: "codex", project: projectASubParent },
    contexts,
    agents: ["codex", "claude-code"],
    projects: [projectA, projectB],
  });

  assert.equal(removed, true);
  assert.deepEqual(preview.remainingPins, [
    { belt: "other", agent: "codex", project: projectB },
    { belt: "dup", agent: "claude-code", project: projectASubParent },
  ]);
  assert.deepEqual(preview.contexts[0].noLongerStarts, ["dup"]);
  assert.deepEqual(preview.contexts[0].nextSessionBelts, []);
  assert.deepEqual(preview.contexts[3].nextSessionBelts, ["dup"]);
});

test("overlapping global and project duplicates check both directions of redundant coverage", async () => {
  const basePins = [
    { belt: "shared", agent: "codex", project: projectA },
    { belt: "keep", agent: "codex", project: null },
    { belt: "shared", agent: "codex", project: null },
    { belt: "shared", agent: "codex", project: projectADot },
    { belt: "shared", agent: "codex", project: null },
    { belt: "shared", agent: "pi", project: null },
  ];
  const contexts = [
    { agent: "codex", project: projectA },
    { agent: "codex", project: projectB },
    { agent: "codex", project: null },
    { agent: "pi", project: null },
  ];

  // Direction 1: removing duplicated project pins leaves global coverage intact everywhere.
  const removeProject = await assertEffectiveMatchesStoreAndSequence({
    pins: basePins,
    removing: { belt: "shared", agent: "codex", project: projectA },
    contexts,
    agents: ["codex", "pi"],
    projects: [projectA, projectB],
  });
  assert.equal(removeProject.removed, true);
  assert.equal(removeProject.sequence.steps[0].redundant, true);
  assert.deepEqual(removeProject.preview.contexts[0].nextSessionBelts, [
    "keep",
    "shared",
  ]);
  assert.deepEqual(removeProject.preview.contexts[0].noLongerStarts, []);
  assert.deepEqual(removeProject.preview.contexts[2].nextSessionBelts, [
    "keep",
    "shared",
  ]);

  // Direction 2: removing duplicated global pins keeps projectA covered, drops projectB and projectless.
  const removeGlobal = await assertEffectiveMatchesStoreAndSequence({
    pins: basePins,
    removing: { belt: "shared", agent: "codex", project: null },
    contexts,
    agents: ["codex", "pi"],
    projects: [projectA, projectB],
  });
  assert.equal(removeGlobal.removed, true);
  assert.equal(removeGlobal.sequence.steps[0].redundant, false);
  assert.deepEqual(removeGlobal.preview.contexts[0].nextSessionBelts, [
    "shared",
    "keep",
  ]);
  assert.deepEqual(removeGlobal.preview.contexts[0].noLongerStarts, []);
  assert.deepEqual(removeGlobal.preview.contexts[1].noLongerStarts, ["shared"]);
  assert.deepEqual(removeGlobal.preview.contexts[2].noLongerStarts, ["shared"]);
  assert.deepEqual(removeGlobal.preview.contexts[3].nextSessionBelts, [
    "shared",
  ]);
});

test("projectless sessions lose belt when all duplicated global rows are removed", async () => {
  const pins = [
    { belt: "global-only", agent: "codex", project: null },
    { belt: "tail", agent: "codex", project: null },
    { belt: "global-only", agent: "codex", project: null },
    { belt: "global-only", agent: "antigravity", project: null },
  ];
  const contexts = [
    { agent: "codex", project: null },
    { agent: "codex", project: projectA },
    { agent: "antigravity", project: null },
  ];

  const { preview, removed } = await assertEffectiveMatchesStoreAndSequence({
    pins,
    removing: { belt: "global-only", agent: "codex", project: null },
    contexts,
    agents: ["codex", "antigravity"],
    projects: [projectA],
  });

  assert.equal(removed, true);
  assert.deepEqual(preview.contexts[0], {
    agent: "codex",
    project: null,
    currentBelts: ["global-only", "tail"],
    nextSessionBelts: ["tail"],
    noLongerStarts: ["global-only"],
  });
  assert.deepEqual(preview.contexts[1].noLongerStarts, ["global-only"]);
  assert.deepEqual(preview.contexts[2].nextSessionBelts, ["global-only"]);
});

test("already absent selection is a no-op with duplicate rows untouched", async () => {
  const pins = [
    { belt: "keep", agent: "codex", project: projectA },
    { belt: "keep", agent: "codex", project: projectA },
    { belt: "other", agent: "pi", project: null },
  ];
  const contexts = [
    { agent: "codex", project: projectA },
    { agent: "codex", project: null },
    { agent: "pi", project: null },
  ];

  const { preview, removed } = await assertEffectiveMatchesStoreAndSequence({
    pins,
    removing: { belt: "absent", agent: "codex", project: projectA },
    contexts,
    agents: ["codex", "pi"],
    projects: [projectA],
  });

  assert.equal(removed, false);
  assert.deepEqual(preview.remainingPins, pins);
  assert.deepEqual(preview.contexts[0].nextSessionBelts, ["keep"]);
  assert.deepEqual(preview.contexts[0].noLongerStarts, []);
  assert.deepEqual(preview.contexts[2].nextSessionBelts, ["other"]);
});
