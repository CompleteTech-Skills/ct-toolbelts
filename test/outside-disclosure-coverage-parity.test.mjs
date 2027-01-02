import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  loadedItemsWithSizeCoverage,
  otherItemsSizeCoverageSection,
  summarizeOtherItemsSizeCoverage,
} from "../packages/picker/src/other-items-size-coverage.ts";
import {
  createOtherItemsSizeDisclosure,
  toggleOtherItemsSizeDisclosure,
} from "../packages/picker/src/other-items-size-disclosure.ts";
import { filterOtherItems } from "../packages/picker/src/other-usage-summary.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const TOTAL_CONTEXT = 20_000;
const INTERACTIVE_TAGS = new Set(["form", "button", "input", "select", "a"]);

function computeManagedScore(loaded, staying) {
  return calculateLoadScore({
    items: [...loaded, ...staying].map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: true,
    })),
    totalContext: TOTAL_CONTEXT,
  });
}

function makeManagedBaseline() {
  const loaded = Object.freeze([
    Object.freeze({
      id: "tb-skill-review",
      kind: "skill",
      name: "shared-review",
      tokens: 300,
    }),
    Object.freeze({
      id: "tb-tool-lint",
      kind: "tool",
      name: "lint-check",
      tokens: 200,
    }),
  ]);
  const staying = Object.freeze([
    Object.freeze({
      id: "tb-tool-retained",
      kind: "tool",
      name: "retained-scan",
      tokens: 100,
    }),
  ]);
  const score = computeManagedScore(loaded, staying);
  const warning = Object.freeze(
    describeScore(score, { estimate: true, personPresent: true }),
  );
  const snapshot = Object.freeze({ loaded, staying, warning });
  const baseView = loadedItemsView(snapshot);
  const baseForms = extractForms(renderNodes(baseView.body));
  return {
    snapshot,
    score,
    warning,
    warningSection: baseView.body[0],
    baseForms,
  };
}

