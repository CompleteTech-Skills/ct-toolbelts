import assert from "node:assert/strict";
import test from "node:test";
import {
  auditExternalFormControls,
  inspectExternalFormControls,
} from "../packages/picker/src/picker-external-form-controls.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

const MIXED_ROWS = [
  {
    id: "skill:lint-check",
    kind: "skill",
    name: "Lint Check",
    description: "Checks repository lint rules.",
    provider: "Example Org",
    sources: ["local", "registry"],
    trust: "verified",
    scores: [{ source: "registry", label: "fit", value: 9, max: 10 }],
  },
  {
    id: "belt:web-release",
    kind: "belt",
    name: "Web Release Belt",
    description: "Release checklist belt.",
    provider: "Example Org",
    sources: ["registry"],
    trust: "verified",
    scores: [],
  },
  {
    id: "tool:link-audit",
    kind: "tool",
    name: "Link Audit",
    description: "Audits outbound links.",
    provider: "Example Org",
    sources: ["local"],
    trust: "local",
    scores: [],
  },
  {
    id: "skill:a11y-scan",
    kind: "skill",
    name: "A11y Scan",
    description: "Runs static accessibility checks.",
    provider: "Example Org",
    sources: ["local"],
    trust: "local",
    scores: [],
  },
];

const IDENTICAL_LABEL_ROWS = [
  {
    id: "skill:shared-alpha",
    kind: "skill",
    name: "Shared Check",
    description: "First skill with a shared label.",
    provider: "Org One",
    sources: ["local"],
    trust: "local",
    scores: [],
  },
  {
    id: "belt:shared-belt",
    kind: "belt",
    name: "Shared Check",
    description: "Belt with the same visible label.",
    provider: "Org Two",
    sources: ["registry"],
    trust: "verified",
    scores: [],
  },
  {
    id: "tool:shared-tool",
    kind: "tool",
    name: "Shared Check",
    description: "Tool with the same visible label.",
    provider: "Org Three",
    sources: ["local"],
    trust: "local",
    scores: [],
  },
  {
    id: "skill:shared-beta",
    kind: "skill",
    name: "Shared Check",
    description: "Second skill left unchecked.",
    provider: "Org Four",
    sources: ["registry"],
    trust: "verified",
    scores: [],
  },
];

function decodeHtmlEntities(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseAttributes(rawAttrs) {
  const attrs = {};
  const attrPattern = /([a-zA-Z][a-zA-Z0-9:_-]*)(?:="([^"]*)")?/g;
  let match;
  while ((match = attrPattern.exec(rawAttrs)) !== null) {
    const [, key, value] = match;
    attrs[key.toLowerCase()] =
      value === undefined ? true : decodeHtmlEntities(value);
  }
  return attrs;
}

/**
 * Offline HTML form and keyboard control scanner for rendered picker markup.
 * Tracks forms, hidden/visible inputs, buttons, and labels in document order
 * so tests can derive submitted values from actual form owners without a
 * browser, server, or claims about real assistive technology.
 */
