import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  DEFAULT_IDENTITY_INPUT_SIZE,
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewWrappedIdentitiesView,
  readImportReviewAction,
  readImportReviewWrappedAction,
} from "../packages/picker/src/import-review-wrapped-identities.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

const LONG_ADDRESS =
  "https://very-long-subdomain.tools.example.org/api/v2/mcp/endpoints/regional-cluster-alpha/search-index-endpoint";
const NESTED_FOLDER =
  "packages/skills/domain/quality-assurance/deeply/nested/folder/layout/site-link-check";
const NON_ASCII_DESC =
  "Café résumé — vérifier les liens 安全检查 اختبار الترتيب";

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
      throw new Error("fetch must not be called for offline import tests");
    },
  };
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

async function previewYaml(yamlText) {
  const result = await previewImport(
    { kind: "file", path: "/fixture/belt.yaml" },
    fileDeps(yamlText),
  );
  return result;
}

const RICH_BELT_YAML = `format_version: 1
name: wrapped-id-belt
version: 1.0.0
description: "${NON_ASCII_DESC}"
items:
  - kind: skill
    name: site-link-check
    repo: github.com/example-org/very-long-skill-repository-name
    path: ${NESTED_FOLDER}
    commit: ${COMMIT_A}
  - kind: tool
    server: alpha-server
    url: ${LONG_ADDRESS}
    tools:
      - name: search_docs
        fingerprint: ${FP_1}
  - kind: tool
    server: beta-server
    package: npm:@example-org/beta-search-server-with-long-name@2.4.1
    tools:
      - name: search_docs
        fingerprint: ${FP_2}
`;

test("renders stacked narrow-width view with selectable read-only inputs outside forms", async () => {
  const result = await previewYaml(RICH_BELT_YAML);
  assert.equal(result.status, "preview");

  const view = importReviewWrappedIdentitiesView(result);
  assert.deepEqual(accessibilityProblems(view), []);

  const html = renderPage(view);
  const elements = collectElements(view.body);

  // Stacked list replaces wide horizontal table layout
  assert.equal(
    elements.some(({ node }) => node.tag === "table"),
    false,
  );
  assert.equal(
    elements.some(({ node }) => node.tag === "ol"),
    true,
  );

  // Every non-hidden text input is read-only, compact, labelled, and outside all forms
  const textInputs = elements.filter(
    ({ node }) => node.tag === "input" && node.attrs.type === "text",
  );
  assert.equal(textInputs.length, 6);

  const labelByFor = new Map(
    elements
      .filter(
        ({ node }) =>
          node.tag === "label" && typeof node.attrs.for === "string",
      )
      .map(({ node }) => [node.attrs.for, textOf(node)]),
  );

  const ids = new Set();
  for (const { node, ancestors } of textInputs) {
    assert.equal(node.attrs.readonly, true);
    assert.equal(node.attrs.size, String(DEFAULT_IDENTITY_INPUT_SIZE));
    assert.equal(node.attrs.name, undefined);
    assert.equal(
      ancestors.some((ancestor) => ancestor.tag === "form"),
      false,
    );
    assert.equal(typeof node.attrs.id, "string");
    assert.equal(ids.has(node.attrs.id), false);
    ids.add(node.attrs.id);
    assert.ok((labelByFor.get(node.attrs.id) ?? "").length > 0);
  }

  // Full identifier values remain intact in read-only inputs
  const values = textInputs.map(({ node }) => node.attrs.value);
  assert.deepEqual(values, [
    NESTED_FOLDER,
    COMMIT_A,
    LONG_ADDRESS,
    FP_1,
    "npm:@example-org/beta-search-server-with-long-name@2.4.1",
    FP_2,
  ]);

  // Rendered HTML preserves full values and read-only attributes without inline styles
  assert.ok(html.includes(`value="${NESTED_FOLDER}"`));
  assert.ok(html.includes(`value="${LONG_ADDRESS}"`));
  assert.ok(html.includes(`value="${COMMIT_A}"`));
  assert.ok(html.includes(`value="${FP_1}"`));
  assert.ok(html.includes(`value="${FP_2}"`));
  assert.ok(!html.includes(" style="));
});

