import assert from "node:assert/strict";
import test from "node:test";
import {
  planUnattendedLoad,
  whatWasLeftOut,
} from "../packages/core/src/smaller-load.ts";
import { planWaitingLoadRetry } from "../packages/core/src/waiting-load-retry.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";

const baseSettings = {
  warning: 20,
  slowDown: 40,
  strongWarning: 60,
  multiplier: 5,
};

const belt = { id: "belt:prefs", name: "Prefs Belt", version: "1.0.0" };

function makeQueue() {
  let id = 0;
  return createWaitingRequests({
    now: () => new Date("2026-12-30T10:00:00.000Z"),
    newId: () => `request-${++id}`,
  });
}

const item = (id, name, tokens, kind = "tool") => ({ id, name, kind, tokens });

test("lower custom strongWarning threshold waits at the custom limit and carries it through messages", () => {
  // With totalContext = 100_000 and multiplier = 5:
  // 1 item of 23_800 tokens => (1 + 119) / 2 = 60 (below default 75, at custom 60)
  const requested = [item("big", "Big Tool", 23_800)];
  const defaultPlan = planUnattendedLoad(requested, {
    totalContext: 100_000,
    alreadyLoaded: [],
  });
  assert.equal(defaultPlan.status, "go-ahead");
  assert.equal(defaultPlan.score.display, "60");
  assert.equal(defaultPlan.score.level, "slow-down");

  const waitingRequests = makeQueue();
  const custom = planWaitingLoadRetry({
    requested,
    context: {
      totalContext: 100_000,
      alreadyLoaded: [],
      settings: baseSettings,
    },
    belt,
    waitingRequests,
  });

  assert.equal(custom.plan.status, "waiting");
  assert.equal(custom.plan.limit, 60);
  assert.equal(custom.plan.score.display, "60");
  assert.equal(custom.plan.score.level, "strong-warning");
  assert.match(custom.plan.agentMessage, /Load score is 60 \(limit 60\)\./);
  assert.match(
    custom.plan.agentMessage,
    /A smaller choice under 60 goes ahead\./,
  );
  assert.match(custom.plan.agentMessage, /still waits for the user/i);
  assert.match(custom.plan.agentMessage, /Do not confirm it for the user\./);
  assert.equal(custom.waitingRequest?.status, "waiting");
  assert.equal(custom.waitingRequest?.answeredAt, null);
  assert.equal(waitingRequests.list().length, 1);
  assert.equal(waitingRequests.list()[0].reason, custom.plan.agentMessage);
});

test("exact half-up crossing at a custom threshold triggers waiting and below it goes ahead", () => {
  // With totalContext = 100_000 and multiplier = 5:
  // 1 item of 23_780 tokens => rawScore = (1 + 118.9) / 2 = 59.95 -> displays as "60"
  // 1 item of 23_760 tokens => rawScore = (1 + 118.8) / 2 = 59.9 -> displays as "59.9"
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [],
    settings: baseSettings,
  };

  const below = planUnattendedLoad(
    [item("below", "Below Tool", 23_760)],
    context,
  );
  assert.equal(below.status, "go-ahead");
  assert.ok(below.score.rawScore !== null && below.score.rawScore < 59.95);
  assert.equal(below.score.display, "59.9");
  assert.equal(below.score.level, "slow-down");

  const halfUp = planUnattendedLoad(
    [item("edge", "Edge Tool", 23_780)],
    context,
  );
  assert.equal(halfUp.status, "waiting");
  assert.equal(halfUp.limit, 60);
  assert.equal(halfUp.score.rawScore, 59.95);
  assert.equal(halfUp.score.display, "60");
  assert.equal(halfUp.score.level, "strong-warning");
  assert.match(halfUp.agentMessage, /Load score is 60 \(limit 60\)\./);
  assert.match(halfUp.agentMessage, /A smaller choice under 60 goes ahead\./);
});

