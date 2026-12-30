import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import {
  beltView,
  readLoadRequest,
  readRescoreRequest,
  rescoreBeltSelection,
  SCORE_ITEMS_ACTION,
} from "../packages/picker/src/belt-view.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function makeItems() {
  return [
    {
      id: "skill-light",
      kind: "skill",
      name: "Light skill",
      description: "Small helper skill.",
      provider: "Acme",
      trust: "verified",
      tokens: 500,
    },
    {
      id: "tool-heavy",
      kind: "tool",
      name: "Heavy tool",
      description: "Large analysis tool.",
      provider: "Acme",
      trust: "verified",
      tokens: 3000,
    },
    {
      id: "tool-offline",
      kind: "tool",
      name: "Offline tool",
      provider: null,
      trust: "unverified",
      tokens: null,
      unavailable: "Missing runtime",
    },
  ];
}

function scoreItemsFor(
  items,
  { totalContext = 10000, personPresent = true } = {},
) {
  const score = calculateLoadScore({
    items: items.map((item) => ({
      kind: item.kind,
      tokens: item.tokens,
      loaded: true,
    })),
    totalContext,
  });
  return describeScore(score, { estimate: false, personPresent });
}

function makeInput(overrides = {}) {
  const items = overrides.items ?? makeItems();
  const available = items.filter(
    (item) => item.unavailable === undefined || item.unavailable === "",
  );
  return {
    requestId: "req-1",
    name: "Analysis belt",
    description: "Preview a smaller selection before loading.",
    items,
    warning: scoreItemsFor(available),
    ...overrides,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function formValuesForUpdateScore(html, uncheckedIds = []) {
  const form = html.match(/<form[^>]*>([\s\S]*?)<\/form>/)?.[1];
  assert.ok(form, "selection form exists");
  const requestMatch = form.match(
    /<input type="hidden" name="request" value="([^"]+)">/,
  );
  assert.ok(requestMatch, "hidden request input exists");
  const buttonMatch = form.match(
    /<button type="submit" name="action" value="score-items" formnovalidate>Update score<\/button>/,
  );
  assert.ok(buttonMatch, "keyboard-submittable Update score button exists");

  const unchecked = new Set(uncheckedIds);
  const items = [
    ...form.matchAll(
      /<input type="checkbox" name="item" value="([^"]+)" checked>/g,
    ),
  ]
    .map((match) => match[1])
    .filter((id) => !unchecked.has(id));

  return {
    action: [SCORE_ITEMS_ACTION],
    request: [requestMatch[1]],
    item: items,
  };
}

test("keyboard submission of score-items previews a smaller selection without loading", async () => {
  const current = makeInput();
  const initialHtml = renderNodes(beltView(current).body);

  // Confirm initial view starts at strong-warning (2 items, 3500 / 10000 tokens).
  assert.equal(current.warning.level, "strong-warning");
  assert.equal(current.warning.confirm, "click");
  assert.match(
    initialHtml,
    /<input type="checkbox" name="confirmed" value="yes" required>/,
  );

  // Simulate keyboard submission of Update score (formnovalidate bypasses required confirmation).
  const values = formValuesForUpdateScore(initialHtml, ["tool-heavy"]);
  assert.deepEqual(values.item, ["skill-light"]);

  let loadCalls = 0;
  let scoreCalls = 0;
  const runLoad = () => {
    loadCalls += 1;
  };

  const result = await rescoreBeltSelection({
    values,
    current,
    nextRequestId: () => "req-2",
    score: async ({ requestId, items }) => {
      scoreCalls += 1;
      assert.equal(requestId, "req-2");
      assert.deepEqual(
        items.map((item) => item.id),
        ["skill-light"],
      );
      // Defensive copy check: mutating callback input does not affect current.items.
      items[0].name = "Mutated";
      return scoreItemsFor(items);
    },
  });

  assert.equal(scoreCalls, 1);
  assert.equal(loadCalls, 0);
  assert.equal(current.items[0].name, "Light skill");
  assert.equal(result.ok, true);
  assert.equal(result.requestId, "req-2");
  assert.deepEqual(result.items, ["skill-light"]);
  assert.equal(result.current.warning.level, "good");
  assert.equal(result.current.warning.confirm, "none");

  const nextHtml = renderNodes(result.view.body);
  assert.match(nextHtml, /name="request" value="req-2"/);
  assert.match(nextHtml, /name="item" value="skill-light" checked/);
  assert.doesNotMatch(nextHtml, /name="item" value="tool-heavy"/);
  assert.doesNotMatch(nextHtml, /name="confirmed"/);
  assert.equal(
    result.view.announcement,
    scoreWarningText(result.current.warning),
  );

  // Old request id and old full list are both rejected by the strict load reader.
  assert.equal(
    readLoadRequest(
      { request: ["req-1"], item: ["skill-light"] },
      result.current,
    ).ok,
    false,
  );
  assert.equal(
    readLoadRequest(
      { request: ["req-2"], item: ["skill-light", "tool-heavy"] },
      result.current,
    ).ok,
    false,
  );

  // Final load reader allows only the exact rescored subset on the fresh request id.
  const loaded = readLoadRequest(
    { request: ["req-2"], item: ["skill-light"] },
    result.current,
  );
  assert.deepEqual(loaded, { ok: true, items: ["skill-light"] });
  if (loaded.ok) runLoad();
  assert.equal(loadCalls, 1);
});

