import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { toolInputRangeChangesSection } from "../packages/picker/src/notice-input-range-changes.ts";
import {
  compareToolEnumChanges,
  toolEnumChangesSection,
} from "../packages/picker/src/notice-tool-enum-changes.ts";

const SOFT_WARNING_DECISION = Object.freeze({
  outcome: "soft-warning",
  reason: "approved tool definition changed",
  requiresHumanApproval: false,
});

function freezeDeep(value) {
  if (value === null || typeof value !== "object") return value;
  for (const child of Object.values(value)) {
    freezeDeep(child);
  }
  return Object.freeze(value);
}

function makeToolDefinition(modeChoices, minLimit, maxLimit) {
  return freezeDeep({
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: [...modeChoices] },
        limit: { type: "integer", minimum: minLimit, maximum: maxLimit },
      },
    },
  });
}

function makeSoftWarningNotice(
  server,
  previousFingerprint,
  currentFingerprint,
  { changedFields = ["inputSchema"], changesUrl = null } = {},
) {
  const base = createUpdateNotice(SOFT_WARNING_DECISION, {
    kind: "tool",
    name: "lookup",
    server,
    previousFingerprint,
    currentFingerprint,
    changedFields,
  });
  assert.ok(base !== null);
  return Object.freeze({
    ...base,
    changesUrl,
  });
}

function plainText(node) {
  if (node === null || node === undefined) return "";
  if (typeof node === "string") return node;
  return node.children.map(plainText).join(" ");
}

function collectLinks(node, out = []) {
  if (node === null || node === undefined || typeof node === "string") {
    return out;
  }
  if (node.tag === "a" && typeof node.attrs.href === "string") {
    out.push({ href: node.attrs.href, text: plainText(node) });
  }
  for (const child of node.children) {
    collectLinks(child, out);
  }
  return out;
}

async function buildSequence() {
  const v0 = makeToolDefinition(["fast", "deep", "audit"], 10, 50);
  const v1 = makeToolDefinition(["fast", "deep"], 1, 100);
  const v2 = makeToolDefinition(["fast", "deep", "audit"], 1, 100);
  const v3 = makeToolDefinition(["fast", "deep", "audit"], 10, 50);

  const [fp0, fp1, fp2, fp3] = await Promise.all([
    toolFingerprint(v0),
    toolFingerprint(v1),
    toolFingerprint(v2),
    toolFingerprint(v3),
  ]);

  return { v0, v1, v2, v3, fp0, fp1, fp2, fp3 };
}

