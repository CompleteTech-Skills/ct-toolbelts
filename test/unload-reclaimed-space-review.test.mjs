import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  handleUnload,
  loadedItemsView,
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
import { buildLoadedSnapshot } from "../packages/picker/src/usage-unload-snapshot.ts";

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
    contextItems: [...loaded, ...staying],
    warning: describeScore(score, {
      personPresent: true,
      estimate: true,
      usageEstimate: true,
      contextEstimate: false,
    }),
  };
}

function usageSnapshot(state) {
  return { ...buildLoadedSnapshot(state), contextItems: state.context.items };
}

const session = startUsageContext({
  report: { totalWindow: 10_000, freeSpace: null },
  userSetting: null,
});
const tool = {
  kind: "tool",
  serverId: "s",
  name: "lookup",
  loaded: true,
  resident: false,
  tokens: 500,
};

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

test("a 500-token tool can be unloaded but only a shown definition frees context", async () => {
  for (const definitionInContext of [false, true]) {
    const item = { ...tool, definitionInContext };
    const loaded = applyUsageContext(session, {
      basis: "reported",
      items: [item],
    });
    const unloaded = applyUsageContext(loaded, {
      basis: "reported",
      items: [{ ...item, loaded: false }],
    });
    const before = usageSnapshot(loaded);
    assert.equal(before.loaded[0].tokens, 500);
    assert.match(renderNodes(loadedItemsView(before).body), /Unload s\/lookup/);
    const { review, reviewed } = await unload(
      before,
      usageSnapshot(unloaded),
      usageItemId(item),
    );

    const counted = definitionInContext ? 500 : 0;
    assert.equal(calculateLoadScore(loaded.scoreInput).tokensUsed, counted);
    assert.equal(calculateLoadScore(unloaded.scoreInput).tokensUsed, 0);
    assert.equal(review.beforeTokens, counted);
    assert.equal(review.refreshedTokens, 0);
    assert.equal(review.requested.tokens, counted);
    assert.equal(review.requestedChange, definitionInContext ? -500 : 0);
    assert.equal(review.netReclaimedTokens, counted);
    assert.equal(review.otherChange, 0);
    assert.match(
      reviewed.announcement,
      definitionInContext
        ? /This unload reclaimed about 500 tokens .* from the selected item/
        : /accounted for about 0 tokens .*reclaimed no space from the selected item/,
    );
    assert.equal(before.loaded[0].tokens, 500);
  }
});

test("a definition entering context during another unload offsets the released tokens", async () => {
  const skill = {
    kind: "skill",
    name: "notes",
    tokens: 500,
    loaded: true,
    resident: false,
  };
  const resident = {
    ...skill,
    name: "prior",
    loaded: false,
    resident: true,
    tokens: 80,
  };
  const loaded = applyUsageContext(session, {
    basis: "reported",
    items: [skill, resident, { ...tool, definitionInContext: false }],
  });
  const refreshed = applyUsageContext(loaded, {
    basis: "reported",
    items: [
      { ...skill, loaded: false },
      { ...tool, definitionInContext: true },
    ],
  });
  const { review, reviewed } = await unload(
    usageSnapshot(loaded),
    usageSnapshot(refreshed),
    usageItemId(skill),
  );

  assert.equal(review.beforeTokens, 580);
  assert.equal(review.refreshedTokens, 580);
  assert.equal(review.requestedChange, -500);
  assert.equal(review.otherChange, 500);
  assert.equal(review.netReclaimedTokens, 500);
  assert.match(reviewed.announcement, /This unload reclaimed about 500 tokens/);
  assert.match(
    renderNodes(reviewed.body.slice(-1)),
    /s\/lookup .*changed from about 0 to about 500 tokens .*\+500/,
  );
});