test("keeps provider and repo next to each skill and server next to each repeated tool", async () => {
  const result = await previewYaml(RICH_BELT_YAML);
  assert.equal(result.status, "preview");

  const view = importReviewWrappedIdentitiesView(result);
  const sections = collectElements(view.body)
    .filter(({ node }) => node.tag === "section")
    .filter(({ node }) =>
      String(node.attrs["aria-label"] ?? "").match(/^(Skill|Tool) \d+:/),
    )
    .map(({ node }) => node);

  assert.equal(sections.length, 3);

  const skillText = textOf(sections[0]);
  assert.match(skillText, /Skill 1: site-link-check/);
  assert.match(skillText, /Providerexample-org/);
  assert.match(
    skillText,
    /Repositorygithub\.com\/example-org\/very-long-skill-repository-name/,
  );

  // Repeated tool names stay distinguishable and paired with their own server and fingerprint
  const toolOneText = textOf(sections[1]);
  assert.match(toolOneText, /Tool 2: search_docs/);
  assert.match(toolOneText, /Serveralpha-server/);

  const toolTwoText = textOf(sections[2]);
  assert.match(toolTwoText, /Tool 3: search_docs/);
  assert.match(toolTwoText, /Serverbeta-server/);

  const toolOneInputs = collectElements([sections[1]])
    .filter(({ node }) => node.tag === "input")
    .map(({ node }) => node.attrs.value);
  const toolTwoInputs = collectElements([sections[2]])
    .filter(({ node }) => node.tag === "input")
    .map(({ node }) => node.attrs.value);

  assert.deepEqual(toolOneInputs, [LONG_ADDRESS, FP_1]);
  assert.deepEqual(toolTwoInputs, [
    "npm:@example-org/beta-search-server-with-long-name@2.4.1",
    FP_2,
  ]);
});

test("renders non-ASCII description and strips unsafe bidi controls from text and inputs", async () => {
  const result = await previewYaml(RICH_BELT_YAML);
  assert.equal(result.status, "preview");

  const withControls = {
    ...result,
    rows: [
      {
        ...result.rows[0],
        path: "skills/café/\u202eevil/résumé",
      },
      {
        kind: "tool",
        server: "docs-srv",
        tool: "lookup",
        address: "https://example.org/\u2066docs/café\u2069",
        fingerprint: FP_3,
      },
    ],
  };

  const view = importReviewWrappedIdentitiesView(withControls, {
    inputSize: 20,
  });
  assert.deepEqual(accessibilityProblems(view), []);

  const html = renderUpdate(view).main;
  assert.ok(html.includes("Café résumé"));
  assert.ok(html.includes("安全检查"));
  assert.ok(html.includes('dir="auto"'));
  assert.ok(!html.includes("\u202e"));
  assert.ok(!html.includes("\u2066"));
  assert.ok(!html.includes("\u2069"));

  const textInputs = collectElements(view.body)
    .filter(({ node }) => node.tag === "input" && node.attrs.type === "text")
    .map(({ node }) => node.attrs);
  assert.equal(textInputs[0].size, "20");
  assert.equal(textInputs[0].value, "skills/café/evil/résumé");
  assert.equal(textInputs[2].value, "https://example.org/docs/café");
});

test("handles tool with missing address as plain text without an empty input", async () => {
  const result = await previewYaml(RICH_BELT_YAML);
  assert.equal(result.status, "preview");

  const withoutAddress = {
    ...result,
    rows: [
      {
        kind: "tool",
        server: "local-server",
        tool: "check_local",
        address: null,
        fingerprint: FP_3,
      },
    ],
  };

  const view = importReviewWrappedIdentitiesView(withoutAddress);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderUpdate(view).main;
  assert.match(html, /Address not provided/);

  const textInputs = collectElements(view.body).filter(
    ({ node }) => node.tag === "input" && node.attrs.type === "text",
  );
  assert.equal(textInputs.length, 1);
  assert.equal(textInputs[0].node.attrs.value, FP_3);
});

