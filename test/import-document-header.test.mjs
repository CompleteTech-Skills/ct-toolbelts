import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  importPreviewBinding,
  importReviewView,
  IMPORT_REVIEW_CONTINUE_ACTION,
  IMPORT_REVIEW_CANCEL_ACTION,
} from "../packages/picker/src/import-review-screen.ts";
import { importDocumentHeaderView } from "../packages/picker/src/import-document-header.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP1 = `sha256:${"1".repeat(64)}`;
const FP2 = `sha256:${"2".repeat(64)}`;
const FP3 = `sha256:${"3".repeat(64)}`;

function localFile(text) {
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
      throw new Error("local preview must not fetch");
    },
  };
}

async function preview(yaml) {
  return previewImport(
    { kind: "file", path: "synthetic.yaml" },
    localFile(yaml),
  );
}

function skill(name = "first-skill") {
  return `  - kind: skill\n    name: ${name}\n    repo: github.com/example-org/skills\n    path: skills/${name}\n    commit: ${COMMIT}`;
}

function server(name, tools) {
  return `  - kind: tool\n    server: ${name}\n    package: npm:@example-org/${name}@1.0.0\n    tools:\n${tools.map(([tool, fp]) => `      - name: ${tool}\n        fingerprint: ${fp}`).join("\n")}`;
}

function belt(version, items, formatVersion = 1) {
  return `format_version: ${formatVersion}\nname: shared-belt\nversion: ${version}\nitems:\n${items.join("\n")}`;
}

function composed(result) {
  assert.equal(result.status, "preview");
  return importDocumentHeaderView(
    result,
    importReviewView(result, { previewId: "bound-preview" }),
  );
}

test("distinguishes same-name documents by belt version and shows format version", async () => {
  const first = await preview(belt("1.0.0", [skill()]));
  const second = await preview(belt("2.0.0+build.7", [skill()]));
  assert.equal(first.status, "preview");
  assert.equal(second.status, "preview");
  assert.deepEqual(first.rows, second.rows);

  for (const [result, version] of [
    [first, "1.0.0"],
    [second, "2.0.0+build.7"],
  ]) {
    const view = composed(result);
    const page = renderPage(view);
    const update = renderUpdate(view);
    for (const output of [page, update.main]) {
      assert.match(output, /Document/);
      assert.match(output, new RegExp(version.replaceAll("+", "\\+")));
      assert.match(output, /Document format version/);
      assert.match(output, /Skills<\/dt><dd>1/);
      assert.match(output, /Server entries<\/dt><dd>0/);
      assert.match(output, /Tools<\/dt><dd>0/);
      assert.match(output, /first-skill/);
      assert.match(output, /name="previewId" value="bound-preview"/);
      assert.match(
        output,
        new RegExp(`value="${IMPORT_REVIEW_CONTINUE_ACTION}"`),
      );
      assert.match(
        output,
        new RegExp(`value="${IMPORT_REVIEW_CANCEL_ACTION}"`),
      );
    }
    assert.match(update.announcement ?? "", /Preview ready for shared-belt/);
  }
  assert.notEqual(importPreviewBinding(first), importPreviewBinding(second));
});

test("counts server entries once and every tool, with skill-only counts supported", async () => {
  const withTools = await preview(
    belt("1.0.0", [
      skill(),
      server("site-tools", [
        ["check_links", FP1],
        ["check_headers", FP2],
      ]),
      server("docs-tools", [["search_docs", FP3]]),
    ]),
  );
  const skillsOnly = await preview(belt("1.0.0", [skill("solo-skill")]));

  for (const [result, expected] of [
    [
      withTools,
      ["Skills<\/dt><dd>1", "Server entries<\/dt><dd>2", "Tools<\/dt><dd>3"],
    ],
    [
      skillsOnly,
      ["Skills<\/dt><dd>1", "Server entries<\/dt><dd>0", "Tools<\/dt><dd>0"],
    ],
  ]) {
    const view = composed(result);
    const page = renderPage(view);
    const update = renderUpdate(view);
    for (const output of [page, update.main]) {
      for (const expression of expected)
        assert.match(output, new RegExp(expression));
    }
  }
  const page = renderPage(composed(withTools));
  assert.match(page, /check_links/);
  assert.match(page, /check_headers/);
  assert.match(page, /search_docs/);
});
