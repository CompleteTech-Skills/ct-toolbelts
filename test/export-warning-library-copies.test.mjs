import assert from "node:assert/strict";
import test from "node:test";
import {
  reviewExportWarningsForLibraryCopies,
  renderExportWarningLibraryCopies,
} from "../packages/picker/src/export-warning-library-copies.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT = "a".repeat(40);
const FP = `sha256:${"b".repeat(64)}`;

function entry(origin, items) {
  return {
    status: "present",
    id: `${origin}-id`,
    origin,
    name: "same-belt",
    version: "1.0.0",
    storedAt: `${origin}-time`,
    text: "synthetic",
    belt: { format_version: 1, name: "same-belt", version: "1.0.0", items },
  };
}

function comparison(saved, imported) {
  return {
    name: "same-belt",
    status: "different",
    sameText: false,
    sameVersion: true,
    formattingOnly: false,
    saved,
    imported,
    differences: [],
    summary: "Saved and imported copies differ.",
  };
}

const privateSkill = {
  kind: "skill",
  name: "mirror",
  repo: "github.com/example/private",
  path: "private-folder",
  commit: COMMIT,
};
const addresslessServer = {
  kind: "tool",
  server: "local-tools",
  tools: [{ name: "same_tool", fingerprint: FP }],
};
const portableServer = {
  kind: "tool",
  server: "portable-tools",
  package: "npm:@example/tools@1.0.0",
  tools: [{ name: "same_tool", fingerprint: FP }],
};

test("reviews each matching copy separately and renders selected origin first", () => {
  const copies = comparison(
    entry("saved", [privateSkill, portableServer]),
    entry("imported", [addresslessServer, portableServer]),
  );
  const result = reviewExportWarningsForLibraryCopies(copies, "saved", {
    [privateSkill.repo]: "private",
  });

  assert.equal(result.status, "reviewed");
  assert.equal(result.selectedOrigin, "saved");
  assert.deepEqual(
    result.selected.warnings.map((warning) => warning.code),
    ["private_repository_skill"],
  );
  assert.deepEqual(
    result.other.warnings.map((warning) => warning.code),
    ["non_portable_server_origin"],
  );
  assert.equal(result.selected.entryId, "saved-id");
  assert.equal(result.other.entryId, "imported-id");
  assert.equal(result.exported, false);
  assert.equal(result.readOnly, true);

  const html = renderPage(renderExportWarningLibraryCopies(result));
  assert.ok(
    html.toLowerCase().indexOf("selected saved copy") <
      html.toLowerCase().indexOf("other imported copy"),
  );
  assert.match(html, /private-folder/);
  assert.match(html, /Other imported copy: same-belt 1\.0\.0/);
  assert.match(html, /only to this copy/i);
  assert.match(html, /local-tools/);
  assert.doesNotMatch(html, /shared warning|warnings are shared/i);
  assert.doesNotMatch(html, /<form|<input|<button|<select|<a\b/i);
});

test("reversing selection reverses warning ownership without combining warning lists", () => {
  const copies = comparison(
    entry("saved", [privateSkill, portableServer]),
    entry("imported", [addresslessServer, portableServer]),
  );
  const result = reviewExportWarningsForLibraryCopies(copies, "imported", {
    [privateSkill.repo]: "private",
  });

  assert.equal(result.selectedOrigin, "imported");
  assert.deepEqual(
    result.selected.warnings.map((warning) => warning.code),
    ["non_portable_server_origin"],
  );
  assert.deepEqual(
    result.other.warnings.map((warning) => warning.code),
    ["private_repository_skill"],
  );
  const html = renderPage(renderExportWarningLibraryCopies(result));
  assert.ok(
    html.toLowerCase().indexOf("selected imported copy") <
      html.toLowerCase().indexOf("other saved copy"),
  );
  assert.match(html, /Other saved copy: same-belt 1\.0\.0/);
  assert.match(html, /only to this copy/i);
  assert.match(html, /same_tool/);
});

test("keeps unknown visibility as a warning on its own copy", () => {
  const unknownSkill = { ...privateSkill, repo: "github.com/example/unknown" };
  const copies = comparison(
    entry("saved", [unknownSkill]),
    entry("imported", [portableServer]),
  );
  const result = reviewExportWarningsForLibraryCopies(copies, "saved", {});

  assert.equal(
    result.selected.warnings[0].code,
    "unknown_repository_visibility",
  );
  assert.equal(result.other.warnings.length, 0);
  const html = renderPage(renderExportWarningLibraryCopies(result));
  assert.match(html, /unknown visibility/i);
  assert.match(html, /No warnings in the other imported copy/);
});