function createOfflineFormSession(html) {
  const tagPattern = /<\/?([a-zA-Z][a-zA-Z0-9]*)(\s[^>]*)?>/g;
  const voidTags = new Set(["br", "hr", "input", "meta", "link"]);
  const formStack = [];
  const forms = [];
  const controls = [];
  const labelTextByFor = new Map();
  let activeLabel = null;
  let activeButton = null;

  let cursor = 0;
  let match;
  while ((match = tagPattern.exec(html)) !== null) {
    const textChunk = html.slice(cursor, match.index);
    if (textChunk.length > 0) {
      const decoded = decodeHtmlEntities(textChunk);
      if (activeLabel !== null) activeLabel.text += decoded;
      if (activeButton !== null) activeButton.text += decoded;
    }
    cursor = match.index + match[0].length;

    const [full, rawTag, rawAttrs = ""] = match;
    const tag = rawTag.toLowerCase();
    const isClosing = full.startsWith("</");

    if (isClosing) {
      if (tag === "form" && formStack.length > 0) {
        formStack.pop();
      } else if (tag === "label" && activeLabel !== null) {
        if (activeLabel.forId !== null) {
          labelTextByFor.set(activeLabel.forId, activeLabel.text.trim());
        }
        activeLabel = null;
      } else if (tag === "button" && activeButton !== null) {
        activeButton = null;
      }
      continue;
    }

    const attrs = parseAttributes(rawAttrs);
    if (tag === "form") {
      const formRecord = {
        index: forms.length,
        id: typeof attrs.id === "string" ? attrs.id : null,
        method: typeof attrs.method === "string" ? attrs.method : null,
        action: typeof attrs.action === "string" ? attrs.action : null,
      };
      forms.push(formRecord);
      formStack.push(formRecord.index);
      continue;
    }

    if (tag === "label") {
      activeLabel = {
        forId: typeof attrs.for === "string" ? attrs.for : null,
        text: "",
      };
      continue;
    }

    const enclosingFormIndex =
      formStack.length > 0 ? formStack[formStack.length - 1] : null;

    if (tag === "input") {
      const type =
        typeof attrs.type === "string" ? attrs.type.toLowerCase() : "text";
      controls.push({
        order: controls.length,
        tag: "input",
        type,
        id: typeof attrs.id === "string" ? attrs.id : null,
        name: typeof attrs.name === "string" ? attrs.name : null,
        value: typeof attrs.value === "string" ? attrs.value : "",
        checked: attrs.checked !== undefined,
        disabled: attrs.disabled !== undefined,
        hidden: type === "hidden" || attrs.hidden !== undefined,
        tabindex:
          typeof attrs.tabindex === "string" ? Number(attrs.tabindex) : null,
        formAttr: typeof attrs.form === "string" ? attrs.form : null,
        enclosingFormIndex,
        text: "",
      });
    } else if (tag === "button") {
      const button = {
        order: controls.length,
        tag: "button",
        type:
          typeof attrs.type === "string" ? attrs.type.toLowerCase() : "submit",
        id: typeof attrs.id === "string" ? attrs.id : null,
        name: typeof attrs.name === "string" ? attrs.name : null,
        value: typeof attrs.value === "string" ? attrs.value : "",
        checked: false,
        disabled: attrs.disabled !== undefined,
        hidden: attrs.hidden !== undefined,
        tabindex:
          typeof attrs.tabindex === "string" ? Number(attrs.tabindex) : null,
        formAttr: typeof attrs.form === "string" ? attrs.form : null,
        enclosingFormIndex,
        text: "",
      };
      controls.push(button);
      activeButton = button;
    }

    if (voidTags.has(tag)) continue;
  }

  for (const control of controls) {
    if (control.id !== null && labelTextByFor.has(control.id)) {
      control.label = labelTextByFor.get(control.id);
    } else {
      control.label = control.text.trim();
    }
  }

  const formsById = new Map();
  for (const form of forms) {
    if (form.id === null || form.id.length === 0) continue;
    const list = formsById.get(form.id) ?? [];
    list.push(form);
    formsById.set(form.id, list);
  }

  function resolveOwner(control) {
    if (control.formAttr !== null) {
      const matches = formsById.get(control.formAttr) ?? [];
      assert.equal(
        matches.length,
        1,
        `Control "${control.id ?? control.name ?? control.tag}" references ambiguous or missing form "${control.formAttr}"`,
      );
      return matches[0];
    }
    if (control.enclosingFormIndex === null) return null;
    return forms[control.enclosingFormIndex] ?? null;
  }

  function tabOrderControls() {
    return controls.filter(
      (control) =>
        !control.hidden &&
        !control.disabled &&
        (control.tabindex === null || control.tabindex >= 0),
    );
  }

  function toggleCheckbox(control) {
    assert.equal(control.tag, "input");
    assert.equal(control.type, "checkbox");
    control.checked = !control.checked;
    return control.checked;
  }

  function setInputValue(control, value) {
    assert.equal(control.tag, "input");
    assert.notEqual(control.type, "checkbox");
    assert.notEqual(control.type, "hidden");
    control.value = value;
  }

  function submitByButton(button) {
    assert.equal(button.tag, "button");
    const owner = resolveOwner(button);
    assert.ok(owner, `Button "${button.id ?? button.label}" has no form owner`);

    const values = {};
    for (const control of controls) {
      if (control.disabled || !control.name) continue;
      if (control.tag === "button" && control !== button) continue;
      const controlOwner = resolveOwner(control);
      if (!controlOwner || controlOwner.index !== owner.index) continue;
      if (control.tag === "input") {
        if (control.type === "checkbox" || control.type === "radio") {
          if (!control.checked) continue;
        }
      }
      if (!Object.hasOwn(values, control.name)) {
        values[control.name] = [];
      }
      values[control.name].push(control.value);
    }

    return { form: owner, values };
  }

  return {
    forms,
    controls,
    resolveOwner,
    tabOrderControls,
    toggleCheckbox,
    setInputValue,
    submitByButton,
  };
}

