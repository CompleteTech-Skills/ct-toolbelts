import assert from "node:assert/strict";
import test from "node:test";
import { selectAuthorForMilestone } from "../packages/core/src/author-credit-milestone-selection.ts";
import { chooseAuthorFromHistory } from "../packages/core/src/author-load-history.ts";
import { openCommandReminderCount } from "../packages/core/src/command-reminder-count.ts";
import {
  newStarState,
  writeStarState,
} from "../packages/core/src/star-message.ts";

const origins = {
  lint: { repo: "alpha/skills", path: "skills/lint" },
  docs: { repo: "beta/skills", path: "skills/docs" },
  links: { repo: "github.com/Beta/skills", path: "skills/links" },
};
const metadata = Object.values(origins).map((origin) => ({
  ...origin,
  visibility: "public",
  openFlag: false,
  overridden: false,
}));

function load(id, kind = "skill", cause = "user") {
  return {
    type: "load",
    item: { kind, id },
    cause,
    time: "2026-12-30T12:00:00.000Z",
    round: 1,
  };
}

const alpha = { events: [load("lint")], origins };
const beta = { events: [load("docs")], origins };
const tool = { events: [load("format", "tool")], origins };
const firstEight = [alpha, beta, alpha, beta, alpha, beta, alpha, beta];
const tenthUse = [...firstEight, tool, beta];
const credited = { toolBeltsStarred: true, thanked: true };

function facts(history) {
  return { history, metadata, starred: [], notNow: [], ownOrganizations: [] };
}

// Use the real command counter with an in-memory file and sequential commands.
async function schedule(history, initial = {}) {
  let text = writeStarState({ ...newStarState, ...initial });
  const counter = openCommandReminderCount({
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
    withLock: async (action) => action(),
  });
  let result;
  for (const command of history) {
    result = await counter.recordCommandBatch(command.events);
  }
  return result;
}

test("the tenth command's skill breaks the previous tie on the author turn", async () => {
  const result = await schedule(tenthUse);
  const input = facts(tenthUse);
  const before = structuredClone({ result, input });
  assert.deepEqual(chooseAuthorFromHistory(facts(tenthUse.slice(0, -1))), {
    repo: "alpha/skills",
    loads: 4,
  });
  assert.deepEqual(selectAuthorForMilestone(result, input), {
    use: 10,
    message: "ask-author",
    author: { repo: "beta/skills", loads: 5 },
  });
  assert.deepEqual({ result, input }, before);
});

test("a belt advances one use but both user-loaded skill folders change the leader", async () => {
  const prior = [...firstEight, alpha];
  const belt = {
    events: [
      load("review", "belt"),
      load("docs"),
      load("links"),
      load("lint", "skill", "automatic"),
      load("format", "tool"),
    ],
    origins,
  };
  const history = [...prior, belt];
  assert.deepEqual(chooseAuthorFromHistory(facts(prior)), {
    repo: "alpha/skills",
    loads: 5,
  });
  const result = await schedule(history, credited);
  assert.equal(result.state.uses, 10);
  assert.deepEqual(selectAuthorForMilestone(result, facts(history)), {
    use: 10,
    message: "credit-author",
    author: { repo: "beta/skills", loads: 6 },
  });
});

test("a tie on a credit turn uses the existing repository order", async () => {
  const history = [beta, beta, tool, alpha, alpha];
  assert.deepEqual(
    selectAuthorForMilestone(await schedule(history, credited), facts(history)),
    {
      use: 5,
      message: "credit-author",
      author: { repo: "alpha/skills", loads: 2 },
    },
  );
});

test("Not now moves the leader behind fresh choices and preserves deferral order", async () => {
  const result = await schedule(tenthUse);
  const a = { repo: "alpha/skills", loads: 4 };
  const b = { repo: "beta/skills", loads: 5 };
  for (const [notNow, expected] of [
    [[b.repo], a],
    [[a.repo, b.repo], a],
    [[b.repo, a.repo], b],
  ]) {
    const input = { ...facts(tenthUse), notNow: Object.freeze(notNow) };
    assert.deepEqual(selectAuthorForMilestone(result, input).author, expected);
  }
});

test("current eligibility excludes a leading repository or skill", async () => {
  const result = await schedule(tenthUse);
  function changeDocs(change) {
    return {
      metadata: metadata.map((skill) =>
        skill.path === "skills/docs" ? { ...skill, ...change } : skill,
      ),
    };
  }
  for (const exclusion of [
    { starred: ["github.com/BETA/skills"] },
    { ownOrganizations: [{ login: "Beta", membership: "confirmed" }] },
    changeDocs({ visibility: "private" }),
    changeDocs({ openFlag: true }),
    changeDocs({ overridden: true }),
  ]) {
    assert.deepEqual(
      selectAuthorForMilestone(result, {
        ...facts(tenthUse),
        ...exclusion,
      }).author,
      { repo: "alpha/skills", loads: 4 },
    );
  }
});

test("neither author message is shown when all repositories are starred", async () => {
  const input = {
    ...facts(tenthUse),
    starred: ["alpha/skills", "beta/skills"],
  };
  for (const initial of [{}, credited]) {
    const result = await schedule(tenthUse, initial);
    assert.deepEqual(selectAuthorForMilestone(result, input), {
      use: 10,
      message: null,
      author: null,
    });
  }
});

test("project, thanks and silent turns pass through without consulting history", async () => {
  const fifth = firstEight.slice(0, 5);
  const automatic = { events: [load("docs", "skill", "automatic")], origins };
  const unused = {
    ...facts([]),
    get history() {
      assert.fail("only author turns should read history");
    },
  };
  for (const [history, initial, use, message] of [
    [fifth, {}, 5, "ask-tool-belts"],
    [fifth, { toolBeltsStarred: true }, 5, "thank"],
    [firstEight, {}, 8, null],
    [tenthUse, { dontAskAgain: true }, 10, null],
    [[...tenthUse, automatic], {}, 10, null],
  ]) {
    assert.deepEqual(
      selectAuthorForMilestone(await schedule(history, initial), unused),
      {
        use,
        message,
        author: null,
      },
    );
  }
});
