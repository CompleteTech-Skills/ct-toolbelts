import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  handleUnload,
  REFRESH_LOADED_ITEMS_ACTION,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import {
  reviewUnloadReclaimedSpace,
  withUnloadReclaimedSpaceReview,
} from "../packages/picker/src/unload-reclaimed-space-review.ts";

const row = (id, name, tokens, kind = "skill") => ({ id, name, tokens, kind });
const guide = row("guide", "Guide", 2000);
const lookup = row("lookup", "Lookup", 200, "tool");

function snapshot(loaded, staying = [], totalContext = 10000) {
  const score = calculateLoadScore({
    totalContext,
    items: [
      ...loaded.map((item) => ({ ...item, loaded: true })),
      ...staying.map((item) => ({ ...item, loaded: false, inContext: true })),
    ],
  });
  return {
    loaded,
    staying,
    warning: describeScore(score, {
      personPresent: true,
      estimate: true,
      usageEstimate: true,
      contextEstimate: false,
    }),
  };
}

// Capture only the two reads made by the existing picker action.
async function unload(before, refreshed, requestedId, ok = true) {
  const calls = [];
  const observed = [];
  const view = await handleUnload(
    { action: ["unload"], item: [requestedId] },
    {
      async read() {
        calls.push("read");
        const next = observed.length === 0 ? before : refreshed;
        if (!next) throw new Error("Refresh failed");
        observed.push(next);
        return next;
      },
      async unload(id) {
        calls.push(id);
        return ok ? { ok: true } : { ok: false, message: "In use." };
      },
    },
  );
  const review = reviewUnloadReclaimedSpace({
    before: observed[0],
    refreshed: observed[1],
    requestedId,
    unloadAccepted: ok,
  });
  const reviewed = withUnloadReclaimedSpaceReview(view, review);
  assert.deepEqual(calls, ["read", requestedId, "read"]);
  return { view, reviewed, review };
}

test("a large skill that stays in context reclaims nothing", async () => {
  const before = snapshot([lookup, guide]);
  const refreshed = snapshot([lookup], [guide]);
  const { review, view, reviewed } = await unload(before, refreshed, guide.id);

  assert.equal(review.beforeTokens, 2200);
  assert.equal(review.refreshedTokens, 2200);
  assert.equal(review.netReclaimedTokens, 0);
  assert.equal(review.requestedChange, 0);
  assert.deepEqual(review.staying, [guide]);
  assert.deepEqual(review.disappeared, []);
  assert.match(reviewed.announcement, /Guide .*still in context/);
  assert.match(reviewed.announcement, /no net space reclaimed/i);
  assert.deepEqual(reviewed.body.slice(0, -1), view.body);
  const html = renderNodes(reviewed.body);
  assert.match(html, /about 2000 tokens \(estimate\)/);
  assert.match(html, /Unload Lookup/);
  assert.doesNotMatch(html, /Unload Guide/);
  assert.doesNotMatch(renderNodes(reviewed.body.slice(-1)), /<form|<button/);
});

test("only the smaller tool disappears while the prior skill still counts", async () => {
  const { review, reviewed } = await unload(
    snapshot([lookup], [guide]),
    snapshot([], [guide]),
    lookup.id,
  );
  assert.deepEqual(review.disappeared, [lookup]);
  assert.deepEqual(review.staying, [guide]);
  assert.equal(review.requestedChange, -200);
  assert.equal(review.otherChange, 0);
  assert.equal(review.netReclaimedTokens, 200);
  assert.match(reviewed.announcement, /Lookup .*disappeared/);
  assert.match(
    reviewed.announcement,
    /Overall, about 200 tokens \(estimate\) were reclaimed/,
  );
  assert.match(reviewed.announcement, /Still counting: Guide/);
});

test("a move to staying and a same-name replacement remain distinct even at equal totals", async () => {
  const replacement = { ...lookup, id: "new" };
  const { review, reviewed } = await unload(
    snapshot([guide, lookup]),
    snapshot([replacement], [guide], 0),
    lookup.id,
  );
  assert.deepEqual(review.staying, [guide]);
  assert.deepEqual(review.disappeared, [lookup]);
  assert.equal(review.requestedChange, -200);
  assert.equal(review.otherChange, 200);
  assert.equal(review.netReclaimedTokens, 0);
  const section = renderNodes(reviewed.body.slice(-1));
  assert.match(section, /Still in context.*Guide \(id guide\).*2000 tokens/);
  assert.match(section, /Lookup \(id new\) arrived/);
  assert.match(reviewed.announcement, /unknown Unknown/);
  assert.doesNotMatch(reviewed.announcement, /score rose|NaN/);
});

