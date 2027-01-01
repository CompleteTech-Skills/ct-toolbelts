import assert from "node:assert/strict";
import test from "node:test";
import { createRoundSaveCoordinator } from "../packages/core/src/round-save-coordinator.ts";
import {
  addedItems,
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

function fakeEventStore() {
  const events = [];
  let round = 1;
  let tick = 0;

  return {
    async record(input) {
      const time = new Date(
        Date.UTC(2026, 11, 30, 12, 0, tick++),
      ).toISOString();
      const stored = Object.freeze({
        ...input,
        ...(input.item ? { item: Object.freeze({ ...input.item }) } : {}),
        time,
        round,
      });
      events.push(stored);
      if (input.type === "round-end") {
        round++;
      }
      return stored;
    },
    list() {
      return Object.freeze([...events]);
    },
  };
}

function fakeCacheFile() {
  let content;
  let lock = Promise.resolve();

  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
    async withLock(action) {
      const previous = lock;
      let release;
      lock = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };
}

function makeCandidate(ref) {
  if (ref.kind === "skill") {
    const name = ref.id.slice("skill:".length);
    return {
      ref,
      item: {
        kind: "skill",
        name,
        repo: "github.com/example/skills",
        path: `skills/${name}`,
        commit: "a".repeat(40),
      },
    };
  }
  const name = ref.id.slice("tool:example-tools/".length);
  return {
    ref,
    item: {
      kind: "tool",
      server: "example-tools",
      package: "npm:@example/tools@1.0.0",
      tools: [{ name, fingerprint: `sha256:${"b".repeat(64)}` }],
    },
  };
}

function itemKey(ref) {
  return `${ref.kind}\0${ref.id}`;
}

function sortRefs(refs) {
  return [...refs].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    return 0;
  });
}

function createHarness({
  project,
  memory,
  beltItems,
  candidates,
  answer = { choice: "not-now" },
}) {
  const events = fakeEventStore();
  const offered = [];
  const answers = [];
  let saves = 0;

  const coordinator = createRoundSaveCoordinator({
    project,
    events,
    memory,
    beltItems: () => beltItems,
    candidates: () => candidates,
    present(question, eligibleItems) {
      offered.push({
        items: eligibleItems.map((ref) => ({ kind: ref.kind, id: ref.id })),
        questionItems: question.items.map((entry) => ({
          kind: entry.ref.kind,
          id: entry.ref.id,
        })),
      });
      return answer;
    },
    onAnswer(_question, response) {
      answers.push(response);
      if (
        response &&
        typeof response === "object" &&
        response.choice === "save"
      ) {
        saves++;
      }
    },
  });

  async function endRoundAndCheck(expectedAdded, label) {
    const promptsBefore = offered.length;
    await coordinator.record({ type: "round-end" });
    const currentAdded = addedItems(events.list(), beltItems);
    assert.deepEqual(
      currentAdded,
      sortRefs(expectedAdded),
      `${label}: current individually added candidates mismatch`,
    );

    const promptsAfter = offered.length;
    if (promptsAfter > promptsBefore) {
      assert.equal(
        promptsAfter - promptsBefore,
        1,
        `${label}: expected at most one prompt per round`,
      );
      const latest = offered.at(-1);
      assert.deepEqual(
        sortRefs(latest.items),
        currentAdded,
        `${label}: offered references must match individually added candidates`,
      );
      assert.deepEqual(
        sortRefs(latest.questionItems),
        currentAdded,
        `${label}: question item references must match individually added candidates`,
      );
      for (const ref of latest.items) {
        assert.ok(
          !beltItems.some((member) => itemKey(member) === itemKey(ref)),
          `${label}: belt member ${ref.kind}:${ref.id} must not be offered`,
        );
      }
      return { prompted: true, offered: latest.items };
    }
    return { prompted: false, offered: null };
  }

  return {
    events,
    coordinator,
    offered,
    answers,
    get saves() {
      return saves;
    },
    endRoundAndCheck,
  };
}

const stay = { kind: "skill", id: "skill:stay" };
const alpha = { kind: "skill", id: "skill:alpha" };
const beta = { kind: "tool", id: "tool:example-tools/beta" };
const beltMember = { kind: "skill", id: "skill:belt-member" };
const allCandidates = [stay, alpha, beta, beltMember].map(makeCandidate);
const beltItems = [beltMember];

