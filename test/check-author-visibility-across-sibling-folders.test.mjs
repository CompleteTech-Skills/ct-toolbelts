import assert from "node:assert/strict";
import test from "node:test";
import { explainAuthorFromHistory } from "../packages/core/src/author-credit-history-explanation.ts";
import { selectAuthorForMilestone } from "../packages/core/src/author-credit-milestone-selection.ts";
import {
  buildAuthorLoadedSkills,
  chooseAuthorFromHistory,
} from "../packages/core/src/author-load-history.ts";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import { sayNotNow } from "../packages/core/src/star-author.ts";
import {
  newStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const TIME = "2026-12-30T12:00:00.000Z";

function load(id, cause = "user", round = 1) {
  return {
    type: "load",
    item: { kind: "skill", id },
    cause,
    time: TIME,
    round,
  };
}

function meta(repo, path, extra = {}) {
  return {
    repo,
    path,
    visibility: "public",
    openFlag: false,
    overridden: false,
    ...extra,
  };
}

async function authorTurnResult(commands, initial = {}) {
  let text = writeStarState({ ...newStarState, ...initial });
  const counter = openCommandReminderCount({
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
    withLock: async (action) => action(),
  });
  let result;
  for (const command of commands) {
    result = await counter.recordCommandBatch(command.events);
  }
  return result;
}

function makeHistory({ siblingMode }) {
  const origins = {
    "alice:main": {
      repo: "alice/shared-skills",
      path: "skills/main",
    },
    "alice:sibling": {
      repo: "github.com/ALICE/Shared-Skills",
      path: "skills/sibling",
    },
    "bob:main": {
      repo: "bob/tools",
      path: "skills/bob",
    },
    "carol:main": {
      repo: "carol/labs",
      path: "skills/carol",
    },
  };

  // 10 commands so the last command triggers the author turn (use 10).
  const aliceCommand = { events: [load("alice:main")], origins };
  const bobCommand = { events: [load("bob:main")], origins };
  const carolCommand = { events: [load("carol:main")], origins };

  const commands = [
    aliceCommand,
    aliceCommand,
    aliceCommand,
    aliceCommand,
    aliceCommand,
    bobCommand,
    bobCommand,
    bobCommand,
    carolCommand,
    carolCommand,
  ];

  if (siblingMode === "automatic") {
    // Replace one command's extra event with an automatic reload of the sibling folder.
    commands[0] = {
      events: [load("alice:main"), load("alice:sibling", "automatic", 2)],
      origins,
    };
  }

  return commands;
}

function makeMetadata({ siblingRepo, siblingVisibility, reversed = false }) {
  const entries = [
    meta("alice/shared-skills", "skills/main", { visibility: "public" }),
    meta(siblingRepo, "skills/sibling", { visibility: siblingVisibility }),
    meta("bob/tools", "skills/bob", { visibility: "public" }),
    meta("carol/labs", "skills/carol", { visibility: "public" }),
  ];
  return reversed ? [...entries].reverse() : entries;
}

const SIBLING_MODES = ["none", "automatic"];
const SIBLING_ALIASES = [
  "alice/shared-skills",
  "ALICE/Shared-Skills",
  "github.com/alice/shared-skills",
  "GITHUB.COM/Alice/SHARED-SKILLS",
];

test("sibling folder visibility excludes the whole repository across aliases, order, and load modes", async () => {
  for (const siblingMode of SIBLING_MODES) {
    const history = makeHistory({ siblingMode });
    const askResult = await authorTurnResult(history);
    const creditResult = await authorTurnResult(history, {
      toolBeltsStarred: true,
      thanked: true,
    });

    assert.equal(askResult.message, "ask-author");
    assert.equal(creditResult.message, "credit-author");

    for (const siblingRepo of SIBLING_ALIASES) {
      for (const reversed of [false, true]) {
        for (const visibility of ["public", "private", "unknown"]) {
          const metadata = makeMetadata({
            siblingRepo,
            siblingVisibility: visibility,
            reversed,
          });
          const facts = {
            history,
            metadata,
            starred: [],
            notNow: [],
            ownOrganizations: [],
          };

          // Never invent loads for the sibling folder that has no user loads.
          const loaded = buildAuthorLoadedSkills(facts);
          assert.equal(
            loaded.some((skill) => skill.path === "skills/sibling"),
            false,
            `sibling folder must not appear in buildAuthorLoadedSkills (${siblingMode}, ${siblingRepo}, reversed=${reversed}, visibility=${visibility})`,
          );

          const expectedChoice =
            visibility === "public"
              ? { repo: "alice/shared-skills", loads: 5 }
              : { repo: "bob/tools", loads: 3 };
          const expectedExplanation =
            visibility === "public"
              ? "Next author: alice/shared-skills — 5 loads across 1 skill folder: skills/main (5)."
              : "Next author: bob/tools — 3 loads across 1 skill folder: skills/bob (3).";

          assert.deepEqual(chooseAuthorFromHistory(facts), expectedChoice);
          assert.equal(explainAuthorFromHistory(facts), expectedExplanation);
          assert.deepEqual(selectAuthorForMilestone(askResult, facts), {
            use: 10,
            message: "ask-author",
            author: expectedChoice,
          });
          assert.deepEqual(selectAuthorForMilestone(creditResult, facts), {
            use: 10,
            message: "credit-author",
            author: expectedChoice,
          });
        }
      }
    }
  }
});

test("deferred alternative agrees across selector, explanation, and milestone when leading repo has non-public sibling", async () => {
  const history = makeHistory({ siblingMode: "automatic" });
  const milestone = await authorTurnResult(history);
  const deferredBob = sayNotNow([], "GITHUB.COM/Bob/Tools");
  const deferredBoth = sayNotNow(deferredBob, "carol/labs");

  for (const visibility of ["private", "unknown"]) {
    const metadata = makeMetadata({
      siblingRepo: "github.com/ALICE/Shared-Skills",
      siblingVisibility: visibility,
      reversed: true,
    });

    // Bob is deferred, Carol is fresh -> Carol wins.
    const freshFacts = {
      history,
      metadata,
      starred: [],
      notNow: deferredBob,
      ownOrganizations: [],
    };
    assert.deepEqual(chooseAuthorFromHistory(freshFacts), {
      repo: "carol/labs",
      loads: 2,
    });
    assert.equal(
      explainAuthorFromHistory(freshFacts),
      "Next author: carol/labs — 2 loads across 1 skill folder: skills/carol (2).",
    );
    assert.deepEqual(selectAuthorForMilestone(milestone, freshFacts), {
      use: 10,
      message: "ask-author",
      author: { repo: "carol/labs", loads: 2 },
    });

    // Both remaining eligible repos are deferred -> queue order picks Bob first.
    const queuedFacts = {
      history,
      metadata,
      starred: [],
      notNow: deferredBoth,
      ownOrganizations: [],
    };
    assert.deepEqual(chooseAuthorFromHistory(queuedFacts), {
      repo: "bob/tools",
      loads: 3,
    });
    assert.equal(
      explainAuthorFromHistory(queuedFacts),
      "Next author: bob/tools — 3 loads across 1 skill folder: skills/bob (3).",
    );
    assert.deepEqual(selectAuthorForMilestone(milestone, queuedFacts), {
      use: 10,
      message: "ask-author",
      author: { repo: "bob/tools", loads: 3 },
    });

    // Reversing queue order puts Carol first.
    const reversedQueueFacts = {
      ...queuedFacts,
      notNow: ["carol/labs", "bob/tools"],
    };
    assert.deepEqual(chooseAuthorFromHistory(reversedQueueFacts), {
      repo: "carol/labs",
      loads: 2,
    });
  }
});

test("returns no eligible author across selector, explanation, and milestone when the only candidate has a non-public sibling", async () => {
  const history = makeHistory({ siblingMode: "none" });
  const milestone = await authorTurnResult(history);
  const creditMilestone = await authorTurnResult(history, {
    toolBeltsStarred: true,
    thanked: true,
  });

  for (const visibility of ["private", "unknown"]) {
    const metadata = makeMetadata({
      siblingRepo: "GITHUB.COM/Alice/SHARED-SKILLS",
      siblingVisibility: visibility,
      reversed: true,
    });
    const facts = {
      history,
      metadata,
      starred: ["bob/tools", "carol/labs"],
      notNow: [],
      ownOrganizations: [],
    };

    assert.equal(chooseAuthorFromHistory(facts), null);
    assert.equal(explainAuthorFromHistory(facts), "");
    assert.deepEqual(selectAuthorForMilestone(milestone, facts), {
      use: 10,
      message: null,
      author: null,
    });
    assert.deepEqual(selectAuthorForMilestone(creditMilestone, facts), {
      use: 10,
      message: null,
      author: null,
    });
  }
});

test("preserves per-skill exclusions without excluding the repository", async () => {
  const history = makeHistory({ siblingMode: "automatic" });
  const milestone = await authorTurnResult(history);

  for (const exclusion of [{ openFlag: true }, { overridden: true }]) {
    const metadata = [
      meta("alice/shared-skills", "skills/main", { visibility: "public" }),
      meta("github.com/ALICE/Shared-Skills", "skills/sibling", {
        visibility: "public",
        ...exclusion,
      }),
      meta("bob/tools", "skills/bob", { visibility: "public" }),
      meta("carol/labs", "skills/carol", { visibility: "public" }),
    ].reverse();

    const facts = {
      history,
      metadata,
      starred: [],
      notNow: [],
      ownOrganizations: [],
    };

    assert.deepEqual(chooseAuthorFromHistory(facts), {
      repo: "alice/shared-skills",
      loads: 5,
    });
    assert.equal(
      explainAuthorFromHistory(facts),
      "Next author: alice/shared-skills — 5 loads across 1 skill folder: skills/main (5).",
    );
    assert.deepEqual(selectAuthorForMilestone(milestone, facts), {
      use: 10,
      message: "ask-author",
      author: { repo: "alice/shared-skills", loads: 5 },
    });
  }
});