test("changed multiplier in settings applies through scoreWithSettings", () => {
  const higherMultiplierSettings = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 10,
  };
  // With totalContext = 100_000, 1 item of 12_000 tokens:
  // multiplier 5 => (1 + 60) / 2 = 30.5 (warning)
  // multiplier 10 => (1 + 120) / 2 = 60.5 (strong-warning at limit 60)
  const requested = [item("mod", "Moderate Tool", 12_000)];

  const defaultMult = planUnattendedLoad(requested, {
    totalContext: 100_000,
    alreadyLoaded: [],
    settings: baseSettings,
  });
  assert.equal(defaultMult.status, "go-ahead");
  assert.equal(defaultMult.score.display, "30.5");
  assert.equal(defaultMult.score.level, "warning");

  const customMult = planUnattendedLoad(requested, {
    totalContext: 100_000,
    alreadyLoaded: [],
    settings: higherMultiplierSettings,
  });
  assert.equal(customMult.status, "waiting");
  assert.equal(customMult.limit, 60);
  assert.equal(customMult.score.display, "60.5");
  assert.equal(customMult.score.level, "strong-warning");
  assert.match(customMult.agentMessage, /Load score is 60\.5 \(limit 60\)\./);
});

test("smaller selection below custom limit goes ahead, carries limit in omission reasons and returning summary, and keeps request pending", () => {
  const requested = [
    item("large", "Large Tool", 22_000),
    item("small", "Small Skill", 2_000, "skill"),
  ];
  // Full: 2 items, 24_000 tokens => (2 + 120) / 2 = 61 (at limit 60 -> waiting)
  // Small: 1 item, 2_000 tokens => (1 + 10) / 2 = 5.5 (below limit 60 -> go-ahead)
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [],
    settings: baseSettings,
  };
  const waitingRequests = makeQueue();

  const full = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
  });
  assert.equal(full.plan.status, "waiting");
  assert.equal(full.plan.limit, 60);
  assert.equal(full.waitingRequest?.status, "waiting");

  const smaller = planWaitingLoadRetry({
    requested,
    context,
    belt,
    waitingRequests,
    pendingRequestId: full.waitingRequest.id,
    chosenIds: ["small"],
  });
  assert.equal(smaller.plan.status, "go-ahead");
  assert.equal(smaller.plan.score.display, "5.5");
  assert.equal(smaller.plan.score.level, "good");
  assert.deepEqual(
    smaller.plan.items.map((entry) => entry.id),
    ["small"],
  );
  assert.deepEqual(
    smaller.plan.leftOut.map((entry) => entry.id),
    ["large"],
  );
  assert.equal(
    smaller.plan.leftOut[0].reason,
    "Left out because the full load scored 61 (limit 60).",
  );
  assert.equal(
    smaller.whatWasLeftOut,
    [
      "Items left out so the load could go ahead (score 5.5, limit 60):",
      "- Large Tool (22000 tokens): Left out because the full load scored 61 (limit 60).",
      "You can still load them.",
    ].join("\n"),
  );
  assert.equal(waitingRequests.list().length, 1);
  assert.equal(waitingRequests.list()[0].status, "waiting");
  assert.equal(waitingRequests.list()[0].answeredAt, null);

  // Calling whatWasLeftOut without explicit limit preserves default 75.
  assert.match(
    whatWasLeftOut(smaller.plan.score, smaller.plan.leftOut),
    /score 5\.5, limit 75/,
  );
});

test("scores the omitted full load with custom settings and reports the effective limit", () => {
  const requested = [
    item("large", "Large Tool", 12_000),
    item("small", "Small Skill", 2_000, "skill"),
  ];
  const context = {
    totalContext: 100_000,
    alreadyLoaded: [],
    settings: {
      warning: 20,
      slowDown: 40,
      strongWarning: 60,
      multiplier: 10,
    },
  };

  const subset = planUnattendedLoad(requested, context, ["small"]);
  assert.equal(subset.status, "go-ahead");
  assert.equal(subset.leftOut[0].requiredByWarning, true);
  assert.equal(
    subset.leftOut[0].reason,
    "Left out because the full load scored 71 (limit 60).",
  );
  assert.equal(
    whatWasLeftOut(subset.score, subset.leftOut, 60),
    [
      "Items left out so the load could go ahead (score 10.5, limit 60):",
      "- Large Tool (12000 tokens): Left out because the full load scored 71 (limit 60).",
      "You can still load them.",
    ].join("\n"),
  );
});

