import assert from "node:assert/strict";
import test from "node:test";
import {
  EVIDENCE_NOTE,
  buildInferenceInspector,
  compareSourceCorrection,
  handleInferenceInspectorAction,
  inspectListingInference,
} from "../packages/picker/src/inference-field-inspector.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const makeListing = (overrides = {}) => ({
  name: "PDF converter",
  listingUrl: "https://example.invalid/skills/pdf-converter",
  sources: ["catalog"],
  repo: "github.com/example-org/sample-skills",
  path: "skills/pdf-converter",
  description:
    "Converts a PDF to text. Use this skill when extracting searchable text.",
  ...overrides,
});

const defaultOptions = { mayBeSaved: true };

test("separates stated fields, worked-out additions, and empty fields without mutating fixtures", () => {
  const fixture = {
    listing: makeListing({
      categories: ["documents-and-files"],
      description: "Converts a PDF to text.",
    }),
    options: defaultOptions,
  };
  const before = structuredClone(fixture);

  const outcome = buildInferenceInspector(fixture);
  assert.equal(outcome.ok, true);
  assert.deepEqual(fixture, before);

  const { original, view } = outcome.state;
  assert.deepEqual(original.statedFields, ["category"]);
  assert.deepEqual(original.addedFields, ["tasks"]);
  assert.deepEqual(original.emptyFields, ["useCases"]);
  assert.equal(original.fields.category.status, "stated");
  assert.deepEqual(original.fields.category.raw, {
    value: "documents-and-files",
    origin: "stated",
  });
  assert.equal(original.fields.tasks.status, "worked-out");
  assert.equal(original.fields.tasks.raw, undefined);
  assert.deepEqual(original.fields.tasks.enriched, {
    value: [{ verb: "convert", object: "a PDF to text" }],
    origin: "worked-out",
  });
  assert.equal(original.fields.useCases.status, "empty");
  assert.equal(original.fields.useCases.enriched, undefined);

  const html = renderNodes(view.body);
  assert.match(html, /Original listing/);
  assert.match(html, /Stated by the source/);
  assert.match(html, /Worked-out additions/);
  assert.match(html, /Left empty/);
  assert.match(html, /documents-and-files \(stated by the source\)/);
  assert.match(html, /convert a PDF to text \(worked out by Tool Belts\)/);
  assert.match(html, /Use cases: \(empty\)/);
  assert.ok(html.includes(EVIDENCE_NOTE));
});

test("keeps stated tasks, category and use cases separate and never replaces them", () => {
  const inspection = inspectListingInference(
    makeListing({
      description:
        "Converts a PDF to text. Use this skill when extracting searchable text.",
    }),
    defaultOptions,
    {
      category: "security",
      tasks: [{ verb: "audit", object: "PDF metadata" }],
      useCases: ["reviewing incoming documents"],
    },
  );

  assert.deepEqual(inspection.statedFields, ["category", "tasks", "useCases"]);
  assert.deepEqual(inspection.addedFields, []);
  assert.deepEqual(inspection.emptyFields, []);
  assert.deepEqual(inspection.enrichedEntry.category, {
    value: "security",
    origin: "stated",
  });
  assert.deepEqual(inspection.enrichedEntry.tasks, {
    value: [{ verb: "audit", object: "PDF metadata" }],
    origin: "stated",
  });
  assert.deepEqual(inspection.enrichedEntry.useCases, {
    value: ["reviewing incoming documents"],
    origin: "stated",
  });
});

