import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  filterOtherItems,
  loadedItemsWithOtherView,
} from "../packages/picker/src/other-usage-summary.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const makeWarning = (overrides = {}) => ({
  score: "55",
  level: "slow-down",
  label: "Slow down",
  symbol: ">",
  message: "Hey bro, slow down. This may not perform as well as you think.",
  note: "Estimate: the agent did not report its context size.",
  confirm: "none",
  ...overrides,
});

const makeSnapshot = (overrides = {}) => ({
  loaded: [
    { id: "tool-search", kind: "tool", name: "search", tokens: 300 },
    { id: "skill-notes", kind: "skill", name: "notes", tokens: 500 },
  ],
  staying: [{ id: "tool-old", kind: "tool", name: "legacy", tokens: 200 }],
  warning: makeWarning(),
  ...overrides,
});

function collectElements(node, tag, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === tag) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, out);
  }
  return out;
}

function collectTags(node, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push(node.tag.toLowerCase());
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectTags(child, out);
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

function findSectionByHeading(view, heading) {
  for (const node of view.body) {
    const h2 = collectElements(node, "h2").find(
      (el) => textContent(el) === heading,
    );
    if (h2 !== undefined) return node;
  }
  return undefined;
}

function extractUnloadControls(view) {
  const forms = collectElements(
    { tag: "root", attrs: {}, children: view.body },
    "form",
  );
  return forms.map((form) => {
    const inputs = collectElements(form, "input").map((el) => ({
      name: el.attrs.name,
      value: el.attrs.value,
    }));
    const buttons = collectElements(form, "button").map((el) =>
      textContent(el),
    );
    return { inputs, buttons };
  });
}

test("paired render keeps score, announcement, and unload controls identical across reports", () => {
  const snapshot = makeSnapshot();
  const notice = "notes unloaded. 55 Slow down";
  const baseView = loadedItemsView(snapshot, notice);

  const reports = [
    undefined,
    { supported: false, reason: "agent does not expose preexisting items" },
    { supported: true, items: [] },
    {
      supported: true,
      items: [
        // Overlaps with loaded tool "search" -> excluded
        { kind: "tool", name: "search", tokens: 300 },
        // Overlaps with staying tool "legacy" -> excluded
        { kind: "tool", name: "legacy", tokens: 200 },
        // Shares name with loaded tool "search", but is a skill -> kept
        { kind: "skill", name: "search", tokens: 150 },
        // Distinct known and unknown items -> kept
        { kind: "tool", name: "extra", tokens: 400 },
        { kind: "skill", name: "mystery", tokens: null },
      ],
    },
  ];

  const baseControls = extractUnloadControls(baseView);
  const baseWarningHtml = renderNodes([baseView.body[0]]);

  for (const report of reports) {
    const view = loadedItemsWithOtherView(snapshot, report, notice);
    assert.equal(view.title, baseView.title);
    assert.equal(view.announcement, baseView.announcement);
    assert.equal(renderNodes([view.body[0]]), baseWarningHtml);
    assert.deepEqual(extractUnloadControls(view), baseControls);
    assert.equal(
      view.body.length,
      report === undefined ? baseView.body.length : baseView.body.length + 1,
    );
  }

  const populatedView = loadedItemsWithOtherView(snapshot, reports[3], notice);
  const otherSection = findSectionByHeading(
    populatedView,
    "Not loaded by Tool Belts",
  );
  assert.ok(otherSection !== undefined);

  const forbiddenTags = new Set(["button", "form", "input", "select", "a"]);
  for (const tag of collectTags(otherSection)) {
    assert.equal(
      forbiddenTags.has(tag),
      false,
      `unexpected tag in other section: ${tag}`,
    );
  }

  const otherHtml = renderNodes([otherSection]);
  assert.match(
    otherHtml,
    /3 items: about 550 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    otherHtml,
    /<li>tool extra: about 400 tokens \(estimate\)<\/li>/,
  );
  assert.match(
    otherHtml,
    /<li>skill search: about 150 tokens \(estimate\)<\/li>/,
  );
  assert.match(otherHtml, /<li>skill mystery: Size not known<\/li>/);
  assert.doesNotMatch(otherHtml, /<li>tool search:/);
  assert.doesNotMatch(otherHtml, /<li>tool legacy:/);
  assert.doesNotMatch(otherHtml, /Unload /);
});

test("omitting otherReport returns the exact loaded items view without an extra section", () => {
  const snapshot = makeSnapshot();
  const withoutNotice = loadedItemsWithOtherView(snapshot);
  assert.equal(withoutNotice.announcement, null);
  assert.equal(
    findSectionByHeading(withoutNotice, "Not loaded by Tool Belts"),
    undefined,
  );
  assert.deepEqual(withoutNotice, loadedItemsView(snapshot));
});

test("keeps unsupported reporting distinct from empty and all-overlapping reports", () => {
  const snapshot = makeSnapshot();

  const unsupportedView = loadedItemsWithOtherView(snapshot, {
    supported: false,
    reason: "not reported by CLI",
  });
  const emptyView = loadedItemsWithOtherView(snapshot, {
    supported: true,
    items: [],
  });
  const overlappingOnlyView = loadedItemsWithOtherView(snapshot, {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 300 },
      { kind: "skill", name: "notes", tokens: 500 },
      { kind: "tool", name: "legacy", tokens: 200 },
    ],
  });

  const unsupportedHtml = renderNodes([
    findSectionByHeading(unsupportedView, "Not loaded by Tool Belts"),
  ]);
  const emptyHtml = renderNodes([
    findSectionByHeading(emptyView, "Not loaded by Tool Belts"),
  ]);
  const overlappingOnlyHtml = renderNodes([
    findSectionByHeading(overlappingOnlyView, "Not loaded by Tool Belts"),
  ]);

  assert.match(unsupportedHtml, /This agent does not report them/);
  assert.match(unsupportedHtml, /not reported by CLI/);
  assert.doesNotMatch(unsupportedHtml, /None reported/);

  assert.match(emptyHtml, /None reported/);
  assert.doesNotMatch(emptyHtml, /This agent does not report them/);

  assert.equal(overlappingOnlyHtml, emptyHtml);
  assert.notEqual(unsupportedHtml, emptyHtml);
});