test("rejects empty, duplicate, unknown, wrong-action, and stale-request rescore choices", async () => {
  const current = makeInput();
  let scoreCalls = 0;
  let loadCalls = 0;

  const badInputs = [
    { action: [SCORE_ITEMS_ACTION], request: ["req-1"] },
    { action: [SCORE_ITEMS_ACTION], request: ["req-1"], item: [] },
    {
      action: [SCORE_ITEMS_ACTION],
      request: ["req-1"],
      item: ["skill-light", "skill-light"],
    },
    {
      action: [SCORE_ITEMS_ACTION],
      request: ["req-1"],
      item: ["skill-light", "does-not-exist"],
    },
    {
      action: ["load-items"],
      request: ["req-1"],
      item: ["skill-light"],
    },
    {
      action: [SCORE_ITEMS_ACTION, "load-items"],
      request: ["req-1"],
      item: ["skill-light"],
    },
    {
      action: [SCORE_ITEMS_ACTION],
      request: ["req-old"],
      item: ["skill-light"],
    },
    {
      action: [SCORE_ITEMS_ACTION],
      request: ["req-1", "req-1"],
      item: ["skill-light"],
    },
    { action: [SCORE_ITEMS_ACTION], item: ["skill-light"] },
  ];

  for (const values of badInputs) {
    assert.equal(readRescoreRequest(values, current).ok, false);
    const result = await rescoreBeltSelection({
      values,
      current,
      nextRequestId: () => "req-2",
      score: async () => {
        scoreCalls += 1;
        return current.warning;
      },
    });
    assert.equal(result.ok, false);
  }

  assert.equal(scoreCalls, 0);
  assert.equal(loadCalls, 0);
});

test("rejects unavailable rows in rescore selection without scoring or loading", async () => {
  const current = makeInput();
  let scoreCalls = 0;

  const html = renderNodes(beltView(current).body);
  assert.doesNotMatch(html, /type="checkbox" name="item" value="tool-offline"/);

  for (const item of [["tool-offline"], ["skill-light", "tool-offline"]]) {
    const result = await rescoreBeltSelection({
      values: { action: [SCORE_ITEMS_ACTION], request: ["req-1"], item },
      current,
      nextRequestId: () => "req-2",
      score: async () => {
        scoreCalls += 1;
        return current.warning;
      },
    });
    assert.equal(result.ok, false);
    assert.match(result.message, /Unavailable item/i);
  }

  assert.equal(scoreCalls, 0);
});

test("never carries a previous confirmation across previews", async () => {
  const items = [
    {
      id: "skill-a",
      kind: "skill",
      name: "Skill A",
      provider: "Acme",
      trust: "verified",
      tokens: 3000,
    },
    {
      id: "skill-b",
      kind: "skill",
      name: "Skill B",
      provider: "Acme",
      trust: "verified",
      tokens: 500,
    },
  ];
  const current = makeInput({ items, warning: scoreItemsFor(items) });
  assert.equal(current.warning.level, "strong-warning");
  assert.equal(current.warning.confirm, "click");

  // Previous confirmation checkbox was ticked before submitting score-items.
  const preview = await rescoreBeltSelection({
    values: {
      action: [SCORE_ITEMS_ACTION],
      request: ["req-1"],
      item: ["skill-a"],
      confirmed: ["yes"],
    },
    current,
    nextRequestId: () => "req-2",
    score: async ({ items: nextItems }) => scoreItemsFor(nextItems),
  });

  assert.equal(preview.ok, true);
  assert.equal(preview.current.warning.level, "strong-warning");
  assert.equal(preview.current.warning.confirm, "click");

  const html = renderNodes(preview.view.body);
  assert.match(
    html,
    /<input type="checkbox" name="confirmed" value="yes" required>/,
  );
  assert.doesNotMatch(
    html,
    /<input type="checkbox" name="confirmed" value="yes"[^>]*checked/,
  );

  // Loading without a fresh confirmation is still refused.
  assert.equal(
    readLoadRequest({ request: ["req-2"], item: ["skill-a"] }, preview.current)
      .ok,
    false,
  );
  assert.deepEqual(
    readLoadRequest(
      { request: ["req-2"], item: ["skill-a"], confirmed: ["yes"] },
      preview.current,
    ),
    { ok: true, items: ["skill-a"] },
  );
});

