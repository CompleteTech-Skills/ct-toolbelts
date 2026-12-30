import test from "node:test";
import assert from "node:assert/strict";
import { planUnload } from "../packages/server/src/unload-plan.ts";
import { summarizeUnloadRetainedReasons } from "../packages/server/src/unload-retained-reason-summary.ts";

const skill = (name, shown = name) => ({ kind: "skill", name, shown });
const tool = (server, name, shown = `${server}/${name}`) => ({
  kind: "tool",
  server,
  name,
  shown,
});
const context = (item, tokens) => ({
  kind: item.kind,
  name: item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
  tokens,
});
const uniqueRequestedItems = (items) => [
  ...new Map(
    items.map((item) => [
      item.kind === "tool"
        ? `tool:${item.server}/${item.name}`
        : `skill:${item.name}`,
      item,
    ]),
  ).values(),
];

test("unnamed unload explains all original items and excludes earlier context", () => {
  const retained = skill("used");
  const released = tool("git", "status");
  const earlier = skill("older");
  const state = {
    loads: { alpha: [retained, released] },
    inContext: {
      "skill:used": context(retained, 12),
      "skill:older": context(earlier, 8),
    },
  };
  const plan = planUnload(state);

  const message = summarizeUnloadRetainedReasons(
    "all loads",
    uniqueRequestedItems(Object.values(state.loads).flat()),
    plan,
  );
  assert.match(
    message,
    /For all loads: removed but still in context: used \(12 tokens\); released completely: git\/status\./,
  );
  assert.match(message, /Start a new session to clear it\./);
  assert.doesNotMatch(message.split(" For all loads: ").at(-1), /older/);
});

test("a belt with shared and exclusive items names owners and both removal outcomes", () => {
  const shared = skill("guide");
  const exclusiveContext = skill("used");
  const exclusiveReleased = tool("docs", "lookup");
  const state = {
    loads: {
      requested: [shared, exclusiveContext, exclusiveReleased],
      beta: [shared],
      gamma: [shared],
    },
    inContext: {
      "skill:guide": context(shared, 20),
      "skill:used": context(exclusiveContext, 7),
    },
  };
  const plan = planUnload(state, "requested");

  const message = summarizeUnloadRetainedReasons(
    "belt requested",
    state.loads.requested,
    plan,
  );
  assert.match(
    message,
    /For belt requested: kept by other belts: guide \(beta, gamma\); removed but still in context: used \(7 tokens\); released completely: docs\/lookup\./,
  );
});

test("same-name tools keep qualified names and identify the remaining owner", () => {
  const selected = tool("alpha", "search");
  const sameName = tool("beta", "search");
  const state = {
    loads: { requested: [selected], other: [sameName] },
    inContext: {},
  };
  const plan = planUnload(state, "tool:alpha/search");

  assert.match(
    summarizeUnloadRetainedReasons("tool:alpha/search", [selected], plan),
    /For tool:alpha\/search: released completely: alpha\/search\./,
  );
});

test("second unload reports the last surviving owner and does not resurrect the first", () => {
  const shared = tool("docs", "search");
  const other = skill("notes");
  const afterFirst = {
    loads: { second: [shared], third: [shared], extra: [other] },
    inContext: { "tool:docs/search": context(shared, 31) },
  };
  const firstPlan = planUnload(afterFirst, "second");
  const secondState = { ...afterFirst, loads: firstPlan.loads };
  const secondPlan = planUnload(secondState, "third");

  assert.match(
    summarizeUnloadRetainedReasons(
      "belt third",
      secondState.loads.third,
      secondPlan,
    ),
    /For belt third: removed but still in context: docs\/search \(31 tokens\)\./,
  );
  assert.deepEqual(Object.keys(secondPlan.loads), ["extra"]);
});
