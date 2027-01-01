import assert from "node:assert/strict";
import test from "node:test";
import {
  auditExternalFormControls,
  inspectExternalFormControls,
} from "../packages/picker/src/picker-external-form-controls.ts";
import {
  actionForm,
  el,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

const view = (...body) => ({
  title: "External Form Controls",
  body,
  announcement: null,
});

const SAMPLE_ROWS = [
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

const BELT_ONLY_ROWS = [
  {
    id: "belt:docs-check",
    kind: "belt",
    name: "Docs Check Belt",
    description: "Documentation check belt.",
    provider: "Example Org",
    sources: ["local"],
    trust: "local",
    scores: [],
  },
  {
    id: "belt:qa-smoke",
    kind: "belt",
    name: "QA Smoke Belt",
    description: "Smoke check belt.",
    provider: "Example Org",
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
 * Minimal offline HTML scanner for rendered picker markup. Collects form
 * elements and form-associated controls with their enclosing form index and
 * explicit `form` attribute so tests can check submitted fields without a
 * browser or running server.
 */
function parseRenderedForms(html) {
  const tagPattern = /<\/?([a-zA-Z][a-zA-Z0-9]*)(\s[^>]*)?>/g;
  const voidTags = new Set(["br", "hr", "input", "meta", "link"]);
  const formStack = [];
  const forms = [];
  const inputs = [];
  const buttons = [];

  let match;
  while ((match = tagPattern.exec(html)) !== null) {
    const [full, rawTag, rawAttrs = ""] = match;
    const tag = rawTag.toLowerCase();
    const isClosing = full.startsWith("</");
    if (isClosing) {
      if (tag === "form" && formStack.length > 0) {
        formStack.pop();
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

    const enclosingFormIndex =
      formStack.length > 0 ? formStack[formStack.length - 1] : null;
    if (tag === "input") {
      inputs.push({ attrs, enclosingFormIndex });
    } else if (tag === "button") {
      buttons.push({ attrs, enclosingFormIndex });
    }
    if (voidTags.has(tag)) continue;
  }

  return { forms, inputs, buttons };
}

function submittedValuesForForm(parsed, formIndex) {
  const form = parsed.forms[formIndex];
  assert.ok(form, `Expected form at index ${formIndex}`);
  const idToIndex = new Map();
  for (const candidate of parsed.forms) {
    if (candidate.id !== null && !idToIndex.has(candidate.id)) {
      idToIndex.set(candidate.id, candidate.index);
    }
  }

  const values = {};
  for (const input of parsed.inputs) {
    const explicit =
      typeof input.attrs.form === "string" ? input.attrs.form : null;
    const owner =
      explicit !== null
        ? (idToIndex.get(explicit) ?? null)
        : input.enclosingFormIndex;
    if (owner !== formIndex) continue;

    const name = typeof input.attrs.name === "string" ? input.attrs.name : null;
    if (!name || input.attrs.disabled !== undefined) continue;

    const type =
      typeof input.attrs.type === "string"
        ? input.attrs.type.toLowerCase()
        : "text";
    if (type === "checkbox" || type === "radio") {
      if (input.attrs.checked === undefined) continue;
    }

    const value =
      typeof input.attrs.value === "string" ? input.attrs.value : "";
    if (!Object.hasOwn(values, name)) {
      values[name] = [];
    }
    values[name].push(value);
  }
  return values;
}

test("reports missing target IDs including empty and boolean form attributes", () => {
  const missing = view(
    el("input", {
      id: "orphan-check",
      type: "checkbox",
      name: "item",
      value: "skill:one",
      form: "does-not-exist",
    }),
    el("input", {
      id: "empty-form",
      type: "checkbox",
      name: "item",
      value: "skill:two",
      form: "",
    }),
    el("input", {
      id: "bool-form",
      type: "checkbox",
      name: "item",
      value: "skill:three",
      form: true,
    }),
  );

  const problems = auditExternalFormControls(missing);
  assert.equal(problems.length, 3);
  assert.deepEqual(
    problems.map((p) => p.kind),
    ["missing-target", "missing-target", "missing-target"],
  );
  assert.equal(problems[0].controlId, "orphan-check");
  assert.equal(problems[0].targetId, "does-not-exist");
  assert.deepEqual(problems[0].targetTags, []);
  assert.match(problems[0].message, /missing form target "does-not-exist"/);
  assert.match(problems[1].message, /\(empty\)/);
  assert.match(problems[2].message, /\(empty\)/);
});

test("reports duplicate target IDs across multiple forms or mixed elements", () => {
  const dupForms = view(
    el("input", {
      id: "pick-a",
      type: "checkbox",
      name: "item",
      value: "skill:a",
      form: "dup-id",
    }),
    el("form", { id: "dup-id" }),
    el("form", { id: "dup-id" }),
  );
  const dupFormProblems = auditExternalFormControls(dupForms);
  assert.equal(dupFormProblems.length, 1);
  assert.equal(dupFormProblems[0].kind, "duplicate-target");
  assert.deepEqual(dupFormProblems[0].targetTags, ["form", "form"]);
  assert.match(dupFormProblems[0].message, /duplicate target ID "dup-id"/);

  const mixedDup = view(
    el("input", {
      id: "pick-b",
      type: "checkbox",
      name: "item",
      value: "skill:b",
      form: "shared-id",
    }),
    el("div", { id: "shared-id" }, "Not a form"),
    el("form", { id: "shared-id" }),
  );
  const mixedProblems = auditExternalFormControls(mixedDup);
  assert.equal(mixedProblems.length, 1);
  assert.equal(mixedProblems[0].kind, "duplicate-target");
  assert.deepEqual(mixedProblems[0].targetTags, ["div", "form"]);
});

test("reports targets that exist uniquely but are not forms", () => {
  const nonForm = view(
    el("input", {
      id: "bad-ref",
      type: "checkbox",
      name: "item",
      value: "skill:one",
      form: "results-section",
    }),
    el("section", { id: "results-section" }, "Wrapper, not a form"),
  );

  const problems = auditExternalFormControls(nonForm);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].kind, "non-form-target");
  assert.equal(problems[0].controlId, "bad-ref");
  assert.equal(problems[0].targetId, "results-section");
  assert.deepEqual(problems[0].targetTags, ["section"]);
  assert.match(problems[0].message, /<section> element, not a <form>/);
});

test("distinguishes external from enclosed associations and checks case-sensitive IDs", () => {
  const valid = view(
    el("input", {
      id: "ext-check",
      type: "checkbox",
      name: "item",
      value: "skill:ext",
      form: "target-form",
    }),
    el(
      "form",
      { id: "target-form" },
      el("input", {
        id: "in-check",
        type: "checkbox",
        name: "item",
        value: "skill:in",
        form: "target-form",
      }),
      el("button", { type: "submit" }, "Submit"),
    ),
    el(
      "form",
      { id: "other-form" },
      el("input", {
        id: "cross-check",
        type: "checkbox",
        name: "item",
        value: "skill:cross",
        FORM: "target-form",
      }),
    ),
  );

  const audit = inspectExternalFormControls(valid);
  assert.deepEqual(audit.problems, []);
  assert.equal(audit.associations.length, 3);
  assert.deepEqual(
    audit.associations.map((a) => ({
      id: a.controlId,
      targetId: a.targetId,
      external: a.external,
    })),
    [
      { id: "ext-check", targetId: "target-form", external: true },
      { id: "in-check", targetId: "target-form", external: false },
      { id: "cross-check", targetId: "target-form", external: true },
    ],
  );

  const wrongCase = view(
    el("input", {
      id: "case-check",
      type: "checkbox",
      name: "item",
      value: "skill:case",
      form: "Target-Form",
    }),
    el("form", { id: "target-form" }),
  );
  const caseProblems = auditExternalFormControls(wrongCase);
  assert.equal(caseProblems.length, 1);
  assert.equal(caseProblems[0].kind, "missing-target");
});

test("search view external form association survives full, partial, offline, and belt-only renders", () => {
  const fullView = searchView({
    state: "results",
    text: "check",
    rows: SAMPLE_ROWS,
    skipped: [],
    selectedIds: ["skill:lint-check", "tool:link-audit"],
  });
  const fullAudit = inspectExternalFormControls(fullView);
  assert.deepEqual(fullAudit.problems, []);
  assert.equal(fullAudit.associations.length, 3);
  assert.ok(fullAudit.associations.every((a) => a.external));
  assert.ok(
    fullAudit.associations.every((a) => a.targetId === "pick-items-form"),
  );

  const fullHtml = renderPage(fullView);
  const fullParsed = parseRenderedForms(fullHtml);
  const fullPickCheckboxes = fullParsed.inputs.filter(
    (input) => input.attrs.type === "checkbox" && input.attrs.name === "item",
  );
  assert.equal(fullPickCheckboxes.length, 3);
  assert.ok(
    fullPickCheckboxes.every((input) => input.attrs.form === "pick-items-form"),
  );
  assert.ok(
    fullParsed.forms.some(
      (form) =>
        form.id === "pick-items-form" &&
        form.method === "post" &&
        form.action === "/action",
    ),
  );

  const partialView = searchView({
    state: "results",
    text: "check",
    rows: SAMPLE_ROWS,
    skipped: [{ source: "remote-index", reason: "timeout" }],
    selectedIds: ["skill:lint-check", "tool:link-audit"],
  });
  const partialAudit = inspectExternalFormControls(partialView);
  assert.deepEqual(partialAudit.problems, []);
  assert.equal(partialAudit.associations.length, 3);
  const partialUpdate = renderUpdate(partialView);
  const partialParsed = parseRenderedForms(partialUpdate.main);
  assert.equal(
    partialParsed.inputs.filter(
      (input) =>
        input.attrs.type === "checkbox" &&
        input.attrs.form === "pick-items-form",
    ).length,
    3,
  );
  assert.ok(partialParsed.forms.some((form) => form.id === "pick-items-form"));

  const offlineView = searchView({
    state: "offline",
    text: "check",
    rows: SAMPLE_ROWS,
    skipped: [{ source: "remote-index", reason: "offline" }],
    selectedIds: ["tool:link-audit"],
  });
  const offlineAudit = inspectExternalFormControls(offlineView);
  assert.deepEqual(offlineAudit.problems, []);
  assert.equal(offlineAudit.associations.length, 3);
  const offlineUpdate = renderUpdate(offlineView);
  const offlineParsed = parseRenderedForms(offlineUpdate.main);
  assert.equal(
    offlineParsed.inputs.filter(
      (input) =>
        input.attrs.type === "checkbox" &&
        input.attrs.form === "pick-items-form",
    ).length,
    3,
  );
  assert.ok(offlineParsed.forms.some((form) => form.id === "pick-items-form"));

  const beltOnlyView = searchView({
    state: "results",
    text: "belt",
    rows: BELT_ONLY_ROWS,
    skipped: [],
    selectedIds: [],
  });
  const beltOnlyAudit = inspectExternalFormControls(beltOnlyView);
  assert.deepEqual(beltOnlyAudit.problems, []);
  assert.deepEqual(beltOnlyAudit.associations, []);
  const beltOnlyUpdate = renderUpdate(beltOnlyView);
  const beltOnlyParsed = parseRenderedForms(beltOnlyUpdate.main);
  assert.ok(
    !beltOnlyParsed.forms.some((form) => form.id === "pick-items-form"),
  );
  assert.equal(
    beltOnlyParsed.inputs.filter((input) => input.attrs.type === "checkbox")
      .length,
    0,
  );
  assert.equal(beltOnlyParsed.forms.length, 3); // search + 2 belt forms
});

test("selected items in different rows and independent belt buttons submit fields to the correct action", () => {
  const resultView = searchView({
    state: "results",
    text: "check",
    rows: SAMPLE_ROWS,
    skipped: [],
    selectedIds: ["skill:lint-check", "tool:link-audit"],
  });
  assert.deepEqual(auditExternalFormControls(resultView), []);

  const parsed = parseRenderedForms(renderPage(resultView));
  const pickForm = parsed.forms.find((form) => form.id === "pick-items-form");
  assert.ok(pickForm, "Expected pick-items-form in rendered page");

  const searchValues = submittedValuesForForm(parsed, 0);
  assert.deepEqual(searchValues, {
    action: ["search"],
    text: ["check"],
  });

  const pickValues = submittedValuesForForm(parsed, pickForm.index);
  assert.deepEqual(pickValues, {
    action: ["pick-items"],
    item: ["skill:lint-check", "tool:link-audit"],
  });
  assert.deepEqual(readPicks(pickValues, SAMPLE_ROWS), {
    ok: true,
    ids: ["skill:lint-check", "tool:link-audit"],
  });

  const beltButton = parsed.buttons.find(
    (button) => button.attrs.id === "view-belt-1",
  );
  assert.ok(beltButton, "Expected independent view-belt-1 button");
  assert.equal(beltButton.attrs.form, undefined);
  assert.notEqual(beltButton.enclosingFormIndex, null);
  assert.notEqual(beltButton.enclosingFormIndex, pickForm.index);

  const beltValues = submittedValuesForForm(
    parsed,
    beltButton.enclosingFormIndex,
  );
  assert.deepEqual(beltValues, {
    action: ["view-belt"],
    belt: ["belt:web-release"],
  });
});

test("belt-only view keeps each belt button owned by its own independent view-belt form", () => {
  const beltView = searchView({
    state: "results",
    text: "belt",
    rows: BELT_ONLY_ROWS,
    skipped: [],
  });
  const parsed = parseRenderedForms(renderUpdate(beltView).main);

  const firstBeltButton = parsed.buttons.find(
    (button) => button.attrs.id === "view-belt-0",
  );
  const secondBeltButton = parsed.buttons.find(
    (button) => button.attrs.id === "view-belt-1",
  );
  assert.ok(firstBeltButton && secondBeltButton);
  assert.notEqual(
    firstBeltButton.enclosingFormIndex,
    secondBeltButton.enclosingFormIndex,
  );

  assert.deepEqual(
    submittedValuesForForm(parsed, firstBeltButton.enclosingFormIndex),
    {
      action: ["view-belt"],
      belt: ["belt:docs-check"],
    },
  );
  assert.deepEqual(
    submittedValuesForForm(parsed, secondBeltButton.enclosingFormIndex),
    {
      action: ["view-belt"],
      belt: ["belt:qa-smoke"],
    },
  );
});

test("actionForm without explicit form attribute stays clean", () => {
  const simple = view(
    actionForm(
      "save",
      { name: "demo" },
      el("button", { type: "submit" }, "Save"),
    ),
  );
  const audit = inspectExternalFormControls(simple);
  assert.deepEqual(audit.associations, []);
  assert.deepEqual(audit.problems, []);
});
