import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CONTINUE_ACTION,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_PACKAGE = "npm:@example-org/site-tools@1.2.3";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

let source = [
  "format_version: 1",
  "name: diagnostic-parity",
  "version: 1.0.0",
  "description: Synthetic mixed belt for import diagnostics.",
  "items:",
  "  - kind: skill",
  "    name: site-check",
  "    repo: github.com/example-org/sample-skills",
  "    path: skills/site-check",
  "    commit: bad-pin",
  "  - kind: tool",
  "    server: site-tools",
  "    package: npm:@example-org/site-tools@1.x",
  "    tools:",
  "      - name: check_links",
  `        fingerprint: ${VALID_FINGERPRINT}`,
  "  - kind: plugin",
  "    name: unsupported",
  "    repo: github.com/example-org/unsupported",
  "    path: skills/unsupported",
  `    commit: ${VALID_COMMIT}`,
  "",
].join("\n");

const filePath = "/synthetic/diagnostic-parity.yaml";
let openCalls = 0;
let fetchCalls = 0;
const deps = {
  async openFile(path) {
    assert.equal(path, filePath);
    openCalls++;
    const bytes = new TextEncoder().encode(source);
    return {
      isFile: true,
      chunks: (async function* () {
        yield bytes;
      })(),
    };
  },
  async fetch() {
    fetchCalls++;
    throw new Error("local preview must not fetch");
  },
};

async function preview() {
  return previewImport({ kind: "file", path: filePath }, deps);
}

function sourceLine(text, fragment) {
  const index = text
    .split(/\r\n|\n|\r/)
    .findIndex((line) => line.includes(fragment));
  assert.notEqual(index, -1, `missing source fragment ${fragment}`);
  return index + 1;
}

function assertDiagnosticParity(result, expected) {
  assert.equal(result.status, "invalid");
  assert.deepEqual(
    result.problems.map(({ field }) => field),
    expected.map(({ field }) => field),
  );

  const html = renderPage(importReviewView(result));
  assert.match(html, /Belt is invalid/);
  assert.doesNotMatch(html, new RegExp(IMPORT_REVIEW_CONTINUE_ACTION));
  for (const item of expected) {
    const problem = result.problems.find(({ field }) => field === item.field);
    assert.ok(problem, `missing reader diagnostic for ${item.field}`);
    assert.equal(problem.line, sourceLine(source, item.source));
    assert.match(problem.message, item.message);
    assert.match(problem.fix, item.fix);
    assert.ok(html.includes(`<dt>Line</dt><dd>${problem.line}</dd>`));
    assert.ok(
      html.includes(`<dt>Field</dt><dd><code>${problem.field}</code></dd>`),
    );
    assert.ok(html.includes(`<dt>Message</dt><dd>${problem.message}</dd>`));
    assert.ok(html.includes(`<dt>Fix</dt><dd>${problem.fix}</dd>`));
  }
  return html;
}

test("local import diagnostics stay in sync with the picker through successive repairs", async () => {
  const first = await preview();
  assertDiagnosticParity(first, [
    {
      field: "items[0].commit",
      source: "commit: bad-pin",
      message: /does not match the belt format/i,
      fix: /full commit ID of 40 or 64 lowercase hexadecimal/i,
    },
    {
      field: "items[1].package",
      source: "package: npm:@example-org/site-tools@1.x",
      message: /does not match the belt format/i,
      fix: /documented belt format/i,
    },
    {
      field: "items[2].kind",
      source: "kind: plugin",
      message: /unknown or invalid/i,
      fix: /valid skill or tool server item/i,
    },
  ]);
  const denied = readImportReviewAction(
    { action: [IMPORT_REVIEW_CONTINUE_ACTION] },
    first,
  );
  assert.equal(denied.status, "refreshed");
  assert.equal(denied.reason, "not-previewable");

  // Fix the pin, insert a comment before later items, and change to CRLF.
  source = source
    .replace("commit: bad-pin", `commit: ${VALID_COMMIT}`)
    .replace(
      "  - kind: tool",
      "  # tools used by the synthetic belt\n  - kind: tool",
    )
    .replaceAll("\n", "\r\n");
  const second = await preview();
  assertDiagnosticParity(second, [
    {
      field: "items[1].package",
      source: "package: npm:@example-org/site-tools@1.x",
      message: /does not match the belt format/i,
      fix: /documented belt format/i,
    },
    {
      field: "items[2].kind",
      source: "kind: plugin",
      message: /unknown or invalid/i,
      fix: /valid skill or tool server item/i,
    },
  ]);

  // Fix the exact tool package version and switch line endings back to LF.
  source = source
    .replace("npm:@example-org/site-tools@1.x", VALID_PACKAGE)
    .replaceAll("\r\n", "\n");
  const third = await preview();
  assertDiagnosticParity(third, [
    {
      field: "items[2].kind",
      source: "kind: plugin",
      message: /unknown or invalid/i,
      fix: /valid skill or tool server item/i,
    },
  ]);

  // Correct the unsupported kind and verify a clean item preview is actionable.
  source = source.replace("kind: plugin", "kind: skill");
  const final = await preview();
  assert.equal(final.status, "preview");
  assert.equal(final.problems, undefined);
  assert.equal(final.rows.length, 3);
  const finalHtml = renderPage(importReviewView(final));
  assert.match(finalHtml, /Preview items \(3\)/);
  assert.match(finalHtml, /Continue to review/);
  assert.doesNotMatch(finalHtml, /bad-pin|1\.x|plugin|Belt is invalid/);
  assert.equal(openCalls, 4);
  assert.equal(fetchCalls, 0);
});
