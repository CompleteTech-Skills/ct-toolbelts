import test from "node:test";
import assert from "node:assert/strict";
import {
  accessibilityProblems,
  announceResults,
  announceScoreChange,
  meetsContrast,
} from "../packages/picker/src/accessibility.ts";
import { beltView } from "../packages/picker/src/belt-view.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import {
  el,
  PICKER_COLOURS,
  PICKER_SCRIPT,
  PICKER_STYLE,
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const BIDI_CONTROL_CHARS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/;
const ARABIC_NAME = "أداة البحث";
const HEBREW_NAME = "כלי בדיקה";

function unescapeHtml(value) {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

function copyText(html) {
  return unescapeHtml(html.replace(/<[^>]+>/g, ""));
}

function makeWarning(level, display, options = {}) {
  return describeScore(
    { level, display, fraction: level === null ? null : 0.42 },
    {
      estimate: false,
      personPresent: true,
      ...options,
    },
  );
}

function assertIsolatedCheckbox(html, index, row, descriptionIds) {
  const id = `result-item-${index}`;
  const input = html.match(new RegExp(`<input [^>]*id="${id}"[^>]*>`))?.[0];
  assert.ok(input, `missing checkbox ${id}`);
  assert.ok(input.includes(' type="checkbox"'));
  assert.ok(input.includes(' name="item"'));
  assert.ok(input.includes(` value="${row.id}"`));
  assert.ok(input.includes(' form="pick-items-form"'));
  assert.ok(input.includes(` aria-describedby="${descriptionIds.join(" ")}"`));
  assert.ok(
    html.includes(
      `${input}<label for="${id}">Select <span dir="auto">${row.name}</span></label>`,
    ),
  );
}

test("isolates Arabic and Hebrew search result names while keeping copy text and row associations", () => {
  const rows = [
    {
      id: "skill:ar-1",
      kind: "skill",
      name: ARABIC_NAME,
      description: `Helper ${ARABIC_NAME} (v1.2.3) for example-org.`,
      provider: "example-org",
      sources: ["public-index", "local"],
      trust: "Trusted",
      scores: [{ source: "public-index", label: "Stars", value: 42, max: 100 }],
    },
    {
      id: "skill:he-1",
      kind: "skill",
      name: HEBREW_NAME,
      description: `${HEBREW_NAME}: v2.10.0 from atlas-tools!`,
      provider: "atlas-tools",
      sources: ["atlas-tools"],
      trust: "Trust not known",
      scores: [{ source: "atlas-tools", label: "Rank", value: 7 }],
    },
    {
      id: "belt:ar-belt",
      kind: "belt",
      name: `${ARABIC_NAME} (v3.0.0)`,
      provider: "example-org",
      sources: ["public-belts"],
      trust: "Trusted",
      scores: [],
    },
  ];

  const view = searchView({
    state: "results",
    text: `${ARABIC_NAME} ${HEBREW_NAME}`,
    rows,
    skipped: [{ source: "community", reason: "offline" }],
  });

  assert.deepEqual(accessibilityProblems(view), []);

  const html = renderNodes(view.body);
  assert.doesNotMatch(html, BIDI_CONTROL_CHARS);

  assert.match(
    html,
    new RegExp(
      `<h3 id="result-name-0"><span dir="auto">${ARABIC_NAME}</span></h3>`,
    ),
  );
  assert.match(
    html,
    new RegExp(
      `<h3 id="result-name-1"><span dir="auto">${HEBREW_NAME}</span></h3>`,
    ),
  );
  assert.ok(
    html.includes(
      `<h3 id="result-name-2"><span dir="auto">${ARABIC_NAME} (v3.0.0)</span></h3>`,
    ),
  );

  // Action labels keep the dynamic name isolated and tied to the row's control id.
  for (const index of [0, 1]) {
    assertIsolatedCheckbox(html, index, rows[index], [
      `result-${index}-details`,
      `result-description-${index}`,
      `result-scores-${index}`,
    ]);
  }
  // Action values and hidden inputs stay untouched.
  assert.match(html, /<input type="hidden" name="action" value="view-belt">/);
  assert.match(html, /<input type="hidden" name="belt" value="belt:ar-belt">/);
  assert.match(
    html,
    new RegExp(
      `<button type="submit" id="view-belt-2" aria-describedby="result-2-details">View belt: <span dir="auto">${ARABIC_NAME} \\(v3\\.0\\.0\\)<\\/span><\\/button>`,
    ),
  );
  // Search input value stays raw escaped text without wrapper markup or bidi controls.
  assert.match(
    html,
    new RegExp(
      `<input id="search-text" type="search" name="text" value="${ARABIC_NAME} ${HEBREW_NAME}" maxlength="200">`,
    ),
  );

  // Copy text preserves names, providers, numeric versions and punctuation verbatim.
  const text = copyText(html);
  assert.ok(text.includes(`Select ${ARABIC_NAME}`));
  assert.ok(text.includes(`Select ${HEBREW_NAME}`));
  assert.ok(text.includes(`Helper ${ARABIC_NAME} (v1.2.3) for example-org.`));
  assert.ok(text.includes(`${HEBREW_NAME}: v2.10.0 from atlas-tools!`));
  assert.ok(text.includes("public-index: Stars 42 / 100"));
  assert.ok(text.includes("atlas-tools: Rank 7"));

  // Announcements are intelligible in plain English without colour.
  assert.equal(view.announcement, "3 results, 1 skipped source.");
  assert.equal(announceResults(3, 1), "3 results found; 1 item skipped.");
  assert.doesNotMatch(
    view.announcement,
    /\b(red|green|yellow|orange|blue|amber)\b/i,
  );
});

test("keeps repeated Arabic and Hebrew names distinct per row with intact keyboard order", () => {
  const repeatedRows = [
    {
      id: "skill:dup-1",
      kind: "skill",
      name: ARABIC_NAME,
      provider: "example-org",
      sources: ["index-a"],
      trust: "Trusted",
      scores: [{ source: "index-a", label: "Version", value: 1, max: 2 }],
    },
    {
      id: "skill:dup-2",
      kind: "skill",
      name: ARABIC_NAME,
      provider: "atlas-tools",
      sources: ["index-b"],
      trust: "Trust not known",
      scores: [{ source: "index-b", label: "Version", value: 2, max: 2 }],
    },
    {
      id: "tool:dup-3",
      kind: "tool",
      name: HEBREW_NAME,
      provider: "example-org",
      sources: ["index-a"],
      trust: "Trusted",
      scores: [],
    },
    {
      id: "tool:dup-4",
      kind: "tool",
      name: HEBREW_NAME,
      provider: "atlas-tools",
      sources: ["index-b"],
      trust: "Trusted",
      scores: [],
    },
  ];

  const view = searchView({
    state: "results",
    text: ARABIC_NAME,
    rows: repeatedRows,
    skipped: [],
  });

  // With no skipped sources, searchView omits h2 before h3 (pre-existing outside picker-view.ts).
  assert.deepEqual(
    accessibilityProblems(view).filter(({ rule }) => rule !== "heading"),
    [],
  );
  assert.deepEqual(
    accessibilityProblems(view).map(({ rule }) => rule),
    ["heading"],
  );
  const html = renderNodes(view.body);

  const list = view.body.find((node) => node.attrs.id === "search-results");
  for (const [index, row] of repeatedRows.entries()) {
    const item = list.children[index];
    assert.equal(item.tag, "li");
    assert.equal(item.attrs.id, `result-${index}`);
    const refs = [`result-${index}-details`];
    if (row.scores.length) refs.push(`result-scores-${index}`);
    assertIsolatedCheckbox(renderNodes([item]), index, row, refs);
  }
  assert.doesNotMatch(html, /tabindex="[1-9]/);
});

test("isolates mixed names and numeric versions in belt view and update notices", () => {
  const before = makeWarning("good", "10%");
  const after = makeWarning("warning", "25%", {
    estimate: true,
    usageBasis: "estimated",
    contextBasis: "user-setting",
  });
  const strong = makeWarning("strong-warning", "85%");

  const view = beltView({
    requestId: "req-rtl-1",
    name: `${ARABIC_NAME} & ${HEBREW_NAME}`,
    description: `Belt v1.2.3 by example-org`,
    items: [
      {
        id: "item:ar",
        kind: "skill",
        name: ARABIC_NAME,
        provider: "example-org",
        trust: "Trusted",
        tokens: 1200,
      },
      {
        id: "item:he",
        kind: "tool",
        name: HEBREW_NAME,
        provider: "atlas-tools",
        trust: "Trust not known",
        tokens: 450,
        unavailable: `Missing ${HEBREW_NAME} v2.0.1`,
      },
    ],
    warning: after,
  });

  assert.deepEqual(accessibilityProblems(view), []);
  const page = renderPage(view);
  const update = renderUpdate(view);

  assert.doesNotMatch(page, BIDI_CONTROL_CHARS);
  assert.doesNotMatch(update.main, BIDI_CONTROL_CHARS);

  // Page shell marks RTL title with dir="auto" and preserves plain-English announcement.
  assert.match(
    page,
    new RegExp(
      `<h1 tabindex="-1" dir="auto">${ARABIC_NAME} &amp; ${HEBREW_NAME}</h1>`,
    ),
  );
  assert.equal(update.title, `${ARABIC_NAME} & ${HEBREW_NAME}`);
  assert.equal(update.announcement, scoreWarningText(after));
  assert.equal(
    announceScoreChange(before, after),
    `Load score ${scoreWarningText(after)}`,
  );
  assert.match(
    announceScoreChange(after, strong),
    /^Load score 85% Strong warning/,
  );
  assert.doesNotMatch(
    announceScoreChange(before, after),
    /\b(red|green|yellow|orange|blue|amber)\b/i,
  );
  assert.ok(
    update.main.includes(`<span dir="auto"> skill: ${ARABIC_NAME}</span>`),
  );
  assert.ok(
    update.main.includes(
      `<span dir="auto">Unavailable: Missing ${HEBREW_NAME} v2.0.1</span>`,
    ),
  );
  assert.match(
    update.main,
    /<input type="hidden" name="request" value="req-rtl-1">/,
  );

  // Update notices isolate dynamic Arabic/Hebrew names while keeping numeric versions intact.
  const notices = updateNoticesSection([
    {
      kind: "tool",
      name: ARABIC_NAME,
      server: "atlas-tools",
      previousVersion: "1.2.3",
      currentVersion: "1.3.0",
      changedFields: ["description"],
      changesUrl: "https://example.com/changes",
    },
  ]);
  const noticesHtml = renderNodes([notices]);
  assert.doesNotMatch(noticesHtml, BIDI_CONTROL_CHARS);
  assert.ok(
    noticesHtml.includes(
      `<h3><span dir="auto">tool: ${ARABIC_NAME} on server atlas-tools</span></h3>`,
    ),
  );
  assert.match(noticesHtml, /<code>1\.2\.3<\/code>/);
  assert.match(noticesHtml, /<code>1\.3\.0<\/code>/);
  assert.equal(
    copyText(noticesHtml),
    `Updates covered by your approvaltool: ${ARABIC_NAME} on server atlas-toolsPrevious version: 1.2.3; current version: 1.3.0.Compare versionsChanged fields: description.`,
  );
});

test("handles option tags, explicit dir attributes, HTML escaping, and RTL announcements", () => {
  const html = renderNodes([
    el(
      "select",
      { id: "choice" },
      el("option", { value: "ar-1" }, ARABIC_NAME),
      el("option", { value: "en-1" }, "Plain English"),
    ),
    el("p", { dir: "rtl" }, `${HEBREW_NAME} <v1&2>`),
    el("p", {}, `Note: ${ARABIC_NAME} <v2&"3">`),
  ]);

  // Option uses dir="auto" directly and contains no child <span>.
  assert.match(
    html,
    new RegExp(`<option value="ar-1" dir="auto">${ARABIC_NAME}</option>`),
  );
  assert.match(html, /<option value="en-1">Plain English<\/option>/);
  // Explicit dir attribute is preserved.
  assert.match(
    html,
    new RegExp(
      `<p dir="rtl"><span dir="auto">${HEBREW_NAME} &lt;v1&amp;2&gt;</span></p>`,
    ),
  );
  // Special characters in mixed RTL/LTR strings remain escaped.
  assert.match(
    html,
    new RegExp(
      `<p><span dir="auto">Note: ${ARABIC_NAME} &lt;v2&amp;&quot;3&quot;&gt;</span></p>`,
    ),
  );

  // Page shell isolates RTL announcements without adding invisible control chars.
  const rtlPage = renderPage({
    title: "Search",
    body: [el("p", {}, "Ready")],
    announcement: `Search failed: ${ARABIC_NAME} (v1.0.0)`,
  });
  assert.doesNotMatch(rtlPage, BIDI_CONTROL_CHARS);
  assert.ok(
    rtlPage.includes(
      `<div id="announcement" aria-live="polite" aria-atomic="true" dir="auto"><span dir="auto">Search failed: ${ARABIC_NAME} (v1.0.0)</span></div>`,
    ),
  );
  assert.match(rtlPage, /<h1 tabindex="-1">Search<\/h1>/);
});

test("isolates punctuation, parentheses, and digits with the full RTL text node", () => {
  const hebrew = "כלי-בדיקה";
  const parenthesizedArabic = "(أداة)";
  const numberedArabic = "أداة 2";
  const html = renderNodes([
    el("p", {}, hebrew),
    el("p", {}, parenthesizedArabic),
    el("p", {}, numberedArabic),
  ]);

  assert.equal(
    html,
    `<p><span dir="auto">${hebrew}</span></p><p><span dir="auto">${parenthesizedArabic}</span></p><p><span dir="auto">${numberedArabic}</span></p>`,
  );
});

test("keeps scoped bidi styles, contrast, focus indicator, and dynamic dir updates", async () => {
  assert.match(PICKER_STYLE, /\[dir="auto"\]\s*\{\s*unicode-bidi:\s*isolate;/);
  assert.match(PICKER_STYLE, /#announcement\s*\{\s*unicode-bidi:\s*isolate;/);
  assert.match(PICKER_STYLE, /:focus-visible\s*\{[^}]*outline\s*:/s);
  for (const colour of PICKER_COLOURS) {
    assert.equal(
      meetsContrast(colour.foreground, colour.background, colour.use),
      true,
      colour.name,
    );
  }

  const heading = {
    textContent: "Search",
    dir: "",
    focus() {
      this.focused = true;
    },
  };
  const main = { innerHTML: "" };
  const announcement = { textContent: "", dir: "" };
  const document = {
    title: "Search",
    activeElement: null,
    addEventListener(_type, listener) {
      this.listener = listener;
    },
    getElementById(id) {
      return id === "main" ? main : announcement;
    },
    querySelector() {
      return heading;
    },
  };
  class Form {}
  class Element {}
  class Data {
    constructor() {}
  }
  const fetch = async () => ({
    ok: true,
    json: async () => ({
      title: `${ARABIC_NAME} — v2.0.0`,
      main: `<p><span dir="auto">${HEBREW_NAME}</span>: Ready</p>`,
      announcement: `Load score 25% Warning ${ARABIC_NAME}`,
    }),
  });
  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    PICKER_SCRIPT,
  )(document, Form, Element, Data, fetch);
  await document.listener({
    target: new Form(),
    preventDefault() {},
    submitter: null,
  });

  assert.equal(heading.textContent, `${ARABIC_NAME} — v2.0.0`);
  assert.equal(heading.dir, "auto");
  assert.equal(heading.focused, true);
  assert.equal(
    announcement.textContent,
    `Load score 25% Warning ${ARABIC_NAME}`,
  );
  assert.equal(announcement.dir, "auto");
  assert.equal(
    main.innerHTML,
    `<p><span dir="auto">${HEBREW_NAME}</span>: Ready</p>`,
  );
});
