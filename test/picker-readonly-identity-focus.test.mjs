import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewWrappedIdentitiesView,
  readImportReviewWrappedAction,
} from "../packages/picker/src/import-review-wrapped-identities.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  PICKER_STYLE,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

// Offline structural audit only. These assertions inspect PickerView trees,
// rendered HTML, CSS declarations, and action readers with synthetic data.
// They do not measure browser focus rings, viewport reflow, clipboard actions,
// or screen reader announcements.

const SHARED_PATH_PREFIX =
  "packages/skills/domain/quality-assurance/regional-review/nested/layout";
const SHARED_URL_PREFIX =
  "https://docs-gateway.example.org/api/v2/mcp/endpoints/regional-cluster/shared-prefix";

function makeCommit(index) {
  return index.toString(16).padStart(40, "a");
}

function makeFingerprint(index) {
  return `sha256:${index.toString(16).padStart(64, "0")}`;
}

function makeSkill(index) {
  const suffix = String(index).padStart(2, "0");
  return {
    kind: "skill",
    name: index <= 2 ? "check-docs" : `check-docs-${suffix}`,
    repo: "github.com/example-org/very-long-shared-skills-repository-name",
    path: `${SHARED_PATH_PREFIX}/variant-group-alpha/check-docs-variant-${suffix}`,
    commit: makeCommit(index),
  };
}

function makeToolServer(index, usePackage = false) {
  const suffix = String(index).padStart(2, "0");
  const server = {
    kind: "tool",
    server: `docs-server-${suffix}`,
    tools: [
      {
        name: "search_docs",
        fingerprint: makeFingerprint(index),
      },
    ],
  };
  if (usePackage) {
    server.package = `npm:@example-org/docs-server-shared-prefix-${suffix}@1.2.${index}`;
  } else {
    server.url = `${SHARED_URL_PREFIX}/server-node-${suffix}/tools`;
  }
  return server;
}

function buildBelt(name, version, items) {
  return {
    format_version: 1,
    name,
    version,
    description: `Synthetic narrow import review for ${name}.`,
    license: "CC-BY-4.0",
    tasks: ["check a website", "compare similar identifiers"],
    category: "testing-and-quality",
    items,
  };
}

function fileDeps(text) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      throw new Error("fetch must not be called in offline focus audit tests");
    },
  };
}

async function createPreview(belt) {
  const text = JSON.stringify(belt);
  const result = await previewImport(
    { kind: "file", path: "/fixture/synthetic-belt.yaml" },
    fileDeps(text),
  );
  assert.equal(result.status, "preview");
  return result;
}

function collectElements(nodes, ancestors = [], out = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    out.push({ node, ancestors });
    collectElements(node.children, [...ancestors, node], out);
  }
  return out;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function withFirstMatch(nodes, predicate, update) {
  let matched = false;
  const visit = (node) => {
    if (matched || typeof node === "string") return node;
    if (predicate(node)) {
      matched = true;
      return update(node);
    }
    return { ...node, children: node.children.map(visit) };
  };
  const body = nodes.map(visit);
  assert.equal(matched, true, "expected to alter a matching view node");
  return body;
}

function expectedStopsForRows(rows) {
  const stops = [];
  rows.forEach((row, index) => {
    const position = index + 1;
    if (row.kind === "skill") {
      stops.push(
        {
          id: `import-review-item-${position}-path`,
          tag: "input",
          label: "Folder path",
          value: row.path,
        },
        {
          id: `import-review-item-${position}-commit`,
          tag: "input",
          label: "Commit",
          value: row.commit,
        },
      );
      return;
    }
    if (row.address !== null && row.address.trim().length > 0) {
      stops.push({
        id: `import-review-item-${position}-address`,
        tag: "input",
        label: "Address",
        value: row.address,
      });
    }
    stops.push({
      id: `import-review-item-${position}-fingerprint`,
      tag: "input",
      label: "Fingerprint",
      value: row.fingerprint,
    });
  });
  stops.push(
    { id: null, tag: "button", label: "Continue to review", value: null },
    { id: null, tag: "button", label: "Cancel import", value: null },
  );
  return stops;
}

