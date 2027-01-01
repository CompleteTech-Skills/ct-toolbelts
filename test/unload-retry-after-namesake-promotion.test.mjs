import test from "node:test";
import assert from "node:assert/strict";
import {
  handleUnload,
  unloadControlId,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { scoreWarningText } from "../packages/picker/src/score-warning.ts";

function collectElements(node, tag, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === tag) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, out);
  }
  return out;
}

function textContent(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || !Array.isArray(node.children)) {
    return "";
  }
  return node.children.map(textContent).join("");
}

function sectionByHeading(view, headingText) {
  return view.body.find((node) =>
    collectElements(node, "h2").some(
      (heading) => textContent(heading) === headingText,
    ),
  );
}

function parseLoadedRows(view) {
  const section = sectionByHeading(view, "Loaded items");
  assert.ok(section, "Loaded items section is rendered");
  const list = collectElements(section, "ul")[0];
  if (!list) return [];
  return collectElements(list, "li").map((item) => {
    const labelSpan = collectElements(item, "span")[0];
    const form = collectElements(item, "form")[0];
    const button = collectElements(form, "button")[0];
    const hiddenInputs = collectElements(form, "input").filter(
      (input) => input.attrs.type === "hidden",
    );
    const actionValues = {};
    for (const input of hiddenInputs) {
      const name = input.attrs.name;
      const value = input.attrs.value;
      if (!Object.hasOwn(actionValues, name)) actionValues[name] = [];
      actionValues[name].push(value);
    }
    const text = textContent(labelSpan);
    const tokenMatch = text.match(/about (\d+) tokens/);
    return {
      text,
      tokens: tokenMatch ? Number(tokenMatch[1]) : NaN,
      buttonLabel: textContent(button),
      buttonId: button.attrs.id,
      actionValues,
    };
  });
}

function parseStayingRows(view) {
  const section = sectionByHeading(view, "Unloaded, but still counting");
  if (!section) return [];
  return collectElements(section, "li").map((item) => {
    const text = textContent(item);
    const tokenMatch = text.match(/about (\d+) tokens/);
    return {
      text,
      tokens: tokenMatch ? Number(tokenMatch[1]) : NaN,
    };
  });
}

function assertDecreasingTokens(rows) {
  for (let i = 1; i < rows.length; i += 1) {
    assert.ok(
      rows[i - 1].tokens >= rows[i].tokens,
      `expected ${rows[i - 1].tokens} >= ${rows[i].tokens}`,
    );
  }
}

function makeWarning(score, level, label, symbol, message = null) {
  return {
    score,
    level,
    label,
    symbol,
    message,
    note: "Estimate: item sizes are estimated.",
    confirm: "none",
  };
}

function createScriptedDeps({ reads, unloads }) {
  const readCalls = [];
  const unloadCalls = [];
  let readIndex = 0;
  let unloadIndex = 0;

  return {
    readCalls,
    unloadCalls,
    deps: {
      async read() {
        readCalls.push(readIndex);
        assert.ok(
          readIndex < reads.length,
          `unexpected read call #${readIndex + 1}`,
        );
        const snapshot = reads[readIndex++];
        return structuredClone(snapshot);
      },
      async unload(id) {
        unloadCalls.push(id);
        assert.ok(
          unloadIndex < unloads.length,
          `unexpected unload call #${unloadIndex + 1} for ${id}`,
        );
        const outcome = unloads[unloadIndex++];
        if (outcome.reject) {
          throw outcome.reject;
        }
        return outcome.result;
      },
    },
  };
}

function expectedLabel(row) {
  return `Unload ${row.kind} ${row.name} (${row.id})`;
}

const original = {
  id: "server-a/search",
  kind: "tool",
  name: "search",
  tokens: 600,
};
const siblingB = {
  id: "server-b/search",
  kind: "tool",
  name: "search",
  tokens: 400,
};
const siblingC = {
  id: "server-c/search",
  kind: "tool",
  name: "search",
  tokens: 200,
};