function assertFormWiringClean(view) {
  assert.deepEqual(auditExternalFormControls(view), []);
  assert.deepEqual(keyboardReadingOrderProblems(view), []);
  const orderReport = checkKeyboardReadingOrder(view);
  assert.equal(orderReport.matchesDocumentOrder, true);
}

test("keyboard walk toggles skill and tool, activates View belt between them, submits Choose selected, and keeps search independent", () => {
  const resultView = searchView({
    state: "results",
    text: "check",
    rows: MIXED_ROWS,
    skipped: [],
    selectedIds: [],
  });
  assertFormWiringClean(resultView);

  const externalAudit = inspectExternalFormControls(resultView);
  assert.equal(externalAudit.associations.length, 3);
  assert.ok(externalAudit.associations.every((entry) => entry.external));
  assert.ok(
    externalAudit.associations.every(
      (entry) => entry.targetId === "pick-items-form",
    ),
  );

  const session = createOfflineFormSession(renderPage(resultView));
  const stops = session.tabOrderControls();

  assert.deepEqual(
    stops.map((c) => ({
      tag: c.tag,
      type: c.type,
      id: c.id,
      label: c.label,
    })),
    [
      { tag: "input", type: "search", id: "search-text", label: "Search" },
      { tag: "button", type: "submit", id: null, label: "Search" },
      {
        tag: "input",
        type: "checkbox",
        id: "result-item-0",
        label: "Select Lint Check",
      },
      {
        tag: "button",
        type: "submit",
        id: "view-belt-1",
        label: "View belt: Web Release Belt",
      },
      {
        tag: "input",
        type: "checkbox",
        id: "result-item-2",
        label: "Select Link Audit",
      },
      {
        tag: "input",
        type: "checkbox",
        id: "result-item-3",
        label: "Select A11y Scan",
      },
      {
        tag: "button",
        type: "submit",
        id: "pick-items-submit",
        label: "Choose selected",
      },
    ],
  );

  const [
    searchInput,
    searchSubmit,
    skillCheckbox,
    beltButton,
    toolCheckbox,
    otherSkillCheckbox,
    chooseSubmit,
  ] = stops;

  const searchOwner = session.resolveOwner(searchInput);
  const beltOwner = session.resolveOwner(beltButton);
  const pickOwner = session.resolveOwner(chooseSubmit);

  assert.equal(session.resolveOwner(searchSubmit).index, searchOwner.index);
  assert.equal(session.resolveOwner(skillCheckbox).index, pickOwner.index);
  assert.equal(session.resolveOwner(toolCheckbox).index, pickOwner.index);
  assert.equal(session.resolveOwner(otherSkillCheckbox).index, pickOwner.index);
  assert.equal(pickOwner.id, "pick-items-form");
  assert.notEqual(beltOwner.index, searchOwner.index);
  assert.notEqual(beltOwner.index, pickOwner.index);
  assert.notEqual(searchOwner.index, pickOwner.index);

  // 1. Toggle the first skill checkbox.
  assert.equal(session.toggleCheckbox(skillCheckbox), true);

  // 2. Move forward and activate View belt between the skill and tool.
  const beltSubmission = session.submitByButton(beltButton);
  assert.equal(beltSubmission.form.index, beltOwner.index);
  assert.deepEqual(beltSubmission.values, {
    action: ["view-belt"],
    belt: ["belt:web-release"],
  });

  // 3. Return to the result list, toggle the tool checkbox, leave the other skill off.
  assert.equal(session.toggleCheckbox(toolCheckbox), true);
  assert.equal(otherSkillCheckbox.checked, false);

  // 4. Submit Choose selected and verify readPicks receives only intended identities.
  const pickSubmission = session.submitByButton(chooseSubmit);
  assert.equal(pickSubmission.form.id, "pick-items-form");
  assert.deepEqual(pickSubmission.values, {
    action: ["pick-items"],
    item: ["skill:lint-check", "tool:link-audit"],
  });
  assert.deepEqual(readPicks(pickSubmission.values, MIXED_ROWS), {
    ok: true,
    ids: ["skill:lint-check", "tool:link-audit"],
  });

  // 5. Verify the search box remains independent even after checkboxes are toggled.
  session.setInputValue(searchInput, "updated query");
  const searchSubmission = session.submitByButton(searchSubmit);
  assert.equal(searchSubmission.form.index, searchOwner.index);
  assert.deepEqual(searchSubmission.values, {
    action: ["search"],
    text: ["updated query"],
  });

  // Re-submitting Choose selected still omits search text and belt IDs.
  const secondPickSubmission = session.submitByButton(chooseSubmit);
  assert.deepEqual(secondPickSubmission.values, {
    action: ["pick-items"],
    item: ["skill:lint-check", "tool:link-audit"],
  });
});

