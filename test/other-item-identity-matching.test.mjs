import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  filterOtherItemsByIdentity,
  loadedItemsWithIdentityMatchedOtherView,
  withoutLoadedByIdentity,
} from "../packages/picker/src/other-item-identity-matching.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  summarizeOtherItems,
  withoutLoaded,
} from "../packages/picker/src/other-items.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const makeWarning = (overrides = {}) => ({
  score: "62",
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
    { id: "server-a::search", kind: "tool", name: "search", tokens: 300 },
    { id: "skills/team-a/review", kind: "skill", name: "review", tokens: 500 },
  ],
  staying: [
    { id: "server-a::legacy", kind: "tool", name: "legacy", tokens: 200 },
  ],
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

test("retains namesake tools across servers while excluding the exact loaded identity", () => {
  const snapshot = makeSnapshot();
  const report = {
    supported: true,
    items: [
      { id: "server-a::search", kind: "tool", name: "search", tokens: 300 },
      { id: "server-b::search", kind: "tool", name: "search", tokens: 250 },
    ],
  };

  // Existing name-based helper removes both.
  assert.deepEqual(withoutLoaded(report, snapshot.loaded), {
    supported: true,
    items: [],
  });

  // Identity-aware helper excludes only server-a::search.
  const filtered = filterOtherItemsByIdentity(report, snapshot);
  assert.deepEqual(filtered, {
    supported: true,
    items: [
      { id: "server-b::search", kind: "tool", name: "search", tokens: 250 },
    ],
  });
  assert.deepEqual(summarizeOtherItems(filtered.items), {
    count: 1,
    knownTokens: 250,
    unknownSizes: 0,
  });
});

test("retains same-name skills from different folders while excluding the loaded folder", () => {
  const snapshot = makeSnapshot();
  const report = {
    supported: true,
    items: [
      {
        id: "skills/team-a/review",
        kind: "skill",
        name: "review",
        tokens: 500,
      },
      {
        id: "skills/team-b/review",
        kind: "skill",
        name: "review",
        tokens: 350,
      },
    ],
  };

  const filtered = filterOtherItemsByIdentity(report, snapshot);
  assert.deepEqual(filtered, {
    supported: true,
    items: [
      {
        id: "skills/team-b/review",
        kind: "skill",
        name: "review",
        tokens: 350,
      },
    ],
  });
});

test("excludes exact retained match while keeping a distinct namesake", () => {
  const snapshot = makeSnapshot();
  const report = {
    supported: true,
    items: [
      { id: "server-a::legacy", kind: "tool", name: "legacy", tokens: 200 },
      { id: "server-b::legacy", kind: "tool", name: "legacy", tokens: 180 },
    ],
  };

  const filtered = filterOtherItemsByIdentity(report, snapshot);
  assert.deepEqual(filtered, {
    supported: true,
    items: [
      { id: "server-b::legacy", kind: "tool", name: "legacy", tokens: 180 },
    ],
  });
});

test("keeps an item with the same id and name when its kind differs", () => {
  const report = {
    supported: true,
    items: [{ id: "shared-id", kind: "tool", name: "helper", tokens: 120 }],
  };
  const attributed = [{ id: "shared-id", kind: "skill", name: "helper" }];

  assert.deepEqual(withoutLoadedByIdentity(report, attributed), {
    supported: true,
    items: [{ id: "shared-id", kind: "tool", name: "helper", tokens: 120 }],
  });
});