test("handles invalid and failed import results without offering continue", async () => {
  const invalidResult = await previewYaml("format_version: 1\nname: bad\n");
  assert.equal(invalidResult.status, "invalid");

  const invalidView = importReviewWrappedIdentitiesView(invalidResult);
  assert.deepEqual(accessibilityProblems(invalidView), []);
  const invalidHtml = renderUpdate(invalidView).main;
  assert.match(invalidHtml, /Belt is invalid/);
  assert.ok(!invalidHtml.includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.ok(invalidHtml.includes(IMPORT_REVIEW_CANCEL_ACTION));

  const failedResult = {
    status: "failed",
    reason: "unreachable",
    message: "Offline fixture could not be read.",
  };
  const failedView = importReviewWrappedIdentitiesView(failedResult);
  assert.deepEqual(accessibilityProblems(failedView), []);
  const failedHtml = renderUpdate(failedView).main;
  assert.match(failedHtml, /Import failed/);
  assert.ok(!failedHtml.includes(IMPORT_REVIEW_CONTINUE_ACTION));

  const blocked = readImportReviewWrappedAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: ["any"] },
    invalidResult,
  );
  assert.equal(blocked.status, "refreshed");
  assert.equal(blocked.reason, "not-previewable");
});

test("preserves original preview binding and continue/cancel readers across replacement preview", async () => {
  const firstResult = await previewYaml(RICH_BELT_YAML);
  assert.equal(firstResult.status, "preview");

  const replacementYaml = RICH_BELT_YAML.replace(COMMIT_A, COMMIT_B);
  const replacementResult = await previewYaml(replacementYaml);
  assert.equal(replacementResult.status, "preview");

  const firstBinding = importPreviewBinding(firstResult);
  const replacementBinding = importPreviewBinding(replacementResult);
  assert.notEqual(firstBinding, replacementBinding);

  const view = importReviewWrappedIdentitiesView(firstResult);
  const forms = collectElements(view.body).filter(
    ({ node }) => node.tag === "form",
  );
  assert.equal(forms.length, 2);

  const continueHidden = collectElements([forms[0].node])
    .filter(({ node }) => node.tag === "input" && node.attrs.type === "hidden")
    .map(({ node }) => [node.attrs.name, node.attrs.value]);
  assert.deepEqual(continueHidden, [
    ["action", IMPORT_REVIEW_CONTINUE_ACTION],
    ["previewId", firstBinding],
  ]);

  // Existing reader accepts the binding from the wrapped view
  const allowed = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [firstBinding] },
    firstResult,
  );
  assert.equal(allowed.status, "continue");
  assert.equal(allowed.previewId, firstBinding);

  // Stale binding against replacement preview is refused and keeps stacked layout
  const refused = readImportReviewWrappedAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [firstBinding] },
    replacementResult,
  );
  assert.equal(refused.status, "refreshed");
  assert.equal(refused.reason, "invalid-preview-binding");
  assert.equal(
    collectElements(refused.view.body).some(({ node }) => node.tag === "table"),
    false,
  );
  assert.ok(renderUpdate(refused.view).main.includes(`value="${COMMIT_B}"`));

  // Matching binding for replacement preview succeeds
  const replacedContinue = readImportReviewWrappedAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [replacementBinding],
    },
    replacementResult,
  );
  assert.equal(replacedContinue.status, "continue");
  assert.equal(replacedContinue.previewId, replacementBinding);

  // Cancel reader works and preserves stacked layout
  const cancelled = readImportReviewWrappedAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    replacementResult,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.equal(
    collectElements(cancelled.view.body).some(
      ({ node }) => node.tag === "table",
    ),
    false,
  );
});