test("showing a zero-token definition explains a new warning while the unloaded skill stays in context", async () => {
  const skill = { kind: "skill", name: "notes" };
  const lookup = { kind: "tool", serverId: "s", name: "lookup" };
  const events = [
    { ...skill, event: "loaded", text: "x".repeat(3832) },
    { ...lookup, event: "loaded", codeMode: true },
  ];
  const loaded = applyUsageContext(session, { events });
  const refreshed = applyUsageContext(loaded, {
    events: [
      ...events,
      { ...skill, event: "unloaded" },
      { ...lookup, event: "definition-shown" },
    ],
  });
  const before = usageSnapshot(loaded);
  const after = usageSnapshot(refreshed);
  assert.equal(calculateLoadScore(loaded.scoreInput).itemCount, 1);
  assert.equal(calculateLoadScore(refreshed.scoreInput).itemCount, 2);
  assert.equal(before.warning.label, "Good");
  assert.equal(after.warning.label, "Warning");

  const { review, reviewed } = await unload(before, after, usageItemId(skill));
  assert.equal(review.beforeTokens, 958);
  assert.equal(review.refreshedTokens, 958);
  assert.equal(review.netReclaimedTokens, 0);
  assert.equal(review.otherChange, 0);
  assert.deepEqual(review.otherSizeChanges, [
    { row: after.loaded[0], previousTokens: 0, countChange: "started" },
  ]);
  assert.match(
    reviewed.announcement,
    /reclaimed no space from the selected item.*score rose from 24\.5 to 25/,
  );
  const section = renderNodes(reviewed.body.slice(-1));
  assert.match(section, /s\/lookup .*started counting toward the score/);
  assert.match(
    reviewed.announcement,
    /s\/lookup .*started counting toward the score/,
  );
  assert.doesNotMatch(section, /arrived|changed from|grew|shrank/);
});

test("only the zero-token tool that leaves context stops counting", async () => {
  const zero = { ...tool, tokens: 0 };
  const other = { ...zero, serverId: "other" };
  const skill = { kind: "skill", name: "notes", tokens: 5, resident: false };
  const loaded = applyUsageContext(session, {
    basis: "reported",
    items: [{ ...skill, loaded: true }, zero, other],
  });
  const refreshed = applyUsageContext(loaded, {
    basis: "reported",
    items: [
      { ...skill, loaded: false, inContext: true },
      { ...zero, definitionInContext: false },
    ],
  });
  const { review, reviewed } = await unload(
    usageSnapshot(loaded),
    usageSnapshot(refreshed),
    usageItemId(skill),
  );
  assert.equal(review.netChange, 0);
  assert.equal(review.netReclaimedTokens, 0);
  assert.equal(review.otherSizeChanges.length, 1);
  const change = review.otherSizeChanges[0];
  assert.equal(change.row.id, usageItemId(zero));
  assert.equal(change.countChange, "stopped");
  const section = renderNodes(reviewed.body.slice(-1));
  assert.match(section, /s\/lookup .*stopped counting toward the score/);
  assert.doesNotMatch(section, /other\/lookup|changed from|grew|shrank/);
});

test("the selected tool can stay loaded and stop counting without freeing tokens", async () => {
  const { review, reviewed } = await unload(
    snapshot([{ ...lookup, tokens: 0 }]),
    snapshot([{ ...lookup, definitionInContext: false }]),
    lookup.id,
  );
  assert.equal(review.requestedStatus, "still loaded");
  assert.equal(review.requestedChange, 0);
  assert.equal(review.netReclaimedTokens, 0);
  assert.deepEqual(review.otherSizeChanges, []);
  assert.match(
    reviewed.announcement,
    /Lookup .*still loaded.*stopped counting toward the score/,
  );
});

test("a tool can stay loaded while its definition leaves context", async () => {
  const loaded = applyUsageContext(session, {
    basis: "reported",
    items: [tool],
  });
  const refreshed = applyUsageContext(loaded, {
    basis: "reported",
    items: [{ ...tool, definitionInContext: false }],
  });
  const { review, reviewed } = await unload(
    usageSnapshot(loaded),
    usageSnapshot(refreshed),
    usageItemId(tool),
  );
  assert.equal(review.requestedStatus, "still loaded");
  assert.equal(review.refreshedTokens, 0);
  assert.equal(review.requestedChange, -500);
  assert.equal(review.netReclaimedTokens, 500);
  assert.match(
    renderNodes(reviewed.body),
    /about 500 tokens .*Unload s\/lookup/,
  );
});

test("a display snapshot alone on either read cannot establish savings", async () => {
  const loaded = applyUsageContext(session, {
    basis: "reported",
    items: [tool],
  });
  for (const [before, refreshed] of [
    [buildLoadedSnapshot(loaded), usageSnapshot(session)],
    [usageSnapshot(loaded), buildLoadedSnapshot(session)],
  ]) {
    const { review, view, reviewed } = await unload(
      before,
      refreshed,
      usageItemId(tool),
    );
    assert.equal(review, null);
    assert.strictEqual(reviewed, view);
  }
});

