import test from "node:test";
import assert from "node:assert/strict";
import {
  BROWSE_OTHER_ITEMS_ACTION,
  otherItemsReportNavigationView,
} from "../packages/picker/src/other-items-report-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  createOtherItemsBrowseController,
  readOtherItemsBrowseAction,
} from "../packages/picker/src/other-report-browse-actions.ts";

const warning = {
  score: "31",
  level: "warning",
  label: "Warning",
  symbol: "!",
  message: "Results may suffer.",
  note: "Estimate.",
  confirm: "none",
};

const row = (id, kind, name, tokens = 10) => ({ id, kind, name, tokens });
const snapshot = (loaded = [], staying = [], currentWarning = warning) => ({
  loaded,
  staying,
  warning: currentWarning,
});

function html(view) {
  return renderNodes(view.body);
}

function unescapeHtml(value) {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'");
}

function extractForms(rendered) {
  const forms = [];
  const formPattern = /<form\b[^>]*>([\s\S]*?)<\/form>/g;
  for (const match of rendered.matchAll(formPattern)) {
    const inner = match[1];
    const values = {};
    const addValue = (name, value) => {
      if (!Object.hasOwn(values, name)) values[name] = [];
      values[name].push(unescapeHtml(value));
    };
    for (const input of inner.matchAll(/<input\b([^>]*)>/g)) {
      const attrs = input[1];
      const nameMatch = attrs.match(/\bname="([^"]*)"/);
      const valueMatch = attrs.match(/\bvalue="([^"]*)"/);
      if (nameMatch && valueMatch) {
        addValue(nameMatch[1], valueMatch[1]);
      }
    }
    for (const select of inner.matchAll(
      /<select\b[^>]*\bname="([^"]*)"[^>]*>([\s\S]*?)<\/select>/g,
    )) {
      const name = select[1];
      const options = [...select[2].matchAll(/<option\b([^>]*)>/g)];
      const selected =
        options.find((opt) => /\bselected\b/.test(opt[1])) ?? options[0];
      const valueMatch = selected?.[1].match(/\bvalue="([^"]*)"/);
      if (valueMatch) addValue(name, valueMatch[1]);
    }
    const buttonMatch = inner.match(/<button\b[^>]*>([\s\S]*?)<\/button>/);
    const buttonLabel = buttonMatch ? unescapeHtml(buttonMatch[1]) : "";
    forms.push({ values, buttonLabel });
  }
  return forms;
}

function baseReport() {
  return {
    supported: true,
    items: [
      { kind: "skill", name: "shared-name", tokens: 900 },
      { kind: "tool", name: "shared-name", tokens: 700 },
      { kind: "skill", name: "extra-skill", tokens: 200 },
      { kind: "tool", name: "extra-tool", tokens: 100 },
      { kind: "tool", name: "mystery-tool", tokens: null },
    ],
  };
}

test("reader accepts emitted expand, collapse, and browse form values", () => {
  const collapsedView = otherItemsReportNavigationView(
    baseReport(),
    snapshot(),
    { expanded: false },
  );
  const [expandForm] = extractForms(html(collapsedView));
  assert.equal(expandForm.buttonLabel, "Show inventory details");
  assert.deepEqual(readOtherItemsBrowseAction(expandForm.values), {
    ok: true,
    navigation: { kind: "any", size: "any", expanded: true },
  });

  const expandedView = otherItemsReportNavigationView(
    baseReport(),
    snapshot(),
    { kind: "tool", size: "known", expanded: true },
  );
  const expandedForms = extractForms(html(expandedView));
  const collapseForm = expandedForms.find(
    (f) => f.buttonLabel === "Hide inventory details",
  );
  const browseForm = expandedForms.find((f) => f.buttonLabel === "Browse");
  assert.ok(collapseForm);
  assert.ok(browseForm);

  assert.deepEqual(
    readOtherItemsBrowseAction(collapseForm.values, {
      kind: "tool",
      size: "known",
      expanded: true,
    }),
    {
      ok: true,
      navigation: { kind: "tool", size: "known", expanded: false },
    },
  );
  assert.deepEqual(readOtherItemsBrowseAction(browseForm.values), {
    ok: true,
    navigation: { kind: "tool", size: "known", expanded: true },
  });
});

