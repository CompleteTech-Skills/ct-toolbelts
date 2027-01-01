import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  searchEmptyResultReasonsView,
  summarizeSearchEmptyResultReasons,
} from "../packages/picker/src/search-empty-result-reasons.ts";

const source = (name, state, extra = {}) => ({ source: name, state, ...extra });
const snapshot = (sources, query = "current") => ({ query, sources });
const rendered = (search, activeQuery = "current") =>
  renderNodes([searchEmptyResultReasonsView(search, activeQuery)]);

test("all completion orders distinguish pending, partial empty, and no source able to answer", async (t) => {
  const states = ["pending", "empty", "skipped"];
  const permutations = states.flatMap((first) =>
    states
      .filter((second) => second !== first)
      .map((second) => [first, second]),
  );

  for (const order of permutations) {
    await t.test(order.join(" then "), () => {
      const makeSource = (name, state) =>
        state === "skipped"
          ? source(name, state, { reason: "timeout" })
          : source(name, state);
      const search = snapshot(
        order.map((state, i) => makeSource(`s${i}`, state)),
      );
      const summary = summarizeSearchEmptyResultReasons(search, "current");
      if (order.includes("pending")) {
        assert.equal(summary.kind, "waiting");
        assert.match(rendered(search), /Still waiting for/);
      } else if (order.includes("empty")) {
        assert.equal(summary.kind, "partial-empty");
        assert.match(
          rendered(search),
          /No matches among the sources that finished/,
        );
        assert.match(rendered(search), /Timed out/);
      } else {
        assert.equal(summary.kind, "unavailable");
        assert.match(rendered(search), /No source could answer/);
      }
    });
  }
});

test("retry changes waiting copy and keeps every skipped source reason with a late positive result", () => {
  const initial = snapshot([
    source("Alpha", "empty"),
    source("Beta", "skipped", { reason: "offline" }),
    source("Gamma", "skipped", { reason: "limit-reached" }),
  ]);
  assert.equal(
    summarizeSearchEmptyResultReasons(initial, "current").kind,
    "partial-empty",
  );

  const retry = snapshot([
    source("Alpha", "empty"),
    source("Beta", "pending", { previousReason: "offline" }),
    source("Gamma", "skipped", { reason: "limit-reached" }),
  ]);
  assert.match(rendered(retry), /Still waiting for Beta/);
  assert.match(rendered(retry), /Gamma: Rate limit reached/);
  assert.doesNotMatch(
    rendered(retry),
    /No matches among the sources that finished/,
  );

  const latePositive = snapshot([
    source("Alpha", "empty"),
    source("Beta", "results", { count: 2 }),
    source("Gamma", "skipped", { reason: "limit-reached" }),
  ]);
  assert.equal(searchEmptyResultReasonsView(latePositive, "current"), null);
  const summary = summarizeSearchEmptyResultReasons(latePositive, "current");
  assert.deepEqual(summary.skipped, [
    { source: "Gamma", reason: "limit-reached" },
  ]);
});

test("zero-result recovery clears the recovered failure and retains other failures", () => {
  const recovered = snapshot([
    source("Alpha", "empty"),
    source("Beta", "empty", { previousReason: "offline" }),
    source("Gamma", "skipped", { reason: "timeout" }),
  ]);
  const summary = summarizeSearchEmptyResultReasons(recovered, "current");
  assert.equal(summary.kind, "partial-empty");
  assert.deepEqual(summary.skipped, [{ source: "Gamma", reason: "timeout" }]);
  assert.match(
    rendered(recovered),
    /No matches among the sources that finished/,
  );
  assert.match(rendered(recovered), /Gamma: Timed out/);
});

test("a new query never inherits an old query's empty result", () => {
  const previous = snapshot([source("Alpha", "empty")], "old");
  assert.equal(
    summarizeSearchEmptyResultReasons(previous, "new").kind,
    "stale",
  );
  assert.equal(searchEmptyResultReasonsView(previous, "new"), null);
});
