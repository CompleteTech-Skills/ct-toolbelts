import test from "node:test";
import assert from "node:assert/strict";
import { loadBelt } from "../packages/server/src/belt-load.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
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

function scoreWarning(level, personPresent = true) {
  if (level === "good") {
    return describeScore(
      calculateLoadScore({
        items: [{ kind: "tool", tokens: 100, loaded: true }],
        totalContext: 100_000,
      }),
      { estimate: false, personPresent },
    );
  }
  const scoreMap = {
    warning: 30,
    "slow-down": 60,
    "strong-warning": 80,
  };
  return describeScore(
    { display: String(scoreMap[level]), level },
    { estimate: false, personPresent },
  );
}

function makePrepared(ready, failed = [], onRelease = async () => {}) {
  return { ready, failed, release: onRelease };
}

test("mixed belt loads in one call without asking keepRest or confirmScore", async () => {
  const order = [];
  const released = [];
  const items = [skillBeltItem("lint"), toolBeltItem("files", "read")];
  const scoredCalls = [];
  let keepRestCalled = false;
  let confirmCalled = false;
  const warning = scoreWarning("good");

  const result = await loadBelt(items, {
    async prepare(item) {
      order.push(item.kind === "skill" ? item.name : item.server);
      const ready =
        item.kind === "skill"
          ? [loadedSkill("lint", "lint instructions")]
          : [loadedTool("files", "read", "read a file")];
      return makePrepared(ready, [], async () => released.push(item.kind));
    },
    async score(ready) {
      scoredCalls.push(ready);
      return warning;
    },
    async keepRest() {
      keepRestCalled = true;
      return true;
    },
    async confirmScore() {
      confirmCalled = true;
      return true;
    },
  });

  assert.deepEqual(order, ["lint", "files"]);
  assert.equal(keepRestCalled, false);
  assert.equal(confirmCalled, false);
  assert.equal(scoredCalls.length, 1);
  assert.equal(released.length, 0);
  assert.equal(result.status, "loaded");
  assert.deepEqual(result.failures, []);
  assert.equal(result.items.length, 2);
  assert.equal(result.warning, warning);
});

test("one failure is named and the rest are kept when user answers true", async () => {
  const items = [skillBeltItem("good-skill"), toolBeltItem("bad-srv", "op")];
  let keepRestCalls = 0;
  let seenFailures;
  let seenReady;
  let scoredItems;
  const released = [];

  const result = await loadBelt(items, {
    async prepare(item) {
      if (item.kind === "skill") {
        return makePrepared([loadedSkill("good-skill")], [], async () =>
          released.push("good-skill"),
        );
      }
      return makePrepared(
        [],
        [
          {
            label: "bad-srv",
            status: "failed",
            reason: "scan failed",
          },
        ],
        async () => released.push("bad-srv"),
      );
    },
    async score(ready) {
      scoredItems = ready;
      return scoreWarning("good");
    },
    async keepRest(failures, ready) {
      keepRestCalls += 1;
      seenFailures = failures;
      seenReady = ready;
      return true;
    },
    async confirmScore() {
      assert.fail("confirmScore should not be called");
    },
  });

  assert.equal(keepRestCalls, 1);
  assert.equal(seenFailures.length, 1);
  assert.equal(seenFailures[0].label, "bad-srv");
  assert.equal(seenReady.length, 1);
  assert.equal(scoredItems.length, 1);
  assert.equal(released.length, 0);
  assert.equal(result.status, "loaded");
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].label, "bad-srv");
});

test("user declines failed item and all prepared items are released in reverse order", async () => {
  const released = [];
  const items = [
    skillBeltItem("first"),
    toolBeltItem("second", "run"),
    skillBeltItem("third"),
  ];
  const rawReason = `bad\nline\twith\u0007control ${"x".repeat(250)}`;
  let scoreCalled = false;

  const result = await loadBelt(items, {
    async prepare(item) {
      const label = item.kind === "skill" ? item.name : item.server;
      if (label === "second") {
        return makePrepared(
          [],
          [{ label, status: "failed", reason: rawReason }],
          async () => released.push(label),
        );
      }
      return makePrepared([loadedSkill(label)], [], async () =>
        released.push(label),
      );
    },
    async score() {
      scoreCalled = true;
      return scoreWarning("good");
    },
    async keepRest() {
      return false;
    },
    async confirmScore() {
      assert.fail("confirmScore should not be called");
    },
  });

  assert.equal(scoreCalled, false);
  assert.equal(result.status, "refused");
  assert.deepEqual(released, ["third", "second", "first"]);
  assert.match(result.message, /second/);
  assert.doesNotMatch(result.message, /[\u0000-\u001f\u007f-\u009f]/);
  const reasonPart = result.message.split("second (failed): ")[1];
  assert.equal(reasonPart.length, 200);
});

