import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  sortBySize,
  unloadControlId,
} from "../packages/picker/src/loaded-items.ts";
import { createLoadedItemsUnloadHistory } from "../packages/picker/src/loaded-items-unload-history.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { previewUnloadNextLevel } from "../packages/picker/src/unload-next-level-preview.ts";

function snapshot(loaded, staying) {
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
    warning: describeScore(score, { estimate: false, personPresent: true }),
  };
}

function project(current, target, staysInContext) {
  const remaining = current.loaded.filter((row) => row.id !== target.id);
  const staying = staysInContext
    ? [...current.staying, target]
    : current.staying;
  return {
    status: "known",
    staysInContext,
    warning: snapshot(remaining, staying).warning,
  };
}

function listRows(view, heading) {
  for (const section of view.body) {
    if (section.tag !== "section") continue;
    const index = section.children.findIndex(
      (node) => node.children?.[0] === heading,
    );
    if (index < 0) continue;
    const list = section.children
      .slice(index + 1)
      .find((node) => node.tag === "ul");
    assert.ok(list, `Missing list under ${heading}`);
    return list.children;
  }
  assert.fail(`Missing heading: ${heading}`);
}

function listTexts(view, heading) {
  return listRows(view, heading).map((row) => row.children[0]);
}

function historyText(row) {
  return `${row.kind}: ${row.name} (item ${row.id}, about ${row.tokens} tokens)`;
}

function rowText(row) {
  return `${row.kind}: ${row.name} — about ${row.tokens} tokens (estimate)`;
}

// Submit the picker's own hidden fields, including any repeated values.
function formValues(form, label, controlId) {
  const values = {};
  for (const { tag, attrs } of form.children) {
    if (tag === "input") (values[attrs.name] ??= []).push(attrs.value);
  }
  const button = form.children.find((child) => child.tag === "button");
  if (controlId !== undefined) assert.equal(button.attrs.id, controlId);
  assert.equal(button.attrs.type, "submit");
  assert.equal(button.attrs.disabled, undefined);
  assert.deepEqual(button.children, [label]);
  return values;
}

function checkItems(view, ordered, staying) {
  const rows = listRows(view, "Loaded items");
  assert.equal(rows.length, ordered.length);
  assert.equal(renderUpdate(view).main.match(/<form\b/g)?.length, rows.length);
  assert.deepEqual(
    listTexts(view, "Unloaded, but still counting"),
    staying.map(rowText),
  );
  return rows.map(({ children }, index) => {
    const item = ordered[index];
    const span = children.find((child) => child.tag === "span");
    assert.deepEqual(span.children, [rowText(item)]);
    const form = children.find((child) => child.tag === "form");
    const label =
      item.kind === "tool" ? `Unload tool Search (${item.id})` : "Unload Guide";
    const values = formValues(form, label, unloadControlId(item.id));
    assert.deepEqual(values, { action: ["unload"], item: [item.id] });
    return values;
  });
}

const east = { kind: "tool", name: "Search", id: "east", tokens: 280 };
const north = { ...east, id: "north" };
const west = { ...east, id: "west" };
const guide = { kind: "skill", name: "Guide", id: "guide", tokens: 100 };
const notes = { kind: "skill", name: "Notes", id: "notes", tokens: 40 };