test("returned refusal with namesake promotion allows retrying original control and keeps its text in context alongside active sibling", async () => {
  const initialWarning = makeWarning(
    "60%",
    "warning",
    "Warning",
    "!",
    "Results may suffer with this much loaded.",
  );
  const promotedWarning = makeWarning(
    "62%",
    "slow-down",
    "Slow down",
    ">",
    "Hey bro, slow down. This may not perform as well as you think.",
  );
  const afterRetryWarning = makeWarning(
    "55%",
    "warning",
    "Warning",
    "!",
    "Results may suffer with this much loaded.",
  );

  // Supply initial rows unsorted so decreasing size order is verified from rendered output.
  const initialSnapshot = {
    loaded: [siblingC, original, siblingB],
    staying: [],
    warning: initialWarning,
  };
  const promotedOriginal = { ...original, tokens: 350 };
  const promotedSibling = { ...siblingB, tokens: 700 };
  const shrunkSiblingC = { ...siblingC, tokens: 150 };
  const promotedSnapshot = {
    loaded: [shrunkSiblingC, promotedOriginal, promotedSibling],
    staying: [],
    warning: promotedWarning,
  };
  const afterRetrySnapshot = {
    loaded: [shrunkSiblingC, promotedSibling],
    staying: [promotedOriginal],
    warning: afterRetryWarning,
  };

  const { deps, readCalls, unloadCalls } = createScriptedDeps({
    reads: [
      initialSnapshot,
      promotedSnapshot,
      promotedSnapshot,
      afterRetrySnapshot,
    ],
    unloads: [
      { result: { ok: false, message: "The session is still using it." } },
      { result: { ok: true } },
    ],
  });

  const refusalView = await handleUnload(
    { action: ["unload"], item: [original.id] },
    deps,
  );

  assert.deepEqual(unloadCalls, [original.id]);
  assert.equal(readCalls.length, 2);
  assert.equal(
    refusalView.announcement,
    "search was not unloaded. The session is still using it.",
  );

  const refusalRows = parseLoadedRows(refusalView);
  assertDecreasingTokens(refusalRows);
  assert.deepEqual(
    refusalRows.map((row) => ({
      id: row.actionValues.item[0],
      tokens: row.tokens,
      buttonId: row.buttonId,
      buttonLabel: row.buttonLabel,
    })),
    [
      {
        id: promotedSibling.id,
        tokens: 700,
        buttonId: unloadControlId(promotedSibling.id),
        buttonLabel: expectedLabel(promotedSibling),
      },
      {
        id: promotedOriginal.id,
        tokens: 350,
        buttonId: unloadControlId(promotedOriginal.id),
        buttonLabel: expectedLabel(promotedOriginal),
      },
      {
        id: shrunkSiblingC.id,
        tokens: 150,
        buttonId: unloadControlId(shrunkSiblingC.id),
        buttonLabel: expectedLabel(shrunkSiblingC),
      },
    ],
  );

  // Confirm the sibling now occupies the original item's first position.
  assert.equal(refusalRows[0].actionValues.item[0], promotedSibling.id);
  const refusalHtml = renderNodes(refusalView.body);
  assert.match(refusalHtml, /&gt; Slow down<\/strong> 62%/);
  assert.equal(parseStayingRows(refusalView).length, 0);

  // Retry using the newly rendered control for the original item, not index 0.
  const retryControl = refusalRows.find(
    (row) => row.buttonLabel === expectedLabel(promotedOriginal),
  );
  assert.ok(retryControl, "newly rendered control for original item exists");
  assert.deepEqual(retryControl.actionValues, {
    action: ["unload"],
    item: [original.id],
  });
  assert.equal(retryControl.buttonId, unloadControlId(original.id));

  const retriedView = await handleUnload(retryControl.actionValues, deps);

  assert.deepEqual(unloadCalls, [original.id, original.id]);
  assert.equal(readCalls.length, 4);
  assert.equal(
    retriedView.announcement,
    `search unloaded. ${scoreWarningText(afterRetryWarning)} Still counting: search.`,
  );

  const retriedRows = parseLoadedRows(retriedView);
  assertDecreasingTokens(retriedRows);
  assert.deepEqual(
    retriedRows.map((row) => ({
      id: row.actionValues.item[0],
      tokens: row.tokens,
      buttonId: row.buttonId,
      buttonLabel: row.buttonLabel,
    })),
    [
      {
        id: promotedSibling.id,
        tokens: 700,
        buttonId: unloadControlId(promotedSibling.id),
        buttonLabel: expectedLabel(promotedSibling),
      },
      {
        id: shrunkSiblingC.id,
        tokens: 150,
        buttonId: unloadControlId(shrunkSiblingC.id),
        buttonLabel: expectedLabel(shrunkSiblingC),
      },
    ],
  );

  const stayingRows = parseStayingRows(retriedView);
  assert.deepEqual(stayingRows, [
    {
      text: "tool: search — about 350 tokens (estimate)",
      tokens: 350,
    },
  ]);
  const retriedHtml = renderNodes(retriedView.body);
  assert.match(retriedHtml, /! Warning<\/strong> 55%/);
  assert.match(retriedHtml, /Unloaded, but still counting/);
  assert.match(retriedHtml, /A new session clears them\./);
  assert.doesNotMatch(retriedHtml, /Unload tool search \(server-a\/search\)/);
});

