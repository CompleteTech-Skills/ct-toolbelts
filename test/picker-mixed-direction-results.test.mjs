import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { readPicks } from "../packages/picker/src/search-view.ts";
import {
  mixedDirectionSearchView,
  renderMixedDirectionSearchPage,
  renderMixedDirectionSearchUpdate,
} from "../packages/picker/src/picker-mixed-direction-results.ts";

const ARABIC_NAME =
  "\u0645\u0633\u0627\u0639\u062f \u0627\u0644\u062a\u0646\u0633\u064a\u0642";
const ARABIC_DESC =
  "\u064a\u0641\u062d\u0635 format.ts \u0648\u064a\u0635\u0644\u062d (v2.1.0)!";
const ARABIC_PROVIDER = "\u0641\u0631\u064a\u0642 Example Org";
const ARABIC_SOURCE = "\u0645\u0635\u062f\u0631-\u0623";

const HEBREW_NAME = "\u05db\u05dc\u05d9 \u05d1\u05d3\u05d9\u05e7\u05d4";
const HEBREW_DESC = "\u05d1\u05d5\u05d3\u05e7 lint & build (3/4) \u05d1-repo.";
const HEBREW_PROVIDER = "\u05e6\u05d5\u05d5\u05ea Alpha";
const HEBREW_SOURCE = "\u05de\u05e7\u05d5\u05e8-\u05d1";

function findElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) {
    findElements(child, predicate, out);
  }
  return out;
}

function elementText(node) {
  if (typeof node === "string") return node;
  return node.children.map((child) => elementText(child)).join("");
}

function mixedResultsState(overrides = {}) {
  return {
    state: "results",
    text: `${ARABIC_NAME} linter`,
    rows: [
      {
        id: "skill:ar-1",
        kind: "skill",
        name: `${ARABIC_NAME} (v2.0)`,
        description: ARABIC_DESC,
        provider: ARABIC_PROVIDER,
        sources: [ARABIC_SOURCE, "skills.sh"],
        trust: "verified",
        scores: [
          {
            source: ARABIC_SOURCE,
            label: "\u0627\u0644\u062c\u0648\u062f\u0629",
            value: 92,
            max: 100,
          },
          { source: "skills.sh", label: "Stars", value: 42, max: 100 },
        ],
      },
      {
        id: "tool:he-1",
        kind: "tool",
        name: `${HEBREW_NAME} - CLI`,
        description: HEBREW_DESC,
        provider: null,
        sources: [HEBREW_SOURCE, "npm"],
        trust: "unknown",
        scores: [
          {
            source: HEBREW_SOURCE,
            label: "\u05d0\u05d9\u05db\u05d5\u05ea",
            value: 7,
            max: 10,
          },
          { source: "npm", label: "Health", value: "good" },
        ],
      },
      {
        id: "belt:latin-1",
        kind: "belt",
        name: "Core QA Belt",
        description: "Plain Latin description: 100% ready.",
        provider: HEBREW_PROVIDER,
        sources: ["local", ARABIC_SOURCE],
        trust: "local",
        scores: [],
      },
    ],
    skipped: [
      {
        source: ARABIC_SOURCE,
        reason: "limit-reached",
        message: "Limit reached.",
        retryAt: Date.UTC(2026, 11, 31, 12, 0, 0),
      },
      {
        source: HEBREW_SOURCE,
        reason: "offline",
        message: "Offline.",
      },
    ],
    selectedIds: [],
    ...overrides,
  };
}