test("fractional growth can exactly offset a disappearance", async () => {
  for (const [freed, prior, current] of [
    [100.4, 200.3, 300.7],
    [0.1, 0.2, 0.3],
  ]) {
    const { review, reviewed } = await unload(
      snapshot([
        { ...guide, tokens: freed },
        { ...lookup, tokens: prior },
      ]),
      snapshot([{ ...lookup, tokens: current }]),
      guide.id,
    );
    assert.equal(review.beforeTokens, current);
    assert.equal(review.refreshedTokens, current);
    assert.equal(review.requestedChange, -freed);
    assert.equal(review.otherChange, freed);
    assert.equal(review.netChange, 0);
    assert.equal(review.netReclaimedTokens, freed);
    assert.match(reviewed.announcement, /This unload reclaimed/);
    const section = renderNodes(reviewed.body.slice(-1));
    assert.ok(section.includes(`stayed at about ${current} tokens`));
    assert.ok(section.includes(`(+${freed})`));
  }
});

test("an unchanged fractional item contributes no change when another disappears", async () => {
  const unchanged = { ...lookup, tokens: 200.3 };
  const { review, reviewed } = await unload(
    snapshot([{ ...guide, tokens: 100.4 }, unchanged]),
    snapshot([unchanged]),
    guide.id,
  );
  assert.equal(review.otherChange, 0);
  assert.deepEqual(review.otherSizeChanges, []);
  assert.equal(review.netReclaimedTokens, 100.4);
  assert.doesNotMatch(reviewed.announcement, /other items|shrank|grew/);
});

test("fractional resizes of retained items keep both signed changes exact", async () => {
  const { review, reviewed } = await unload(
    snapshot([{ ...guide, tokens: 0.3 }], [{ ...lookup, tokens: 0.8 }]),
    snapshot(
      [],
      [
        { ...guide, tokens: 0.2 },
        { ...lookup, tokens: 0.7 },
      ],
    ),
    guide.id,
  );
  assert.equal(review.requestedChange, -0.1);
  assert.equal(review.otherChange, -0.1);
  assert.equal(review.netReclaimedTokens, 0);
  assert.match(renderNodes(reviewed.body.slice(-1)), /Lookup .*\(-0\.1\)/);
});

test("small real savings survive rounding of a much larger total", async () => {
  const { review, reviewed } = await unload(
    snapshot([
      { ...guide, tokens: 1e-7 },
      { ...lookup, tokens: 1e12 },
    ]),
    snapshot([{ ...lookup, tokens: 1e12 }]),
    guide.id,
  );
  assert.equal(review.netReclaimedTokens, 1e-7);
  assert.equal(review.otherChange, 0);
  assert.match(
    renderNodes(reviewed.body.slice(-1)),
    /both estimates round to 1000000000000 tokens/i,
  );
});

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
  assert.match(
    reviewed.announcement,
    /reclaimed no space from the selected item/i,
  );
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
    /This unload reclaimed about 200 tokens \(estimate\) from the selected item/,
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
  assert.equal(review.netReclaimedTokens, 200);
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
  assert.equal(review.netReclaimedTokens, 200);
  assert.deepEqual(review.disappeared, [lookup]);
  assert.ok(
    reviewed.announcement.includes(scoreWarningText(refreshed.warning)),
  );
  assert.match(reviewed.announcement, /score rose from 59 to 76/i);
  assert.match(
    reviewed.announcement,
    /This unload reclaimed about 200 tokens \(estimate\) from the selected item/,
  );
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
  assert.equal(review.netReclaimedTokens, 0);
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
  assert.equal(review.netReclaimedTokens, 0);
  assert.match(reviewed.announcement, /Guide .*still loaded/);
  assert.match(renderNodes(reviewed.body), /Unload Guide/);
});

test("an item that stays in context gets no credit for another item's disappearance", async () => {
  const { review, reviewed } = await unload(
    snapshot([guide, lookup]),
    snapshot([], [guide]),
    guide.id,
  );
  assert.equal(review.requestedStatus, "still in context");
  assert.equal(review.requestedChange, 0);
  assert.equal(review.otherChange, -200);
  assert.equal(review.netReclaimedTokens, 0);
  assert.match(
    reviewed.announcement,
    /Guide .*still in context.*reclaimed no space from the selected item/,
  );
  assert.match(renderNodes(reviewed.body.slice(-1)), /Lookup .*200 tokens/);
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
  for (const refreshed of [
    { ...snapshot([guide], [guide]), contextItems: [guide] },
    { ...snapshot([guide]), contextItems: [guide, guide] },
  ]) {
    assert.throws(
      () =>
        reviewUnloadReclaimedSpace({
          ...input,
          requestedId: lookup.id,
          refreshed,
        }),
      /Repeated item id/,
    );
  }
});