test("reader rejects invalid, missing, and repeated form values", () => {
  const cases = [
    ["missing action", { expanded: ["true"] }, "invalid-action"],
    [
      "wrong action",
      { action: ["unload"], expanded: ["true"] },
      "invalid-action",
    ],
    [
      "repeated action",
      {
        action: [BROWSE_OTHER_ITEMS_ACTION, BROWSE_OTHER_ITEMS_ACTION],
        expanded: ["true"],
      },
      "invalid-action",
    ],
    [
      "missing expanded",
      { action: [BROWSE_OTHER_ITEMS_ACTION], kind: ["tool"] },
      "invalid-expanded",
    ],
    [
      "invalid expanded",
      { action: [BROWSE_OTHER_ITEMS_ACTION], expanded: ["yes"] },
      "invalid-expanded",
    ],
    [
      "repeated expanded",
      { action: [BROWSE_OTHER_ITEMS_ACTION], expanded: ["true", "false"] },
      "invalid-expanded",
    ],
    [
      "invalid kind",
      {
        action: [BROWSE_OTHER_ITEMS_ACTION],
        expanded: ["true"],
        kind: ["plugin"],
      },
      "invalid-kind",
    ],
    [
      "empty kind array",
      { action: [BROWSE_OTHER_ITEMS_ACTION], expanded: ["true"], kind: [] },
      "invalid-kind",
    ],
    [
      "repeated kind",
      {
        action: [BROWSE_OTHER_ITEMS_ACTION],
        expanded: ["true"],
        kind: ["skill", "tool"],
      },
      "invalid-kind",
    ],
    [
      "invalid size",
      {
        action: [BROWSE_OTHER_ITEMS_ACTION],
        expanded: ["true"],
        size: ["large"],
      },
      "invalid-size",
    ],
    [
      "empty size array",
      { action: [BROWSE_OTHER_ITEMS_ACTION], expanded: ["true"], size: [] },
      "invalid-size",
    ],
    [
      "repeated size",
      {
        action: [BROWSE_OTHER_ITEMS_ACTION],
        expanded: ["true"],
        size: ["known", "unknown"],
      },
      "invalid-size",
    ],
  ];

  for (const [label, values, reason] of cases) {
    const result = readOtherItemsBrowseAction(values);
    assert.equal(result.ok, false, label);
    assert.equal(result.reason, reason, label);
    assert.ok(result.message.length > 0, label);
  }
});