test("nobody there on keepRest waits and releases all prepared items", async () => {
  const released = [];
  const items = [skillBeltItem("first"), toolBeltItem("second", "op")];

  const result = await loadBelt(items, {
    async prepare(item) {
      const label = item.kind === "skill" ? item.name : item.server;
      if (label === "second") {
        return makePrepared(
          [],
          [{ label, status: "waiting", reason: "needs approval" }],
          async () => released.push(label),
        );
      }
      return makePrepared([loadedSkill(label)], [], async () =>
        released.push(label),
      );
    },
    async score() {
      assert.fail("score should not be called");
    },
    async keepRest() {
      return null;
    },
    async confirmScore() {
      assert.fail("confirmScore should not be called");
    },
  });

  assert.equal(result.status, "waiting");
  assert.deepEqual(released, ["second", "first"]);
  assert.match(result.message, /needs approval/);
});

test("strong warning with a person asks confirmScore with largest items first", async () => {
  const items = [skillBeltItem("small"), skillBeltItem("huge")];
  const warning = scoreWarning("strong-warning", true);
  let confirmCalls = 0;

  const approved = await loadBelt(items, {
    async prepare(item) {
      const shown = item.name === "huge" ? "a".repeat(400) : "b".repeat(8);
      return makePrepared([loadedSkill(item.name, shown)]);
    },
    async score() {
      return warning;
    },
    async keepRest() {
      assert.fail("keepRest should not be called");
    },
    async confirmScore() {
      confirmCalls += 1;
      return true;
    },
  });

  assert.equal(confirmCalls, 1);
  assert.equal(approved.status, "loaded");

  const released = [];
  const refused = await loadBelt(items, {
    async prepare(item) {
      const shown = item.name === "huge" ? "a".repeat(400) : "b".repeat(8);
      return makePrepared([loadedSkill(item.name, shown)], [], async () =>
        released.push(item.name),
      );
    },
    async score() {
      return warning;
    },
    async keepRest() {
      assert.fail("keepRest should not be called");
    },
    async confirmScore() {
      return false;
    },
  });

  assert.equal(refused.status, "refused");
  assert.deepEqual(released, ["huge", "small"]);
  assert.match(refused.message, /80/);
  assert.ok(
    refused.message.indexOf("huge") < refused.message.indexOf("small"),
    `expected huge before small in: ${refused.message}`,
  );
  assert.match(refused.message, /huge \(100 tokens\)/);
  assert.match(refused.message, /small \(2 tokens\)/);
});

test("strong warning without a person waits without asking and releases all", async () => {
  const released = [];
  const items = [skillBeltItem("alpha"), toolBeltItem("srv", "beta")];
  const warning = scoreWarning("strong-warning", false);

  const result = await loadBelt(items, {
    async prepare(item) {
      if (item.kind === "skill") {
        return makePrepared(
          [loadedSkill("alpha", "x".repeat(4))],
          [],
          async () => released.push("alpha"),
        );
      }
      return makePrepared(
        [loadedTool("srv", "beta", "y".repeat(80))],
        [],
        async () => released.push("srv"),
      );
    },
    async score() {
      return warning;
    },
    async keepRest() {
      assert.fail("keepRest should not be called");
    },
    async confirmScore() {
      assert.fail("confirmScore should not be called when waiting");
    },
  });

  assert.equal(result.status, "waiting");
  assert.deepEqual(released, ["srv", "alpha"]);
  assert.match(result.message, /80/);
  assert.ok(
    result.message.indexOf("srv/beta") < result.message.indexOf("alpha"),
    `expected srv/beta before alpha in: ${result.message}`,
  );
});

test("thrown prepare records failure labelled with skill or server name and continues", async () => {
  const items = [
    skillBeltItem("broken-skill"),
    toolBeltItem("broken-server", "op"),
    skillBeltItem("ok-skill"),
  ];
  let seenFailures;

  const result = await loadBelt(items, {
    async prepare(item) {
      if (item.kind === "skill" && item.name === "broken-skill") {
        throw new Error(`boom\n${"z".repeat(250)}`);
      }
      if (item.kind === "tool" && item.server === "broken-server") {
        throw "server exploded";
      }
      return makePrepared([loadedSkill("ok-skill")]);
    },
    async score() {
      return scoreWarning("good");
    },
    async keepRest(failures) {
      seenFailures = failures;
      return true;
    },
    async confirmScore() {
      assert.fail("confirmScore should not be called");
    },
  });

  assert.equal(result.status, "loaded");
  assert.equal(seenFailures.length, 2);
  assert.equal(seenFailures[0].label, "broken-skill");
  assert.equal(seenFailures[0].status, "failed");
  assert.equal(seenFailures[0].reason.length, 200);
  assert.doesNotMatch(seenFailures[0].reason, /\n/);
  assert.equal(seenFailures[1].label, "broken-server");
  assert.equal(seenFailures[1].status, "failed");
  assert.equal(seenFailures[1].reason, "server exploded");
});