test("adjacent soft warnings track removal/widening, choice restore, and range restore without repeating earlier changes", async () => {
  const { v0, v1, v2, v3, fp0, fp1, fp2, fp3 } = await buildSequence();
  assert.equal(fp3, fp0);
  assert.notEqual(fp0, fp1);
  assert.notEqual(fp1, fp2);
  assert.notEqual(fp2, fp3);

  const url01 = "https://example.com/changes/alpha/lookup/v0...v1";
  const url12 = "https://example.com/changes/alpha/lookup/v1...v2";
  const url23 = "https://example.com/changes/alpha/lookup/v2...v3";

  const n01 = makeSoftWarningNotice("alpha", fp0, fp1, { changesUrl: url01 });
  const n12 = makeSoftWarningNotice("alpha", fp1, fp2, { changesUrl: url12 });
  const n23 = makeSoftWarningNotice("alpha", fp2, fp3, { changesUrl: url23 });

  // Step 1: v0 -> v1 removes "audit" and widens limit from 10..50 to 1..100.
  const enum01 = await compareToolEnumChanges(n01, v0, v1);
  assert.equal(enum01.status, "detailed");
  assert.equal(enum01.name, "lookup");
  assert.equal(enum01.server, "alpha");
  assert.equal(enum01.previousVersion, fp0);
  assert.equal(enum01.currentVersion, fp1);
  assert.equal(enum01.changesUrl, url01);
  assert.deepEqual(enum01.properties, [
    { name: "mode", added: [], removed: ["audit"] },
  ]);

  const enumSection01 = await toolEnumChangesSection(n01, v0, v1);
  const enumText01 = plainText(enumSection01);
  assert.match(enumText01, /tool: lookup on server alpha/);
  assert.ok(enumText01.includes(fp0));
  assert.ok(enumText01.includes(fp1));
  assert.match(enumText01, /Removed choices: "audit"/);
  assert.doesNotMatch(enumText01, /Added choices/);
  assert.deepEqual(collectLinks(enumSection01), [
    { href: url01, text: "Compare versions" },
  ]);

  const rangeSection01 = await toolInputRangeChangesSection(n01, v0, v1);
  const rangeText01 = plainText(rangeSection01);
  assert.match(rangeText01, /Input range changes/);
  assert.match(
    rangeText01,
    /limit: minimum 10 \(inclusive\) -> 1 \(inclusive\); maximum 50 \(inclusive\) -> 100 \(inclusive\)/,
  );
  assert.deepEqual(collectLinks(rangeSection01), [
    { href: url01, text: "View changes" },
  ]);

  // Step 2: v1 -> v2 restores only the choice "audit"; range stays 1..100.
  const enum12 = await compareToolEnumChanges(n12, v1, v2);
  assert.equal(enum12.status, "detailed");
  assert.equal(enum12.name, "lookup");
  assert.equal(enum12.server, "alpha");
  assert.equal(enum12.previousVersion, fp1);
  assert.equal(enum12.currentVersion, fp2);
  assert.equal(enum12.changesUrl, url12);
  assert.deepEqual(enum12.properties, [
    { name: "mode", added: ["audit"], removed: [] },
  ]);

  const enumSection12 = await toolEnumChangesSection(n12, v1, v2);
  const enumText12 = plainText(enumSection12);
  assert.match(enumText12, /tool: lookup on server alpha/);
  assert.ok(enumText12.includes(fp1));
  assert.ok(enumText12.includes(fp2));
  assert.match(enumText12, /Added choices: "audit"/);
  assert.doesNotMatch(enumText12, /Removed choices/);
  assert.deepEqual(collectLinks(enumSection12), [
    { href: url12, text: "Compare versions" },
  ]);

  const rangeSection12 = await toolInputRangeChangesSection(n12, v1, v2);
  const rangeText12 = plainText(rangeSection12);
  assert.match(rangeText12, /lookup on server alpha/);
  assert.match(rangeText12, /Changed fields: inputSchema\./);
  assert.doesNotMatch(rangeText12, /Input range changes/);
  assert.doesNotMatch(rangeText12, /10 \(inclusive\) -> 1 \(inclusive\)/);
  assert.doesNotMatch(rangeText12, /50 \(inclusive\) -> 100 \(inclusive\)/);
  assert.deepEqual(collectLinks(rangeSection12), [
    { href: url12, text: "View changes" },
  ]);

  // Step 3: v2 -> v3 restores the range 1..100 -> 10..50; choices stay complete.
  const enum23 = await compareToolEnumChanges(n23, v2, v3);
  assert.equal(enum23.status, "fallback");
  assert.equal(enum23.name, "lookup");
  assert.equal(enum23.server, "alpha");
  assert.equal(enum23.previousVersion, fp2);
  assert.equal(enum23.currentVersion, fp3);
  assert.equal(enum23.changesUrl, url23);
  assert.deepEqual(enum23.properties, []);

  const enumSection23 = await toolEnumChangesSection(n23, v2, v3);
  const enumText23 = plainText(enumSection23);
  assert.match(enumText23, /tool: lookup on server alpha/);
  assert.ok(enumText23.includes(fp2));
  assert.ok(enumText23.includes(fp3));
  assert.match(enumText23, /Changed fields: inputSchema\./);
  assert.doesNotMatch(enumText23, /Added choices/);
  assert.doesNotMatch(enumText23, /Removed choices/);
  assert.doesNotMatch(enumText23, /"audit"/);
  assert.deepEqual(collectLinks(enumSection23), [
    { href: url23, text: "Compare versions" },
  ]);

  const rangeSection23 = await toolInputRangeChangesSection(n23, v2, v3);
  const rangeText23 = plainText(rangeSection23);
  assert.match(rangeText23, /Input range changes/);
  assert.match(
    rangeText23,
    /limit: minimum 1 \(inclusive\) -> 10 \(inclusive\); maximum 100 \(inclusive\) -> 50 \(inclusive\)/,
  );
  assert.doesNotMatch(rangeText23, /10 \(inclusive\) -> 1 \(inclusive\)/);
  assert.doesNotMatch(rangeText23, /50 \(inclusive\) -> 100 \(inclusive\)/);
  assert.deepEqual(collectLinks(rangeSection23), [
    { href: url23, text: "View changes" },
  ]);
});

test("rejects stale definitions from earlier steps instead of reporting prior changes as current", async () => {
  const { v0, v1, v2, v3, fp1, fp2, fp3 } = await buildSequence();
  const url12 = "https://example.com/changes/alpha/lookup/v1...v2";
  const url23 = "https://example.com/changes/alpha/lookup/v2...v3";

  const n12 = makeSoftWarningNotice("alpha", fp1, fp2, { changesUrl: url12 });
  const staleEnum12 = await compareToolEnumChanges(n12, v0, v2);
  assert.equal(staleEnum12.status, "fallback");
  assert.deepEqual(staleEnum12.properties, []);
  const staleEnumText12 = plainText(await toolEnumChangesSection(n12, v0, v2));
  assert.doesNotMatch(staleEnumText12, /Added choices|Removed choices/);

  const staleRange12 = await toolInputRangeChangesSection(n12, v0, v2);
  const staleRangeText12 = plainText(staleRange12);
  assert.match(staleRangeText12, /lookup on server alpha/);
  assert.doesNotMatch(staleRangeText12, /Input range changes/);
  assert.doesNotMatch(staleRangeText12, /10 \(inclusive\) -> 1 \(inclusive\)/);
  assert.deepEqual(collectLinks(staleRange12), [
    { href: url12, text: "View changes" },
  ]);

  const n23 = makeSoftWarningNotice("alpha", fp2, fp3, { changesUrl: url23 });
  const staleEnum23 = await compareToolEnumChanges(n23, v1, v3);
  assert.equal(staleEnum23.status, "fallback");
  assert.deepEqual(staleEnum23.properties, []);
  const staleRange23 = await toolInputRangeChangesSection(n23, v0, v3);
  assert.doesNotMatch(plainText(staleRange23), /Input range changes/);
  assert.deepEqual(collectLinks(staleRange23), [
    { href: url23, text: "View changes" },
  ]);
});