test("manual additions followed by unload and automatic return never re-ask an identical set", async () => {
  const project = "synthetic-cause-reversal-forward";
  const memory = openSaveMemory(fakeCacheFile());
  const harness = createHarness({
    project,
    memory,
    beltItems,
    candidates: allCandidates,
  });

  // Round 1: manual stay + alpha plus a belt member (too early to ask).
  await harness.coordinator.record({ type: "load", item: stay, cause: "user" });
  await harness.coordinator.record({
    type: "load",
    item: alpha,
    cause: "user",
  });
  await harness.coordinator.record({
    type: "load",
    item: beltMember,
    cause: "user",
  });
  const r1 = await harness.endRoundAndCheck([alpha, stay], "forward r1");
  assert.equal(r1.prompted, false);

  // Round 2: manual beta completes the 3-item eligible set.
  await harness.coordinator.record({ type: "load", item: beta, cause: "user" });
  const r2 = await harness.endRoundAndCheck([alpha, stay, beta], "forward r2");
  assert.equal(r2.prompted, true);

  // Round 3: unload beta and return it automatically; set shrinks to [alpha, stay].
  await harness.coordinator.record({ type: "unload", item: beta });
  await harness.coordinator.record({
    type: "load",
    item: beta,
    cause: "automatic",
  });
  const r3 = await harness.endRoundAndCheck([alpha, stay], "forward r3");
  assert.equal(r3.prompted, true);

  // Round 4: unload beta and manually add it back; identical 3-item set must not re-ask.
  await harness.coordinator.record({ type: "unload", item: beta });
  await harness.coordinator.record({ type: "load", item: beta, cause: "user" });
  const r4 = await harness.endRoundAndCheck([alpha, stay, beta], "forward r4");
  assert.equal(r4.prompted, false);
  const decision4 = await memory.shouldAsk({
    project,
    events: harness.events.list(),
    beltItems,
  });
  assert.equal(decision4.reason, "already-asked");
  assert.deepEqual(decision4.items, sortRefs([alpha, stay, beta]));

  // Round 5: redundant automatic load without unload does not alter the eligible set or re-ask.
  await harness.coordinator.record({
    type: "load",
    item: alpha,
    cause: "automatic",
  });
  const r5 = await harness.endRoundAndCheck([alpha, stay, beta], "forward r5");
  assert.equal(r5.prompted, false);

  // Round 6: unload alpha, automatic return (shrinks to [stay, beta] -> new set), then manual return.
  await harness.coordinator.record({ type: "unload", item: alpha });
  await harness.coordinator.record({
    type: "load",
    item: alpha,
    cause: "automatic",
  });
  const r6 = await harness.endRoundAndCheck([stay, beta], "forward r6");
  assert.equal(r6.prompted, true);

  await harness.coordinator.record({ type: "unload", item: alpha });
  await harness.coordinator.record({
    type: "load",
    item: alpha,
    cause: "user",
  });
  const r7 = await harness.endRoundAndCheck([alpha, stay, beta], "forward r7");
  assert.equal(r7.prompted, false);

  assert.equal(harness.offered.length, 3);
  assert.equal(harness.saves, 0);
});