test("nothing ready returns refused or waiting without asking keepRest or score", async () => {
  const releasedRefused = [];
  const refused = await loadBelt([skillBeltItem("only")], {
    async prepare() {
      return makePrepared(
        [],
        [{ label: "only", status: "failed", reason: "bad signature" }],
        async () => releasedRefused.push("only"),
      );
    },
    async score() {
      assert.fail("score should not be called");
    },
    async keepRest() {
      assert.fail("keepRest should not be called");
    },
    async confirmScore() {
      assert.fail("confirmScore should not be called");
    },
  });
  assert.equal(refused.status, "refused");
  assert.deepEqual(releasedRefused, ["only"]);
  assert.match(refused.message, /bad signature/);

  const releasedWaiting = [];
  const waiting = await loadBelt(
    [skillBeltItem("a"), toolBeltItem("b", "op")],
    {
      async prepare(item) {
        const label = item.kind === "skill" ? item.name : item.server;
        return makePrepared(
          [],
          [
            {
              label,
              status: label === "b" ? "waiting" : "failed",
              reason: label === "b" ? "pending approval" : "bad",
            },
          ],
          async () => releasedWaiting.push(label),
        );
      },
      async score() {
        assert.fail("score should not be called");
      },
      async keepRest() {
        assert.fail("keepRest should not be called");
      },
      async confirmScore() {
        assert.fail("confirmScore should not be called");
      },
    },
  );
  assert.equal(waiting.status, "waiting");
  assert.deepEqual(releasedWaiting, ["b", "a"]);
  assert.match(waiting.message, /pending approval/);
});

test("warning level loads without a click", async () => {
  const warning = scoreWarning("warning", false);
  const result = await loadBelt([skillBeltItem("moderate")], {
    async prepare() {
      return makePrepared([loadedSkill("moderate")]);
    },
    async score() {
      return warning;
    },
    async keepRest() {
      assert.fail("keepRest should not be called");
    },
    async confirmScore() {
      assert.fail("confirmScore should not be called for warning level");
    },
  });

  assert.equal(result.status, "loaded");
  assert.equal(result.warning.level, "warning");
});

test("one failing release does not stop releasing the remaining items", async () => {
  const released = [];
  const items = [
    skillBeltItem("first"),
    skillBeltItem("second"),
    skillBeltItem("third"),
  ];

  const result = await loadBelt(items, {
    async prepare(item) {
      return makePrepared([loadedSkill(item.name)], [], async () => {
        released.push(item.name);
        if (item.name === "second") {
          throw new Error("release failed");
        }
      });
    },
    async score() {
      return scoreWarning("strong-warning", false);
    },
    async keepRest() {
      assert.fail("keepRest should not be called");
    },
    async confirmScore() {
      assert.fail("confirmScore should not be called");
    },
  });

  assert.equal(result.status, "waiting");
  assert.deepEqual(released, ["third", "second", "first"]);
});

test("missing answer from keepRest or confirmScore never counts as yes", async () => {
  const releasedKeep = [];
  const waitKeep = await loadBelt([skillBeltItem("ok"), skillBeltItem("bad")], {
    async prepare(item) {
      if (item.name === "bad") {
        return makePrepared(
          [],
          [{ label: "bad", status: "failed", reason: "nope" }],
          async () => releasedKeep.push("bad"),
        );
      }
      return makePrepared([loadedSkill("ok")], [], async () =>
        releasedKeep.push("ok"),
      );
    },
    async score() {
      assert.fail("score should not be called");
    },
    async keepRest() {
      return undefined;
    },
    async confirmScore() {
      assert.fail("confirmScore should not be called");
    },
  });
  assert.equal(waitKeep.status, "waiting");
  assert.deepEqual(releasedKeep, ["bad", "ok"]);

  const releasedConfirm = [];
  const waitConfirm = await loadBelt([skillBeltItem("ok")], {
    async prepare() {
      return makePrepared([loadedSkill("ok")], [], async () =>
        releasedConfirm.push("ok"),
      );
    },
    async score() {
      return scoreWarning("strong-warning", true);
    },
    async keepRest() {
      assert.fail("keepRest should not be called");
    },
    async confirmScore() {
      return null;
    },
  });
  assert.equal(waitConfirm.status, "waiting");
  assert.deepEqual(releasedConfirm, ["ok"]);
});
