import assert from "node:assert/strict";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { loadBelt } from "../packages/server/src/belt-load.ts";

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/skills",
    path: `skills/${name}`,
    commit: "a".repeat(40),
  };
}

const belt = [
  skill("review"),
  skill("outline"),
  {
    kind: "tool",
    server: "notes",
    package: "npm:notes@1.0.0",
    tools: ["list", "read", "find"].map((name, index) => ({
      name,
      fingerprint: "sha256:" + String(index).repeat(64),
    })),
  },
];

const sizes = { review: 344, outline: 100, list: 200, read: 600, find: 300 };
const survivors = ["review", "notes/list", "notes/read", "notes/find"];
const failures = [
  { label: "outline", status: "failed", reason: "Outline unavailable" },
];

// The earlier skill occupied 50 tokens when free space was measured.
// Only five remain in context after unload. It is never a new belt item.
const retainedSkill = {
  kind: "skill",
  loaded: false,
  inContext: true,
  resident: true,
  residentTokens: 50,
  tokens: 5,
};

function labels(items) {
  return items.map((item) =>
    item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
  );
}

async function attempt({
  complete = false,
  retained = false,
  keep,
  confirm,
  personPresent = true,
}) {
  const events = [];
  const result = await loadBelt(belt, {
    async prepare(item) {
      if (!complete && item.name === "outline") {
        throw new Error("Outline unavailable");
      }
      const entries = item.kind === "tool" ? item.tools : [item];
      return {
        ready: entries.map(({ name }) => ({
          kind: item.kind,
          ...(item.kind === "tool" ? { server: item.server } : {}),
          name,
          shown: "x".repeat(4 * sizes[name]),
        })),
        failed: [],
        async release() {
          events.push(["release", item.server ?? item.name]);
        },
      };
    },
    async keepRest(failed, ready) {
      events.push(["keepRest", structuredClone(failed), labels(ready)]);
      return keep;
    },
    async score(ready) {
      const items = ready.map(({ kind, shown }) => ({
        kind,
        loaded: true,
        tokens: estimateItemSize(shown),
      }));
      if (retained) items.push(retainedSkill);
      const score = calculateLoadScore({ items, freeContext: 4950 });
      const warning = describeScore(score, { estimate: false, personPresent });
      const { itemCount, tokensUsed, contextCapacity } = score;
      events.push([
        "score",
        labels(ready),
        { itemCount, tokensUsed, contextCapacity },
        warning.score,
        warning.level,
        warning.confirm,
      ]);
      // The displayed score must trigger confirmation even though the raw score is below 75.
      if (retained) assert.equal(score.rawScore, 74.95);
      return warning;
    },
    async confirmScore(warning, ready) {
      events.push([
        "confirmScore",
        labels(ready),
        warning.score,
        warning.confirm,
      ]);
      return confirm;
    },
  });
  assert.deepEqual(result.failures, complete ? [] : failures);
  return { result, events };
}

const review = ["keepRest", failures, survivors];
const releases = [
  ["release", "notes"],
  ["release", "review"],
];

test("the complete request requires confirmation but the survivors load at 74.9", async () => {
  const all = ["review", "outline", "notes/list", "notes/read", "notes/find"];
  const full = await attempt({ complete: true, confirm: true });
  assert.deepEqual(full.events, [
    [
      "score",
      all,
      { itemCount: 5, tokensUsed: 1544, contextCapacity: 4950 },
      "80.5",
      "strong-warning",
      "click",
    ],
    ["confirmScore", all, "80.5", "click"],
  ]);
  assert.equal(full.result.status, "loaded");
  assert.deepEqual(labels(full.result.items), all);

  const partial = await attempt({ keep: true });
  assert.deepEqual(partial.events, [
    review,
    [
      "score",
      survivors,
      { itemCount: 4, tokensUsed: 1444, contextCapacity: 4950 },
      "74.9",
      "slow-down",
      "none",
    ],
  ]);
  assert.equal(partial.result.status, "loaded");
  assert.deepEqual(labels(partial.result.items), survivors);
  assert.equal(partial.result.warning.score, "74.9");
  assert.equal(partial.result.warning.confirm, "none");
});

const retainedCost = { itemCount: 5, tokensUsed: 1449, contextCapacity: 5000 };
const retainedReview = [
  review,
  ["score", survivors, retainedCost, "75", "strong-warning", "click"],
  ["confirmScore", survivors, "75", "click"],
];

test("retained context rounds the remaining load up to 75 and requires a separate yes", async () => {
  const { result, events } = await attempt({
    retained: true,
    keep: true,
    confirm: true,
  });
  assert.deepEqual(events, retainedReview);
  assert.equal(result.status, "loaded");
  assert.deepEqual(labels(result.items), survivors);
  assert.equal(result.warning.score, "75");
  assert.equal(result.warning.confirm, "click");
});

function assertStopped(result, status) {
  assert.equal(result.status, status);
  assert.ok(!Object.hasOwn(result, "items"));
  assert.match(result.message, /outline \(failed\): Outline unavailable/);
}

for (const [answer, status, decision] of [
  [null, "waiting", "unanswered"],
  [false, "refused", "declined"],
]) {
  test(`loading stops before scoring when keepRest is ${decision}`, async () => {
    const { result, events } = await attempt({ retained: true, keep: answer });
    assert.deepEqual(events, [review, ...releases]);
    assertStopped(result, status);
  });

  test(`prepared entries are released when confirmation at 75 is ${decision}`, async () => {
    const { result, events } = await attempt({
      retained: true,
      keep: true,
      confirm: answer,
    });
    assert.deepEqual(events, [...retainedReview, ...releases]);
    assertStopped(result, status);
    assert.match(result.message, /Load score: 75 \(Strong warning\)/);
  });
}

test("when nobody is present at 75 the survivors wait without a confirmation call", async () => {
  const { result, events } = await attempt({
    retained: true,
    keep: true,
    personPresent: false,
  });
  assert.deepEqual(events, [
    review,
    ["score", survivors, retainedCost, "75", "strong-warning", "waiting"],
    ...releases,
  ]);
  assertStopped(result, "waiting");
  assert.match(result.message, /Load score: 75 \(Strong warning\)/);
});
