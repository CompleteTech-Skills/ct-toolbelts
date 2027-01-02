import assert from "node:assert/strict";
import test from "node:test";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  handleUnload,
  loadedItemsView,
} from "../packages/picker/src/loaded-items.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function makeWarning(
  score,
  level = "warning",
  label = "Warning",
  symbol = "!",
  message = "Results may suffer with this much loaded.",
  note = null,
) {
  return {
    score,
    level,
    label,
    symbol,
    message,
    note,
    confirm: "none",
  };
}

function decodeHtml(value) {
  return value.replace(
    /&(#39|quot|gt|lt|amp);/g,
    (_, entity) =>
      ({
        amp: "&",
        lt: "<",
        gt: ">",
        quot: '"',
        "#39": "'",
      })[entity],
  );
}

function parseUnloadForms(html) {
  const forms = [];
  const formPattern = /<form\b[^>]*>([\s\S]*?)<\/form>/g;
  for (const match of html.matchAll(formPattern)) {
    const inner = match[1];
    const inputs = [];
    for (const input of inner.matchAll(/<input\b([^>]*)>/g)) {
      const attrs = input[1];
      const nameMatch = attrs.match(/\bname="([^"]*)"/);
      const valueMatch = attrs.match(/\bvalue="([^"]*)"/);
      if (nameMatch && valueMatch) {
        inputs.push([decodeHtml(nameMatch[1]), decodeHtml(valueMatch[1])]);
      }
    }
    const action = inputs.find(([name]) => name === "action")?.[1];
    if (action !== "unload") continue;
    const itemValues = inputs
      .filter(([name]) => name === "item")
      .map(([, value]) => value);
    const buttonMatch = inner.match(/<button\b([^>]*)>([\s\S]*?)<\/button>/);
    const buttonText = buttonMatch ? decodeHtml(buttonMatch[2]) : "";
    const idMatch = buttonMatch?.[1].match(/\bid="([^"]*)"/);
    forms.push({
      buttonText,
      buttonId: idMatch ? decodeHtml(idMatch[1]) : null,
      actionValues: {
        action: [action],
        item: itemValues,
      },
    });
  }
  return forms;
}

function parseSectionHtml(html, heading) {
  const sectionPattern = /<section\b[^>]*>([\s\S]*?)<\/section>/g;
  for (const match of html.matchAll(sectionPattern)) {
    const inner = match[1];
    const h2 = inner.match(/<h2>([\s\S]*?)<\/h2>/);
    if (h2 && decodeHtml(h2[1]) === heading) return inner;
  }
  return null;
}

function parseSectionItems(html, heading) {
  const section = parseSectionHtml(html, heading);
  if (section === null) return null;
  return [...section.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) =>
    decodeHtml(m[1].replace(/<[^>]+>/g, "")),
  );
}

test("unload moves item into staying while another grows to its former size, then retained text disappears", async () => {
  const moved = {
    id: "skill:legacy-guide",
    kind: "skill",
    name: "legacy-guide",
    tokens: 800,
  };
  const peer = {
    id: "tool:server-a/search",
    kind: "tool",
    name: "search",
    tokens: 800,
  };
  const grower = {
    id: "tool:server-b/search",
    kind: "tool",
    name: "search",
    tokens: 500,
  };
  const smaller = {
    id: "skill:notes",
    kind: "skill",
    name: "notes",
    tokens: 200,
  };

  // Deliberately unsorted input order to verify largest-first sorting.
  const initialSnapshot = {
    loaded: [smaller, grower, peer, moved],
    staying: [],
    warning: makeWarning("58"),
  };

  // After unloading moved, it stays in context at 800 tokens while grower
  // expands to 800 tokens—matching moved's former size and tying with peer.
  const afterUnloadMoved = {
    loaded: [grower, smaller, peer].map((row) =>
      row.id === grower.id ? { ...row, tokens: 800 } : row,
    ),
    staying: [moved],
    warning: makeWarning(
      "64",
      "slow-down",
      "Slow down",
      ">",
      "Hey bro, slow down. This may not perform as well as you think.",
    ),
  };

  // After targeting grower from the refreshed view, grower is removed and the
  // retained item disappears from staying.
  const afterUnloadGrowerRetainedGone = {
    loaded: [smaller, peer],
    staying: [],
    warning: makeWarning("26", "good", "Good", "+", null),
  };

  const snapshots = [
    initialSnapshot,
    afterUnloadMoved,
    afterUnloadGrowerRetainedGone,
  ];
  let readIndex = 0;
  const unloadCalls = [];
  const deps = {
    async read() {
      const snapshot = snapshots[Math.min(readIndex, snapshots.length - 1)];
      readIndex += 1;
      return snapshot;
    },
    async unload(id) {
      unloadCalls.push(id);
      return { ok: true };
    },
  };

  // Render initial view and capture the unload form for legacy-guide.
  const initialView = loadedItemsView(initialSnapshot);
  const initialHtml = renderPage(initialView);
  const initialForms = parseUnloadForms(initialHtml);
  assert.deepEqual(
    initialForms.map((f) => f.actionValues.item),
    [[moved.id], [peer.id], [grower.id], [smaller.id]],
  );
  const movedForm = initialForms[0];
  assert.equal(movedForm.buttonText, "Unload legacy-guide");

  // Unload legacy-guide; handleUnload reads before (index 0) and after (index 1).
  const refreshedView = await handleUnload(movedForm.actionValues, deps);
  assert.deepEqual(unloadCalls, [moved.id]);
  assert.equal(readIndex, 2);

  const refreshedHtml = renderPage(refreshedView);
  assert.match(refreshedHtml, />&gt; Slow down<\/strong> 64/);
  assert.match(
    refreshedView.announcement ?? "",
    /legacy-guide unloaded\. 64 Slow down .*Still counting: legacy-guide\./,
  );

  // Largest-first order places both tied 800-token rows ahead of the 200-token row.
  const refreshedForms = parseUnloadForms(refreshedHtml);
  assert.deepEqual(
    refreshedForms.map((f) => f.actionValues.item),
    [[peer.id], [grower.id], [smaller.id]],
  );
  // Distinct IDs disambiguate the two rows sharing the same name and size.
  assert.equal(refreshedForms[0].buttonText, `Unload tool search (${peer.id})`);
  assert.equal(
    refreshedForms[1].buttonText,
    `Unload tool search (${grower.id})`,
  );

  // Retained section explains what still counts and has no unload form.
  const stayingSection = parseSectionHtml(
    refreshedHtml,
    "Unloaded, but still counting",
  );
  assert.ok(stayingSection);
  assert.match(stayingSection, /A new session clears them\./);
  assert.deepEqual(parseUnloadForms(stayingSection), []);
  assert.deepEqual(
    parseSectionItems(refreshedHtml, "Unloaded, but still counting"),
    ["skill: legacy-guide — about 800 tokens (estimate)"],
  );

  // Capture the next form from the refreshed view targeting grower (the
  // surviving row that grew to 800) and verify unload hits only grower.id.
  const growerForm = refreshedForms[1];
  assert.deepEqual(growerForm.actionValues.item, [grower.id]);

  // Prepare read sequence for the next handleUnload call: before is
  // afterUnloadMoved (still holding peer + grower + smaller), after is
  // afterUnloadGrowerRetainedGone (retained text gone).
  readIndex = 1;
  const finalView = await handleUnload(growerForm.actionValues, deps);
  assert.deepEqual(unloadCalls, [moved.id, grower.id]);
  assert.equal(readIndex, 3);

  const finalHtml = renderPage(finalView);
  assert.match(finalHtml, />\+ Good<\/strong> 26/);
  assert.equal(
    parseSectionHtml(finalHtml, "Unloaded, but still counting"),
    null,
  );
  assert.doesNotMatch(finalView.announcement ?? "", /Still counting:/);
  assert.deepEqual(
    parseUnloadForms(finalHtml).map((f) => f.actionValues.item),
    [[peer.id], [smaller.id]],
  );
});