function assertReadonlyIdentityInputs(view, rows) {
  const elements = collectElements(view.body);
  const labelByFor = new Map(
    elements
      .filter(
        ({ node }) =>
          node.tag === "label" && typeof node.attrs.for === "string",
      )
      .map(({ node }) => [node.attrs.for, textOf(node).trim()]),
  );

  const sections = elements
    .filter(
      ({ node }) =>
        node.tag === "section" &&
        /^(Skill|Tool) \d+:/.test(String(node.attrs["aria-label"] ?? "")),
    )
    .map(({ node }) => node);
  assert.equal(sections.length, rows.length);

  const seenIds = new Set();
  const seenInputs = [];

  rows.forEach((row, index) => {
    const position = index + 1;
    const section = sections[index];
    const expectedHeading =
      row.kind === "skill"
        ? `Skill ${position}: ${row.name}`
        : `Tool ${position}: ${row.tool}`;
    assert.equal(section.attrs["aria-label"], expectedHeading);

    const sectionElements = collectElements([section]);
    const h4 = sectionElements.find(({ node }) => node.tag === "h4");
    assert.ok(h4);
    assert.equal(textOf(h4.node), expectedHeading);

    const textInputs = sectionElements.filter(
      ({ node }) => node.tag === "input" && node.attrs.type === "text",
    );
    const expectedFields = expectedStopsForRows([row])
      .filter((stop) => stop.tag === "input")
      .map((stop) => ({
        ...stop,
        id: stop.id.replace(
          "import-review-item-1-",
          `import-review-item-${position}-`,
        ),
      }));

    assert.equal(textInputs.length, expectedFields.length);

    textInputs.forEach(({ node, ancestors }, fieldIndex) => {
      const expected = expectedFields[fieldIndex];
      assert.equal(node.attrs.id, expected.id);
      assert.equal(seenIds.has(node.attrs.id), false);
      seenIds.add(node.attrs.id);

      assert.equal(node.attrs.readonly, true);
      assert.equal(node.attrs.disabled, undefined);
      assert.equal(node.attrs.hidden, undefined);
      assert.equal(node.attrs.inert, undefined);
      assert.equal(node.attrs["aria-hidden"], undefined);
      assert.equal(node.attrs.tabindex, undefined);
      assert.equal(node.attrs.name, undefined);
      assert.equal(node.attrs.value, expected.value);
      assert.equal(labelByFor.get(node.attrs.id), expected.label);
      assert.equal(
        ancestors.some((ancestor) => ancestor.tag === "form"),
        false,
      );
      assert.equal(
        ancestors.some(
          (ancestor) =>
            ancestor.tag === "fieldset" &&
            ancestor.attrs.disabled !== undefined,
        ),
        false,
      );
      seenInputs.push(node);
    });
  });

  // No stray editable or text inputs anywhere outside item sections.
  const allNonHiddenInputs = elements.filter(
    ({ node }) => node.tag === "input" && node.attrs.type !== "hidden",
  );
  assert.equal(allNonHiddenInputs.length, seenInputs.length);
  return seenInputs;
}

test("many similar skill paths and server addresses preserve focus order, names, and item associations", async () => {
  const items = [
    makeSkill(1),
    makeSkill(2),
    makeSkill(3),
    makeSkill(4),
    makeSkill(5),
    makeSkill(6),
    makeToolServer(1, false),
    makeToolServer(2, false),
    makeToolServer(3, false),
    makeToolServer(4, true),
    makeToolServer(5, true),
    makeToolServer(6, true),
  ];
  const preview = await createPreview(
    buildBelt("many-similar-identities", "1.0.0", items),
  );
  const view = importReviewWrappedIdentitiesView(preview, { inputSize: 28 });

  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(keyboardReadingOrderProblems(view), []);

  const report = checkKeyboardReadingOrder(view);
  assert.equal(report.matchesDocumentOrder, true);
  assert.equal(report.hasPositiveTabindex, false);
  assert.equal(report.firstDivergence, null);

  const expectedStops = expectedStopsForRows(preview.rows);
  assert.equal(report.keyboardOrder.length, 26);
  assert.deepEqual(
    report.keyboardOrder.map(({ id, tag, label, tabindex }) => ({
      id,
      tag,
      label,
      tabindex,
    })),
    expectedStops.map(({ id, tag, label }) => ({
      id,
      tag,
      label,
      tabindex: null,
    })),
  );

  // Verify every read-only input is associated with its own item section and label.
  const readonlyInputs = assertReadonlyIdentityInputs(view, preview.rows);
  assert.equal(readonlyInputs.length, 24);

  // Confirm full values are preserved verbatim in rendered HTML and selectable by keyboard.
  const page = renderPage(view);
  const { main } = renderUpdate(view);
  assert.ok(page.includes(`<main id="main">${main}</main>`));
  for (const input of readonlyInputs) {
    assert.ok(main.includes(`id="${input.attrs.id}"`));
    assert.ok(main.includes(`value="${input.attrs.value}"`));
  }
  assert.doesNotMatch(PICKER_STYLE, /user-select\s*:\s*none/i);

  // Continue and Cancel sit immediately after the last identifier with no gap.
  const lastIdentifierIndex = report.keyboardOrder.findIndex(
    (stop) => stop.id === "import-review-item-12-fingerprint",
  );
  assert.equal(lastIdentifierIndex, 23);
  assert.equal(report.keyboardOrder[24].label, "Continue to review");
  assert.equal(report.keyboardOrder[25].label, "Cancel import");
});