test("handles an unavailable comparison while keeping identity, versions, and link", async () => {
  const { v0, v1, fp0, fp1 } = await buildSequence();
  const unavailableUrl = "https://example.com/changes/alpha/lookup/unavailable";
  const unavailableNotice = makeSoftWarningNotice("alpha", fp0, fp1, {
    changedFields: [],
    changesUrl: unavailableUrl,
  });

  const enumResult = await compareToolEnumChanges(unavailableNotice, v0, v1);
  assert.equal(enumResult.status, "fallback");
  assert.equal(enumResult.name, "lookup");
  assert.equal(enumResult.server, "alpha");
  assert.equal(enumResult.previousVersion, fp0);
  assert.equal(enumResult.currentVersion, fp1);
  assert.equal(enumResult.changesUrl, unavailableUrl);
  assert.deepEqual(enumResult.properties, []);

  const enumSection = await toolEnumChangesSection(
    unavailableNotice,
    null,
    null,
  );
  const enumText = plainText(enumSection);
  assert.match(enumText, /tool: lookup on server alpha/);
  assert.ok(enumText.includes(fp0));
  assert.ok(enumText.includes(fp1));
  assert.match(enumText, /No comparison is available\./);
  assert.doesNotMatch(enumText, /Added choices|Removed choices|"audit"/);
  assert.deepEqual(collectLinks(enumSection), [
    { href: unavailableUrl, text: "Compare versions" },
  ]);

  const rangeSection = await toolInputRangeChangesSection(
    unavailableNotice,
    null,
    null,
  );
  const rangeText = plainText(rangeSection);
  assert.match(rangeText, /lookup on server alpha/);
  assert.match(rangeText, /No comparison is available\./);
  assert.doesNotMatch(rangeText, /Input range changes/);
  assert.doesNotMatch(rangeText, /10 \(inclusive\) -> 1 \(inclusive\)/);
  assert.deepEqual(collectLinks(rangeSection), [
    { href: unavailableUrl, text: "View changes" },
  ]);
});

test("isolates a second server with the same tool name and identical fingerprints", async () => {
  const { v0, v1, v2, fp0, fp1, fp2 } = await buildSequence();
  const alphaUrl = "https://example.com/changes/alpha/lookup/v0...v1";
  const betaUrl = "https://example.com/changes/beta/lookup/v1...v2";

  const alphaNotice = makeSoftWarningNotice("alpha", fp0, fp1, {
    changesUrl: alphaUrl,
  });
  const betaNotice = makeSoftWarningNotice("beta", fp1, fp2, {
    changesUrl: betaUrl,
  });

  const alphaEnum = await compareToolEnumChanges(alphaNotice, v0, v1);
  const betaEnum = await compareToolEnumChanges(betaNotice, v1, v2);
  assert.equal(alphaEnum.server, "alpha");
  assert.equal(betaEnum.server, "beta");
  assert.equal(alphaEnum.changesUrl, alphaUrl);
  assert.equal(betaEnum.changesUrl, betaUrl);
  assert.deepEqual(alphaEnum.properties, [
    { name: "mode", added: [], removed: ["audit"] },
  ]);
  assert.deepEqual(betaEnum.properties, [
    { name: "mode", added: ["audit"], removed: [] },
  ]);

  const betaEnumSection = await toolEnumChangesSection(betaNotice, v1, v2);
  const betaEnumText = plainText(betaEnumSection);
  assert.match(betaEnumText, /tool: lookup on server beta/);
  assert.doesNotMatch(betaEnumText, /server alpha/);
  assert.match(betaEnumText, /Added choices: "audit"/);
  assert.doesNotMatch(betaEnumText, /Removed choices/);
  assert.deepEqual(collectLinks(betaEnumSection), [
    { href: betaUrl, text: "Compare versions" },
  ]);

  const betaRangeSection = await toolInputRangeChangesSection(
    betaNotice,
    v1,
    v2,
  );
  const betaRangeText = plainText(betaRangeSection);
  assert.match(betaRangeText, /lookup on server beta/);
  assert.doesNotMatch(betaRangeText, /server alpha/);
  assert.doesNotMatch(betaRangeText, /Input range changes/);
  assert.doesNotMatch(betaRangeText, /10 \(inclusive\) -> 1 \(inclusive\)/);
  assert.deepEqual(collectLinks(betaRangeSection), [
    { href: betaUrl, text: "View changes" },
  ]);
});
