import test from "node:test";
import assert from "node:assert/strict";
import { loadBelt } from "../packages/server/src/belt-load.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const skillBeltItem = (name) => ({
  kind: "skill",
  name,
  repo: "owner/repo",
  path: `skills/${name}`,
  commit: "a".repeat(40),
});

const toolBeltItem = (server, toolName) => ({
  kind: "tool",
  server,
  package: `@scope/${server}`,
  tools: [{ name: toolName, fingerprint: "b".repeat(64) }],
});

const loadedSkill = (name, shown = name) => ({ kind: "skill", name, shown });
const loadedTool = (server, name, shown = `${server}/${name}`) => ({
  kind: "tool",
  server,
  name,
  shown,
});

function makeWarning(level, personPresent) {
  const scoreMap = {
    "strong-warning": 80,
    "slow-down": 60,
  };
  return describeScore(
    { display: String(scoreMap[level]), level },
    { estimate: false, personPresent },
  );
}

function makePrepared(ready, failed = [], onRelease = async () => {}) {
  return { ready, failed, release: onRelease };
}

function mixedBeltFixture(released, releaseCounts) {
  const items = [
    skillBeltItem("ready-skill"),
    skillBeltItem("broken-skill"),
    toolBeltItem("files", "read"),
    toolBeltItem("search", "query"),
  ];
  const rawToolReason = `scan\nfailed\twith\u0007control ${"x".repeat(220)}`;
  const expectedToolReason = rawToolReason
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .slice(0, 200);
  const expectedSkillFailure = "broken-skill (waiting): needs approval";
  const expectedToolFailure = `search/query (failed): ${expectedToolReason}`;

  const prepare = async (item) => {
    const key =
      item.kind === "skill"
        ? item.name
        : `${item.server}/${item.tools[0].name}`;
    const onRelease = async () => {
      released.push(key);
      releaseCounts.set(key, (releaseCounts.get(key) ?? 0) + 1);
    };
    if (item.kind === "skill" && item.name === "ready-skill") {
      return makePrepared(
        [loadedSkill("ready-skill", "a".repeat(40))],
        [],
        onRelease,
      );
    }
    if (item.kind === "skill" && item.name === "broken-skill") {
      return makePrepared(
        [],
        [
          {
            label: "broken-skill",
            status: "waiting",
            reason: "needs approval",
          },
        ],
        onRelease,
      );
    }
    if (item.kind === "tool" && item.server === "files") {
      return makePrepared(
        [loadedTool("files", "read", "b".repeat(160))],
        [],
        onRelease,
      );
    }
    return makePrepared(
      [],
      [
        {
          label: "search/query",
          status: "failed",
          reason: rawToolReason,
        },
      ],
      onRelease,
    );
  };

  return {
    items,
    prepare,
    expectedOrder: [
      "search/query",
      "files/read",
      "broken-skill",
      "ready-skill",
    ],
    expectedSkillFailure,
    expectedToolFailure,
  };
}