test("read-only identifiers remain separate from form controls and submitted review choices", async () => {
  const items = [
    makeSkill(1),
    makeSkill(2),
    makeToolServer(1, false),
    makeToolServer(2, true),
  ];
  const preview = await createPreview(
    buildBelt("readonly-form-separation", "1.0.0", items),
  );
  const binding = importPreviewBinding(preview);
  const view = importReviewWrappedIdentitiesView(preview);

  const elements = collectElements(view.body);
  const forms = elements.filter(({ node }) => node.tag === "form");
  assert.equal(forms.length, 2);

  for (const formEntry of forms) {
    const formElements = collectElements([formEntry.node]);
    const textInputsInForm = formElements.filter(
      ({ node }) => node.tag === "input" && node.attrs.type !== "hidden",
    );
    assert.equal(textInputsInForm.length, 0);
  }

  const continueHidden = collectElements([forms[0].node])
    .filter(({ node }) => node.tag === "input" && node.attrs.type === "hidden")
    .map(({ node }) => [node.attrs.name, node.attrs.value]);
  assert.deepEqual(continueHidden, [
    ["action", IMPORT_REVIEW_CONTINUE_ACTION],
    ["previewId", binding],
  ]);

  const cancelHidden = collectElements([forms[1].node])
    .filter(({ node }) => node.tag === "input" && node.attrs.type === "hidden")
    .map(({ node }) => [node.attrs.name, node.attrs.value]);
  assert.deepEqual(cancelHidden, [["action", IMPORT_REVIEW_CANCEL_ACTION]]);

  // Snapshot original row identifiers before submitting action payloads.
  const originalRows = structuredClone(preview.rows);

  const allowed = readImportReviewWrappedAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [binding],
      "import-review-item-1-path": ["tampered/path"],
      "import-review-item-3-address": ["https://tampered.example.org/tools"],
    },
    preview,
  );
  assert.equal(allowed.status, "continue");
  assert.equal(allowed.previewId, binding);
  assert.deepEqual(allowed.preview.rows, originalRows);

  const refused = readImportReviewWrappedAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: ["stale-preview-id"],
    },
    preview,
  );
  assert.equal(refused.status, "refreshed");
  assert.equal(refused.reason, "invalid-preview-binding");
  assert.deepEqual(accessibilityProblems(refused.view), []);
  assert.equal(
    checkKeyboardReadingOrder(refused.view).matchesDocumentOrder,
    true,
  );
  assert.deepEqual(preview.rows, originalRows);

  const cancelled = readImportReviewWrappedAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    preview,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(accessibilityProblems(cancelled.view), []);
  assert.equal(
    checkKeyboardReadingOrder(cancelled.view).matchesDocumentOrder,
    true,
  );
});

