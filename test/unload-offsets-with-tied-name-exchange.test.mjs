import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import {
  handleUnload,
  loadedItemsView,
  REFRESH_LOADED_ITEMS_ACTION,
  unloadControlId,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { explainUnloadOffsettingSizeChanges } from "../packages/picker/src/unload-offsetting-size-changes.ts";

const TOTAL_CONTEXT = 10_000;

const row = (id, name, tokens, kind = "skill") => ({
  id,
  kind,
  name,
  tokens,
});

function scoreSnapshot(loaded, staying = [], totalContext = TOTAL_CONTEXT) {
  const score = calculateLoadScore({
    ...(totalContext === null ? {} : { totalContext }),
    items: [
      ...loaded.map((item) => ({
        kind: item.kind,
        tokens: item.tokens,
        loaded: true,
      })),
      ...staying.map((item) => ({
        kind: item.kind,
        tokens: item.tokens,
        loaded: false,
        inContext: true,
      })),
    ],
  });
  return {
    loaded,
    staying,
    warning: describeScore(score, { estimate: false, personPresent: true }),
    score,
  };
}

function residentTokens(snapshot) {
  return [...snapshot.loaded, ...snapshot.staying].reduce(
    (sum, item) => sum + item.tokens,
    0,
  );
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function unloadControls(view) {
  const controls = [];
  const visit = (node) => {
    if (typeof node === "string") return;
    if (node.tag === "form") {
      const inputs = node.children.filter(
        (child) => typeof child !== "string" && child.tag === "input",
      );
      const values = Object.fromEntries(
        inputs.map((input) => [input.attrs.name, input.attrs.value]),
      );
      if (values.action === "unload") {
        const button = node.children.find(
          (child) => typeof child !== "string" && child.tag === "button",
        );
        controls.push({
          item: values.item,
          id: button?.attrs.id,
          label: button ? textOf(button) : "",
        });
      }
    }
    node.children.forEach(visit);
  };
  view.body.forEach(visit);
  return controls;
}

function displayedWarning(view) {
  const html = renderNodes(view.body);
  return html;
}

test("tied visible names exchanging sizes while a third is unloaded and retained keeps resident total unchanged", () => {
  const before = scoreSnapshot([
    row("skill:shared-a", "Shared helper", 200),
    row("skill:shared-b", "Shared helper", 600),
    row("skill:retained", "Retained guide", 700),
  ]);
  const after = scoreSnapshot(
    [
      row("skill:shared-a", "Shared helper", 600),
      row("skill:shared-b", "Shared helper", 200),
    ],
    [row("skill:retained", "Retained guide", 700)],
  );
  const beforeCopy = structuredClone(before);
  const afterCopy = structuredClone(after);

  // Total resident cost and direct oracle score stay unchanged.
  assert.equal(residentTokens(before), 1500);
  assert.equal(residentTokens(after), 1500);
  assert.equal(before.score.itemCount, 3);
  assert.equal(after.score.itemCount, 3);
  assert.equal(before.warning.score, "39");
  assert.equal(before.warning.label, "Warning");
  assert.equal(after.warning.score, "39");
  assert.equal(after.warning.label, "Warning");

  // Offset explanation attributes growth and shrinkage by stable identity.
  const explanation = explainUnloadOffsettingSizeChanges(before, after);
  assert.ok(explanation !== null);
  assert.match(explanation, /no items disappeared/);
  assert.match(
    explanation,
    /moved into retained context: skill Retained guide \(id skill:retained\) \(about 700 tokens\)/,
  );
  assert.match(explanation, /no new arrivals/);
  assert.match(
    explanation,
    /surviving items that grew: skill Shared helper \(id skill:shared-a\) grew from about 200 to about 600 tokens \(\+400\)/,
  );
  assert.match(
    explanation,
    /surviving items that shrank: skill Shared helper \(id skill:shared-b\) shrank from about 600 to about 200 tokens \(-400\)/,
  );
  assert.match(explanation, /not attributed to the unload/);
  assert.match(explanation, /Refreshed warning: 39 Warning/);
  assert.doesNotMatch(explanation, /freed|recovered|saved/);

  // Compare with the ordinary loaded items view before and after the exchange.
  const beforeView = loadedItemsView(before);
  const beforeHtml = displayedWarning(beforeView);
  assert.match(beforeHtml, /<strong>! Warning<\/strong> 39/);
  assert.deepEqual(unloadControls(beforeView), [
    {
      item: "skill:retained",
      id: unloadControlId("skill:retained"),
      label: "Unload Retained guide",
    },
    {
      item: "skill:shared-b",
      id: unloadControlId("skill:shared-b"),
      label: "Unload skill Shared helper (skill:shared-b)",
    },
    {
      item: "skill:shared-a",
      id: unloadControlId("skill:shared-a"),
      label: "Unload skill Shared helper (skill:shared-a)",
    },
  ]);

  const afterView = loadedItemsView(after);
  const afterHtml = displayedWarning(afterView);
  assert.match(afterHtml, /<strong>! Warning<\/strong> 39/);
  // Largest-first order flips from shared-b before shared-a to shared-a before shared-b.
  assert.deepEqual(unloadControls(afterView), [
    {
      item: "skill:shared-a",
      id: unloadControlId("skill:shared-a"),
      label: "Unload skill Shared helper (skill:shared-a)",
    },
    {
      item: "skill:shared-b",
      id: unloadControlId("skill:shared-b"),
      label: "Unload skill Shared helper (skill:shared-b)",
    },
  ]);
  assert.match(
    afterHtml,
    /skill: Shared helper — about 600 tokens \(estimate\).*skill: Shared helper — about 200 tokens \(estimate\)/s,
  );
  // Retained item stays visible as still counting and has no unload control.
  assert.match(afterHtml, /Unloaded, but still counting/);
  assert.match(afterHtml, /skill: Retained guide — about 700 tokens/);
  assert.doesNotMatch(afterHtml, /Unload Retained guide/);
  // Ordinary view reports current state only, without paired delta attribution.
  assert.doesNotMatch(afterHtml, /grew from|shrank from|\+400|-400/);

  // Neither snapshot is mutated.
  assert.deepEqual(before, beforeCopy);
  assert.deepEqual(after, afterCopy);
});

test("releasing retained text in a later snapshot drops the resident total and updates the displayed score", () => {
  const after = scoreSnapshot(
    [
      row("skill:shared-a", "Shared helper", 600),
      row("skill:shared-b", "Shared helper", 200),
    ],
    [row("skill:retained", "Retained guide", 700)],
  );
  const released = scoreSnapshot([
    row("skill:shared-a", "Shared helper", 600),
    row("skill:shared-b", "Shared helper", 200),
  ]);

  assert.equal(residentTokens(after), 1500);
  assert.equal(residentTokens(released), 800);
  assert.equal(released.score.itemCount, 2);
  assert.equal(released.warning.score, "21");
  assert.equal(released.warning.label, "Good");

  const explanation = explainUnloadOffsettingSizeChanges(after, released);
  assert.ok(explanation !== null);
  assert.match(
    explanation,
    /tokens removed with disappeared items: skill Retained guide \(id skill:retained\) \(about 700 tokens\)/,
  );
  assert.match(explanation, /no items moved into retained context/);
  assert.match(explanation, /no new arrivals/);
  assert.doesNotMatch(explanation, /skill:shared-a|skill:shared-b/);
  assert.match(explanation, /Refreshed warning: 21 Good/);

  const releasedView = loadedItemsView(released);
  const releasedHtml = displayedWarning(releasedView);
  assert.match(releasedHtml, /<strong>\+ Good<\/strong> 21/);
  assert.deepEqual(unloadControls(releasedView), [
    {
      item: "skill:shared-a",
      id: unloadControlId("skill:shared-a"),
      label: "Unload skill Shared helper (skill:shared-a)",
    },
    {
      item: "skill:shared-b",
      id: unloadControlId("skill:shared-b"),
      label: "Unload skill Shared helper (skill:shared-b)",
    },
  ]);
  assert.doesNotMatch(releasedHtml, /Unloaded, but still counting/);
  assert.doesNotMatch(releasedHtml, /Retained guide/);
});

test("missing refresh cannot infer a net change and invokes no unload operation", async () => {
  const before = scoreSnapshot([
    row("skill:shared-a", "Shared helper", 200),
    row("skill:shared-b", "Shared helper", 600),
    row("skill:retained", "Retained guide", 700),
  ]);
  const unknownAfter = scoreSnapshot(
    [
      row("skill:shared-a", "Shared helper", 600),
      row("skill:shared-b", "Shared helper", 200),
    ],
    [row("skill:retained", "Retained guide", 700)],
    null,
  );

  // Missing follow-up snapshot yields null rather than inferring a net change.
  assert.equal(explainUnloadOffsettingSizeChanges(before, undefined), null);

  // Present snapshot without known context size preserves the unknown warning.
  const unknownExplanation = explainUnloadOffsettingSizeChanges(
    before,
    unknownAfter,
  );
  assert.ok(unknownExplanation !== null);
  assert.match(
    unknownExplanation,
    /Refreshed warning: unknown Unknown The context size is not known, so there is no score\./,
  );
  assert.match(
    unknownExplanation,
    /skill Shared helper \(id skill:shared-a\) grew from about 200 to about 600 tokens \(\+400\)/,
  );
  assert.match(
    unknownExplanation,
    /skill Shared helper \(id skill:shared-b\) shrank from about 600 to about 200 tokens \(-400\)/,
  );

  // Read-only refresh failure displays unavailable state with no unload controls.
  let unloadCalls = 0;
  const view = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    {
      async read() {
        throw new Error("Synthetic missing refresh.");
      },
      async unload() {
        unloadCalls += 1;
        throw new Error("Unload must not be called.");
      },
    },
  );
  assert.equal(unloadCalls, 0);
  assert.deepEqual(unloadControls(view), []);
  assert.match(
    view.announcement,
    /Refresh failed\. The updated size and score data are unavailable\./,
  );
  assert.doesNotMatch(view.announcement, /grew|shrank|freed|saved|recovered/);
});