test("rejected promise with namesake promotion allows retrying original control and refreshes score without stale staying rows", async () => {
  const initialWarning = makeWarning(
    "60%",
    "warning",
    "Warning",
    "!",
    "Results may suffer with this much loaded.",
  );
  const promotedWarning = makeWarning(
    "58%",
    "warning",
    "Warning",
    "!",
    "Results may suffer with this much loaded.",
  );
  const afterRetryWarning = makeWarning("41%", "good", "Good", "+");

  const initialSnapshot = {
    loaded: [siblingB, siblingC, original],
    staying: [],
    warning: initialWarning,
  };
  const promotedSibling = { ...siblingB, tokens: 650 };
  const promotedOriginal = { ...original, tokens: 320 };
  const promotedSiblingC = { ...siblingC, tokens: 190 };
  const promotedSnapshot = {
    loaded: [promotedOriginal, promotedSiblingC, promotedSibling],
    staying: [],
    warning: promotedWarning,
  };
  const afterRetrySnapshot = {
    loaded: [promotedSiblingC, promotedSibling],
    staying: [],
    warning: afterRetryWarning,
  };

  const { deps, readCalls, unloadCalls } = createScriptedDeps({
    reads: [
      initialSnapshot,
      promotedSnapshot,
      promotedSnapshot,
      afterRetrySnapshot,
    ],
    unloads: [
      { reject: new Error("transport disconnected") },
      { result: { ok: true } },
    ],
  });

  const failureView = await handleUnload(
    { action: ["unload"], item: [original.id] },
    deps,
  );

  assert.deepEqual(unloadCalls, [original.id]);
  assert.equal(readCalls.length, 2);
  assert.equal(
    failureView.announcement,
    "search: the unload request failed, so its outcome could not be confirmed.",
  );

  const failureRows = parseLoadedRows(failureView);
  assertDecreasingTokens(failureRows);
  assert.deepEqual(
    failureRows.map((row) => ({
      id: row.actionValues.item[0],
      tokens: row.tokens,
      buttonId: row.buttonId,
      buttonLabel: row.buttonLabel,
    })),
    [
      {
        id: promotedSibling.id,
        tokens: 650,
        buttonId: unloadControlId(promotedSibling.id),
        buttonLabel: expectedLabel(promotedSibling),
      },
      {
        id: promotedOriginal.id,
        tokens: 320,
        buttonId: unloadControlId(promotedOriginal.id),
        buttonLabel: expectedLabel(promotedOriginal),
      },
      {
        id: promotedSiblingC.id,
        tokens: 190,
        buttonId: unloadControlId(promotedSiblingC.id),
        buttonLabel: expectedLabel(promotedSiblingC),
      },
    ],
  );
  assert.match(renderNodes(failureView.body), /! Warning<\/strong> 58%/);

  const retryControl = failureRows.find(
    (row) => row.buttonLabel === expectedLabel(promotedOriginal),
  );
  assert.ok(retryControl, "newly rendered control for original item exists");
  assert.notEqual(
    failureRows[0].buttonId,
    retryControl.buttonId,
    "promoted sibling control differs from original item control",
  );

  const retriedView = await handleUnload(retryControl.actionValues, deps);

  assert.deepEqual(unloadCalls, [original.id, original.id]);
  assert.equal(readCalls.length, 4);
  assert.equal(
    retriedView.announcement,
    `search unloaded. ${scoreWarningText(afterRetryWarning)}`,
  );

  const retriedRows = parseLoadedRows(retriedView);
  assertDecreasingTokens(retriedRows);
  assert.deepEqual(
    retriedRows.map((row) => ({
      id: row.actionValues.item[0],
      tokens: row.tokens,
      buttonLabel: row.buttonLabel,
    })),
    [
      {
        id: promotedSibling.id,
        tokens: 650,
        buttonLabel: expectedLabel(promotedSibling),
      },
      {
        id: promotedSiblingC.id,
        tokens: 190,
        buttonLabel: expectedLabel(promotedSiblingC),
      },
    ],
  );
  assert.equal(parseStayingRows(retriedView).length, 0);
  const retriedHtml = renderNodes(retriedView.body);
  assert.match(retriedHtml, /\+ Good<\/strong> 41%/);
  assert.doesNotMatch(retriedHtml, /Unloaded, but still counting/);
  assert.doesNotMatch(retriedHtml, /Unload tool search \(server-a\/search\)/);
});