test("a different item's expansion outweighs removal and the refreshed score rises", async () => {
  const before = snapshot(
    [lookup, row("other", "Lookup", 100, "tool")],
    [guide],
  );
  const refreshed = snapshot([row("other", "Lookup", 1000, "tool")], [guide]);
  const { review, reviewed } = await unload(before, refreshed, lookup.id);

  assert.equal(review.beforeTokens, 2300);
  assert.equal(review.refreshedTokens, 3000);
  assert.equal(review.requestedChange, -200);
  assert.equal(review.otherChange, 900);
  assert.equal(review.netChange, 700);
  assert.equal(review.netReclaimedTokens, 0);
  assert.deepEqual(review.disappeared, [lookup]);
  assert.ok(
    reviewed.announcement.includes(scoreWarningText(refreshed.warning)),
  );
  assert.match(reviewed.announcement, /score rose from 59 to 76/i);
  assert.match(reviewed.announcement, /grew by about 700 tokens \(estimate\)/);
  const section = renderNodes(reviewed.body.slice(-1));
  assert.match(section, /Lookup \(id lookup\).*disappeared/);
  assert.match(
    section,
    /Lookup \(id other\).*100 to about 1000 tokens \(estimate\).*\+900/,
  );
});

test("retained size corrections, arrivals and departures reconcile by ID in picker order", async () => {
  const before = snapshot(
    [lookup, guide, row("b", "Twin", 50), row("a", "Twin", 10)],
    [row("old", "Prior", 300), row("z", "Zulu", 700)],
  );
  const refreshed = snapshot(
    [
      row("new", "Lookup", 200, "tool"),
      row("b", "Twin", 100),
      row("a", "Twin", 100),
    ],
    [row("z", "Zulu", 500), row("guide", "Updated guide", 1500)],
  );
  const original = structuredClone([before, refreshed]);
  const { review, reviewed } = await unload(before, refreshed, guide.id);
  assert.deepEqual(
    review.staying.map((item) => item.id),
    ["guide", "z"],
  );
  assert.deepEqual(
    review.disappeared.map((item) => item.id),
    ["old", "lookup"],
  );
  assert.equal(review.requestedChange, -500);
  assert.equal(review.otherChange, -360);
  assert.equal(review.netReclaimedTokens, 860);
  const section = renderNodes(reviewed.body.slice(-1));
  assert.match(
    section,
    /Updated guide .*still in context.*1500 tokens \(estimate\)/,
  );
  assert.match(section, /Prior .*Lookup \(id lookup\)/);
  assert.match(section, /Lookup \(id new\).*arrived/);
  assert.match(
    section,
    /Zulu .*700 to about 500 tokens.*Twin \(id a\).*Twin \(id b\)/,
  );
  assert.deepEqual([before, refreshed], original);
});

test("a still-loaded item gets no credit for an unrelated disappearance", async () => {
  const { review, reviewed } = await unload(
    snapshot([guide, lookup]),
    snapshot([guide]),
    guide.id,
  );
  assert.equal(review.requestedChange, 0);
  assert.equal(review.otherChange, -200);
  assert.equal(review.netReclaimedTokens, 200);
  assert.match(reviewed.announcement, /Guide .*still loaded/);
  assert.match(renderNodes(reviewed.body), /Unload Guide/);
});

test("a failed refresh preserves the read-only retry without guessing a saving", async () => {
  const { review, view, reviewed } = await unload(
    snapshot([guide]),
    undefined,
    guide.id,
  );
  assert.equal(review, null);
  assert.strictEqual(reviewed, view);
  assert.match(
    reviewed.announcement,
    /updated size and score data are unavailable/,
  );
  const html = renderNodes(reviewed.body);
  assert.ok(html.includes(REFRESH_LOADED_ITEMS_ACTION));
  assert.doesNotMatch(html, /2000|tokens|reclaimed|name="item"/);
});

test("a refusal never gets a space claim even if the next read differs", async () => {
  const { review, view, reviewed } = await unload(
    snapshot([guide]),
    snapshot([]),
    guide.id,
    false,
  );
  assert.equal(review, null);
  assert.strictEqual(reviewed, view);
  assert.match(reviewed.announcement, /was not unloaded/);
});

test("a stale request or an ambiguous refreshed ID cannot establish a saving", () => {
  const input = {
    before: snapshot([lookup], [guide]),
    refreshed: snapshot([]),
    requestedId: guide.id,
    unloadAccepted: true,
  };
  assert.equal(reviewUnloadReclaimedSpace(input), null);
  assert.throws(
    () =>
      reviewUnloadReclaimedSpace({
        ...input,
        requestedId: lookup.id,
        refreshed: snapshot([guide], [guide]),
      }),
    /Repeated item id/,
  );
});
