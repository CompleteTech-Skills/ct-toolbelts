import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  handleUnload,
  loadedItemsView,
  REFRESH_LOADED_ITEMS_ACTION,
} from "../packages/picker/src/loaded-items.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

function snapshot(loaded, staying = [], estimate = false) {
  const score = calculateLoadScore({
    totalContext: 10_000,
    items: [
      ...loaded.map((row) => ({ ...row, loaded: true })),
      ...staying.map((row) => ({ ...row, loaded: false, inContext: true })),
    ],
  });
  return {
    loaded,
    staying,
    warning: describeScore(score, { estimate, personPresent: true }),
  };
}

// Read the submitted fields from each rendered form, preserving repeated values.
function forms(html) {
  return Array.from(
    html.matchAll(/<form\b[^>]*>(.*?)<\/form>/gs),
    ([, body]) => {
      const values = {};
      for (const [, name, value] of body.matchAll(
        /<input\b[^>]*name="([^"]+)" value="([^"]*)"/g,
      )) {
        (values[name] ??= []).push(value);
      }
      assert.match(body, /<button type="submit"/);
      return values;
    },
  );
}

function checkList(view, ordered, staying, warning) {
  const { main } = renderUpdate(view);
  const warningLines = [
    `${warning.symbol} ${warning.label} ${warning.score}`,
    warning.message,
    warning.note,
  ].filter(Boolean);
  const section = main.match(/<section>(.*?)<\/section>/s)[1];
  assert.deepEqual(
    Array.from(section.matchAll(/<p>(.*?)<\/p>/gs), ([, line]) =>
      line.replace(/<[^>]+>/g, ""),
    ),
    warningLines,
  );

  const [loaded, retained = ""] = main.split(
    "<h2>Unloaded, but still counting</h2>",
  );
  const rows = (html) =>
    Array.from(html.matchAll(/<li>(.*?)<\/li>/gs), ([, row]) => row);
  const rowText = (item) =>
    `${item.kind}: ${item.name} — about ${item.tokens} tokens (estimate)`;
  const activeRows = rows(loaded);
  assert.deepEqual(
    activeRows.map((row) =>
      row
        .replace(/<form\b.*?<\/form>/gs, "")
        .replace(/<[^>]+>/g, "")
        .trim(),
    ),
    ordered.map(rowText),
  );
  for (const [index, row] of activeRows.entries()) {
    assert.deepEqual(forms(row), [
      { action: ["unload"], item: [ordered[index].id] },
    ]);
  }
  assert.deepEqual(rows(retained), staying.map(rowText));
  assert.doesNotMatch(retained, /<form|<input|<button/);
  const actions = forms(main);
  assert.equal(actions.length, ordered.length);
  return actions;
}

function refreshAction(view, outcome) {
  const { main, announcement } = renderUpdate(view);
  assert.equal(
    announcement,
    `${outcome} The updated size and score data are unavailable. Refresh to read the current state.`,
  );
  assert.equal(
    main.replace(/<[^>]+>/g, ""),
    `${announcement}Refresh loaded items and score`,
  );
  assert.doesNotMatch(
    main,
    /<section|<li>|<strong>|name="item"|tokens \(estimate\)/,
  );
  assert.match(main, />Refresh loaded items and score<\/button>/);
  const actions = forms(main);
  assert.deepEqual(actions, [{ action: [REFRESH_LOADED_ITEMS_ACTION] }]);
  return actions[0];
}

for (const failedRetries of [0, 1, 2]) {
  test(`unloading two items named Search recovers after a lost read (failed retries: ${failedRetries})`, async () => {
    const first = { id: "north", kind: "tool", name: "Search", tokens: 550 };
    const second = { ...first, id: "south", tokens: 350 };
    const growing = { id: "index", kind: "skill", name: "Index", tokens: 100 };
    const steady = { id: "audit", kind: "skill", name: "Audit", tokens: 250 };
    const retained = { ...first, tokens: 150 };
    const expanded = { ...growing, tokens: 3000 };

    const initial = snapshot([second, growing, first, steady]);
    const afterFirst = snapshot([growing, steady, second], [retained]);
    const fresh = snapshot([steady, expanded], [retained], true);
    const reads = [
      initial,
      afterFirst,
      afterFirst,
      ...Array(1 + failedRetries).fill(null),
      fresh,
    ];
    const calls = [];
    const deps = {
      async read() {
        calls.push("read");
        const next = reads.shift();
        if (next === null) throw new Error("snapshot unavailable");
        return structuredClone(next);
      },
      async unload(id) {
        calls.push(`unload ${id}`);
        return { ok: true };
      },
    };

    const start = loadedItemsView(initial);
    const initialActions = checkList(
      start,
      [first, second, steady, growing],
      [],
      initial.warning,
    );
    const { main } = renderUpdate(start);
    assert.match(main, />Unload tool Search \(north\)<\/button>/);
    assert.match(main, />Unload tool Search \(south\)<\/button>/);
    const firstView = await handleUnload(initialActions[0], deps);
    assert.deepEqual(calls, ["read", "unload north", "read"]);
    const nextActions = checkList(
      firstView,
      [second, steady, growing],
      [retained],
      afterFirst.warning,
    );
    assert.equal(
      firstView.announcement,
      `Search unloaded. ${scoreWarningText(afterFirst.warning)} Still counting: Search.`,
    );

    let view = await handleUnload(nextActions[0], deps);
    const expected = [
      "read",
      "unload north",
      "read",
      "read",
      "unload south",
      "read",
    ];
    assert.deepEqual(calls, expected);
    for (let attempt = 0; attempt <= failedRetries; attempt++) {
      const refresh = refreshAction(
        view,
        attempt === 0 ? "Search unloaded." : "Refresh failed.",
      );
      view = await handleUnload(refresh, deps);
      expected.push("read");
      assert.deepEqual(calls, expected);
    }

    assert.equal(reads.length, 0);
    checkList(view, [expanded, steady], [retained], fresh.warning);
    const recovered = renderUpdate(view);
    assert.doesNotMatch(
      recovered.main,
      /north|south|Unload Search|refresh-loaded-items|unavailable|Refresh failed/,
    );
    assert.ok(recovered.main.includes(recovered.announcement));
    assert.equal(
      recovered.announcement,
      `Loaded items and score refreshed. ${scoreWarningText(fresh.warning)} Still counting: Search.`,
    );
  });
}
