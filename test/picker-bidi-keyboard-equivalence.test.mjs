import assert from "node:assert/strict";
import test from "node:test";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  actionForm,
  el,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

const rows = [
  {
    id: "arabic-north",
    kind: "skill",
    name: "مكتبة",
    description: "Arabic result from the north provider.",
    provider: "North",
    sources: ["catalog-n"],
    trust: "Verified",
    scores: [{ source: "catalog-n", label: "Stars", value: 17, max: 20 }],
  },
  {
    id: "latin-east",
    kind: "skill",
    name: "Index",
    description: "Latin result from the east provider.",
    provider: "East",
    sources: ["catalog-e"],
    trust: "Verified",
    scores: [{ source: "catalog-e", label: "Rating", value: 4.5, max: 5 }],
  },
  {
    id: "arabic-south",
    kind: "tool",
    name: "مكتبة",
    description: "Arabic result from the south provider.",
    provider: "South",
    sources: ["catalog-s"],
    trust: "Known",
    scores: [{ source: "catalog-s", label: "Uses", value: 0 }],
  },
  {
    id: "latin-west",
    kind: "tool",
    name: "Index",
    description: "Latin result from the west provider.",
    provider: "West",
    sources: ["catalog-w"],
    trust: "Known",
    scores: [{ source: "catalog-w", label: "Score", value: 82, max: 100 }],
  },
];

const skipped = [{ source: "slow-source", reason: "timeout" }];
const plain = (visibleRows) =>
  searchView({
    state: "results",
    text: "library",
    rows: visibleRows,
    skipped,
  });

function isolateMixedText(nodes) {
  return nodes.map((node) => {
    if (typeof node === "string") {
      return /[\u0590-\u08ff\ufb1d-\ufeff]/u.test(node)
        ? el("span", { dir: "auto" }, node)
        : node;
    }
    return { ...node, children: isolateMixedText(node.children) };
  });
}

function mixed(visibleRows) {
  const view = plain(visibleRows);
  return { ...view, body: isolateMixedText(view.body) };
}

function resultControls(view) {
  const results = view.body.find((node) => node.attrs.id === "search-results");
  assert.ok(results);
  return results.children.map((item) => {
    const label = item.children
      .flatMap((node) => (node.tag === "div" ? node.children : []))
      .find((node) => node.tag === "label");
    const checkbox = item.children
      .flatMap((node) => (node.tag === "div" ? node.children : []))
      .find((node) => node.tag === "input");
    assert.ok(label);
    assert.ok(checkbox);
    return { label, checkbox };
  });
}

function assertView(view, expectedIds) {
  const order = checkKeyboardReadingOrder(view);
  assert.deepEqual(keyboardReadingOrderProblems(view), []);
  assert.equal(order.matchesDocumentOrder, true);
  assert.equal(order.hasPositiveTabindex, false);
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);
  const page = renderPage(view);
  assert.equal(
    renderUpdate(view).main,
    page.slice(
      page.indexOf('<main id="main">') + '<main id="main">'.length,
      page.indexOf("</main>"),
    ),
  );

  const controls = resultControls(view);
  const activeRows = expectedIds.map((id) => rows.find((row) => row.id === id));
  assert.deepEqual(
    controls.map(({ checkbox }) => checkbox.attrs.value),
    expectedIds,
  );
  for (const id of expectedIds) {
    assert.deepEqual(readPicks({ item: [id] }, activeRows), {
      ok: true,
      ids: [id],
    });
  }
  assert.deepEqual(
    controls.map(({ label }) =>
      label.children
        .map((child) =>
          typeof child === "string" ? child : child.children.join(""),
        )
        .join(""),
    ),
    expectedIds.map((id) => `Select ${rows.find((row) => row.id === id).name}`),
  );
  assert.deepEqual(
    order.keyboardOrder
      .filter(({ id }) => id?.startsWith("result-item-"))
      .map(({ label }) => label),
    expectedIds.map((id) => `Select ${rows.find((row) => row.id === id).name}`),
  );
  return order;
}

test("plain and bidi-isolated result views keep reading order and submitted identities", () => {
  const plainView = plain(rows);
  const mixedView = mixed(rows);
  const plainOrder = assertView(
    plainView,
    rows.map(({ id }) => id),
  );
  const mixedOrder = assertView(
    mixedView,
    rows.map(({ id }) => id),
  );

  assert.deepEqual(mixedOrder.keyboardOrder, plainOrder.keyboardOrder);
  assert.match(renderPage(mixedView), /<span dir="auto">مكتبة<\/span>/);
});

test("partial result updates preserve the surviving controls and identities in both renderings", () => {
  const remaining = rows.filter(({ id }) => id !== "latin-east");
  const beforePlain = plain(rows);
  const beforeMixed = mixed(rows);
  const afterPlain = plain(remaining);
  const afterMixed = mixed(remaining);
  const beforePlainOrder = assertView(
    beforePlain,
    rows.map(({ id }) => id),
  );
  const beforeMixedOrder = assertView(
    beforeMixed,
    rows.map(({ id }) => id),
  );
  const afterPlainOrder = assertView(
    afterPlain,
    remaining.map(({ id }) => id),
  );
  const afterMixedOrder = assertView(
    afterMixed,
    remaining.map(({ id }) => id),
  );

  for (const [before, after] of [
    [beforePlainOrder, afterPlainOrder],
    [beforeMixedOrder, afterMixedOrder],
  ]) {
    assert.deepEqual(
      after.keyboardOrder
        .filter(({ id }) => id?.startsWith("result-item-"))
        .map(({ label }) => label),
      before.keyboardOrder
        .filter(
          ({ id }) => id?.startsWith("result-item-") && id !== "result-item-1",
        )
        .map(({ label }) => label),
    );
  }
  assert.equal(
    renderUpdate(afterPlain).main,
    renderUpdate(plain(remaining)).main,
  );
  assert.equal(
    renderUpdate(afterMixed).main,
    renderUpdate(mixed(remaining)).main,
  );
  assert.notEqual(renderPage(beforeMixed), renderPage(afterMixed));
});

test("the ambiguity check catches duplicate spoken actions with different result targets", () => {
  const ambiguous = {
    title: "Ambiguous fixture",
    announcement: null,
    body: [
      actionForm(
        "open-result",
        { result: "north-copy" },
        el("button", { type: "submit" }, "Open مكتبة"),
      ),
      actionForm(
        "open-result",
        { result: "south-copy" },
        el("button", { type: "submit" }, "Open مكتبة"),
      ),
    ],
  };
  const report = findKeyboardActionAmbiguities(ambiguous);
  assert.equal(report.length, 1);
  assert.equal(report[0].firstLabel, "Open مكتبة");
  assert.equal(report[0].secondLabel, "Open مكتبة");
  assert.match(report[0].message, /submit different targets/);
});