test("rejected promise followed by successful retry retains original text alongside the same-named active tool", async () => {
  const initialWarning = makeWarning(
    "54%",
    "warning",
    "Warning",
    "!",
    "Results may suffer with this much loaded.",
  );
  const promotedWarning = makeWarning(
    "56%",
    "warning",
    "Warning",
    "!",
    "Results may suffer with this much loaded.",
  );
  const afterRetryWarning = makeWarning(
    "56%",
    "warning",
    "Warning",
    "!",
    "Results may suffer with this much loaded.",
  );

  const promotedSibling = { ...siblingC, tokens: 800 };
  const retainedOriginal = { ...original, tokens: 500 };
  const midSibling = { ...siblingB, tokens: 300 };

  const { deps, readCalls, unloadCalls } = createScriptedDeps({
    reads: [
      {
        loaded: [original, siblingB, siblingC],
        staying: [],
        warning: initialWarning,
      },
      {
        loaded: [midSibling, retainedOriginal, promotedSibling],
        staying: [],
        warning: promotedWarning,
      },
      {
        loaded: [midSibling, retainedOriginal, promotedSibling],
        staying: [],
        warning: promotedWarning,
      },
      {
        loaded: [midSibling, promotedSibling],
        staying: [retainedOriginal],
        warning: afterRetryWarning,
      },
    ],
    unloads: [
      { reject: new Error("timeout before confirmation") },
      { result: { ok: true } },
    ],
  });

  const failedView = await handleUnload(
    { action: ["unload"], item: [original.id] },
    deps,
  );
  assert.deepEqual(unloadCalls, [original.id]);
  assert.equal(readCalls.length, 2);
  assert.equal(
    failedView.announcement,
    "search: the unload request failed, so its outcome could not be confirmed.",
  );

  const afterFailureRows = parseLoadedRows(failedView);
  assertDecreasingTokens(afterFailureRows);
  assert.equal(afterFailureRows[0].actionValues.item[0], promotedSibling.id);
  assert.equal(afterFailureRows[1].actionValues.item[0], retainedOriginal.id);
  assert.equal(afterFailureRows[2].actionValues.item[0], midSibling.id);
  assert.deepEqual(
    afterFailureRows.map((row) => row.buttonLabel),
    [
      expectedLabel(promotedSibling),
      expectedLabel(retainedOriginal),
      expectedLabel(midSibling),
    ],
  );

  const originalControl = afterFailureRows.find(
    (row) => row.actionValues.item[0] === original.id,
  );
  assert.ok(originalControl);

  const retriedView = await handleUnload(originalControl.actionValues, deps);
  assert.deepEqual(unloadCalls, [original.id, original.id]);
  assert.equal(readCalls.length, 4);
  assert.equal(
    retriedView.announcement,
    `search unloaded. ${scoreWarningText(afterRetryWarning)} Still counting: search.`,
  );

  const retriedRows = parseLoadedRows(retriedView);
  assertDecreasingTokens(retriedRows);
  assert.deepEqual(
    retriedRows.map((row) => ({
      id: row.actionValues.item[0],
      tokens: row.tokens,
      buttonLabel: row.buttonLabel,
    })),
    [
      {
        id: promotedSibling.id,
        tokens: 800,
        buttonLabel: expectedLabel(promotedSibling),
      },
      {
        id: midSibling.id,
        tokens: 300,
        buttonLabel: expectedLabel(midSibling),
      },
    ],
  );
  assert.deepEqual(parseStayingRows(retriedView), [
    {
      text: "tool: search — about 500 tokens (estimate)",
      tokens: 500,
    },
  ]);
  const retriedHtml = renderNodes(retriedView.body);
  assert.match(retriedHtml, /! Warning<\/strong> 56%/);
  assert.match(retriedHtml, /Unloaded, but still counting/);
  assert.doesNotMatch(retriedHtml, /Unload tool search \(server-a\/search\)/);
});