test("isolates mixed Arabic, Hebrew, and Latin result values with supported dir attributes", () => {
  const state = mixedResultsState();
  const view = mixedDirectionSearchView(state);
  const html = renderNodes(view.body);

  // Uses supported span[dir="auto"] and never unsupported <bdi> tags.
  assert.doesNotMatch(html, /<bdi\b/i);

  // Search input carries dir="auto".
  const inputs = findElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "input" && node.attrs.id === "search-text",
  );
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].attrs.dir, "auto");

  // Arabic name and description are isolated in span[dir="auto"].
  const name0 = findElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "h3" && node.attrs.id === "result-name-0",
  )[0];
  assert.ok(name0);
  assert.equal(name0.children.length, 1);
  assert.equal(name0.children[0].tag, "span");
  assert.equal(name0.children[0].attrs.dir, "auto");
  assert.equal(elementText(name0), `${ARABIC_NAME} (v2.0)`);

  const desc0 = findElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "p" && node.attrs.id === "result-description-0",
  )[0];
  assert.ok(desc0);
  assert.equal(desc0.children[0].tag, "span");
  assert.equal(desc0.children[0].attrs.dir, "auto");
  assert.equal(elementText(desc0), ARABIC_DESC);

  // Provider present is isolated; absent provider keeps plain English fallback.
  const dls = findElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "dl",
  );
  assert.equal(dls.length, 3);

  const row0Dds = dls[0].children.filter((child) => child.tag === "dd");
  assert.equal(row0Dds[1].children[0].tag, "span");
  assert.equal(row0Dds[1].children[0].attrs.dir, "auto");
  assert.equal(elementText(row0Dds[1]), ARABIC_PROVIDER);

  // Row 0 sources are each isolated individually with LTR ", " separator.
  assert.equal(row0Dds[2].children[0].tag, "span");
  assert.equal(row0Dds[2].children[0].attrs.dir, "auto");
  assert.equal(elementText(row0Dds[2].children[0]), ARABIC_SOURCE);
  assert.equal(row0Dds[2].children[1], ", ");
  assert.equal(row0Dds[2].children[2].tag, "span");
  assert.equal(row0Dds[2].children[2].attrs.dir, "auto");
  assert.equal(elementText(row0Dds[2].children[2]), "skills.sh");

  // Row 0 trust label is isolated.
  assert.equal(row0Dds[3].children[0].tag, "span");
  assert.equal(row0Dds[3].children[0].attrs.dir, "auto");
  assert.equal(elementText(row0Dds[3]), "verified");

  // Absent provider (row 1) stays exact fallback text.
  const row1Dds = dls[1].children.filter((child) => child.tag === "dd");
  assert.equal(elementText(row1Dds[1]), "Provider not known");

  // Numeric scores stay in LTR order separated from source and label.
  const scoreItems0 = findElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "ul" && node.attrs.id === "result-scores-0",
  )[0].children;
  assert.equal(scoreItems0.length, 2);
  assert.deepEqual(
    scoreItems0[0].children.map((child) =>
      typeof child === "string"
        ? child
        : { tag: child.tag, dir: child.attrs.dir, text: elementText(child) },
    ),
    [
      { tag: "span", dir: "auto", text: ARABIC_SOURCE },
      ": ",
      {
        tag: "span",
        dir: "auto",
        text: "\u0627\u0644\u062c\u0648\u062f\u0629",
      },
      " ",
      { tag: "span", dir: "ltr", text: "92" },
      " / ",
      { tag: "span", dir: "ltr", text: "100" },
    ],
  );

  // String score value uses dir="auto".
  const scoreItems1 = findElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "ul" && node.attrs.id === "result-scores-1",
  )[0].children;
  assert.equal(scoreItems1[1].children[4].attrs.dir, "auto");
  assert.equal(elementText(scoreItems1[1].children[4]), "good");

  // Select labels isolate result name after "Select ".
  const selectLabel0 = findElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "label" && node.attrs.for === "result-item-0",
  )[0];
  assert.equal(selectLabel0.children[0], "Select ");
  assert.equal(selectLabel0.children[1].tag, "span");
  assert.equal(selectLabel0.children[1].attrs.dir, "auto");
  assert.equal(elementText(selectLabel0.children[1]), `${ARABIC_NAME} (v2.0)`);

  // Skipped sources isolate source name before English reason and retry timestamp.
  const skipped0 = findElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "li" && node.attrs.id === "skipped-0",
  )[0];
  assert.equal(skipped0.children[0].tag, "span");
  assert.equal(skipped0.children[0].attrs.dir, "auto");
  assert.equal(elementText(skipped0.children[0]), ARABIC_SOURCE);
  assert.equal(
    skipped0.children[1],
    ": Rate limit reached (retry at 2026-12-31T12:00:00.000Z)",
  );

  const skipped1 = findElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "li" && node.attrs.id === "skipped-1",
  )[0];
  assert.equal(elementText(skipped1.children[0]), HEBREW_SOURCE);
  assert.equal(skipped1.children[1], ": Offline");

  // Rendered page and update stay consistent and escaped.
  const page = renderMixedDirectionSearchPage(state);
  const update = renderMixedDirectionSearchUpdate(state);
  assert.match(page, /^<!doctype html>/i);
  assert.equal(update.title, view.title);
  assert.equal(update.main, html);
  assert.equal(update.announcement, view.announcement);
  assert.ok(page.includes(`<main id="main">${update.main}</main>`));
});

test("escapes untrusted HTML across mixed-direction names, descriptions, providers, sources, and scores", () => {
  const payload = `<img src=x onerror="alert(1)"> & 'test'`;
  const state = mixedResultsState({
    text: `${ARABIC_NAME} ${payload}`,
    rows: [
      {
        id: `skill:<raw>&"1"`,
        kind: "skill",
        name: `${ARABIC_NAME} ${payload}`,
        description: `${HEBREW_DESC} ${payload}`,
        provider: `${ARABIC_PROVIDER} ${payload}`,
        sources: [`${HEBREW_SOURCE} ${payload}`],
        trust: `${payload}`,
        scores: [
          {
            source: `${ARABIC_SOURCE} ${payload}`,
            label: `<script>${HEBREW_NAME}</script>`,
            value: `<b>${ARABIC_NAME}</b>`,
          },
        ],
      },
    ],
    skipped: [
      {
        source: `${ARABIC_SOURCE} ${payload}`,
        reason: "error",
        message: "Search failed.",
      },
    ],
  });

  const update = renderMixedDirectionSearchUpdate(state);
  assert.doesNotMatch(update.main, /<img\b/i);
  assert.doesNotMatch(update.main, /<script\b/i);
  assert.doesNotMatch(update.main, /<b>/i);
  assert.match(
    update.main,
    /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; &amp; &#39;test&#39;/,
  );
  assert.match(update.main, /value="skill:&lt;raw&gt;&amp;&quot;1&quot;"/);
});

