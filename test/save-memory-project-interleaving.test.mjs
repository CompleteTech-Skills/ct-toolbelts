import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  openSaveMemory,
  setKey,
} from "../packages/core/src/save-question-timing.ts";

const PROJECT_PREFIX = "projects/shared-app";

const SKILL_NOTES = Object.freeze({ kind: "skill", id: "skill:notes" });
const SKILL_REVIEW = Object.freeze({ kind: "skill", id: "skill:review" });
const SKILL_AUDIT = Object.freeze({ kind: "skill", id: "skill:audit" });
const SKILL_BUNDLED = Object.freeze({ kind: "skill", id: "skill:bundled" });
const TOOL_DOCS = Object.freeze({ kind: "tool", id: "tool:docs/search" });
const TOOL_LINT = Object.freeze({ kind: "tool", id: "tool:lint/check" });
const BELT_CORE = Object.freeze({ kind: "belt", id: "belt:core" });

const SET_A = Object.freeze([SKILL_NOTES, TOOL_DOCS]);
const SET_A_REVERSED = Object.freeze([TOOL_DOCS, SKILL_NOTES]);
const SET_B = Object.freeze([SKILL_REVIEW, TOOL_LINT]);
const SET_A_PLUS_AUDIT = Object.freeze([SKILL_NOTES, TOOL_DOCS, SKILL_AUDIT]);

function projectHash(project) {
  return createHash("sha256").update(project).digest("hex");
}

function createInMemoryFile(initialText) {
  let content = initialText;
  let reads = 0;
  let writes = 0;
  return {
    async read() {
      reads++;
      return content;
    },
    async replace(next) {
      assert.equal(typeof next, "string");
      writes++;
      content = next;
    },
    snapshot() {
      return content;
    },
    stats() {
      return { reads, writes };
    },
  };
}

function reopenMemory(serialized) {
  const file = createInMemoryFile(serialized);
  return { file, memory: openSaveMemory(file) };
}

function buildEvents(entries, startIso = "2026-12-30T09:00:00.000Z") {
  const start = Date.parse(startIso);
  let round = 1;
  return entries.map((entry, index) => {
    const event = {
      ...entry,
      time: new Date(start + index * 1000).toISOString(),
      round,
    };
    if (entry.type === "round-end") round++;
    return event;
  });
}