test("reverse order (automatic return first, then manual additions) yields identical sets without duplicate prompts", async () => {
  const project = "synthetic-cause-reversal-reverse";
  const memory = openSaveMemory(fakeCacheFile());
  const harness = createHarness({
    project,
    memory,
    beltItems,
    candidates: allCandidates,
  });

  // Round 1: stay is manually loaded and never leaves; alpha and beta arrive automatically.
  await harness.coordinator.record({ type: "load", item: stay, cause: "user" });
  await harness.coordinator.record({
    type: "load",
    item: alpha,
    cause: "automatic",
  });
  await harness.coordinator.record({
    type: "load",
    item: beta,
    cause: "automatic",
  });
  await harness.coordinator.record({
    type: "load",
    item: beltMember,
    cause: "user",
  });
  const r1 = await harness.endRoundAndCheck([stay], "reverse r1");
  assert.equal(r1.prompted, false);

  // Round 2: still only one individually added item.
  const r2 = await harness.endRoundAndCheck([stay], "reverse r2");
  assert.equal(r2.prompted, false);
  const d2 = await memory.shouldAsk({
    project,
    events: harness.events.list(),
    beltItems,
  });
  assert.equal(d2.reason, "too-few");

  // Round 3: unload alpha and re-add manually -> [alpha, stay].
  await harness.coordinator.record({ type: "unload", item: alpha });
  await harness.coordinator.record({
    type: "load",
    item: alpha,
    cause: "user",
  });
  const r3 = await harness.endRoundAndCheck([alpha, stay], "reverse r3");
  assert.equal(r3.prompted, true);

  // Round 4: unload beta and re-add manually -> [alpha, stay, beta].
  await harness.coordinator.record({ type: "unload", item: beta });
  await harness.coordinator.record({ type: "load", item: beta, cause: "user" });
  const r4 = await harness.endRoundAndCheck([alpha, stay, beta], "reverse r4");
  assert.equal(r4.prompted, true);

  // Round 5: unload beta, automatic return -> [alpha, stay] (already asked).
  await harness.coordinator.record({ type: "unload", item: beta });
  await harness.coordinator.record({
    type: "load",
    item: beta,
    cause: "automatic",
  });
  const r5 = await harness.endRoundAndCheck([alpha, stay], "reverse r5");
  assert.equal(r5.prompted, false);
  const d5 = await memory.shouldAsk({
    project,
    events: harness.events.list(),
    beltItems,
  });
  assert.equal(d5.reason, "already-asked");

  // Round 6: unload beta, manual return -> [alpha, stay, beta] (already asked).
  await harness.coordinator.record({ type: "unload", item: beta });
  await harness.coordinator.record({ type: "load", item: beta, cause: "user" });
  const r6 = await harness.endRoundAndCheck([alpha, stay, beta], "reverse r6");
  assert.equal(r6.prompted, false);
  const d6 = await memory.shouldAsk({
    project,
    events: harness.events.list(),
    beltItems,
  });
  assert.equal(d6.reason, "already-asked");

  assert.equal(harness.offered.length, 2);
  assert.equal(harness.saves, 0);
});

test("already-asked set is never prompted again when reconstructed across cause reversals in a new session", async () => {
  const project = "synthetic-cause-reversal-already-asked";
  const cache = fakeCacheFile();
  const memory = openSaveMemory(cache);

  // Mark the 3-item set as already asked before replaying cause reversals.
  await memory.markAsked(project, [beta, alpha, stay]);
  assert.equal(
    setKey([alpha, stay, beta]),
    setKey([beta, stay, alpha]),
    "set key must be order-independent",
  );

  // Session A: manual additions -> unload -> automatic return -> unload -> manual return.
  const forward = createHarness({
    project,
    memory: openSaveMemory(cache),
    beltItems,
    candidates: allCandidates,
  });
  await forward.coordinator.record({ type: "load", item: stay, cause: "user" });
  await forward.coordinator.record({
    type: "load",
    item: alpha,
    cause: "user",
  });
  await forward.coordinator.record({ type: "load", item: beta, cause: "user" });
  await forward.coordinator.record({
    type: "load",
    item: beltMember,
    cause: "user",
  });
  assert.equal(
    (await forward.endRoundAndCheck([alpha, stay, beta], "pre-asked f1"))
      .prompted,
    false,
  );
  assert.equal(
    (await forward.endRoundAndCheck([alpha, stay, beta], "pre-asked f2"))
      .prompted,
    false,
  );
  assert.equal(
    (
      await memory.shouldAsk({
        project,
        events: forward.events.list(),
        beltItems,
      })
    ).reason,
    "already-asked",
  );

  await forward.coordinator.record({ type: "unload", item: alpha });
  await forward.coordinator.record({
    type: "load",
    item: alpha,
    cause: "automatic",
  });
  await forward.coordinator.record({ type: "unload", item: alpha });
  await forward.coordinator.record({
    type: "load",
    item: alpha,
    cause: "user",
  });
  assert.equal(
    (await forward.endRoundAndCheck([alpha, stay, beta], "pre-asked f3"))
      .prompted,
    false,
  );
  assert.equal(forward.offered.length, 0);
  assert.equal(forward.saves, 0);

  // Session B: reverse order (automatic first, then unload and manual additions).
  const reverse = createHarness({
    project,
    memory: openSaveMemory(cache),
    beltItems,
    candidates: allCandidates,
  });
  await reverse.coordinator.record({ type: "load", item: stay, cause: "user" });
  await reverse.coordinator.record({
    type: "load",
    item: alpha,
    cause: "automatic",
  });
  await reverse.coordinator.record({
    type: "load",
    item: beta,
    cause: "automatic",
  });
  await reverse.coordinator.record({
    type: "load",
    item: beltMember,
    cause: "user",
  });
  assert.equal(
    (await reverse.endRoundAndCheck([stay], "pre-asked r1")).prompted,
    false,
  );
  await reverse.coordinator.record({ type: "unload", item: alpha });
  await reverse.coordinator.record({
    type: "load",
    item: alpha,
    cause: "user",
  });
  await reverse.coordinator.record({ type: "unload", item: beta });
  await reverse.coordinator.record({ type: "load", item: beta, cause: "user" });
  assert.equal(
    (await reverse.endRoundAndCheck([alpha, stay, beta], "pre-asked r2"))
      .prompted,
    false,
  );
  assert.equal(
    (
      await memory.shouldAsk({
        project,
        events: reverse.events.list(),
        beltItems,
      })
    ).reason,
    "already-asked",
  );
  assert.equal(reverse.offered.length, 0);
  assert.equal(reverse.saves, 0);
});