function textContent(node) {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

function collectElements(node, found = []) {
  if (typeof node === "string") return found;
  found.push(node);
  for (const child of node.children) {
    collectElements(child, found);
  }
  return found;
}

function elementsByTag(node, tag) {
  const lower = tag.toLowerCase();
  return collectElements(node).filter((el) => el.tag.toLowerCase() === lower);
}

function extractForms(html) {
  return [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map((m) => m[0]);
}

function assertReadOnlySection(section, label) {
  assert.equal(section.tag, "section", `${label}: expected <section>`);
  for (const node of collectElements(section)) {
    const tag = node.tag.toLowerCase();
    assert.equal(
      INTERACTIVE_TAGS.has(tag),
      false,
      `${label}: read-only section must not contain <${tag}>`,
    );
    assert.equal(
      Object.hasOwn(node.attrs, "href"),
      false,
      `${label}: read-only section must not contain href`,
    );
    assert.notEqual(
      node.attrs.type,
      "checkbox",
      `${label}: read-only section must not contain checkbox`,
    );
    for (const attr of Object.keys(node.attrs)) {
      assert.equal(
        attr.toLowerCase().startsWith("on"),
        false,
        `${label}: read-only section must not contain ${attr}`,
      );
    }
  }
}

function assertDisclosureControlsOnlyToggle(disclosure, expectToggle, label) {
  const root = disclosure.view.body[0];
  const nodes = collectElements(root);
  const forms = nodes.filter((n) => n.tag.toLowerCase() === "form");
  const buttons = nodes.filter((n) => n.tag.toLowerCase() === "button");
  const inputs = nodes.filter((n) => n.tag.toLowerCase() === "input");

  for (const node of nodes) {
    const tag = node.tag.toLowerCase();
    assert.notEqual(tag, "a", `${label}: disclosure must not contain links`);
    assert.notEqual(
      tag,
      "select",
      `${label}: disclosure must not contain select`,
    );
    assert.notEqual(
      node.attrs.type,
      "checkbox",
      `${label}: disclosure must not contain checkbox`,
    );
    for (const attr of Object.keys(node.attrs)) {
      assert.equal(
        attr.toLowerCase().startsWith("on"),
        false,
        `${label}: disclosure must not contain ${attr}`,
      );
    }
  }

  if (!expectToggle) {
    assert.equal(forms.length, 0, `${label}: expected no disclosure form`);
    assert.equal(buttons.length, 0, `${label}: expected no disclosure button`);
    assert.equal(inputs.length, 0, `${label}: expected no disclosure inputs`);
    return;
  }

  assert.equal(
    forms.length,
    1,
    `${label}: expected one disclosure toggle form`,
  );
  assert.equal(
    buttons.length,
    1,
    `${label}: expected one disclosure toggle button`,
  );
  assert.equal(buttons[0].attrs.type, "submit");
  assert.equal(buttons[0].attrs["aria-expanded"], String(disclosure.expanded));
  assert.equal(
    textContent(buttons[0]),
    disclosure.expanded ? "Hide item breakdown" : "Show item breakdown",
  );

  const hidden = new Map(
    inputs.map((input) => [input.attrs.name, input.attrs.value]),
  );
  assert.equal(hidden.get("action"), "other-items-size-disclosure");
  assert.equal(
    hidden.get("state"),
    disclosure.expanded ? "collapse" : "expand",
  );
  assert.equal(hidden.has("item"), false, `${label}: must not carry item id`);
  assert.doesNotMatch(
    renderNodes(disclosure.view.body),
    /value="unload"|<button[^>]*>[^<]*unload/i,
    `${label}: disclosure must never expose unload controls`,
  );
}

function parseItemRows(section) {
  const rows = elementsByTag(section, "li").map(textContent);
  const parsed = rows.map((text) => {
    const match = text.match(
      /^(skill|tool) (.+): (Size not known|about (\d+) tokens \(estimate\))$/,
    );
    assert.ok(match, `unexpected outside item row format: ${text}`);
    return {
      text,
      kind: match[1],
      name: match[2],
      tokens: match[4] === undefined ? null : Number(match[4]),
    };
  });
  return parsed;
}

function summarizeParsedRows(rows) {
  const byKind = {
    skill: {
      kind: "skill",
      totalCount: 0,
      knownCount: 0,
      knownTokens: 0,
      unknownCount: 0,
    },
    tool: {
      kind: "tool",
      totalCount: 0,
      knownCount: 0,
      knownTokens: 0,
      unknownCount: 0,
    },
  };
  for (const row of rows) {
    const bucket = byKind[row.kind];
    bucket.totalCount += 1;
    if (row.tokens === null) {
      bucket.unknownCount += 1;
    } else {
      bucket.knownCount += 1;
      bucket.knownTokens += row.tokens;
    }
  }
  return {
    supported: true,
    skills: byKind.skill,
    tools: byKind.tool,
    totalCount: byKind.skill.totalCount + byKind.tool.totalCount,
    knownCount: byKind.skill.knownCount + byKind.tool.knownCount,
    knownTokens: byKind.skill.knownTokens + byKind.tool.knownTokens,
    unknownCount: byKind.skill.unknownCount + byKind.tool.unknownCount,
  };
}

function reconcileBothViews(rawReport, baseline, label) {
  const snapshotBefore = structuredClone(baseline.snapshot);
  const reportBefore = structuredClone(rawReport);

  const filtered = filterOtherItems(rawReport, baseline.snapshot);

  const collapsed = createOtherItemsSizeDisclosure(filtered);
  const expanded = toggleOtherItemsSizeDisclosure(collapsed, "expand");
  const returned = toggleOtherItemsSizeDisclosure(expanded, "collapse");
  const startedExpanded = createOtherItemsSizeDisclosure(filtered, true);

  const loadedWithFiltered = loadedItemsWithSizeCoverage(
    baseline.snapshot,
    filtered,
  );
  const loadedWithRaw = loadedItemsWithSizeCoverage(
    baseline.snapshot,
    rawReport,
  );
  const coverageFromFiltered = summarizeOtherItemsSizeCoverage(
    filtered,
    baseline.snapshot,
  );
  const coverageFromRaw = summarizeOtherItemsSizeCoverage(
    rawReport,
    baseline.snapshot,
  );
  const standaloneCoverageSection = otherItemsSizeCoverageSection(
    filtered,
    baseline.snapshot,
  );

  // Applying the exclusion rule before both views matches internal filtering.
  assert.deepEqual(coverageFromFiltered, coverageFromRaw, label);
  assert.equal(
    renderNodes(loadedWithFiltered.body),
    renderNodes(loadedWithRaw.body),
    `${label}: pre-filtered and raw loaded views must match`,
  );
  assert.equal(
    renderNodes([standaloneCoverageSection]),
    renderNodes([loadedWithFiltered.body.at(-1)]),
    `${label}: standalone coverage section must match loaded-view section`,
  );

  // Managed score, warning section, unload controls, and inputs stay unchanged.
  assert.deepEqual(
    computeManagedScore(baseline.snapshot.loaded, baseline.snapshot.staying),
    baseline.score,
    `${label}: managed score changed`,
  );
  assert.deepEqual(
    describeScore(
      computeManagedScore(baseline.snapshot.loaded, baseline.snapshot.staying),
      { estimate: true, personPresent: true },
    ),
    baseline.warning,
    `${label}: managed warning changed`,
  );
  assert.deepEqual(
    loadedWithFiltered.body[0],
    baseline.warningSection,
    `${label}: warning section changed`,
  );
  assert.deepEqual(
    baseline.snapshot,
    snapshotBefore,
    `${label}: snapshot mutated`,
  );
  assert.deepEqual(rawReport, reportBefore, `${label}: raw report mutated`);

  const loadedHtml = renderNodes(loadedWithFiltered.body);
  assert.deepEqual(
    extractForms(loadedHtml),
    baseline.baseForms,
    `${label}: loaded view forms must only be managed unload controls`,
  );
  const loadedUpdate = renderUpdate(loadedWithFiltered);
  const loadedPage = renderPage(loadedWithFiltered);
  assert.equal(loadedUpdate.main, loadedHtml);
  assert.ok(loadedPage.includes(loadedUpdate.main));

  const otherSection = loadedWithFiltered.body.at(-2);
  const coverageSection = loadedWithFiltered.body.at(-1);
  assertReadOnlySection(otherSection, `${label} other-items section`);
  assertReadOnlySection(coverageSection, `${label} size-coverage section`);

  const expectToggle = filtered.supported && filtered.items.length > 0;
  assert.equal(collapsed.expanded, false, `${label}: starts collapsed`);
  assert.equal(expanded.expanded, expectToggle, `${label}: expand state`);
  assert.equal(returned.expanded, false, `${label}: collapses again`);
  assert.equal(
    startedExpanded.expanded,
    expectToggle,
    `${label}: startedExpanded state`,
  );
  assert.equal(
    renderNodes(startedExpanded.view.body),
    renderNodes(expanded.view.body),
    `${label}: starting expanded must match toggling expand`,
  );
  assert.equal(
    renderNodes(returned.view.body),
    renderNodes(collapsed.view.body),
    `${label}: re-collapsed view must match initial collapsed view`,
  );

  assertDisclosureControlsOnlyToggle(
    collapsed,
    expectToggle,
    `${label} collapsed`,
  );
  assertDisclosureControlsOnlyToggle(
    expanded,
    expectToggle,
    `${label} expanded`,
  );

  const collapsedHtml = renderNodes(collapsed.view.body);
  const expandedHtml = renderNodes(expanded.view.body);
  const otherHtml = renderNodes([otherSection]);
  const coverageHtml = renderNodes([coverageSection]);

  assert.equal(
    elementsByTag(collapsed.view.body[0], "li").length,
    0,
    `${label}: collapsed disclosure must hide individual rows`,
  );

  if (!filtered.supported) {
    assert.equal(collapsed.summary, null);
    assert.equal(expanded.summary, null);
    assert.equal(coverageFromFiltered.supported, false);
    assert.equal(coverageFromFiltered.reason, filtered.reason);
    assert.equal(elementsByTag(expanded.view.body[0], "li").length, 0);
    assert.equal(elementsByTag(otherSection, "li").length, 0);
    return {
      filtered,
      collapsed,
      expanded,
      coverage: coverageFromFiltered,
      collapsedHtml,
      expandedHtml,
      otherHtml,
      coverageHtml,
      loadedHtml,
      rows: [],
    };
  }

  assert.equal(coverageFromFiltered.supported, true);
  assert.deepEqual(expanded.summary, collapsed.summary);
  assert.deepEqual(returned.summary, collapsed.summary);
  assert.equal(collapsed.summary.count, coverageFromFiltered.totalCount);
  assert.equal(collapsed.summary.knownTokens, coverageFromFiltered.knownTokens);
  assert.equal(
    collapsed.summary.unknownSizes,
    coverageFromFiltered.unknownCount,
  );
  assert.equal(
    collapsed.summary.count - collapsed.summary.unknownSizes,
    coverageFromFiltered.knownCount,
  );

  const expandedRows = parseItemRows(expanded.view.body[0]);
  const loadedOtherRows = parseItemRows(otherSection);
  assert.deepEqual(
    expandedRows,
    loadedOtherRows,
    `${label}: expanded disclosure rows must match loaded-list other-items rows`,
  );
  assert.deepEqual(
    summarizeParsedRows(expandedRows),
    coverageFromFiltered,
    `${label}: individual rows must reconcile with size coverage totals`,
  );

  // Summary paragraph in collapsed, expanded, and loaded-list other-items must match.
  const collapsedSummaryLine = textContent(
    elementsByTag(collapsed.view.body[0], "p")[0],
  );
  const expandedSummaryLine = textContent(
    elementsByTag(expanded.view.body[0], "p")[0],
  );
  const loadedOtherSummaryLine = textContent(
    elementsByTag(otherSection, "p")[0],
  );
  assert.equal(collapsedSummaryLine, expandedSummaryLine);
  assert.equal(collapsedSummaryLine, loadedOtherSummaryLine);

  return {
    filtered,
    collapsed,
    expanded,
    coverage: coverageFromFiltered,
    collapsedHtml,
    expandedHtml,
    otherHtml,
    coverageHtml,
    loadedHtml,
    rows: expandedRows,
  };
}

test("reconciles collapsed/expanded disclosure and size coverage across zero-known, missing-to-zero update, and withdrawn support", () => {
  const baseline = makeManagedBaseline();

  // Stage 1: zero known tokens, missing sizes, mixed kinds, and one Tool Belts identity.
  const initialReport = Object.freeze({
    supported: true,
    items: Object.freeze([
      // Already counted by Tool Belts (loaded skill "shared-review") -> must be excluded.
      Object.freeze({ kind: "skill", name: "shared-review", tokens: 450 }),
      // Same name but different kind ("tool") -> kept, known zero tokens.
      Object.freeze({ kind: "tool", name: "shared-review", tokens: 0 }),
      Object.freeze({
        kind: "skill",
        name: "ext-missing-skill",
        tokens: null,
      }),
      Object.freeze({ kind: "tool", name: "ext-missing-tool", tokens: null }),
    ]),
  });

  const stage1 = reconcileBothViews(
    initialReport,
    baseline,
    "stage 1: zero known + missing sizes",
  );
  assert.deepEqual(stage1.coverage, {
    supported: true,
    skills: {
      kind: "skill",
      totalCount: 1,
      knownCount: 0,
      knownTokens: 0,
      unknownCount: 1,
    },
    tools: {
      kind: "tool",
      totalCount: 2,
      knownCount: 1,
      knownTokens: 0,
      unknownCount: 1,
    },
    totalCount: 3,
    knownCount: 1,
    knownTokens: 0,
    unknownCount: 2,
  });
  assert.deepEqual(
    stage1.rows.map((r) => r.text),
    [
      "tool shared-review: about 0 tokens (estimate)",
      "skill ext-missing-skill: Size not known",
      "tool ext-missing-tool: Size not known",
    ],
  );
  assert.doesNotMatch(stage1.expandedHtml, /skill shared-review|450/);
  assert.doesNotMatch(stage1.otherHtml, /skill shared-review|450/);
  assert.match(
    stage1.collapsedHtml,
    /<p>3 items: about 0 tokens \(estimate\), plus 2 items of unknown size<\/p>/,
  );
  assert.match(stage1.collapsedHtml, /<p>2 sizes are missing\.<\/p>/);
  assert.match(
    stage1.expandedHtml,
    /<p>3 items: about 0 tokens \(estimate\), plus 2 items of unknown size<\/p>/,
  );
  assert.match(stage1.expandedHtml, /<p>2 sizes are missing\.<\/p>/);
  assert.match(
    stage1.coverageHtml,
    /Partial reporting: about 0 tokens \(estimate\) from 1 entry; 2 entries without size\./,
  );
  assert.match(
    stage1.coverageHtml,
    /Skills: size not known \(0 entries measured; 1 entry without size\)/,
  );
  assert.match(
    stage1.coverageHtml,
    /Tools: about 0 tokens \(estimate\) from 1 entry; 1 entry without size/,
  );

  // Stage 2: update one missing size (ext-missing-skill) from null to 0.
  const oneUpdatedToZero = Object.freeze({
    supported: true,
    items: Object.freeze([
      Object.freeze({ kind: "skill", name: "shared-review", tokens: 450 }),
      Object.freeze({ kind: "tool", name: "shared-review", tokens: 0 }),
      Object.freeze({ kind: "skill", name: "ext-missing-skill", tokens: 0 }),
      Object.freeze({ kind: "tool", name: "ext-missing-tool", tokens: null }),
    ]),
  });

  const stage2 = reconcileBothViews(
    oneUpdatedToZero,
    baseline,
    "stage 2: one missing size updated to zero",
  );
  assert.deepEqual(stage2.coverage, {
    supported: true,
    skills: {
      kind: "skill",
      totalCount: 1,
      knownCount: 1,
      knownTokens: 0,
      unknownCount: 0,
    },
    tools: {
      kind: "tool",
      totalCount: 2,
      knownCount: 1,
      knownTokens: 0,
      unknownCount: 1,
    },
    totalCount: 3,
    knownCount: 2,
    knownTokens: 0,
    unknownCount: 1,
  });
  assert.deepEqual(
    stage2.rows.map((r) => r.text),
    [
      "skill ext-missing-skill: about 0 tokens (estimate)",
      "tool shared-review: about 0 tokens (estimate)",
      "tool ext-missing-tool: Size not known",
    ],
  );
  assert.match(
    stage2.collapsedHtml,
    /<p>3 items: about 0 tokens \(estimate\), plus 1 item of unknown size<\/p>/,
  );
  assert.match(stage2.collapsedHtml, /<p>1 size is missing\.<\/p>/);
  assert.match(
    stage2.coverageHtml,
    /Partial reporting: about 0 tokens \(estimate\) from 2 entries; 1 entry without size\./,
  );
  assert.match(
    stage2.coverageHtml,
    /Skills: about 0 tokens \(estimate\) from 1 entry; 0 entries without size/,
  );
  assert.match(
    stage2.coverageHtml,
    /Tools: about 0 tokens \(estimate\) from 1 entry; 1 entry without size/,
  );
  assert.notEqual(stage2.collapsedHtml, stage1.collapsedHtml);
  assert.notEqual(stage2.coverageHtml, stage1.coverageHtml);

  // Stage 3: update the remaining missing size to 0 (complete zero-token reporting).
  const allKnownZero = Object.freeze({
    supported: true,
    items: Object.freeze([
      Object.freeze({ kind: "skill", name: "shared-review", tokens: 450 }),
      Object.freeze({ kind: "tool", name: "shared-review", tokens: 0 }),
      Object.freeze({ kind: "skill", name: "ext-missing-skill", tokens: 0 }),
      Object.freeze({ kind: "tool", name: "ext-missing-tool", tokens: 0 }),
    ]),
  });

  const stage3 = reconcileBothViews(
    allKnownZero,
    baseline,
    "stage 3: all outside sizes known zero",
  );
  assert.deepEqual(stage3.coverage, {
    supported: true,
    skills: {
      kind: "skill",
      totalCount: 1,
      knownCount: 1,
      knownTokens: 0,
      unknownCount: 0,
    },
    tools: {
      kind: "tool",
      totalCount: 2,
      knownCount: 2,
      knownTokens: 0,
      unknownCount: 0,
    },
    totalCount: 3,
    knownCount: 3,
    knownTokens: 0,
    unknownCount: 0,
  });
  assert.match(
    stage3.collapsedHtml,
    /<p>3 items: about 0 tokens \(estimate\)<\/p>/,
  );
  assert.doesNotMatch(
    stage3.collapsedHtml,
    /unknown size|missing|Size not known/,
  );
  assert.match(
    stage3.coverageHtml,
    /Estimated sizes reported for all 3 entries: about 0 tokens \(estimate\)\./,
  );
  assert.doesNotMatch(
    stage3.coverageHtml,
    /Partial reporting|Size not known|size not known/,
  );

  // Stage 4: withdraw reporting support entirely.
  const withdrawnReport = Object.freeze({
    supported: false,
    reason: "agent disabled external item reporting",
  });

  const stage4 = reconcileBothViews(
    withdrawnReport,
    baseline,
    "stage 4: reporting support withdrawn",
  );
  assert.deepEqual(stage4.coverage, {
    supported: false,
    reason: "agent disabled external item reporting",
  });
  assert.match(
    stage4.collapsedHtml,
    /This agent does not report them: agent disabled external item reporting/,
  );
  assert.equal(stage4.expandedHtml, stage4.collapsedHtml);
  assert.match(
    stage4.otherHtml,
    /This agent does not report them: agent disabled external item reporting/,
  );
  assert.match(
    stage4.coverageHtml,
    /Size coverage unavailable: this agent does not report them \(agent disabled external item reporting\)\./,
  );

  for (const html of [
    stage4.collapsedHtml,
    stage4.otherHtml,
    stage4.coverageHtml,
  ]) {
    assert.doesNotMatch(
      html,
      /None reported|about 0 tokens|Size not known|Partial reporting|missing|ext-missing-skill|ext-missing-tool/,
    );
  }
});

test("distinguishes all-unknown, zero-known, empty, all-excluded, and unsupported wording in both views", () => {
  const baseline = makeManagedBaseline();

  const allUnknown = reconcileBothViews(
    {
      supported: true,
      items: [
        { kind: "skill", name: "shared-review", tokens: 300 },
        { kind: "skill", name: "ext-mystery-skill", tokens: null },
        { kind: "tool", name: "ext-mystery-tool", tokens: null },
      ],
    },
    baseline,
    "all-unknown",
  );
  assert.match(allUnknown.collapsedHtml, /<p>2 items: Size not known<\/p>/);
  assert.match(allUnknown.collapsedHtml, /<p>2 sizes are missing\.<\/p>/);
  assert.doesNotMatch(
    allUnknown.collapsedHtml,
    /about 0 tokens|None reported|does not report them/,
  );
  assert.match(allUnknown.coverageHtml, /Size not known for all 2 entries\./);
  assert.match(
    allUnknown.coverageHtml,
    /Skills: size not known \(0 entries measured; 1 entry without size\)/,
  );
  assert.match(
    allUnknown.coverageHtml,
    /Tools: size not known \(0 entries measured; 1 entry without size\)/,
  );
  assert.doesNotMatch(
    allUnknown.coverageHtml,
    /0 tokens|None reported|Size coverage unavailable/,
  );

  const empty = reconcileBothViews(
    { supported: true, items: [] },
    baseline,
    "supported empty",
  );
  assert.match(empty.collapsedHtml, /<p>None reported<\/p>/);
  assert.doesNotMatch(
    empty.collapsedHtml,
    /about 0 tokens|Size not known|does not report them/,
  );
  assert.match(
    empty.coverageHtml,
    /None reported after excluding items loaded by Tool Belts\./,
  );
  assert.match(empty.coverageHtml, /Skills: none reported \(0 entries\)/);
  assert.match(empty.coverageHtml, /Tools: none reported \(0 entries\)/);
  assert.doesNotMatch(
    empty.coverageHtml,
    /about 0 tokens|Size not known|Size coverage unavailable/,
  );

  const allExcluded = reconcileBothViews(
    {
      supported: true,
      items: [
        { kind: "skill", name: "shared-review", tokens: 300 },
        { kind: "tool", name: "lint-check", tokens: 200 },
        { kind: "tool", name: "retained-scan", tokens: 100 },
      ],
    },
    baseline,
    "all-excluded",
  );
  assert.equal(allExcluded.collapsedHtml, empty.collapsedHtml);
  assert.equal(allExcluded.otherHtml, empty.otherHtml);
  assert.equal(allExcluded.coverageHtml, empty.coverageHtml);

  const unsupported = reconcileBothViews(
    { supported: false, reason: "inventory unsupported" },
    baseline,
    "unsupported",
  );
  assert.notEqual(unsupported.collapsedHtml, empty.collapsedHtml);
  assert.notEqual(unsupported.coverageHtml, empty.coverageHtml);
  assert.notEqual(unsupported.collapsedHtml, allUnknown.collapsedHtml);
  assert.notEqual(unsupported.coverageHtml, allUnknown.coverageHtml);
});

test("reconciles mixed positive, zero, missing, and repeated outside items while excluding loaded and retained identities", () => {
  const baseline = makeManagedBaseline();

  const mixedReport = Object.freeze({
    supported: true,
    items: Object.freeze([
      // Excluded: matches loaded skill "shared-review" and retained tool "retained-scan".
      Object.freeze({ kind: "skill", name: "shared-review", tokens: 900 }),
      Object.freeze({ kind: "tool", name: "retained-scan", tokens: 800 }),
      // Kept: opposite kind for each Tool Belts name.
      Object.freeze({ kind: "tool", name: "shared-review", tokens: 0 }),
      Object.freeze({ kind: "skill", name: "retained-scan", tokens: 185 }),
      // Kept: positive, zero, missing, and repeated external names.
      Object.freeze({ kind: "tool", name: "ext-search", tokens: 240 }),
      Object.freeze({ kind: "tool", name: "ext-search", tokens: null }),
      Object.freeze({ kind: "skill", name: "ext-format", tokens: 75 }),
      Object.freeze({ kind: "skill", name: "ext-noop", tokens: 0 }),
      Object.freeze({ kind: "skill", name: "ext-mystery", tokens: null }),
    ]),
  });

  const result = reconcileBothViews(
    mixedReport,
    baseline,
    "mixed positive + zero + missing + repeated",
  );

  assert.deepEqual(result.coverage, {
    supported: true,
    skills: {
      kind: "skill",
      totalCount: 4,
      knownCount: 3,
      knownTokens: 260,
      unknownCount: 1,
    },
    tools: {
      kind: "tool",
      totalCount: 3,
      knownCount: 2,
      knownTokens: 240,
      unknownCount: 1,
    },
    totalCount: 7,
    knownCount: 5,
    knownTokens: 500,
    unknownCount: 2,
  });

  assert.deepEqual(
    result.rows.map((r) => r.text),
    [
      "tool ext-search: about 240 tokens (estimate)",
      "skill retained-scan: about 185 tokens (estimate)",
      "skill ext-format: about 75 tokens (estimate)",
      "skill ext-noop: about 0 tokens (estimate)",
      "tool shared-review: about 0 tokens (estimate)",
      "skill ext-mystery: Size not known",
      "tool ext-search: Size not known",
    ],
  );
  assert.doesNotMatch(
    result.expandedHtml,
    /skill shared-review|tool retained-scan|900|800/,
  );
  assert.match(
    result.collapsedHtml,
    /<p>7 items: about 500 tokens \(estimate\), plus 2 items of unknown size<\/p>/,
  );
  assert.match(result.collapsedHtml, /<p>2 sizes are missing\.<\/p>/);
  assert.match(
    result.coverageHtml,
    /Partial reporting: about 500 tokens \(estimate\) from 5 entries; 2 entries without size\./,
  );
  assert.match(
    result.coverageHtml,
    /Skills: about 260 tokens \(estimate\) from 3 entries; 1 entry without size/,
  );
  assert.match(
    result.coverageHtml,
    /Tools: about 240 tokens \(estimate\) from 2 entries; 1 entry without size/,
  );
});

test("rejects invalid token sizes before rendering either view without changing managed state", () => {
  const baseline = makeManagedBaseline();
  const snapshotBefore = structuredClone(baseline.snapshot);

  for (const badTokens of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const invalidReport = {
      supported: true,
      items: [
        { kind: "tool", name: "ext-bad", tokens: badTokens },
        { kind: "skill", name: "ext-ok", tokens: 0 },
      ],
    };

    assert.throws(
      () => filterOtherItems(invalidReport, baseline.snapshot),
      RangeError,
    );
    assert.throws(
      () => createOtherItemsSizeDisclosure(invalidReport),
      RangeError,
    );
    assert.throws(
      () => summarizeOtherItemsSizeCoverage(invalidReport, baseline.snapshot),
      RangeError,
    );
    assert.throws(
      () => loadedItemsWithSizeCoverage(baseline.snapshot, invalidReport),
      RangeError,
    );
  }

  assert.deepEqual(baseline.snapshot, snapshotBefore);
  assert.deepEqual(
    computeManagedScore(baseline.snapshot.loaded, baseline.snapshot.staying),
    baseline.score,
  );
});