test("falls back to name-based filtering when identifiers are unavailable on either side", () => {
  // Missing, null, empty, and whitespace report identifiers fall back to name.
  const reportWithoutIds = {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 100 },
      { id: null, kind: "skill", name: "review", tokens: 150 },
      { id: "", kind: "tool", name: "legacy", tokens: 200 },
      { id: "   ", kind: "tool", name: "search", tokens: 250 },
      { kind: "tool", name: "outside", tokens: 90 },
    ],
  };
  const attributedWithIds = [
    { id: "server-a::search", kind: "tool", name: "search" },
    { id: "skills/team-a/review", kind: "skill", name: "review" },
    { id: "server-a::legacy", kind: "tool", name: "legacy" },
  ];

  assert.deepEqual(
    withoutLoadedByIdentity(reportWithoutIds, attributedWithIds),
    {
      supported: true,
      items: [{ kind: "tool", name: "outside", tokens: 90 }],
    },
  );

  // Missing attributed identifier falls back to name even if report has an id.
  const reportWithIds = {
    supported: true,
    items: [
      { id: "server-b::search", kind: "tool", name: "search", tokens: 100 },
      { id: "server-b::other", kind: "tool", name: "other", tokens: 50 },
    ],
  };
  const attributedWithoutId = [{ kind: "tool", name: "search", id: "   " }];

  assert.deepEqual(
    withoutLoadedByIdentity(reportWithIds, attributedWithoutId),
    {
      supported: true,
      items: [
        { id: "server-b::other", kind: "tool", name: "other", tokens: 50 },
      ],
    },
  );
});