test("controller expands, filters, collapses, and reopens while preserving total estimate", () => {
  const controller = createOtherItemsBrowseController({
    report: baseReport(),
    snapshot: snapshot(),
  });

  const initial = controller.current();
  assert.equal(initial.accepted, true);
  assert.equal(initial.totalCount, 5);
  assert.equal(initial.visibleCount, 5);
  assert.equal(initial.navigation.expanded, false);
  assert.match(
    html(initial.view),
    /Partial report, 5 items: about 1900 tokens \(estimate\), plus 1 item of unknown size/,
  );

  // Expand using emitted form values.
  const expandForm = extractForms(html(initial.view)).find(
    (f) => f.buttonLabel === "Show inventory details",
  );
  assert.ok(expandForm);
  const expanded = controller.handle(expandForm.values);
  assert.equal(expanded.accepted, true);
  assert.equal(expanded.navigation.expanded, true);
  assert.equal(expanded.visibleCount, 5);
  assert.equal(expanded.totalCount, 5);
  assert.equal(expanded.view.announcement, "Showing 5 of 5 external items.");

  // Filter using emitted browse form with modified kind and size.
  const browseForm = extractForms(html(expanded.view)).find(
    (f) => f.buttonLabel === "Browse",
  );
  assert.ok(browseForm);
  const filtered = controller.handle({
    ...browseForm.values,
    kind: ["tool"],
    size: ["known"],
  });
  assert.equal(filtered.accepted, true);
  assert.deepEqual(filtered.navigation, {
    kind: "tool",
    size: "known",
    expanded: true,
  });
  assert.equal(filtered.visibleCount, 2);
  assert.equal(filtered.totalCount, 5);
  assert.equal(filtered.view.announcement, "Showing 2 of 5 external items.");
  const filteredHtml = html(filtered.view);
  assert.match(
    filteredHtml,
    /Partial report, 5 items: about 1900 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(filteredHtml, /Showing 2 items\./);
  assert.match(filteredHtml, /tool shared-name: about 700 tokens/);
  assert.match(filteredHtml, /tool extra-tool: about 100 tokens/);
  assert.doesNotMatch(filteredHtml, /skill shared-name:/);
  assert.doesNotMatch(filteredHtml, /mystery-tool:/);

  // Collapse using emitted collapse form; total estimate stays visible.
  const collapseForm = extractForms(html(filtered.view)).find(
    (f) => f.buttonLabel === "Hide inventory details",
  );
  assert.ok(collapseForm);
  const collapsed = controller.handle(collapseForm.values);
  assert.equal(collapsed.accepted, true);
  assert.deepEqual(collapsed.navigation, {
    kind: "tool",
    size: "known",
    expanded: false,
  });
  assert.equal(collapsed.totalCount, 5);
  assert.match(collapsed.view.announcement, /hidden/i);
  assert.doesNotMatch(html(collapsed.view), /<select\b/);

  // Reopen using emitted expand form; previous filters are preserved.
  const reopenForm = extractForms(html(collapsed.view)).find(
    (f) => f.buttonLabel === "Show inventory details",
  );
  assert.ok(reopenForm);
  const reopened = controller.handle(reopenForm.values);
  assert.equal(reopened.accepted, true);
  assert.deepEqual(reopened.navigation, {
    kind: "tool",
    size: "known",
    expanded: true,
  });
  assert.equal(reopened.visibleCount, 2);
  assert.equal(reopened.totalCount, 5);
  assert.equal(reopened.view.announcement, "Showing 2 of 5 external items.");
  assert.match(html(reopened.view), /tool extra-tool: about 100 tokens/);
});

test("handles an empty filter combination without losing the whole-inventory estimate", () => {
  const controller = createOtherItemsBrowseController({
    report: baseReport(),
    snapshot: snapshot(),
    navigation: { kind: "skill", size: "unknown", expanded: true },
  });

  const current = controller.current();
  assert.equal(current.accepted, true);
  assert.equal(current.visibleCount, 0);
  assert.equal(current.totalCount, 5);
  assert.equal(
    current.view.announcement,
    "Showing 0 of 5 external items. No items match these filters.",
  );
  const rendered = html(current.view);
  assert.match(
    rendered,
    /Partial report, 5 items: about 1900 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(rendered, /No items match these filters\./);
});

test("invalid repeated form values leave controller state unchanged", () => {
  const controller = createOtherItemsBrowseController({
    report: baseReport(),
    snapshot: snapshot(),
    navigation: { kind: "skill", size: "known", expanded: true },
  });

  const rejected = controller.handle({
    action: [BROWSE_OTHER_ITEMS_ACTION],
    expanded: ["true"],
    kind: ["skill", "tool"],
    size: ["known"],
  });

  assert.equal(rejected.accepted, false);
  assert.equal(rejected.reason, "invalid-kind");
  assert.deepEqual(rejected.navigation, {
    kind: "skill",
    size: "known",
    expanded: true,
  });
  assert.equal(rejected.visibleCount, 2);
  assert.equal(rejected.totalCount, 5);
  assert.match(rejected.view.announcement, /kind/i);
  assert.match(html(rejected.view), /skill shared-name:/);
  assert.match(html(rejected.view), /skill extra-skill:/);
  assert.doesNotMatch(html(rejected.view), /tool extra-tool:/);
});

test("handles tool and skill with the same name and rows already accounted for by Tool Belts", () => {
  const currentSnapshot = snapshot(
    [row("loaded-skill", "skill", "shared-name", 50)],
    [row("staying-tool", "tool", "extra-tool", 25)],
  );
  const controller = createOtherItemsBrowseController({
    report: baseReport(),
    snapshot: currentSnapshot,
    navigation: { expanded: true },
  });

  const state = controller.current();
  assert.equal(state.totalCount, 3);
  assert.equal(state.visibleCount, 3);
  assert.equal(state.view.announcement, "Showing 3 of 3 external items.");
  const rendered = html(state.view);
  assert.match(
    rendered,
    /Partial report, 3 items: about 900 tokens \(estimate\), plus 1 item of unknown size/,
  );
  // Tool named shared-name remains; skill named shared-name is excluded.
  assert.match(rendered, /tool shared-name: about 700 tokens/);
  assert.doesNotMatch(rendered, /skill shared-name:/);
  // Tool staying in Tool Belts is excluded.
  assert.doesNotMatch(rendered, /tool extra-tool:/);
  // External skill and unknown-size tool remain.
  assert.match(rendered, /skill extra-skill: about 200 tokens/);
  assert.match(rendered, /tool mystery-tool: Size not known/);
});

test("handles loss of reporting support cleanly", () => {
  const controller = createOtherItemsBrowseController({
    report: baseReport(),
    snapshot: snapshot(),
    navigation: { kind: "tool", size: "known", expanded: true },
  });
  assert.equal(controller.current().totalCount, 5);

  const lost = controller.update({
    report: { supported: false, reason: "agent stopped reporting" },
  });
  assert.equal(lost.accepted, true);
  assert.equal(lost.totalCount, null);
  assert.equal(lost.visibleCount, null);
  assert.equal(
    lost.view.announcement,
    "Other item reporting is no longer supported.",
  );
  const lostHtml = html(lost.view);
  assert.match(lostHtml, /agent stopped reporting/);
  assert.doesNotMatch(lostHtml, /None reported/);
  assert.doesNotMatch(lostHtml, /<select\b/);
  assert.doesNotMatch(lostHtml, /shared-name/);

  // Submitting a stale browse form while unsupported keeps unsupported view.
  const stale = controller.handle({
    action: [BROWSE_OTHER_ITEMS_ACTION],
    expanded: ["true"],
    kind: ["skill"],
    size: ["any"],
  });
  assert.equal(stale.accepted, false);
  assert.equal(stale.reason, "reporting-unsupported");
  assert.equal(stale.totalCount, null);
  assert.equal(stale.visibleCount, null);
  assert.match(html(stale.view), /agent stopped reporting/);
  assert.doesNotMatch(html(stale.view), /shared-name/);
});

test("navigation never adds an unload action or changes the load score", () => {
  const currentSnapshot = snapshot(
    [row("loaded-1", "skill", "managed-skill", 120)],
    [row("staying-1", "tool", "managed-tool", 80)],
    structuredClone(warning),
  );
  const warningBefore = structuredClone(currentSnapshot.warning);
  const loadedBefore = structuredClone(currentSnapshot.loaded);
  const stayingBefore = structuredClone(currentSnapshot.staying);

  const controller = createOtherItemsBrowseController({
    report: baseReport(),
    snapshot: currentSnapshot,
  });

  const steps = [
    controller.current(),
    controller.handle({
      action: [BROWSE_OTHER_ITEMS_ACTION],
      expanded: ["true"],
    }),
    controller.handle({
      action: [BROWSE_OTHER_ITEMS_ACTION],
      expanded: ["true"],
      kind: ["tool"],
      size: ["any"],
    }),
    controller.handle({
      action: [BROWSE_OTHER_ITEMS_ACTION],
      expanded: ["true"],
      kind: ["skill"],
      size: ["unknown"],
    }),
    controller.handle({
      action: [BROWSE_OTHER_ITEMS_ACTION],
      expanded: ["false"],
    }),
    controller.handle({
      action: [BROWSE_OTHER_ITEMS_ACTION],
      expanded: ["true"],
    }),
  ];

  for (const step of steps) {
    const rendered = html(step.view);
    assert.doesNotMatch(rendered, /value="unload"/i);
    assert.doesNotMatch(rendered, /<button[^>]*>Unload/i);
    assert.match(rendered, /do not change the load score/i);
    assert.match(rendered, /cannot unload them/i);
  }

  assert.deepEqual(currentSnapshot.warning, warningBefore);
  assert.deepEqual(currentSnapshot.loaded, loadedBefore);
  assert.deepEqual(currentSnapshot.staying, stayingBefore);
});
