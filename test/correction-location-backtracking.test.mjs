import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { createBeltFieldLocationReview } from "../packages/picker/src/belt-field-location-review.ts";
import { createCorrectionLocationBacktracking } from "../packages/picker/src/correction-location-backtracking.ts";

const validCommit = "0123456789abcdef0123456789abcdef01234567";

function belt(items) {
  return [
    "format_version: 1",
    "name: backtracking-test",
    'version: "1.0.0"',
    'description: "Review corrections."',
    "items:",
    ...items,
  ].join("\n");
}

function skill(name, commit = validCommit) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
  ];
}

test("keeps the selected problem snapshot among two errors on one line", () => {
  const text = [
    "format_version: 1",
    "name: backtracking-test",
    'version: "1.0.0"',
    'description: "Review corrections."',
    'items: [{kind: tool, server: alpha, package: npm:@example-org/alpha@1.0.0, tools: [{name: "bad tool", fingerprint: short}]}]',
  ].join("\n");
  const review = createBeltFieldLocationReview(text, "portable", 5, 1);
  const backtracking = createCorrectionLocationBacktracking(review);
  const state = backtracking.state();
  assert.equal(state.snapshot.field, "items[0].tools[0].fingerprint");
  assert.equal(state.snapshot.line, 5);
  assert.equal(state.current.field, "items[0].tools[0].fingerprint");
  assert.match(renderPage(backtracking.view()), /fingerprint/);
});

test("reconciles a moved item and renders its current field location", () => {
  const before = belt([...skill("broken", "short"), ...skill("healthy")]);
  const after = belt([...skill("healthy"), ...skill("broken", "short")]);
  const backtracking = createCorrectionLocationBacktracking(
    createBeltFieldLocationReview(before, "portable", 9, 0),
  );
  const state = backtracking.update(after);
  assert.equal(state.status, "moved");
  assert.equal(state.current.field, "items[1].commit");
  assert.equal(state.current.line, 15);
  assert.ok(state.tracking);
  const html = renderPage(backtracking.view());
  assert.match(html, /items\[1\]\.commit/);
  assert.match(html, /line 15/);
});

test("reports an intervening syntax error and offers its current location", () => {
  const before = belt([
    ...skill("broken", "short"),
    ...skill("other", "also-short"),
  ]);
  const backtracking = createCorrectionLocationBacktracking(
    createBeltFieldLocationReview(before, "portable", 9, 0),
  );
  const broken = before.replace(
    'description: "Review corrections."',
    'description: "unterminated',
  );
  const state = backtracking.update(broken);
  assert.equal(state.documentWide, false);
  assert.equal(state.current.field, "description");
  assert.equal(state.current.line, 4);
  assert.match(renderPage(backtracking.view()), /description/);
});

test("shows the selected problem as resolved when the document is corrected", () => {
  const before = belt([...skill("broken", "short")]);
  const backtracking = createCorrectionLocationBacktracking(
    createBeltFieldLocationReview(before, "portable", 9, 0),
  );
  const after = belt([...skill("broken")]);
  const state = backtracking.update(after);
  assert.equal(state.status, "valid");
  assert.equal(state.current, null);
  assert.equal(state.snapshot.field, "items[0].commit");
  assert.match(state.explanation, /resolved/i);
  assert.match(renderPage(backtracking.view()), /reread successfully/);
});

test("shows a current remaining choice when the selected problem disappears", () => {
  const before = [
    "format_version: 1",
    "name: backtracking-test",
    'version: "1.0.0"',
    'description: "Review corrections."',
    'items: [{kind: tool, server: alpha, package: npm:@example-org/alpha@1.0.0, tools: [{name: "bad tool", fingerprint: short}]}]',
  ].join("\n");
  const review = createBeltFieldLocationReview(before, "portable", 5, 1);
  const backtracking = createCorrectionLocationBacktracking(review);
  const after = before.replace(
    "fingerprint: short",
    `fingerprint: sha256:${"a".repeat(64)}`,
  );
  const state = backtracking.update(after);
  assert.equal(state.status, "next");
  assert.equal(state.current.field, "items[0].tools[0].name");
  assert.match(state.explanation, /disappeared/i);
  const html = renderPage(backtracking.view());
  assert.match(html, /items\[0\]\.tools\[0\]\.name/);
  assert.match(html, /line 5/);
});