for (const { target, peer, retained, score, nextScore } of [
  { target: north, peer: east, retained: true, score: "32", nextScore: "24" },
  {
    target: east,
    peer: north,
    retained: false,
    score: "24.5",
    nextScore: "16.5",
  },
]) {
  test(`refresh finds ${target.id} unexpectedly ${retained ? "retained" : "gone"} after the post-unload read fails`, async () => {
    // At this capacity the score is half the item count plus tokens / 40.
    const initial = snapshot(sortBySize([west, guide, north, east]), [notes]);
    assert.deepEqual(initial.loaded, [east, north, west, guide]);
    const preview = previewUnloadNextLevel(initial, {
      [north.id]: project(initial, north, false),
      [east.id]: project(initial, east, true),
    });
    assert.equal(preview.currentWarning.score, "27");
    assert.equal(preview.currentWarning.level, "warning");
    assert.deepEqual(preview.loweringItemIds, [north.id]);
    assert.deepEqual(preview.stayingItemIds, [east.id]);
    assert.deepEqual(preview.unknownItemIds, [west.id, guide.id]);
    assert.deepEqual(
      preview.items
        .slice(0, 2)
        .map(({ row, effect, projectedWarning, staysInContext }) => [
          row.id,
          effect,
          projectedWarning.score,
          projectedWarning.level,
          staysInContext,
        ]),
      [
        [east.id, "same-level", "27", "warning", true],
        [north.id, "lowers-level", "19.5", "good", false],
      ],
    );
    const actions = checkItems(preview.view, initial.loaded, [notes]);
    const selected = actions.find(({ item }) => item[0] === target.id);

    // The new measurement also moves Guide ahead of the two surviving ties.
    const expanded = { ...guide, tokens: 300 };
    const staying = retained ? [target, notes] : [notes];
    const current = snapshot([west, peer, expanded], staying);
    const reads = [initial, null, current];
    const calls = [];
    const history = createLoadedItemsUnloadHistory({
      async read() {
        calls.push("read");
        const result = reads.shift();
        if (result === null) throw new Error("post-unload read unavailable");
        return result;
      },
      async unload(id) {
        calls.push(`unload ${id}`);
        return { ok: true };
      },
    });

    const pending = await history.handle(selected);
    assert.deepEqual(calls, ["read", `unload ${target.id}`, "read"]);
    const interim = renderUpdate(pending);
    assert.equal(
      interim.announcement,
      "Search unloaded. The updated size and score data are unavailable. Refresh to read the current state.",
    );
    const pendingNotice =
      "Unload succeeded; refresh is needed to confirm the current list and score.";
    assert.deepEqual(listTexts(pending, pendingNotice), [historyText(target)]);
    assert.deepEqual(
      listTexts(pending, "Last known loaded items"),
      [peer, west, guide].map(historyText),
    );
    assert.deepEqual(
      listTexts(pending, "Last known text still counts in context"),
      [historyText(notes)],
    );
    assert.match(
      interim.main,
      /Last known score \(before pending unload\): 27/,
    );
    assert.doesNotMatch(
      interim.main,
      /Successfully unloaded|Displayed score|Currently loaded|<strong>|19\.5/,
    );
    assert.equal(interim.main.match(/<form\b/g)?.length, 1);
    const refresh = formValues(
      pending.body.find((node) => node.tag === "form"),
      "Refresh loaded items and score",
    );
    assert.deepEqual(refresh, { action: [REFRESH_LOADED_ITEMS_ACTION] });

    const refreshed = await history.handle(refresh);
    assert.deepEqual(calls, ["read", `unload ${target.id}`, "read", "read"]);
    const { main, announcement } = renderUpdate(refreshed);
    const ordered = [expanded, peer, west];
    checkItems(refreshed, ordered, staying);
    assert.equal(current.warning.score, score);
    assert.equal(current.warning.level, retained ? "warning" : "good");
    assert.ok(
      main.includes(
        `<strong>${retained ? "! Warning" : "+ Good"}</strong> ${score}</p>`,
      ),
    );
    assert.equal(
      announcement,
      `Loaded items and score refreshed. ${scoreWarningText(current.warning)} Still counting: ${retained ? "Search, Notes" : "Notes"}.`,
    );
    assert.deepEqual(listTexts(refreshed, "Successfully unloaded"), [
      historyText(target),
    ]);
    assert.deepEqual(
      listTexts(refreshed, "Text still counts in context"),
      staying.map(historyText),
    );
    assert.deepEqual(
      listTexts(refreshed, "Currently loaded").sort(),
      ordered.map(historyText).sort(),
    );
    assert.ok(main.includes(`Displayed score: ${score}</p>`));
    assert.doesNotMatch(
      main,
      /pending unload|Last known|refresh is needed|unavailable|Projected:/,
    );

    const next = previewUnloadNextLevel(current, {
      [expanded.id]: project(current, expanded, false),
      [peer.id]: project(current, peer, true),
    });
    assert.deepEqual(next.currentWarning, current.warning);
    assert.ok(
      next.view.announcement.startsWith(scoreWarningText(current.warning)),
    );
    assert.deepEqual(
      next.items.map(({ row }) => row),
      ordered,
    );
    assert.deepEqual(next.loweringItemIds, retained ? [guide.id] : []);
    assert.deepEqual(next.stayingItemIds, [peer.id]);
    assert.deepEqual(next.unknownItemIds, [west.id]);
    // Removing Guide leaves both loaded tools, Notes and any retained Search text.
    assert.equal(next.items[0].projectedWarning.score, nextScore);
    assert.equal(next.items[0].projectedWarning.level, "good");
    assert.equal(
      next.items[0].effect,
      retained ? "lowers-level" : "same-level",
    );
    assert.equal(next.items[1].projectedWarning.score, score);
    checkItems(next.view, ordered, staying);
    assert.deepEqual(calls, ["read", `unload ${target.id}`, "read", "read"]);
  });
}