test("remembered sets and opt-outs stay isolated across interleaved prefix-sharing projects", async (t) => {
  const projects = [
    {
      name: PROJECT_PREFIX,
      beltItems: [],
      events: buildEvents([
        { type: "load", item: SKILL_NOTES, cause: "user" },
        { type: "load", item: TOOL_DOCS, cause: "user" },
        { type: "round-end" },
        { type: "round-end" },
      ]),
      initialReason: "ask",
      initialItems: SET_A,
    },
    {
      name: `${PROJECT_PREFIX}-alpha`,
      beltItems: [],
      events: buildEvents(
        [
          { type: "load", item: SKILL_NOTES, cause: "user" },
          { type: "use", item: SKILL_NOTES },
          { type: "round-end" },
          { type: "load", item: TOOL_DOCS, cause: "user" },
          { type: "round-end" },
        ],
        "2026-12-30T09:10:00.000Z",
      ),
      initialReason: "ask",
      initialItems: SET_A,
    },
    {
      name: `${PROJECT_PREFIX}-alpha-extra`,
      beltItems: [],
      events: buildEvents(
        [
          { type: "load", item: TOOL_DOCS, cause: "user" },
          { type: "load", item: SKILL_NOTES, cause: "user" },
          { type: "round-end" },
          { type: "round-end" },
          { type: "round-end" },
        ],
        "2026-12-30T09:20:00.000Z",
      ),
      initialReason: "ask",
      initialItems: SET_A,
    },
    {
      name: `${PROJECT_PREFIX}-beta`,
      beltItems: [],
      events: buildEvents(
        [
          { type: "load", item: TOOL_DOCS, cause: "user" },
          { type: "load", item: SKILL_NOTES, cause: "user" },
          { type: "load", item: SKILL_AUDIT, cause: "user" },
          { type: "unload", item: SKILL_AUDIT },
          { type: "round-end" },
          { type: "round-end" },
        ],
        "2026-12-30T09:30:00.000Z",
      ),
      initialReason: "ask",
      initialItems: SET_A,
    },
    {
      name: `${PROJECT_PREFIX}-gamma`,
      beltItems: [SKILL_BUNDLED],
      events: buildEvents(
        [
          { type: "load", item: BELT_CORE, cause: "automatic" },
          { type: "load", item: SKILL_BUNDLED, cause: "user" },
          { type: "load", item: TOOL_LINT, cause: "automatic" },
          { type: "load", item: SKILL_NOTES, cause: "user" },
          { type: "round-end" },
          { type: "round-end" },
          { type: "round-end" },
        ],
        "2026-12-30T09:40:00.000Z",
      ),
      initialReason: "too-few",
      initialItems: [SKILL_NOTES],
    },
    {
      name: `${PROJECT_PREFIX}-delta`,
      beltItems: [],
      events: buildEvents(
        [
          { type: "load", item: SKILL_NOTES, cause: "user" },
          { type: "load", item: TOOL_DOCS, cause: "user" },
          { type: "round-end" },
        ],
        "2026-12-30T09:50:00.000Z",
      ),
      initialReason: "too-early",
      initialItems: SET_A,
    },
  ];

  const byName = new Map(projects.map((entry) => [entry.name, entry]));
  const exactPrefix = byName.get(PROJECT_PREFIX);
  const alpha = byName.get(`${PROJECT_PREFIX}-alpha`);
  const alphaExtra = byName.get(`${PROJECT_PREFIX}-alpha-extra`);
  const beta = byName.get(`${PROJECT_PREFIX}-beta`);
  const gamma = byName.get(`${PROJECT_PREFIX}-gamma`);
  const delta = byName.get(`${PROJECT_PREFIX}-delta`);

  const setBAlphaEvents = buildEvents([
    { type: "load", item: SKILL_REVIEW, cause: "user" },
    { type: "load", item: TOOL_LINT, cause: "user" },
    { type: "round-end" },
    { type: "round-end" },
  ]);
  const setAPlusAuditEvents = buildEvents([
    { type: "load", item: SKILL_NOTES, cause: "user" },
    { type: "load", item: TOOL_DOCS, cause: "user" },
    { type: "load", item: SKILL_AUDIT, cause: "user" },
    { type: "round-end" },
    { type: "round-end" },
  ]);
  const setAReversedEvents = buildEvents([
    { type: "load", item: TOOL_DOCS, cause: "user" },
    { type: "load", item: SKILL_NOTES, cause: "user" },
    { type: "round-end" },
    { type: "round-end" },
  ]);

  let serialized;

  await t.test("initial table decisions before any memory writes", async () => {
    const store = reopenMemory(serialized);
    for (const project of projects) {
      const decision = await store.memory.shouldAsk({
        project: project.name,
        events: project.events,
        beltItems: project.beltItems,
      });
      assert.equal(decision.reason, project.initialReason, project.name);
      assert.equal(decision.ask, project.initialReason === "ask", project.name);
      assert.deepEqual(decision.items, project.initialItems, project.name);
    }
    assert.equal(store.file.snapshot(), undefined);
    assert.equal(store.file.stats().writes, 0);
  });

  await t.test(
    "interleave claimAsk, optOut, and shouldAsk across reopened snapshots",
    async () => {
      // 1. Alpha claims SET_A.
      {
        const store = reopenMemory(serialized);
        assert.equal(
          (
            await store.memory.shouldAsk({
              project: alpha.name,
              events: alpha.events,
              beltItems: alpha.beltItems,
            })
          ).reason,
          "ask",
        );
        assert.deepEqual(await store.memory.claimAsk(alpha.name, SET_A), {
          claimed: true,
        });
        serialized = store.file.snapshot();
      }

      // 2. Beta independently claims the same set given in reverse order.
      {
        const store = reopenMemory(serialized);
        assert.equal(
          (
            await store.memory.shouldAsk({
              project: beta.name,
              events: beta.events,
              beltItems: beta.beltItems,
            })
          ).reason,
          "ask",
        );
        assert.deepEqual(
          await store.memory.claimAsk(beta.name, SET_A_REVERSED),
          { claimed: true },
        );
        serialized = store.file.snapshot();
      }

      // 3. Exact shared prefix opts out before claiming any set.
      {
        const store = reopenMemory(serialized);
        assert.equal(
          (
            await store.memory.shouldAsk({
              project: exactPrefix.name,
              events: exactPrefix.events,
              beltItems: exactPrefix.beltItems,
            })
          ).reason,
          "ask",
        );
        await store.memory.optOut(exactPrefix.name);
        assert.deepEqual(await store.memory.claimAsk(exactPrefix.name, SET_A), {
          claimed: false,
          reason: "opted-out",
        });
        serialized = store.file.snapshot();
      }

      // 4. Alpha still distinguishes already-asked SET_A from unseen sets.
      {
        const store = reopenMemory(serialized);
        assert.equal(
          (
            await store.memory.shouldAsk({
              project: alpha.name,
              events: setAReversedEvents,
              beltItems: [],
            })
          ).reason,
          "already-asked",
        );
        assert.equal(
          (
            await store.memory.shouldAsk({
              project: alpha.name,
              events: setAPlusAuditEvents,
              beltItems: [],
            })
          ).reason,
          "ask",
        );
        assert.equal(
          (
            await store.memory.shouldAsk({
              project: alpha.name,
              events: setBAlphaEvents,
              beltItems: [],
            })
          ).reason,
          "ask",
        );
        serialized = store.file.snapshot();
      }

      // 5. Longer prefix sibling (alpha-extra) opts out too.
      {
        const store = reopenMemory(serialized);
        assert.equal(
          (
            await store.memory.shouldAsk({
              project: alphaExtra.name,
              events: alphaExtra.events,
              beltItems: alphaExtra.beltItems,
            })
          ).reason,
          "ask",
        );
        await store.memory.optOut(alphaExtra.name);
        assert.deepEqual(await store.memory.claimAsk(alphaExtra.name, SET_A), {
          claimed: false,
          reason: "opted-out",
        });
        serialized = store.file.snapshot();
      }

      // 6. Beta claims SET_B while keeping SET_A already-asked.
      {
        const store = reopenMemory(serialized);
        assert.equal(
          (
            await store.memory.shouldAsk({
              project: beta.name,
              events: beta.events,
              beltItems: beta.beltItems,
            })
          ).reason,
          "already-asked",
        );
        assert.equal(
          (
            await store.memory.shouldAsk({
              project: beta.name,
              events: setBAlphaEvents,
              beltItems: [],
            })
          ).reason,
          "ask",
        );
        assert.deepEqual(await store.memory.claimAsk(beta.name, SET_B), {
          claimed: true,
        });
        serialized = store.file.snapshot();
      }

      // 7. Gamma still sees only 1 eligible item (belt member + automatic reload excluded).
      {
        const store = reopenMemory(serialized);
        const decision = await store.memory.shouldAsk({
          project: gamma.name,
          events: gamma.events,
          beltItems: gamma.beltItems,
        });
        assert.deepEqual(decision, {
          ask: false,
          items: [SKILL_NOTES],
          reason: "too-few",
        });
        serialized = store.file.snapshot();
      }

      // 8. Delta still waits for round two despite SET_A claims elsewhere.
      {
        const store = reopenMemory(serialized);
        const decision = await store.memory.shouldAsk({
          project: delta.name,
          events: delta.events,
          beltItems: delta.beltItems,
        });
        assert.deepEqual(decision, {
          ask: false,
          items: SET_A,
          reason: "too-early",
        });
        serialized = store.file.snapshot();
      }
    },
  );

  await t.test(
    "reopened snapshot preserves every project's exact state without leaking names",
    async () => {
      assert.equal(typeof serialized, "string");
      assert.equal(serialized.includes(PROJECT_PREFIX), false);

      const store = reopenMemory(serialized);

      // Alpha: SET_A remembered, SET_A_PLUS_AUDIT and SET_B still unseen.
      assert.equal(
        (
          await store.memory.shouldAsk({
            project: alpha.name,
            events: setAReversedEvents,
            beltItems: [],
          })
        ).reason,
        "already-asked",
      );
      assert.deepEqual(
        await store.memory.claimAsk(alpha.name, SET_A_REVERSED),
        { claimed: false, reason: "already-asked" },
      );
      assert.equal(
        (
          await store.memory.shouldAsk({
            project: alpha.name,
            events: setAPlusAuditEvents,
            beltItems: [],
          })
        ).reason,
        "ask",
      );
      assert.equal(
        (
          await store.memory.shouldAsk({
            project: alpha.name,
            events: setBAlphaEvents,
            beltItems: [],
          })
        ).reason,
        "ask",
      );

      // Beta: both SET_A and SET_B remembered, SET_A_PLUS_AUDIT still unseen.
      assert.equal(
        (
          await store.memory.shouldAsk({
            project: beta.name,
            events: beta.events,
            beltItems: beta.beltItems,
          })
        ).reason,
        "already-asked",
      );
      assert.equal(
        (
          await store.memory.shouldAsk({
            project: beta.name,
            events: setBAlphaEvents,
            beltItems: [],
          })
        ).reason,
        "already-asked",
      );
      assert.equal(
        (
          await store.memory.shouldAsk({
            project: beta.name,
            events: setAPlusAuditEvents,
            beltItems: [],
          })
        ).reason,
        "ask",
      );

      // Both exact prefix and alpha-extra remain opted out.
      for (const optedOutProject of [exactPrefix, alphaExtra]) {
        assert.equal(
          (
            await store.memory.shouldAsk({
              project: optedOutProject.name,
              events: setAPlusAuditEvents,
              beltItems: [],
            })
          ).reason,
          "opted-out",
        );
      }

      // Refused claims did not write to the serialized store.
      assert.equal(store.file.stats().writes, 0);

      const parsed = JSON.parse(serialized);
      assert.equal(parsed.format, 1);
      assert.deepEqual(
        Object.keys(parsed.projects).sort(),
        [
          projectHash(exactPrefix.name),
          projectHash(alpha.name),
          projectHash(alphaExtra.name),
          projectHash(beta.name),
        ].sort(),
      );
      assert.deepEqual(parsed.projects[projectHash(exactPrefix.name)], {
        optedOut: true,
        asked: [],
      });
      assert.deepEqual(parsed.projects[projectHash(alpha.name)], {
        optedOut: false,
        asked: [setKey(SET_A)],
      });
      assert.deepEqual(parsed.projects[projectHash(alphaExtra.name)], {
        optedOut: true,
        asked: [],
      });
      assert.deepEqual(parsed.projects[projectHash(beta.name)], {
        optedOut: false,
        asked: [setKey(SET_A), setKey(SET_B)],
      });
    },
  );
});

