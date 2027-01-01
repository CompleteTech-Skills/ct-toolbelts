import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  compareToolEnumChanges,
  toolEnumChangesSection,
} from "../packages/picker/src/notice-tool-enum-changes.ts";
import { toolSchemaComparisonSection } from "../packages/picker/src/notice-tool-schema-comparison.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const formats = (second) => ({ type: "string", enum: ["csv", second] });

async function version(properties, required = [], extra = {}) {
  const definition = {
    name: "export_report",
    inputSchema: { type: "object", properties, required, ...extra },
  };
  return { definition, fingerprint: await toolFingerprint(definition) };
}

const original = await version({
  format: formats("json"),
  previewFormat: formats("json"),
});
const revised = await version(
  { format: formats("pdf"), previewFormat: formats("json") },
  ["format"],
);
const replaced = await version(
  { format: formats("pdf"), summaryFormat: formats("json") },
  ["format", "summaryFormat"],
);
const restored = await version({
  format: formats("json"),
  previewFormat: formats("json"),
});

function updateDecision(
  previousVersion,
  currentVersion,
  setting = "one-time-plus-updates",
) {
  const scope = {
    scope: "belt",
    scopeId: "reporting",
    itemId: "reports/export_report",
    setting,
  };
  return decideApproval({
    ...scope,
    operation: "load",
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: {
      ...scope,
      valid: true,
      operations: ["load"],
      approvedVersion: previousVersion,
    },
  });
}

function changedTool(before, after) {
  return {
    kind: "tool",
    name: "export_report",
    server: "reports",
    previousFingerprint: before.fingerprint,
    currentFingerprint: after.fingerprint,
    changedFields: ["inputSchema"],
  };
}

function rows(html) {
  return Array.from(html.matchAll(/<li>(.*?)<\/li>/gs), ([, row]) => row);
}

function compact(fingerprint) {
  return fingerprint.slice(0, "sha256:".length + 12);
}

async function compare(
  before,
  after,
  comparison,
  definitions = [before.definition, after.definition],
) {
  const previousVersion = before.fingerprint;
  const currentVersion = after.fingerprint;
  const decision = updateDecision(previousVersion, currentVersion);
  assert.equal(decision.outcome, "soft-warning");
  assert.equal(decision.requiresHumanApproval, false);
  const base = createUpdateNotice(decision, changedTool(before, after));
  assert.equal(base.changesUrl, null);
  assert.equal(
    base.text,
    `export_report on server reports changed from ${compact(previousVersion)} to ${compact(currentVersion)}. Changed fields: inputSchema.`,
  );

  // Tool notices have no built-in link. Supply one only when available.
  const changesUrl = comparison
    ? `https://example.org/changes/${comparison}`
    : null;
  const notice = Object.freeze({ ...base, changesUrl });
  const inputs = [notice, ...definitions];
  const snapshot = structuredClone(inputs);
  const result = await compareToolEnumChanges(...inputs);
  const focused = renderNodes([await toolEnumChangesSection(...inputs)]);
  const schema = renderNodes([await toolSchemaComparisonSection(...inputs)]);
  const summary = renderNodes([updateNoticesSection([notice])]);
  assert.deepEqual(inputs, snapshot);

  assert.equal(result.name, "export_report");
  assert.equal(result.server, "reports");
  assert.equal(result.previousVersion, previousVersion);
  assert.equal(result.currentVersion, currentVersion);
  assert.equal(result.changesUrl, changesUrl);
  assert.deepEqual(result.changedFields, ["inputSchema"]);
  for (const html of [summary, focused]) {
    assert.match(html, /<h3>tool: export_report on server reports<\/h3>/);
    assert.ok(
      html.includes(
        `Previous version: <code>${previousVersion}</code>; current version: <code>${currentVersion}</code>`,
      ),
    );
    assert.deepEqual(
      Array.from(
        html.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>(.*?)<\/a>/gs),
        ([, href, text]) => [href, text],
      ),
      changesUrl ? [[changesUrl, "Compare versions"]] : [],
    );
  }
  if (rows(schema).length) assert.match(schema, /<h4>Input changes<\/h4>/);
  assert.match(summary, /<li><code>inputSchema<\/code><\/li>/);
  assert.doesNotMatch(summary + focused + schema, /<(?:form|button|input)\b/);
  return { result, focused, schema };
}

