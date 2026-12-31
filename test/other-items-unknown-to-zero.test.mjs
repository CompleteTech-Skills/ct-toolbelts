import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  loadedItemsView,
} from "../packages/picker/src/loaded-items.ts";
import {
  announceOtherItemsChange,
  appendOtherItemsAnnouncement,
} from "../packages/picker/src/other-usage-announcements.ts";
import {
  handleUnloadWithOtherView,
  loadedItemsWithOtherView,
} from "../packages/picker/src/other-usage-summary.ts";
import {
  PICKER_ANNOUNCEMENT_ID,
  PICKER_MAIN_ID,
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const TOTAL_CONTEXT = 10_000;
const FORBIDDEN_EXTERNAL_TAGS = new Set([
  "button",
  "form",
  "input",
  "select",
  "a",
]);

function makeFixedSnapshot() {
  const loaded = Object.freeze([
    Object.freeze({
      id: "tb-skill-1",
      kind: "skill",
      name: "tb-alpha",
      tokens: 240,
    }),
    Object.freeze({
      id: "tb-tool-1",
      kind: "tool",
      name: "tb-beta",
      tokens: 160,
    }),
  ]);
  const staying = Object.freeze([
    Object.freeze({
      id: "tb-tool-2",
      kind: "tool",
      name: "tb-retained",
      tokens: 100,
    }),
  ]);
  const score = calculateLoadScore({
    items: [...loaded, ...staying].map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: TOTAL_CONTEXT,
  });
  const warning = Object.freeze({
    score: score.display,
    level: "good",
    label: "Good",
    symbol: "✓",
    message: "The load is small.",
    note: "Estimate.",
    confirm: "none",
  });
  const snapshot = Object.freeze({ loaded, staying, warning });
  return { snapshot, score };
}

function computeScore(snapshot) {
  return calculateLoadScore({
    items: [...snapshot.loaded, ...snapshot.staying].map(
      ({ kind, tokens }) => ({
        kind,
        tokens,
        loaded: true,
      }),
    ),
    totalContext: TOTAL_CONTEXT,
  });
}

function collectNodes(node, found = []) {
  if (typeof node === "string") return found;
  found.push(node);
  for (const child of node.children) {
    collectNodes(child, found);
  }
  return found;
}

function assertExternalSectionHasNoActions(section) {
  assert.ok(section && typeof section === "object", "expected view element");
  assert.equal(section.tag, "section");
  const nodes = collectNodes(section);
  for (const node of nodes) {
    const tag = node.tag.toLowerCase();
    assert.equal(
      FORBIDDEN_EXTERNAL_TAGS.has(tag),
      false,
      `external section must not contain <${tag}>`,
    );
    assert.notEqual(
      node.attrs.type,
      "checkbox",
      "external section must not contain checkboxes",
    );
    assert.equal(
      Object.hasOwn(node.attrs, "href"),
      false,
      "external section must not contain links",
    );
    for (const attr of Object.keys(node.attrs)) {
      assert.equal(
        attr.toLowerCase().startsWith("on"),
        false,
        `external section must not contain event attribute ${attr}`,
      );
    }
  }
}

function extractForms(html) {
  return [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map((m) => m[0]);
}

function extractMain(pageHtml) {
  const match = pageHtml.match(
    new RegExp(`<main id="${PICKER_MAIN_ID}">([\\s\\S]*?)</main>`),
  );
  assert.ok(match, "expected <main> element in initial page");
  return match[1];
}

function extractAnnouncement(pageHtml) {
  const match = pageHtml.match(
    new RegExp(
      `<div id="${PICKER_ANNOUNCEMENT_ID}" aria-live="polite" aria-atomic="true">([\\s\\S]*?)</div>`,
    ),
  );
  assert.ok(match, "expected live announcement div in initial page");
  return match[1];
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function extractExternalSectionHtml(mainHtml) {
  const marker = "<section><h2>Not loaded by Tool Belts</h2>";
  const index = mainHtml.indexOf(marker);
  assert.notEqual(index, -1, "expected external items section in main HTML");
  const endIndex = mainHtml.indexOf("</section>", index);
  assert.notEqual(
    endIndex,
    -1,
    "expected closing </section> for external items",
  );
  return mainHtml.slice(index, endIndex + "</section>".length);
}

function assertPageAndUpdateMatch(view, baseline) {
  const update = renderUpdate(view);
  const page = renderPage(view);

  assert.equal(update.title, "Loaded items");
  assert.equal(update.main, renderNodes(view.body));
  assert.equal(extractMain(page), update.main);
  assert.equal(
    extractAnnouncement(page),
    update.announcement === null ? "" : escapeHtml(update.announcement),
  );
  assert.match(page, /<title>Loaded items<\/title>/);

  // Score section and unload controls must match baseline exactly.
  assert.deepEqual(view.body[0], baseline.warningSection);
  assert.deepEqual(computeScore(baseline.snapshot), baseline.score);
  assert.deepEqual(extractForms(update.main), baseline.forms);
  assert.deepEqual(extractForms(extractMain(page)), baseline.forms);

  // External section must sit last and have no interactive elements.
  const externalNode = view.body.at(-1);
  assertExternalSectionHasNoActions(externalNode);
  const externalHtml = extractExternalSectionHtml(update.main);
  assert.doesNotMatch(
    externalHtml,
    /<(form|button|input|select|a)\b/i,
    "external HTML must not contain interactive tags",
  );
  assert.doesNotMatch(
    externalHtml,
    /Unload ext-/i,
    "external items must never get unload buttons",
  );

  return { update, page, externalHtml };
}

test("cycles synthetic external report across unsupported, partial zero, positive, all known zero, empty, and unsupported again", () => {
  const { snapshot, score } = makeFixedSnapshot();
  const baseView = loadedItemsView(snapshot);
  const baseline = {
    snapshot,
    score,
    warningSection: baseView.body[0],
    forms: extractForms(renderNodes(baseView.body)),
  };

  assert.equal(
    baseline.forms.length,
    2,
    "expected exactly two unload controls for active Tool Belts items",
  );

  const steps = [
    {
      label: "initial unsupported",
      report: Object.freeze({
        supported: false,
        reason: "agent omits external items",
      }),
      expectedExternal: [
        /This agent does not report them: agent omits external items/,
      ],
      forbiddenExternal: [/None reported/, /about 0 tokens/, /125/],
      expectedAnnouncement: null,
    },
    {
      label: "partially known with known zero and unknown size",
      report: Object.freeze({
        supported: true,
        items: Object.freeze([
          // Tool Belts attributed item must stay filtered out.
          Object.freeze({ kind: "skill", name: "tb-alpha", tokens: 900 }),
          Object.freeze({ kind: "tool", name: "ext-zero", tokens: 0 }),
          Object.freeze({ kind: "skill", name: "ext-unknown", tokens: null }),
        ]),
      }),
      expectedExternal: [
        /<p>2 items: about 0 tokens \(estimate\), plus 1 item of unknown size<\/p>/,
        /<li>tool ext-zero: about 0 tokens \(estimate\)<\/li>/,
        /<li>skill ext-unknown: Size not known<\/li>/,
      ],
      forbiddenExternal: [/tb-alpha/, /900/, /None reported/, /125/],
      expectedAnnouncement:
        "Other items are now reported: 2 items, about 0 tokens, plus 1 item of unknown size.",
    },
    {
      label: "intermediate refresh with a known positive item",
      report: Object.freeze({
        supported: true,
        items: Object.freeze([
          Object.freeze({ kind: "tool", name: "ext-zero", tokens: 0 }),
          Object.freeze({ kind: "skill", name: "ext-unknown", tokens: null }),
          Object.freeze({ kind: "tool", name: "ext-positive", tokens: 125 }),
        ]),
      }),
      expectedExternal: [
        /<p>3 items: about 125 tokens \(estimate\), plus 1 item of unknown size<\/p>/,
        /<li>tool ext-positive: about 125 tokens \(estimate\)<\/li>/,
        /<li>tool ext-zero: about 0 tokens \(estimate\)<\/li>/,
        /<li>skill ext-unknown: Size not known<\/li>/,
      ],
      forbiddenExternal: [/None reported/],
      expectedAnnouncement:
        "Other items changed: 2 items to 3 items, and about 0 tokens to about 125 tokens.",
    },
    {
      label: "all known zero (previously unknown now reported as 0)",
      report: Object.freeze({
        supported: true,
        items: Object.freeze([
          Object.freeze({ kind: "tool", name: "ext-zero", tokens: 0 }),
          Object.freeze({ kind: "skill", name: "ext-unknown", tokens: 0 }),
        ]),
      }),
      expectedExternal: [
        /<p>2 items: about 0 tokens \(estimate\)<\/p>/,
        /<li>skill ext-unknown: about 0 tokens \(estimate\)<\/li>/,
        /<li>tool ext-zero: about 0 tokens \(estimate\)<\/li>/,
      ],
      forbiddenExternal: [
        /Size not known/,
        /unknown size/,
        /ext-positive/,
        /125/,
        /None reported/,
      ],
      expectedAnnouncement:
        "Other items changed: 3 items to 2 items, and about 125 tokens to about 0 tokens, and 1 to 0 items of unknown size.",
    },
    {
      label: "empty supported report",
      report: Object.freeze({
        supported: true,
        items: Object.freeze([]),
      }),
      expectedExternal: [/<p>None reported<\/p>/],
      forbiddenExternal: [
        /about 0 tokens/,
        /Size not known/,
        /ext-zero/,
        /ext-unknown/,
        /ext-positive/,
        /125/,
        /This agent does not report them/,
      ],
      expectedAnnouncement: "Other items changed: 2 items to 0 items.",
    },
    {
      label: "unsupported again",
      report: Object.freeze({
        supported: false,
        reason: "agent stopped reporting",
      }),
      expectedExternal: [
        /This agent does not report them: agent stopped reporting/,
      ],
      forbiddenExternal: [
        /None reported/,
        /about 0 tokens/,
        /ext-zero/,
        /ext-unknown/,
        /125/,
      ],
      expectedAnnouncement: "Other item reporting is no longer supported.",
    },
  ];

  let previousReport = undefined;
  for (const step of steps) {
    const view = appendOtherItemsAnnouncement(
      loadedItemsWithOtherView(snapshot, step.report),
      previousReport,
      step.report,
      snapshot,
      snapshot,
    );
    const { update, externalHtml } = assertPageAndUpdateMatch(view, baseline);

    for (const pattern of step.expectedExternal) {
      assert.match(externalHtml, pattern, `${step.label}: expected ${pattern}`);
    }
    for (const pattern of step.forbiddenExternal) {
      assert.doesNotMatch(
        externalHtml,
        pattern,
        `${step.label}: did not expect ${pattern}`,
      );
    }
    assert.equal(
      update.announcement,
      step.expectedAnnouncement,
      `${step.label}: announcement mismatch`,
    );

    previousReport = step.report;
  }
});

test("announces unknown-to-zero transitions even when item count and numeric total stay zero", () => {
  const { snapshot, score } = makeFixedSnapshot();
  const baseView = loadedItemsView(snapshot);
  const baseline = {
    snapshot,
    score,
    warningSection: baseView.body[0],
    forms: extractForms(renderNodes(baseView.body)),
  };

  const allUnknown = {
    supported: true,
    items: [
      { kind: "skill", name: "ext-a", tokens: null },
      { kind: "tool", name: "ext-b", tokens: null },
    ],
  };
  const oneZeroOneUnknown = {
    supported: true,
    items: [
      { kind: "skill", name: "ext-a", tokens: 0 },
      { kind: "tool", name: "ext-b", tokens: null },
    ],
  };
  const allZero = {
    supported: true,
    items: [
      { kind: "skill", name: "ext-a", tokens: 0 },
      { kind: "tool", name: "ext-b", tokens: 0 },
    ],
  };

  const sequence = [
    {
      report: allUnknown,
      expectedExternal: /<p>2 items: Size not known<\/p>/,
      forbiddenExternal: /about 0 tokens/,
      expectedAnnouncement: null,
    },
    {
      report: oneZeroOneUnknown,
      expectedExternal:
        /<p>2 items: about 0 tokens \(estimate\), plus 1 item of unknown size<\/p>/,
      forbiddenExternal: null,
      expectedAnnouncement: "Other items changed: 2 to 1 item of unknown size.",
    },
    {
      report: allZero,
      expectedExternal: /<p>2 items: about 0 tokens \(estimate\)<\/p>/,
      forbiddenExternal: /Size not known|unknown size/,
      expectedAnnouncement:
        "Other items changed: 1 to 0 items of unknown size.",
    },
    {
      report: allZero,
      expectedExternal: /<p>2 items: about 0 tokens \(estimate\)<\/p>/,
      forbiddenExternal: /Size not known|unknown size/,
      expectedAnnouncement: null,
    },
  ];

  let previous = undefined;
  for (const step of sequence) {
    const view = appendOtherItemsAnnouncement(
      loadedItemsWithOtherView(snapshot, step.report),
      previous,
      step.report,
      snapshot,
      snapshot,
    );
    const { update, externalHtml } = assertPageAndUpdateMatch(view, baseline);
    assert.match(externalHtml, step.expectedExternal);
    if (step.forbiddenExternal !== null) {
      assert.doesNotMatch(externalHtml, step.forbiddenExternal);
    }
    assert.equal(update.announcement, step.expectedAnnouncement);
    previous = step.report;
  }
});

test("handleUnloadWithOtherView refresh preserves score, unload controls, and appends change announcements", async () => {
  const { snapshot, score } = makeFixedSnapshot();
  const baseView = loadedItemsView(snapshot);
  const baseline = {
    snapshot,
    score,
    warningSection: baseView.body[0],
    forms: extractForms(renderNodes(baseView.body)),
  };

  const reports = [
    { supported: false, reason: "not available yet" },
    {
      supported: true,
      items: [
        { kind: "tool", name: "ext-zero", tokens: 0 },
        { kind: "skill", name: "ext-unknown", tokens: null },
      ],
    },
    {
      supported: true,
      items: [
        { kind: "tool", name: "ext-zero", tokens: 0 },
        { kind: "skill", name: "ext-unknown", tokens: null },
        { kind: "tool", name: "ext-temp", tokens: 300 },
      ],
    },
    {
      supported: true,
      items: [
        { kind: "tool", name: "ext-zero", tokens: 0 },
        { kind: "skill", name: "ext-unknown", tokens: 0 },
      ],
    },
    { supported: true, items: [] },
    { supported: false, reason: "reporting disabled" },
  ];

  let readIndex = 0;
  let unloadCalls = 0;
  const deps = {
    async read() {
      const report = reports[readIndex];
      readIndex += 1;
      return { snapshot, otherReport: report };
    },
    async unload() {
      unloadCalls += 1;
      throw new Error("unload must not be called during refresh");
    },
  };

  const expectedSuffixes = [
    null,
    "Other items are now reported: 2 items, about 0 tokens, plus 1 item of unknown size.",
    "Other items changed: 2 items to 3 items, and about 0 tokens to about 300 tokens.",
    "Other items changed: 3 items to 2 items, and about 300 tokens to about 0 tokens, and 1 to 0 items of unknown size.",
    "Other items changed: 2 items to 0 items.",
    "Other item reporting is no longer supported.",
  ];

  let previousReport = undefined;
  for (let i = 0; i < reports.length; i += 1) {
    const refreshed = await handleUnloadWithOtherView(
      { action: [REFRESH_LOADED_ITEMS_ACTION] },
      deps,
    );
    const currentReport = reports[i];
    const view = appendOtherItemsAnnouncement(
      refreshed,
      previousReport,
      currentReport,
      snapshot,
      snapshot,
    );
    const { update, externalHtml } = assertPageAndUpdateMatch(view, baseline);

    assert.match(
      update.announcement ?? "",
      /^Loaded items and score refreshed\./,
    );
    if (expectedSuffixes[i] !== null) {
      assert.ok(
        (update.announcement ?? "").endsWith(expectedSuffixes[i]),
        `step ${i}: expected announcement to end with "${expectedSuffixes[i]}", got "${update.announcement}"`,
      );
    }
    if (i === 3) {
      assert.match(
        externalHtml,
        /<p>2 items: about 0 tokens \(estimate\)<\/p>/,
      );
      assert.doesNotMatch(externalHtml, /300|Size not known/);
    }
    previousReport = currentReport;
  }

  assert.equal(unloadCalls, 0);
  assert.equal(readIndex, reports.length);
});

test("rejects negative token sizes in external reports without altering baseline state", () => {
  const { snapshot, score } = makeFixedSnapshot();
  const invalid = {
    supported: true,
    items: [{ kind: "tool", name: "ext-negative", tokens: -1 }],
  };
  const valid = {
    supported: true,
    items: [{ kind: "tool", name: "ext-zero", tokens: 0 }],
  };

  assert.throws(() => loadedItemsWithOtherView(snapshot, invalid), RangeError);
  assert.throws(
    () => announceOtherItemsChange(valid, invalid, snapshot, snapshot),
    RangeError,
  );
  assert.deepEqual(computeScore(snapshot), score);
});