test("interleaved View belt buttons each submit only their own belt identity", () => {
  const rows = [
    {
      id: "belt:docs",
      kind: "belt",
      name: "Docs Belt",
      provider: "Example Org",
      sources: ["local"],
      trust: "local",
      scores: [],
    },
    MIXED_ROWS[0],
    {
      id: "belt:qa",
      kind: "belt",
      name: "QA Belt",
      provider: "Example Org",
      sources: ["registry"],
      trust: "verified",
      scores: [],
    },
    MIXED_ROWS[2],
  ];

  const resultView = searchView({
    state: "results",
    text: "belt mix",
    rows,
    skipped: [],
    selectedIds: [],
  });
  assertFormWiringClean(resultView);

  const session = createOfflineFormSession(renderUpdate(resultView).main);
  const stops = session.tabOrderControls();
  const beltA = stops.find((c) => c.id === "view-belt-0");
  const skill = stops.find((c) => c.id === "result-item-1");
  const beltB = stops.find((c) => c.id === "view-belt-2");
  const tool = stops.find((c) => c.id === "result-item-3");
  const choose = stops.find((c) => c.id === "pick-items-submit");
  assert.ok(beltA && skill && beltB && tool && choose);

  assert.notEqual(
    session.resolveOwner(beltA).index,
    session.resolveOwner(beltB).index,
  );
  assert.notEqual(
    session.resolveOwner(beltA).index,
    session.resolveOwner(choose).index,
  );
  assert.notEqual(
    session.resolveOwner(beltB).index,
    session.resolveOwner(choose).index,
  );

  session.toggleCheckbox(skill);
  assert.deepEqual(session.submitByButton(beltA).values, {
    action: ["view-belt"],
    belt: ["belt:docs"],
  });
  session.toggleCheckbox(tool);
  assert.deepEqual(session.submitByButton(beltB).values, {
    action: ["view-belt"],
    belt: ["belt:qa"],
  });

  const pickSubmission = session.submitByButton(choose);
  assert.deepEqual(pickSubmission.values, {
    action: ["pick-items"],
    item: ["skill:lint-check", "tool:link-audit"],
  });
  assert.deepEqual(readPicks(pickSubmission.values, rows), {
    ok: true,
    ids: ["skill:lint-check", "tool:link-audit"],
  });
});