function assertChoices({ result, focused }, added, removed) {
  assert.equal(result.status, "detailed");
  assert.deepEqual(result.properties, [
    { name: "format", added: [added], removed: [removed] },
  ]);
  assert.match(focused, /<h4>Allowed choices changed<\/h4>/);
  assert.deepEqual(rows(focused), [
    `<strong>format</strong><p>Added choices: &quot;${added}&quot; (string).</p><p>Removed choices: &quot;${removed}&quot; (string).</p>`,
  ]);
}

function assertFallback({ result, focused }, reason) {
  assert.equal(result.status, "fallback");
  assert.equal(result.reason, reason);
  assert.deepEqual(result.properties, []);
  assert.match(focused, /Changed fields: inputSchema\./);
  assert.doesNotMatch(
    focused,
    /Allowed choices|Added choices|Removed choices|<li>/,
  );
}

test("format gains and loses the right choices as it becomes required and then optional again", async () => {
  assert.equal(restored.fingerprint, original.fingerprint);
  const forward = await compare(original, revised, "original...revised");
  assertChoices(forward, "pdf", "json");
  assert.deepEqual(rows(forward.schema), [
    "Now required: format.",
    "Changed definition: format.",
  ]);

  const reverse = await compare(revised, restored, "revised...original");
  assertChoices(reverse, "json", "pdf");
  assert.deepEqual(rows(reverse.schema), [
    "Now optional: format.",
    "Changed definition: format.",
  ]);
});

test("the schema separates an optional field removal from a required addition with the same choices", async () => {
  const removed = await version({ format: formats("pdf") }, ["format"]);
  const removal = await compare(revised, removed, "revised...removed");
  assertFallback(removal, "enum property was added or removed");
  assert.deepEqual(rows(removal.schema), ["Removed: previewFormat."]);

  const addition = await compare(removed, replaced, "removed...replaced");
  assertFallback(addition, "enum property was added or removed");
  assert.deepEqual(rows(addition.schema), [
    "Added: summaryFormat.",
    "Added required: summaryFormat.",
  ]);

  const reversal = await compare(replaced, restored, "replaced...original");
  assertFallback(reversal, "enum property was added or removed");
  assert.deepEqual(rows(reversal.schema), [
    "Added: previewFormat.",
    "Removed: summaryFormat.",
    "Now optional: format.",
    "Changed definition: format.",
  ]);
});

test("a combined update keeps all schema rows without showing a partial enum comparison", async () => {
  const update = await compare(original, replaced, "original...replaced");
  assertFallback(update, "enum property was added or removed");
  assert.deepEqual(rows(update.schema), [
    "Added: summaryFormat.",
    "Added required: summaryFormat.",
    "Removed: previewFormat.",
    "Now required: format.",
    "Changed definition: format.",
  ]);
});

test("an unsupported schema retains the linked warning and both field summaries", async () => {
  const unsupported = await version(
    revised.definition.inputSchema.properties,
    ["format"],
    { additionalProperties: false },
  );
  const update = await compare(original, unsupported, "original...unsupported");
  assertFallback(update, "unsupported input schema shape");
  assert.equal(update.schema, "<p>Changed fields: inputSchema.</p>");
});

test("forward definitions cannot supply details for the reverse warning", async () => {
  const reverse = await compare(revised, restored, "revised...original", [
    original.definition,
    revised.definition,
  ]);
  assertFallback(reverse, "definition does not match notice version");
  assert.equal(reverse.schema, "<p>Changed fields: inputSchema.</p>");
});

test("a requirement change alone has no choice details or invented link", async () => {
  const required = await version(original.definition.inputSchema.properties, [
    "format",
  ]);
  const update = await compare(original, required);
  assertFallback(update, "no changed enum choices found");
  assert.deepEqual(rows(update.schema), ["Now required: format."]);
});

test("one-time approval does not present the changed tool as a covered update", () => {
  const decision = updateDecision(
    original.fingerprint,
    revised.fingerprint,
    "one-time",
  );
  assert.equal(decision.outcome, "approval-required");
  assert.equal(
    createUpdateNotice(decision, changedTool(original, revised)),
    null,
  );
});