test("project opt-out suppresses prompts across both cause-reversal orders", async () => {
  const project = "synthetic-cause-reversal-opt-out";
  const cache = fakeCacheFile();
  const memory = openSaveMemory(cache);

  const first = createHarness({
    project,
    memory,
    beltItems,
    candidates: allCandidates,
    answer: { choice: "never-in-project" },
  });

  await first.coordinator.record({ type: "load", item: stay, cause: "user" });
  await first.coordinator.record({ type: "load", item: alpha, cause: "user" });
  await first.coordinator.record({
    type: "load",
    item: beltMember,
    cause: "user",
  });
  assert.equal(
    (await first.endRoundAndCheck([alpha, stay], "opt-out r1")).prompted,
    false,
  );
  assert.equal(
    (await first.endRoundAndCheck([alpha, stay], "opt-out r2")).prompted,
    true,
  );
  assert.deepEqual(first.answers, [{ choice: "never-in-project" }]);

  // Add beta and reverse causes for alpha and beta: opted-out project must stay silent.
  await first.coordinator.record({ type: "load", item: beta, cause: "user" });
  assert.equal(
    (await first.endRoundAndCheck([alpha, stay, beta], "opt-out r3")).prompted,
    false,
  );
  await first.coordinator.record({ type: "unload", item: beta });
  await first.coordinator.record({
    type: "load",
    item: beta,
    cause: "automatic",
  });
  assert.equal(
    (await first.endRoundAndCheck([alpha, stay], "opt-out r4")).prompted,
    false,
  );
  assert.equal(
    (
      await memory.shouldAsk({
        project,
        events: first.events.list(),
        beltItems,
      })
    ).reason,
    "opted-out",
  );
  assert.equal(first.offered.length, 1);
  assert.equal(first.saves, 0);

  // New session in the same opted-out project replaying reverse order stays silent.
  const second = createHarness({
    project,
    memory: openSaveMemory(cache),
    beltItems,
    candidates: allCandidates,
  });
  await second.coordinator.record({ type: "load", item: stay, cause: "user" });
  await second.coordinator.record({
    type: "load",
    item: beta,
    cause: "automatic",
  });
  await second.coordinator.record({ type: "unload", item: beta });
  await second.coordinator.record({ type: "load", item: beta, cause: "user" });
  assert.equal(
    (await second.endRoundAndCheck([stay, beta], "opt-out s2 r1")).prompted,
    false,
  );
  assert.equal(
    (await second.endRoundAndCheck([stay, beta], "opt-out s2 r2")).prompted,
    false,
  );
  assert.equal(
    (
      await memory.shouldAsk({
        project,
        events: second.events.list(),
        beltItems,
      })
    ).reason,
    "opted-out",
  );
  assert.equal(second.offered.length, 0);
  assert.equal(second.saves, 0);
});