test("waiting warning stays blocked until a smaller selection crosses below strong-warning", async () => {
  const items = [
    {
      id: "skill-a",
      kind: "skill",
      name: "Skill A",
      provider: "Acme",
      trust: "verified",
      tokens: 1000,
    },
    {
      id: "skill-b",
      kind: "skill",
      name: "Skill B",
      provider: "Acme",
      trust: "verified",
      tokens: 2500,
    },
  ];
  const current = makeInput({
    items,
    warning: scoreItemsFor(items, { personPresent: false }),
  });
  assert.equal(current.warning.confirm, "waiting");

  const preview = await rescoreBeltSelection({
    values: {
      action: [SCORE_ITEMS_ACTION],
      request: ["req-1"],
      item: ["skill-a"],
    },
    current,
    nextRequestId: () => "req-2",
    score: async ({ items: nextItems }) =>
      scoreItemsFor(nextItems, { personPresent: false }),
  });

  assert.equal(preview.ok, true);
  assert.equal(preview.current.warning.level, "warning");
  assert.equal(preview.current.warning.confirm, "none");

  const html = renderNodes(preview.view.body);
  assert.match(
    html,
    /<button type="submit" name="action" value="load-items">Load<\/button>/,
  );
  assert.doesNotMatch(html, /Waiting for a person/);
  assert.equal(
    readLoadRequest({ request: ["req-1"], item: ["skill-a"] }, preview.current)
      .ok,
    false,
  );
  assert.equal(
    readLoadRequest({ request: ["req-2"], item: ["skill-a"] }, preview.current)
      .ok,
    true,
  );
});

test("discards a stale score response when a newer selection supersedes it", async () => {
  const current = makeInput();
  let activeRequestId = "req-1";
  const firstScore = deferred();
  const secondScore = deferred();
  let nextId = 3;

  const firstPromise = rescoreBeltSelection({
    values: {
      action: [SCORE_ITEMS_ACTION],
      request: ["req-1"],
      item: ["skill-light", "tool-heavy"],
    },
    current,
    nextRequestId: () => "req-1b",
    isCurrent: (requestId) => requestId === activeRequestId,
    score: () => firstScore.promise,
  });

  // A newer request replaces req-1 while the first score callback is still in flight.
  activeRequestId = "req-2";
  const secondInput = makeInput({ requestId: "req-2" });
  const secondPromise = rescoreBeltSelection({
    values: {
      action: [SCORE_ITEMS_ACTION],
      request: ["req-2"],
      item: ["skill-light"],
    },
    current: secondInput,
    nextRequestId: () => `req-${nextId++}`,
    isCurrent: (requestId) => requestId === activeRequestId,
    score: () => secondScore.promise,
  });

  // Resolve the newer preview first, then the stale first preview.
  secondScore.resolve(scoreItemsFor([current.items[0]]));
  const secondResult = await secondPromise;
  assert.equal(secondResult.ok, true);
  assert.equal(secondResult.requestId, "req-3");

  firstScore.resolve(scoreItemsFor([current.items[0], current.items[1]]));
  const firstResult = await firstPromise;
  assert.equal(firstResult.ok, false);
  assert.equal(firstResult.stale, true);

  // Calling with an already-stale request does not invoke score at all.
  let called = false;
  const alreadyStale = await rescoreBeltSelection({
    values: {
      action: [SCORE_ITEMS_ACTION],
      request: ["req-1"],
      item: ["skill-light"],
    },
    current,
    nextRequestId: () => "req-5",
    isCurrent: (requestId) => requestId === activeRequestId,
    score: async () => {
      called = true;
      return current.warning;
    },
  });
  assert.equal(alreadyStale.ok, false);
  assert.equal(alreadyStale.stale, true);
  assert.equal(called, false);
});

test("fails closed when score callback throws or request identity is not fresh", async () => {
  const current = makeInput();

  const failing = await rescoreBeltSelection({
    values: {
      action: [SCORE_ITEMS_ACTION],
      request: ["req-1"],
      item: ["skill-light"],
    },
    current,
    nextRequestId: () => "req-2",
    score: async () => {
      throw new Error("scorer offline");
    },
  });
  assert.equal(failing.ok, false);
  assert.match(failing.message, /score preview/i);

  let scoreCalls = 0;
  for (const badId of ["", "req-1"]) {
    const res = await rescoreBeltSelection({
      values: {
        action: [SCORE_ITEMS_ACTION],
        request: ["req-1"],
        item: ["skill-light"],
      },
      current,
      nextRequestId: () => badId,
      score: async () => {
        scoreCalls += 1;
        return current.warning;
      },
    });
    assert.equal(res.ok, false);
  }
  assert.equal(scoreCalls, 0);
});

test("escapes hostile text in the revised preview page", async () => {
  const payload = `<script>alert("xss")</script>&'`;
  const current = makeInput({
    name: payload,
    description: payload,
    items: [
      {
        id: "safe-id",
        kind: "skill",
        name: payload,
        description: payload,
        provider: payload,
        trust: payload,
        tokens: 100,
      },
    ],
  });

  const preview = await rescoreBeltSelection({
    values: {
      action: [SCORE_ITEMS_ACTION],
      request: ["req-1"],
      item: ["safe-id"],
    },
    current,
    nextRequestId: () => "req-2",
    score: async ({ items }) => scoreItemsFor(items),
  });

  assert.equal(preview.ok, true);
  const page = renderPage(preview.view);
  assert.doesNotMatch(page, /<script>alert\("xss"\)<\/script>/);
  assert.match(
    page,
    /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;&amp;&#39;/,
  );
});