test("identical visible labels still isolate belt, skill, tool, and search submissions by identity", () => {
  const resultView = searchView({
    state: "results",
    text: "shared",
    rows: IDENTICAL_LABEL_ROWS,
    skipped: [],
    selectedIds: [],
  });
  assertFormWiringClean(resultView);

  const session = createOfflineFormSession(renderPage(resultView));
  const stops = session.tabOrderControls();

  assert.deepEqual(
    stops.map((c) => c.label),
    [
      "Search",
      "Search",
      "Select Shared Check",
      "View belt: Shared Check",
      "Select Shared Check",
      "Select Shared Check",
      "Choose selected",
    ],
  );

  const [
    searchInput,
    searchSubmit,
    skillCheckbox,
    beltButton,
    toolCheckbox,
    unselectedSkillCheckbox,
    chooseSubmit,
  ] = stops;

  session.toggleCheckbox(skillCheckbox);

  const beltSubmission = session.submitByButton(beltButton);
  assert.deepEqual(beltSubmission.values, {
    action: ["view-belt"],
    belt: ["belt:shared-belt"],
  });

  session.toggleCheckbox(toolCheckbox);
  assert.equal(unselectedSkillCheckbox.checked, false);

  const pickSubmission = session.submitByButton(chooseSubmit);
  assert.deepEqual(pickSubmission.values, {
    action: ["pick-items"],
    item: ["skill:shared-alpha", "tool:shared-tool"],
  });
  assert.deepEqual(readPicks(pickSubmission.values, IDENTICAL_LABEL_ROWS), {
    ok: true,
    ids: ["skill:shared-alpha", "tool:shared-tool"],
  });

  session.setInputValue(searchInput, "shared again");
  assert.deepEqual(session.submitByButton(searchSubmit).values, {
    action: ["search"],
    text: ["shared again"],
  });
});

test("reordered partial response keeps form ownership, belt isolation, and readPicks identities accurate", () => {
  const skipped = [{ source: "remote-index", reason: "timeout" }];

  // Initial partial response before reorder.
  const initialView = searchView({
    state: "results",
    text: "partial",
    rows: IDENTICAL_LABEL_ROWS,
    skipped,
    selectedIds: [],
  });
  assertFormWiringClean(initialView);

  const initialSession = createOfflineFormSession(
    renderUpdate(initialView).main,
  );
  const initialStops = initialSession.tabOrderControls();
  initialSession.toggleCheckbox(initialStops[2]); // skill:shared-alpha
  assert.deepEqual(initialSession.submitByButton(initialStops[3]).values, {
    action: ["view-belt"],
    belt: ["belt:shared-belt"],
  });
  initialSession.toggleCheckbox(initialStops[4]); // tool:shared-tool
  const initialPick = initialSession.submitByButton(initialStops[6]);
  assert.deepEqual(readPicks(initialPick.values, IDENTICAL_LABEL_ROWS), {
    ok: true,
    ids: ["skill:shared-alpha", "tool:shared-tool"],
  });

  // Reordered partial response with the same skipped source and prior selection preserved.
  const reorderedRows = [
    IDENTICAL_LABEL_ROWS[2], // tool:shared-tool
    IDENTICAL_LABEL_ROWS[3], // skill:shared-beta (unselected)
    IDENTICAL_LABEL_ROWS[1], // belt:shared-belt
    IDENTICAL_LABEL_ROWS[0], // skill:shared-alpha
  ];
  const reorderedView = searchView({
    state: "results",
    text: "partial",
    rows: reorderedRows,
    skipped,
    selectedIds: initialPick.values.item,
  });
  assertFormWiringClean(reorderedView);

  const reorderedSession = createOfflineFormSession(
    renderUpdate(reorderedView).main,
  );
  const reorderedStops = reorderedSession.tabOrderControls();
  const [
    searchInput,
    searchSubmit,
    toolCheckbox,
    unselectedSkillCheckbox,
    beltButton,
    skillCheckbox,
    chooseSubmit,
  ] = reorderedStops;

  assert.equal(toolCheckbox.value, "tool:shared-tool");
  assert.equal(toolCheckbox.checked, true);
  assert.equal(unselectedSkillCheckbox.value, "skill:shared-beta");
  assert.equal(unselectedSkillCheckbox.checked, false);
  assert.equal(skillCheckbox.value, "skill:shared-alpha");
  assert.equal(skillCheckbox.checked, true);

  assert.equal(
    reorderedSession.resolveOwner(toolCheckbox).id,
    "pick-items-form",
  );
  assert.equal(
    reorderedSession.resolveOwner(skillCheckbox).id,
    "pick-items-form",
  );
  assert.notEqual(
    reorderedSession.resolveOwner(beltButton).id,
    "pick-items-form",
  );

  // Activate the moved View belt button between checking state and submitting.
  const movedBeltSubmission = reorderedSession.submitByButton(beltButton);
  assert.deepEqual(movedBeltSubmission.values, {
    action: ["view-belt"],
    belt: ["belt:shared-belt"],
  });

  // Submit Choose selected and confirm readPicks receives only the intended IDs in rendered order.
  const reorderedPick = reorderedSession.submitByButton(chooseSubmit);
  assert.deepEqual(reorderedPick.values, {
    action: ["pick-items"],
    item: ["tool:shared-tool", "skill:shared-alpha"],
  });
  assert.deepEqual(readPicks(reorderedPick.values, reorderedRows), {
    ok: true,
    ids: ["tool:shared-tool", "skill:shared-alpha"],
  });

  // Search box stays independent in the reordered partial view.
  reorderedSession.setInputValue(searchInput, "refined partial");
  assert.deepEqual(reorderedSession.submitByButton(searchSubmit).values, {
    action: ["search"],
    text: ["refined partial"],
  });
});