test("when retained text disappears and the tie breaks the other way, the intended surviving row is targeted", async () => {
  const retained = {
    id: "skill:old-context",
    kind: "skill",
    name: "old-context",
    tokens: 900,
  };
  const firstId = "tool:alpha/shared";
  const secondId = "tool:beta/shared";

  // Initially firstId < secondId, so alpha precedes beta when both are 900 tokens.
  const withRetained = {
    loaded: [
      { id: secondId, kind: "tool", name: "shared", tokens: 900 },
      { id: firstId, kind: "tool", name: "shared", tokens: 900 },
    ],
    staying: [retained],
    warning: makeWarning("66", "slow-down", "Slow down", ">"),
  };

  // Next snapshot drops the retained text and swaps which surviving ID wins
  // the code-unit tie-break ("tool:0/shared" < "tool:alpha/shared").
  const winningOtherWayId = "tool:0/shared";
  const afterRetainedGone = {
    loaded: [
      { id: firstId, kind: "tool", name: "shared", tokens: 900 },
      { id: winningOtherWayId, kind: "tool", name: "shared", tokens: 900 },
    ],
    staying: [],
    warning: makeWarning("48", "warning", "Warning", "!"),
  };

  const snapshots = [withRetained, afterRetainedGone];
  let readIndex = 0;
  const unloadCalls = [];
  const deps = {
    async read() {
      const snapshot = snapshots[Math.min(readIndex, snapshots.length - 1)];
      readIndex += 1;
      return snapshot;
    },
    async unload(id) {
      unloadCalls.push(id);
      return { ok: true };
    },
  };

  // First view: retained row has no unload form, and alpha precedes beta.
  const firstView = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  const firstHtml = renderPage(firstView);
  const firstForms = parseUnloadForms(firstHtml);
  assert.deepEqual(
    firstForms.map((f) => f.actionValues.item),
    [[firstId], [secondId]],
  );
  assert.equal(
    firstForms.some((f) => f.actionValues.item[0] === retained.id),
    false,
  );
  const retainedSection = parseSectionHtml(
    firstHtml,
    "Unloaded, but still counting",
  );
  assert.ok(retainedSection);
  assert.deepEqual(parseUnloadForms(retainedSection), []);

  // Direct submission targeting a retained row is refused with no unload call.
  readIndex = 0;
  const refusedView = await handleUnload(
    { action: ["unload"], item: [retained.id] },
    deps,
  );
  assert.deepEqual(unloadCalls, []);
  assert.equal(refusedView.outcome, "That item is not loaded.");

  // Refresh to the snapshot where retained text disappears and tie breaks the other way.
  readIndex = 1;
  const secondView = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  const secondHtml = renderPage(secondView);
  assert.equal(
    parseSectionHtml(secondHtml, "Unloaded, but still counting"),
    null,
  );
  assert.doesNotMatch(secondView.announcement ?? "", /Still counting:/);
  assert.match(secondHtml, /! Warning<\/strong> 48/);

  const secondForms = parseUnloadForms(secondHtml);
  assert.deepEqual(
    secondForms.map((f) => f.actionValues.item),
    [[winningOtherWayId], [firstId]],
  );

  // Capture the form for the row that previously sorted first (firstId, now
  // second) and verify unloading targets only that surviving row.
  readIndex = 1;
  await handleUnload(secondForms[1].actionValues, deps);
  assert.deepEqual(unloadCalls, [firstId]);
});