test("belt member and automatic reload do not trigger early ask before a second eligible addition", async () => {
  const project = `${PROJECT_PREFIX}-reload`;
  const sibling = `${PROJECT_PREFIX}-reload-off`;

  const beltAndReloadEvents = buildEvents([
    { type: "load", item: BELT_CORE, cause: "automatic" },
    { type: "load", item: SKILL_BUNDLED, cause: "user" },
    { type: "load", item: TOOL_LINT, cause: "automatic" },
    { type: "load", item: SKILL_NOTES, cause: "user" },
    { type: "round-end" },
    { type: "round-end" },
  ]);

  let store = reopenMemory(undefined);
  assert.deepEqual(
    await store.memory.shouldAsk({
      project,
      events: beltAndReloadEvents,
      beltItems: [SKILL_BUNDLED],
    }),
    { ask: false, items: [SKILL_NOTES], reason: "too-few" },
  );

  // Opt out a sibling sharing the full project name prefix.
  await store.memory.optOut(sibling);
  const afterOptOut = store.file.snapshot();

  // Reopen from serialized state and add a second eligible user addition.
  store = reopenMemory(afterOptOut);
  const withSecondAddition = buildEvents([
    ...beltAndReloadEvents.map(({ type, item, cause }) =>
      type === "load" ? { type, item, cause } : { type },
    ),
    { type: "load", item: TOOL_DOCS, cause: "user" },
  ]);
  const decision = await store.memory.shouldAsk({
    project,
    events: withSecondAddition,
    beltItems: [SKILL_BUNDLED],
  });
  assert.deepEqual(decision, {
    ask: true,
    items: [SKILL_NOTES, TOOL_DOCS],
    reason: "ask",
  });

  // Claiming the eligible set leaves the opted-out sibling silent and unseen sets askable.
  assert.deepEqual(await store.memory.claimAsk(project, decision.items), {
    claimed: true,
  });
  store = reopenMemory(store.file.snapshot());
  assert.equal(
    (
      await store.memory.shouldAsk({
        project,
        events: withSecondAddition,
        beltItems: [SKILL_BUNDLED],
      })
    ).reason,
    "already-asked",
  );
  assert.equal(
    (
      await store.memory.shouldAsk({
        project,
        events: buildEvents([
          { type: "load", item: SKILL_REVIEW, cause: "user" },
          { type: "load", item: TOOL_LINT, cause: "user" },
          { type: "round-end" },
          { type: "round-end" },
        ]),
        beltItems: [SKILL_BUNDLED],
      })
    ).reason,
    "ask",
  );
  assert.equal(
    (
      await store.memory.shouldAsk({
        project: sibling,
        events: withSecondAddition,
        beltItems: [SKILL_BUNDLED],
      })
    ).reason,
    "opted-out",
  );
});