test("rejects conflicting settings and multiplier inputs without queue side effects", () => {
  const waitingRequests = makeQueue();
  const requested = [item("a", "Tool A", 25_000)];

  assert.throws(
    () =>
      planUnattendedLoad(requested, {
        totalContext: 100_000,
        alreadyLoaded: [],
        settings: baseSettings,
        multiplier: 5,
      }),
    (err) =>
      err instanceof RangeError &&
      err.message === "Provide either settings or multiplier, not both.",
  );

  assert.throws(
    () =>
      planWaitingLoadRetry({
        requested,
        context: {
          totalContext: 100_000,
          alreadyLoaded: [],
          settings: baseSettings,
          multiplier: 8,
        },
        belt,
        waitingRequests,
      }),
    (err) =>
      err instanceof RangeError &&
      err.message === "Provide either settings or multiplier, not both.",
  );
  assert.equal(waitingRequests.list().length, 0);
});

test("rejects invalid settings without queue side effects", () => {
  const waitingRequests = makeQueue();
  const requested = [item("a", "Tool A", 25_000)];

  assert.throws(
    () =>
      planWaitingLoadRetry({
        requested,
        context: {
          totalContext: 100_000,
          alreadyLoaded: [],
          settings: {
            warning: 50,
            slowDown: 40,
            strongWarning: 60,
            multiplier: 5,
          },
        },
        belt,
        waitingRequests,
      }),
    RangeError,
  );
  assert.equal(waitingRequests.list().length, 0);
});

test("preserves zero-capacity waiting behavior with custom settings and reports effective limit", () => {
  const requested = [item("a", "Tool A", 5_000)];
  const waitingRequests = makeQueue();

  const result = planWaitingLoadRetry({
    requested,
    context: {
      totalContext: 0,
      alreadyLoaded: [],
      settings: baseSettings,
    },
    belt,
    waitingRequests,
  });

  assert.equal(result.plan.status, "waiting");
  assert.equal(result.plan.limit, 60);
  assert.equal(result.plan.score.level, null);
  assert.equal(result.plan.score.contextCapacity, 0);
  assert.equal(
    result.plan.agentMessage,
    [
      "Load score is unknown (limit 60).",
      "The full load still waits for the user. Do not confirm it for the user.",
      "The context size is unknown, so no smaller choice goes ahead.",
      "Items by size:",
      "- Tool A (5000 tokens)",
    ].join("\n"),
  );
  assert.equal(result.waitingRequest?.status, "waiting");
  assert.equal(waitingRequests.list().length, 1);
});

test("preserves default limit 75 and legacy multiplier behavior when settings are omitted", () => {
  const requested = [item("a", "Tool A", 29_800)];

  const defaultPlan = planUnattendedLoad(requested, {
    totalContext: 100_000,
    alreadyLoaded: [],
  });
  assert.equal(defaultPlan.status, "waiting");
  assert.equal(defaultPlan.limit, 75);
  assert.match(defaultPlan.agentMessage, /limit 75/);

  const legacyMultPlan = planUnattendedLoad([item("b", "Tool B", 15_000)], {
    totalContext: 100_000,
    alreadyLoaded: [],
    multiplier: 10,
  });
  assert.equal(legacyMultPlan.status, "waiting");
  assert.equal(legacyMultPlan.limit, 75);
  assert.equal(legacyMultPlan.score.display, "75.5");
  assert.equal(legacyMultPlan.score.level, "strong-warning");
});