test("empty pick-items submission and non-item identities are rejected by readPicks", () => {
  const resultView = searchView({
    state: "results",
    text: "check",
    rows: MIXED_ROWS,
    skipped: [],
    selectedIds: [],
  });
  const session = createOfflineFormSession(renderPage(resultView));
  const chooseSubmit = session
    .tabOrderControls()
    .find((c) => c.id === "pick-items-submit");
  assert.ok(chooseSubmit);

  const emptyPick = session.submitByButton(chooseSubmit);
  assert.deepEqual(emptyPick.values, { action: ["pick-items"] });
  assert.equal(readPicks(emptyPick.values, MIXED_ROWS).ok, false);

  assert.equal(readPicks({ item: ["belt:web-release"] }, MIXED_ROWS).ok, false);
  assert.equal(
    readPicks({ item: ["skill:lint-check", "skill:lint-check"] }, MIXED_ROWS)
      .ok,
    false,
  );
  assert.equal(readPicks({ item: ["skill:missing"] }, MIXED_ROWS).ok, false);
});

test("offline state preserves separate form ownership during keyboard switching", () => {
  const offlineView = searchView({
    state: "offline",
    text: "check",
    rows: MIXED_ROWS,
    skipped: [{ source: "remote-index", reason: "offline" }],
    selectedIds: [],
  });
  assertFormWiringClean(offlineView);

  const session = createOfflineFormSession(renderUpdate(offlineView).main);
  const stops = session.tabOrderControls();
  const searchInput = stops.find((c) => c.id === "search-text");
  const searchSubmit = stops.find(
    (c) => c.tag === "button" && c.label === "Search",
  );
  const skillCheckbox = stops.find((c) => c.id === "result-item-0");
  const beltButton = stops.find((c) => c.id === "view-belt-1");
  const toolCheckbox = stops.find((c) => c.id === "result-item-2");
  const chooseSubmit = stops.find((c) => c.id === "pick-items-submit");
  assert.ok(
    searchInput &&
      searchSubmit &&
      skillCheckbox &&
      beltButton &&
      toolCheckbox &&
      chooseSubmit,
  );

  session.toggleCheckbox(skillCheckbox);
  assert.deepEqual(session.submitByButton(beltButton).values, {
    action: ["view-belt"],
    belt: ["belt:web-release"],
  });
  session.toggleCheckbox(toolCheckbox);

  const pickSubmission = session.submitByButton(chooseSubmit);
  assert.deepEqual(pickSubmission.values, {
    action: ["pick-items"],
    item: ["skill:lint-check", "tool:link-audit"],
  });
  assert.deepEqual(readPicks(pickSubmission.values, MIXED_ROWS), {
    ok: true,
    ids: ["skill:lint-check", "tool:link-audit"],
  });

  session.setInputValue(searchInput, "offline retry");
  assert.deepEqual(session.submitByButton(searchSubmit).values, {
    action: ["search"],
    text: ["offline retry"],
  });
});