function assertScoreAndSizes(message) {
  assert.match(message, /Load score: 80 \(/);
  assert.match(message, /files\/read \(40 tokens\)/);
  assert.match(message, /ready-skill \(10 tokens\)/);
  assert.ok(
    message.indexOf("files/read") < message.indexOf("ready-skill"),
    `expected files/read before ready-skill in: ${message}`,
  );
}

function assertReleaseOnceInReverse(released, releaseCounts, expectedOrder) {
  assert.deepEqual(released, expectedOrder);
  for (const key of expectedOrder) {
    assert.equal(releaseCounts.get(key), 1, `expected ${key} released once`);
  }
}

test("waiting person who leaves score confirmation unanswered keeps mixed failure details", async () => {
  for (const answer of [null, undefined]) {
    const released = [];
    const releaseCounts = new Map();
    const fixture = mixedBeltFixture(released, releaseCounts);
    let scoredItems;
    let keepRestCalls = 0;
    let confirmCalls = 0;

    const result = await loadBelt(fixture.items, {
      prepare: fixture.prepare,
      async score(ready) {
        scoredItems = ready;
        return makeWarning("strong-warning", true);
      },
      async keepRest() {
        keepRestCalls += 1;
        return true;
      },
      async confirmScore() {
        confirmCalls += 1;
        return answer;
      },
    });

    assert.equal(result.status, "waiting");
    assert.equal(keepRestCalls, 1);
    assert.equal(confirmCalls, 1);
    assert.deepEqual(
      scoredItems.map((item) =>
        item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
      ),
      ["ready-skill", "files/read"],
    );
    assert.equal(result.failures.length, 2);
    assert.match(result.message, /^Waiting for confirmation\. /);
    assertScoreAndSizes(result.message);
    assert.ok(
      result.message.includes(fixture.expectedSkillFailure),
      `missing skill failure in: ${result.message}`,
    );
    assert.ok(
      result.message.includes(fixture.expectedToolFailure),
      `missing tool failure in: ${result.message}`,
    );
    assert.doesNotMatch(result.message, /[\u0000-\u001f\u007f-\u009f]/);
    assertReleaseOnceInReverse(released, releaseCounts, fixture.expectedOrder);
  }
});

test("nobody present on score warning waits with mixed failure details without calling confirmScore", async () => {
  const released = [];
  const releaseCounts = new Map();
  const fixture = mixedBeltFixture(released, releaseCounts);
  let scoredItems;
  let keepRestCalls = 0;

  const result = await loadBelt(fixture.items, {
    prepare: fixture.prepare,
    async score(ready) {
      scoredItems = ready;
      return makeWarning("strong-warning", false);
    },
    async keepRest() {
      keepRestCalls += 1;
      return true;
    },
    async confirmScore() {
      assert.fail("confirmScore must not be called when nobody is present");
    },
  });

  assert.equal(result.status, "waiting");
  assert.equal(keepRestCalls, 1);
  assert.deepEqual(
    scoredItems.map((item) =>
      item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
    ),
    ["ready-skill", "files/read"],
  );
  assert.equal(result.failures.length, 2);
  assert.match(result.message, /^Waiting for confirmation\. /);
  assertScoreAndSizes(result.message);
  assert.ok(
    result.message.includes(fixture.expectedSkillFailure),
    `missing skill failure in: ${result.message}`,
  );
  assert.ok(
    result.message.includes(fixture.expectedToolFailure),
    `missing tool failure in: ${result.message}`,
  );
  assert.doesNotMatch(result.message, /[\u0000-\u001f\u007f-\u009f]/);
  assertReleaseOnceInReverse(released, releaseCounts, fixture.expectedOrder);
});

test("explicit refusal on score warning keeps mixed failure details and cleans up once in reverse order", async () => {
  const released = [];
  const releaseCounts = new Map();
  const fixture = mixedBeltFixture(released, releaseCounts);
  let scoredItems;
  let keepRestCalls = 0;
  let confirmCalls = 0;

  const result = await loadBelt(fixture.items, {
    prepare: fixture.prepare,
    async score(ready) {
      scoredItems = ready;
      return makeWarning("strong-warning", true);
    },
    async keepRest() {
      keepRestCalls += 1;
      return true;
    },
    async confirmScore() {
      confirmCalls += 1;
      return false;
    },
  });

  assert.equal(result.status, "refused");
  assert.equal(keepRestCalls, 1);
  assert.equal(confirmCalls, 1);
  assert.deepEqual(
    scoredItems.map((item) =>
      item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
    ),
    ["ready-skill", "files/read"],
  );
  assert.equal(result.failures.length, 2);
  assert.match(result.message, /^Belt load refused\. /);
  assertScoreAndSizes(result.message);
  assert.ok(
    result.message.includes(fixture.expectedSkillFailure),
    `missing skill failure in: ${result.message}`,
  );
  assert.ok(
    result.message.includes(fixture.expectedToolFailure),
    `missing tool failure in: ${result.message}`,
  );
  assert.doesNotMatch(result.message, /[\u0000-\u001f\u007f-\u009f]/);
  assertReleaseOnceInReverse(released, releaseCounts, fixture.expectedOrder);
});

test("keeping remainder and confirming score still loads without releasing", async () => {
  const released = [];
  const releaseCounts = new Map();
  const fixture = mixedBeltFixture(released, releaseCounts);
  const warning = makeWarning("strong-warning", true);

  const result = await loadBelt(fixture.items, {
    prepare: fixture.prepare,
    async score() {
      return warning;
    },
    async keepRest() {
      return true;
    },
    async confirmScore() {
      return true;
    },
  });

  assert.equal(result.status, "loaded");
  assert.equal(result.items.length, 2);
  assert.equal(result.failures.length, 2);
  assert.equal(result.warning, warning);
  assert.deepEqual(released, []);
});

test("clean belt warning messages stay unchanged without failure suffix", async () => {
  const items = [skillBeltItem("alpha")];

  const waiting = await loadBelt(items, {
    async prepare() {
      return makePrepared([loadedSkill("alpha", "x".repeat(40))]);
    },
    async score() {
      return makeWarning("strong-warning", false);
    },
    async keepRest() {
      assert.fail("keepRest must not be called when there are no failures");
    },
    async confirmScore() {
      assert.fail("confirmScore must not be called when nobody is present");
    },
  });

  assert.equal(waiting.status, "waiting");
  assert.deepEqual(waiting.failures, []);
  assert.match(waiting.message, /^Waiting for confirmation\. Load score: 80 /);
  assert.ok(
    waiting.message.endsWith("Items by estimated size: alpha (10 tokens)."),
    `unexpected suffix in: ${waiting.message}`,
  );

  const refused = await loadBelt(items, {
    async prepare() {
      return makePrepared([loadedSkill("alpha", "x".repeat(40))]);
    },
    async score() {
      return makeWarning("strong-warning", true);
    },
    async keepRest() {
      assert.fail("keepRest must not be called when there are no failures");
    },
    async confirmScore() {
      return false;
    },
  });

  assert.equal(refused.status, "refused");
  assert.deepEqual(refused.failures, []);
  assert.match(refused.message, /^Belt load refused\. Load score: 80 /);
  assert.ok(
    refused.message.endsWith("Items by estimated size: alpha (10 tokens)."),
    `unexpected suffix in: ${refused.message}`,
  );
});

test("unanswered keepRest stops before score and releases once in reverse order", async () => {
  const released = [];
  const releaseCounts = new Map();
  const fixture = mixedBeltFixture(released, releaseCounts);

  const result = await loadBelt(fixture.items, {
    prepare: fixture.prepare,
    async score() {
      assert.fail("score must not be called when keepRest is unanswered");
    },
    async keepRest() {
      return null;
    },
    async confirmScore() {
      assert.fail(
        "confirmScore must not be called when keepRest is unanswered",
      );
    },
  });

  assert.equal(result.status, "waiting");
  assert.match(result.message, /^Waiting for a decision on failed items\. /);
  assert.ok(result.message.includes(fixture.expectedSkillFailure));
  assert.ok(result.message.includes(fixture.expectedToolFailure));
  assertReleaseOnceInReverse(released, releaseCounts, fixture.expectedOrder);
});