test("round-trips two equal-looking selections with distinct exact IDs", () => {
  const visualName = `${ARABIC_NAME} / ${HEBREW_NAME}`;
  const rows = [
    {
      id: "skill:first-exact-id",
      kind: "skill",
      name: visualName,
      description: "Same visible description.",
      provider: ARABIC_PROVIDER,
      sources: [ARABIC_SOURCE],
      trust: "verified",
      scores: [{ source: ARABIC_SOURCE, label: "Score", value: 10, max: 10 }],
    },
    {
      id: "skill:second-exact-id",
      kind: "skill",
      name: visualName,
      description: "Same visible description.",
      provider: ARABIC_PROVIDER,
      sources: [ARABIC_SOURCE],
      trust: "verified",
      scores: [{ source: ARABIC_SOURCE, label: "Score", value: 10, max: 10 }],
    },
  ];
  const baseState = {
    state: "results",
    text: visualName,
    rows,
    skipped: [],
  };

  // Both selections are accepted and preserve exact IDs.
  const both = readPicks(
    { item: ["skill:first-exact-id", "skill:second-exact-id"] },
    rows,
  );
  assert.deepEqual(both, {
    ok: true,
    ids: ["skill:first-exact-id", "skill:second-exact-id"],
  });

  // Duplicate or unknown IDs are refused without side effects.
  assert.equal(
    readPicks({ item: ["skill:first-exact-id", "skill:first-exact-id"] }, rows)
      .ok,
    false,
  );
  assert.equal(readPicks({ item: ["skill:does-not-exist"] }, rows).ok, false);

  // Re-rendering with only the second selection checks only result-item-1.
  const view = mixedDirectionSearchView({
    ...baseState,
    selectedIds: ["skill:second-exact-id"],
  });
  const checkboxes = findElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );
  assert.equal(checkboxes.length, 2);
  assert.equal(checkboxes[0].attrs.value, "skill:first-exact-id");
  assert.equal(checkboxes[0].attrs.checked, undefined);
  assert.equal(checkboxes[1].attrs.value, "skill:second-exact-id");
  assert.equal(checkboxes[1].attrs.checked, true);
});

test("handles loading, error, empty, and offline states with mixed-direction text", () => {
  const emptyView = mixedDirectionSearchView({ state: "empty" });
  assert.equal(emptyView.announcement, null);
  assert.match(renderNodes(emptyView.body), /Enter a search term/);

  const loadingView = mixedDirectionSearchView({
    state: "loading",
    text: `${ARABIC_NAME} (v1)`,
  });
  const loadingP = findElements(
    { tag: "root", attrs: {}, children: loadingView.body },
    (node) => node.tag === "p",
  )[0];
  assert.equal(loadingP.children[0], "Searching for ");
  assert.equal(loadingP.children[1].tag, "span");
  assert.equal(loadingP.children[1].attrs.dir, "auto");
  assert.equal(elementText(loadingP.children[1]), `${ARABIC_NAME} (v1)`);
  assert.equal(loadingP.children[2], "...");

  const errorView = mixedDirectionSearchView({
    state: "error",
    text: HEBREW_NAME,
    message: `${HEBREW_NAME}: timeout 30s`,
  });
  const errorP = findElements(
    { tag: "root", attrs: {}, children: errorView.body },
    (node) => node.tag === "p" && node.attrs.class === "error",
  )[0];
  assert.equal(errorP.children[0], "Search failed: ");
  assert.equal(errorP.children[1].tag, "span");
  assert.equal(errorP.children[1].attrs.dir, "auto");
  assert.equal(elementText(errorP.children[1]), `${HEBREW_NAME}: timeout 30s`);

  const offlineState = mixedResultsState({
    state: "offline",
    skipped: [{ source: ARABIC_SOURCE, reason: "offline", message: "Offline" }],
  });
  const offlineUpdate = renderMixedDirectionSearchUpdate(offlineState);
  assert.match(offlineUpdate.main, /<h2>Offline<\/h2>/);
  assert.match(offlineUpdate.main, /<li id="skipped-0"><span dir="auto">/);
  assert.match(offlineUpdate.main, /: Offline<\/li>/);
});