test("second render with fewer rows keeps adjacent Continue and Cancel actions without stale stops", async () => {
  const largePreview = await createPreview(
    buildBelt("large-import-review", "1.0.0", [
      makeSkill(1),
      makeSkill(2),
      makeSkill(3),
      makeToolServer(1, false),
      makeToolServer(2, false),
      makeToolServer(3, true),
    ]),
  );
  const largeView = importReviewWrappedIdentitiesView(largePreview);
  const largeReport = checkKeyboardReadingOrder(largeView);
  assert.equal(largeReport.matchesDocumentOrder, true);
  assert.equal(largeReport.keyboardOrder.length, 14);
  assert.equal(
    largeReport.keyboardOrder[11].id,
    "import-review-item-6-fingerprint",
  );
  assert.equal(largeReport.keyboardOrder[12].label, "Continue to review");
  assert.equal(largeReport.keyboardOrder[13].label, "Cancel import");

  const smallerPreview = await createPreview(
    buildBelt("smaller-import-review", "2.0.0", [
      makeSkill(9),
      makeToolServer(9, false),
    ]),
  );
  const smallerView = importReviewWrappedIdentitiesView(smallerPreview);
  assert.deepEqual(accessibilityProblems(smallerView), []);
  assert.deepEqual(keyboardReadingOrderProblems(smallerView), []);

  const smallerReport = checkKeyboardReadingOrder(smallerView);
  assert.equal(smallerReport.matchesDocumentOrder, true);
  assert.equal(smallerReport.hasPositiveTabindex, false);
  assert.equal(smallerReport.keyboardOrder.length, 6);
  assert.deepEqual(
    smallerReport.keyboardOrder.map(({ id, label }) => ({ id, label })),
    [
      { id: "import-review-item-1-path", label: "Folder path" },
      { id: "import-review-item-1-commit", label: "Commit" },
      { id: "import-review-item-2-address", label: "Address" },
      { id: "import-review-item-2-fingerprint", label: "Fingerprint" },
      { id: null, label: "Continue to review" },
      { id: null, label: "Cancel import" },
    ],
  );
  assertReadonlyIdentityInputs(smallerView, smallerPreview.rows);

  const smallerMain = renderUpdate(smallerView).main;
  assert.ok(!smallerMain.includes("import-review-item-3-"));
  assert.ok(!smallerMain.includes("import-review-item-6-"));

  // A binding from the larger preview is refused for the smaller preview.
  const staleContinue = readImportReviewWrappedAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [importPreviewBinding(largePreview)],
    },
    smallerPreview,
  );
  assert.equal(staleContinue.status, "refreshed");
  assert.equal(staleContinue.reason, "invalid-preview-binding");

  // A zero-row preview view still exposes adjacent Continue and Cancel actions in order.
  const emptyView = importReviewWrappedIdentitiesView({
    ...smallerPreview,
    rows: [],
  });
  assert.deepEqual(accessibilityProblems(emptyView), []);
  const emptyReport = checkKeyboardReadingOrder(emptyView);
  assert.equal(emptyReport.matchesDocumentOrder, true);
  assert.deepEqual(
    emptyReport.keyboardOrder.map(({ label }) => label),
    ["Continue to review", "Cancel import"],
  );
});

test("detects keyboard exclusion or reordering injected into wrapped import review", async () => {
  const preview = await createPreview(
    buildBelt("mutation-check-review", "1.0.0", [
      makeSkill(1),
      makeToolServer(1, false),
    ]),
  );
  const baseline = importReviewWrappedIdentitiesView(preview);
  assert.deepEqual(accessibilityProblems(baseline), []);
  assert.equal(checkKeyboardReadingOrder(baseline).matchesDocumentOrder, true);

  const excludedReadonly = {
    ...baseline,
    body: withFirstMatch(
      baseline.body,
      (node) =>
        node.tag === "input" && node.attrs.id === "import-review-item-1-path",
      (node) => ({ ...node, attrs: { ...node.attrs, tabindex: "-1" } }),
    ),
  };
  const excludedProblems = accessibilityProblems(excludedReadonly);
  assert.deepEqual(
    excludedProblems.map(({ rule }) => rule),
    ["keyboard"],
  );
  assert.match(excludedProblems[0].message, /Enabled input/);

  const reorderedCancel = {
    ...baseline,
    body: withFirstMatch(
      baseline.body,
      (node) =>
        node.tag === "button" &&
        node.children.some((child) => child === "Cancel import"),
      (node) => ({ ...node, attrs: { ...node.attrs, tabindex: "1" } }),
    ),
  };
  const reorderedReport = checkKeyboardReadingOrder(reorderedCancel);
  assert.equal(reorderedReport.matchesDocumentOrder, false);
  assert.equal(reorderedReport.firstDivergence?.expectedLabel, "Folder path");
  assert.equal(reorderedReport.firstDivergence?.actualLabel, "Cancel import");
});