test("switches between raw and enriched entry views without mutating prior state", () => {
  const initial = buildInferenceInspector({
    listing: makeListing(),
    options: defaultOptions,
  });
  assert.equal(initial.ok, true);
  assert.equal(initial.state.mode, "enriched");
  const initialSnapshot = structuredClone(initial.state);

  const toRaw = handleInferenceInspectorAction(initial.state, {
    action: ["set-mode"],
    mode: ["raw"],
  });
  assert.equal(toRaw.ok, true);
  assert.equal(toRaw.state.mode, "raw");
  assert.deepEqual(initial.state, initialSnapshot);

  const rawHtml = renderNodes(toRaw.view.body);
  assert.match(rawHtml, /Raw entry fields/);
  assert.match(rawHtml, /Hidden in raw entry view\./);
  assert.match(rawHtml, /Category: \(empty in raw entry\)/);
  assert.match(rawHtml, /Show enriched entry/);

  const backToEnriched = handleInferenceInspectorAction(toRaw.state, {
    action: ["set-mode"],
    mode: ["enriched"],
  });
  assert.equal(backToEnriched.ok, true);
  assert.equal(backToEnriched.state.mode, "enriched");
  assert.match(renderNodes(backToEnriched.view.body), /Worked-out additions/);
  assert.doesNotThrow(() => renderPage(backToEnriched.view));
  assert.doesNotThrow(() => renderUpdate(backToEnriched.view));
});

test("refuses invalid actions and missing corrections without side effects", () => {
  const initial = buildInferenceInspector({
    listing: makeListing(),
    options: defaultOptions,
  });
  assert.equal(initial.ok, true);
  const snapshot = structuredClone(initial.state);

  for (const values of [
    {},
    { action: ["unknown"] },
    { action: ["set-mode"] },
    { action: ["set-mode"], mode: ["raw", "enriched"] },
    { action: ["set-mode"], mode: ["summary"] },
    { action: ["set-target"], target: ["corrected"] },
    { action: ["set-target"], target: ["other"] },
  ]) {
    const refused = handleInferenceInspectorAction(initial.state, values);
    assert.equal(refused.ok, false);
    assert.deepEqual(initial.state, snapshot);
  }
});

test("inspects the effect of a corrected source value on the same listing", () => {
  const fixture = {
    listing: makeListing({
      name: "Office helper",
      description: "Helpful skill for office work.",
      tags: ["misc"],
    }),
    correctedListing: makeListing({
      name: "Office helper",
      description:
        "Converts a PDF to text. Use this skill when preparing archive copies.",
      tags: ["pdf"],
    }),
    options: defaultOptions,
  };
  const before = structuredClone(fixture);

  const comparison = compareSourceCorrection(fixture);
  assert.deepEqual(fixture, before);
  assert.deepEqual(comparison.changedListingFields, ["description", "tags"]);
  assert.equal(comparison.fieldDiffs.category.enrichedChanged, true);
  assert.equal(comparison.fieldDiffs.category.originalEnriched?.value, "other");
  assert.equal(
    comparison.fieldDiffs.category.correctedEnriched?.value,
    "documents-and-files",
  );
  assert.equal(comparison.fieldDiffs.tasks.enrichedChanged, true);
  assert.equal(comparison.fieldDiffs.tasks.originalEnriched, undefined);
  assert.deepEqual(comparison.fieldDiffs.tasks.correctedEnriched?.value, [
    { verb: "convert", object: "a PDF to text" },
  ]);
  assert.equal(comparison.fieldDiffs.useCases.enrichedChanged, true);
  assert.equal(comparison.fieldDiffs.useCases.originalEnriched, undefined);
  assert.deepEqual(comparison.fieldDiffs.useCases.correctedEnriched?.value, [
    "preparing archive copies",
  ]);

  const outcome = buildInferenceInspector(fixture);
  assert.equal(outcome.ok, true);
  const html = renderNodes(outcome.view.body);
  assert.match(html, /Effect of corrected source value/);
  assert.match(html, /Changed listing fields: description, tags\./);
  assert.match(html, /Inspect corrected listing/);

  const switched = handleInferenceInspectorAction(outcome.state, {
    action: ["set-target"],
    target: ["corrected"],
  });
  assert.equal(switched.ok, true);
  assert.equal(switched.state.target, "corrected");
  assert.match(
    renderNodes(switched.view.body),
    /preparing archive copies \(worked out by Tool Belts\)/,
  );
});