test("keeps unknown estimates distinct from zero and preserves explicit zero", () => {
  const snapshot = makeSnapshot();

  const allUnknownHtml = renderNodes([
    findSectionByHeading(
      loadedItemsWithOtherView(snapshot, {
        supported: true,
        items: [{ kind: "tool", name: "opaque", tokens: null }],
      }),
      "Not loaded by Tool Belts",
    ),
  ]);
  assert.match(allUnknownHtml, /1 item: Size not known/);
  assert.doesNotMatch(allUnknownHtml, /about 0 tokens/);

  const zeroHtml = renderNodes([
    findSectionByHeading(
      loadedItemsWithOtherView(snapshot, {
        supported: true,
        items: [{ kind: "skill", name: "tiny", tokens: 0 }],
      }),
      "Not loaded by Tool Belts",
    ),
  ]);
  assert.match(zeroHtml, /1 item: about 0 tokens \(estimate\)/);
});

test("filterOtherItems preserves same-named opposite kind and does not mutate inputs", () => {
  const snapshot = makeSnapshot();
  const snapshotCopy = structuredClone(snapshot);
  const report = {
    supported: true,
    items: [
      { kind: "tool", name: "notes", tokens: 100 },
      { kind: "skill", name: "notes", tokens: 500 },
      { kind: "tool", name: "search", tokens: 300 },
      { kind: "skill", name: "search", tokens: 150 },
    ],
  };
  const reportCopy = structuredClone(report);

  const filtered = filterOtherItems(report, snapshot);
  assert.deepEqual(filtered, {
    supported: true,
    items: [
      { kind: "tool", name: "notes", tokens: 100 },
      { kind: "skill", name: "search", tokens: 150 },
    ],
  });
  assert.deepEqual(snapshot, snapshotCopy);
  assert.deepEqual(report, reportCopy);
});

test("rejects invalid token sizes with RangeError without side effects", () => {
  const snapshot = makeSnapshot();
  const snapshotCopy = structuredClone(snapshot);

  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "10"]) {
    assert.throws(
      () =>
        loadedItemsWithOtherView(snapshot, {
          supported: true,
          items: [{ kind: "tool", name: "bad", tokens: bad }],
        }),
      RangeError,
    );
  }
  assert.deepEqual(snapshot, snapshotCopy);
});

test("escapes hostile item names and unsupported reasons in full page render", () => {
  const snapshot = makeSnapshot();
  const hostile = `<script>alert("x")</script>&'`;

  const itemPage = renderPage(
    loadedItemsWithOtherView(snapshot, {
      supported: true,
      items: [{ kind: "tool", name: hostile, tokens: 42 }],
    }),
  );
  assert.doesNotMatch(itemPage, /<script>/);
  assert.match(
    itemPage,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/,
  );

  const reasonPage = renderPage(
    loadedItemsWithOtherView(snapshot, {
      supported: false,
      reason: hostile,
    }),
  );
  assert.doesNotMatch(reasonPage, /<script>/);
  assert.match(
    reasonPage,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/,
  );
});

test("reuses existing other-items helpers and does not touch load-score", async () => {
  const source = await readFile(
    new URL("../packages/picker/src/other-usage-summary.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /from "\.\/other-items\.ts"/);
  assert.match(source, /\bwithoutLoaded\b/);
  assert.match(source, /\botherItemsSection\b/);
  assert.doesNotMatch(source, /load-score/);
});