test("presentation keeps separate totals, unchanged load score, and no unload actions for outside items", () => {
  const snapshot = makeSnapshot();
  const notice = "Loaded items updated. 62 Slow down";
  const baseView = loadedItemsView(snapshot, notice);

  const report = {
    supported: true,
    items: [
      // Exact loaded tool -> excluded
      { id: "server-a::search", kind: "tool", name: "search", tokens: 300 },
      // Same-name tool on another server -> kept
      { id: "server-b::search", kind: "tool", name: "search", tokens: 250 },
      // Exact loaded skill -> excluded
      {
        id: "skills/team-a/review",
        kind: "skill",
        name: "review",
        tokens: 500,
      },
      // Same-name skill in another folder -> kept
      {
        id: "skills/team-b/review",
        kind: "skill",
        name: "review",
        tokens: 350,
      },
      // Exact retained tool -> excluded
      { id: "server-a::legacy", kind: "tool", name: "legacy", tokens: 200 },
      // Same-name tool on another server with unknown size -> kept
      { id: "server-b::legacy", kind: "tool", name: "legacy", tokens: null },
    ],
  };

  const view = loadedItemsWithIdentityMatchedOtherView(
    snapshot,
    report,
    notice,
  );

  // Score warning, title, announcement, and unload controls are unchanged.
  assert.equal(view.title, baseView.title);
  assert.equal(view.announcement, baseView.announcement);
  assert.equal(renderNodes([view.body[0]]), renderNodes([baseView.body[0]]));
  assert.deepEqual(
    extractUnloadControls(view),
    extractUnloadControls(baseView),
  );
  assert.equal(view.body.length, baseView.body.length + 1);

  const section = findSectionByHeading(view, "Not loaded by Tool Belts");
  assert.ok(section !== undefined);

  const forbiddenTags = new Set(["button", "form", "input", "select", "a"]);
  for (const tag of collectTags(section)) {
    assert.equal(
      forbiddenTags.has(tag),
      false,
      `unexpected interactive tag in other section: ${tag}`,
    );
  }

  const html = renderNodes([section]);
  assert.match(
    html,
    /3 items: about 600 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(html, /<li>skill review: about 350 tokens \(estimate\)<\/li>/);
  assert.match(html, /<li>tool search: about 250 tokens \(estimate\)<\/li>/);
  assert.match(html, /<li>tool legacy: Size not known<\/li>/);
  assert.doesNotMatch(html, /about 300 tokens/);
  assert.doesNotMatch(html, /about 500 tokens/);
  assert.doesNotMatch(html, /about 200 tokens/);
  assert.doesNotMatch(html, /Unload /);
});

test("handles unknown sizes separately from zero and preserves unsupported reports", () => {
  const snapshot = makeSnapshot();

  const unsupportedReport = {
    supported: false,
    reason: "agent omits outside item identifiers",
  };
  assert.deepEqual(
    filterOtherItemsByIdentity(unsupportedReport, snapshot),
    unsupportedReport,
  );

  const unsupportedHtml = renderNodes([
    findSectionByHeading(
      loadedItemsWithIdentityMatchedOtherView(snapshot, unsupportedReport),
      "Not loaded by Tool Belts",
    ),
  ]);
  const emptyHtml = renderNodes([
    findSectionByHeading(
      loadedItemsWithIdentityMatchedOtherView(snapshot, {
        supported: true,
        items: [],
      }),
      "Not loaded by Tool Belts",
    ),
  ]);
  assert.match(unsupportedHtml, /This agent does not report them/);
  assert.match(unsupportedHtml, /agent omits outside item identifiers/);
  assert.doesNotMatch(unsupportedHtml, /None reported/);
  assert.match(emptyHtml, /None reported/);
  assert.notEqual(unsupportedHtml, emptyHtml);

  const allUnknownHtml = renderNodes([
    findSectionByHeading(
      loadedItemsWithIdentityMatchedOtherView(snapshot, {
        supported: true,
        items: [
          { id: "srv::opaque", kind: "tool", name: "opaque", tokens: null },
        ],
      }),
      "Not loaded by Tool Belts",
    ),
  ]);
  assert.match(allUnknownHtml, /1 item: Size not known/);
  assert.doesNotMatch(allUnknownHtml, /about 0 tokens/);

  const zeroHtml = renderNodes([
    findSectionByHeading(
      loadedItemsWithIdentityMatchedOtherView(snapshot, {
        supported: true,
        items: [{ id: "srv::tiny", kind: "skill", name: "tiny", tokens: 0 }],
      }),
      "Not loaded by Tool Belts",
    ),
  ]);
  assert.match(zeroHtml, /1 item: about 0 tokens \(estimate\)/);
});

test("omitting otherReport returns the base loaded items view unchanged", () => {
  const snapshot = makeSnapshot();
  assert.deepEqual(
    loadedItemsWithIdentityMatchedOtherView(snapshot),
    loadedItemsView(snapshot),
  );
});

test("does not mutate inputs and rejects invalid token sizes", () => {
  const snapshot = makeSnapshot();
  const snapshotCopy = structuredClone(snapshot);
  const report = {
    supported: true,
    items: [
      { id: "server-b::search", kind: "tool", name: "search", tokens: 250 },
    ],
  };
  const reportCopy = structuredClone(report);

  filterOtherItemsByIdentity(report, snapshot);
  assert.deepEqual(snapshot, snapshotCopy);
  assert.deepEqual(report, reportCopy);

  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "10"]) {
    assert.throws(
      () =>
        loadedItemsWithIdentityMatchedOtherView(snapshot, {
          supported: true,
          items: [
            { id: "server-b::bad", kind: "tool", name: "bad", tokens: bad },
          ],
        }),
      RangeError,
    );
  }
  assert.deepEqual(snapshot, snapshotCopy);
});

test("escapes hostile names and unsupported reasons in full page render", () => {
  const snapshot = makeSnapshot();
  const hostile = `<script>alert("x")</script>&'`;

  const itemPage = renderPage(
    loadedItemsWithIdentityMatchedOtherView(snapshot, {
      supported: true,
      items: [{ id: "srv::hostile", kind: "tool", name: hostile, tokens: 42 }],
    }),
  );
  assert.doesNotMatch(itemPage, /<script>/);
  assert.match(
    itemPage,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/,
  );

  const reasonPage = renderPage(
    loadedItemsWithIdentityMatchedOtherView(snapshot, {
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

test("reuses the existing summary renderer and does not touch load-score", async () => {
  const source = await readFile(
    new URL(
      "../packages/picker/src/other-item-identity-matching.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(source, /from "\.\/other-items\.ts"/);
  assert.match(source, /\botherItemsSection\b/);
  assert.doesNotMatch(source, /load-score/);
});