test("handles ambiguous text by marking other and leaving tasks and use cases empty", () => {
  const outcome = buildInferenceInspector({
    listing: makeListing({
      name: "security testing",
      description: "Handles security testing workflows.",
    }),
    options: defaultOptions,
  });
  assert.equal(outcome.ok, true);
  const { original, view } = outcome.state;
  assert.deepEqual(original.fields.category.enriched, {
    value: "other",
    origin: "worked-out",
  });
  assert.deepEqual(original.addedFields, ["category"]);
  assert.deepEqual(original.emptyFields, ["tasks", "useCases"]);

  const html = renderNodes(view.body);
  assert.match(html, /Category: other \(worked out by Tool Belts\)/);
  assert.match(html, /Tasks: \(empty\)/);
  assert.match(html, /Use cases: \(empty\)/);
  assert.ok(html.includes(EVIDENCE_NOTE));
  assert.doesNotMatch(html, /accurate|accuracy|confidence/i);
  assert.doesNotMatch(html, /triggered by|because of the word/i);
});

test("handles tags alone without inventing tasks or use cases", () => {
  const outcome = buildInferenceInspector({
    listing: makeListing({
      name: "helper",
      description: undefined,
      tags: ["security"],
    }),
    options: defaultOptions,
  });
  assert.equal(outcome.ok, true);
  const { original, view } = outcome.state;
  assert.deepEqual(original.fields.category.enriched, {
    value: "security",
    origin: "worked-out",
  });
  assert.deepEqual(original.statedFields, []);
  assert.deepEqual(original.addedFields, ["category"]);
  assert.deepEqual(original.emptyFields, ["tasks", "useCases"]);

  const html = renderNodes(view.body);
  assert.match(html, /Source tags/);
  assert.match(html, /security/);
  assert.match(html, /Tasks: \(empty\)/);
  assert.match(html, /Use cases: \(empty\)/);

  const tiedTags = inspectListingInference(
    makeListing({
      name: "helper",
      description: undefined,
      tags: ["security", "testing"],
    }),
    defaultOptions,
  );
  assert.deepEqual(tiedTags.fields.category.enriched, {
    value: "other",
    origin: "worked-out",
  });
});

test("keeps two namesakes separate and rejects using one as a correction for the other", () => {
  const first = makeListing({
    name: "PDF converter",
    repo: "github.com/example-org/alpha",
    path: "skills/pdf-converter",
    listingUrl: "https://example.invalid/alpha/pdf-converter",
    description: "Converts a PDF to text.",
  });
  const second = makeListing({
    name: "PDF converter",
    repo: "github.com/example-org/beta",
    path: "skills/pdf-converter",
    listingUrl: "https://example.invalid/beta/pdf-converter",
    description: "Converts a PDF to images.",
  });

  const firstInspection = inspectListingInference(first, defaultOptions);
  const secondInspection = inspectListingInference(second, defaultOptions);
  assert.notEqual(firstInspection.rawEntry.id, secondInspection.rawEntry.id);
  assert.equal(firstInspection.rawEntry.name, secondInspection.rawEntry.name);
  assert.deepEqual(firstInspection.fields.tasks.enriched?.value, [
    { verb: "convert", object: "a PDF to text" },
  ]);
  assert.deepEqual(secondInspection.fields.tasks.enriched?.value, [
    { verb: "convert", object: "a PDF to images" },
  ]);

  const mismatched = buildInferenceInspector({
    listing: first,
    correctedListing: second,
    options: defaultOptions,
  });
  assert.equal(mismatched.ok, false);
  assert.match(mismatched.message, /same entry ID/i);
});

test("escapes untrusted listing text and rejects invalid stated overrides", () => {
  const outcome = buildInferenceInspector({
    listing: makeListing({
      name: "Skill <script>alert(1)</script>",
      description: 'Checks "quoted" & <tagged> input.',
    }),
    options: defaultOptions,
  });
  assert.equal(outcome.ok, true);
  const page = renderPage(outcome.view);
  assert.doesNotMatch(page, /<script>alert\(1\)<\/script>/);
  assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  const invalidStated = buildInferenceInspector({
    listing: makeListing(),
    options: defaultOptions,
    stated: {
      tasks: [{ verb: "Convert", object: "invalid uppercase verb" }],
    },
  });
  assert.equal(invalidStated.ok, false);
});
