import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  MAX_INFERRED_USE_CASES,
  MAX_USE_CASE_LENGTH,
  inferFieldsWithoutUseCaseCutoff,
  inferUseCasesWithoutCutoff,
} from "../packages/core/src/inference-use-case-cutoff.ts";

function makeEntry(overrides = {}) {
  return checkIndexEntry({
    id: "skill:test-use-case-cutoff",
    name: "audit-reports",
    description: "Audit security reports for credentials.",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  });
}

function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

test("exact boundary lengths: 120 accepted, 121 abstained, whitespace trimmed", () => {
  assert.equal(MAX_USE_CASE_LENGTH, 120);
  assert.equal(MAX_INFERRED_USE_CASES, 5);

  const exact120 = "a".repeat(120);
  const over121 = "b".repeat(121);
  assert.equal(exact120.length, 120);
  assert.equal(over121.length, 121);

  assert.deepEqual(inferUseCasesWithoutCutoff(`Use when ${exact120}.`), [
    exact120,
  ]);
  assert.equal(inferUseCasesWithoutCutoff(`Use when ${over121}.`), undefined);

  // Leading/trailing whitespace and CRLF do not push a 120-char phrase over the limit.
  assert.deepEqual(
    inferUseCasesWithoutCutoff(`Use when   ${exact120}  \r\nNext line.`),
    [exact120],
  );

  // A 120-unit phrase ending cleanly with a 2-unit supplementary character is kept intact.
  const exact120WithEmoji = `${"c".repeat(118)}🚀`;
  assert.equal(exact120WithEmoji.length, 120);
  const entry = makeEntry({ description: `Use when ${exact120WithEmoji}.` });
  const enriched = inferFieldsWithoutUseCaseCutoff(entry);
  assert.deepEqual(enriched.useCases, {
    value: [exact120WithEmoji],
    origin: "worked-out",
  });
  assert.equal(hasLoneSurrogate(enriched.useCases.value[0]), false);
  assert.doesNotThrow(() => checkIndexEntry(enriched));
});

test("split supplementary character is abstained instead of producing a lone surrogate", () => {
  const phrase = `${"x".repeat(119)}🚀`;
  assert.equal(phrase.length, 121);
  const entry = makeEntry({
    description: `Use this skill when ${phrase}.`,
  });

  // Existing inferFields clips right between the surrogate pair.
  const clipped = inferFields(entry);
  assert.equal(clipped.useCases?.value[0]?.length, 120);
  assert.equal(hasLoneSurrogate(clipped.useCases.value[0]), true);

  // Cutoff-free inference abstains cleanly.
  const safe = inferFieldsWithoutUseCaseCutoff(entry);
  assert.equal(safe.useCases, undefined);
  assert.doesNotThrow(() => checkIndexEntry(safe));
});

test("two overlong phrases sharing a long prefix are both abstained", () => {
  const sharedPrefix =
    "reviewing automated deployment checklists across multi-region clusters before rolling out configuration updates to every ";
  assert.ok(sharedPrefix.length >= 120);
  const first = `${sharedPrefix}staging environment`;
  const second = `${sharedPrefix}production environment`;
  const shortFollowup = "checking local config syntax";

  const entry = makeEntry({
    description: [
      `Use when ${first}.`,
      `Use when ${second}.`,
      `Use when ${shortFollowup}.`,
    ].join(" "),
  });

  // Existing inferFields collapses both distinct overlong phrases into one prefix.
  const clipped = inferFields(entry);
  assert.equal(clipped.useCases?.value.length, 2);
  assert.equal(clipped.useCases?.value[0], sharedPrefix.slice(0, 120));

  // Cutoff-free inference abstains on both overlong phrases and keeps the complete match.
  const safe = inferFieldsWithoutUseCaseCutoff(entry);
  assert.deepEqual(safe.useCases, {
    value: [shortFollowup],
    origin: "worked-out",
  });
  assert.doesNotThrow(() => checkIndexEntry(safe));
});

test("long condition ending with a qualification is abstained rather than truncated", () => {
  const qualification = "only when explicitly approved for staging";
  const prefix =
    "deleting archived database snapshots and rotating backup encryption keys across legacy service accounts ";
  const qualifiedCondition = `${prefix}${qualification}`;
  assert.ok(prefix.length < 120);
  assert.ok(qualifiedCondition.length > 120);

  const entry = makeEntry({
    description: `Use this skill when ${qualifiedCondition}.`,
  });

  // Existing inferFields drops the qualification.
  const clipped = inferFields(entry);
  assert.equal(clipped.useCases?.value.length, 1);
  assert.equal(clipped.useCases?.value[0].includes("approved"), false);

  // Cutoff-free inference abstains completely.
  const safe = inferFieldsWithoutUseCaseCutoff(entry);
  assert.equal(safe.useCases, undefined);
});

test("continues considering later complete matches and does not waste slots on abstentions", () => {
  const overlong = `migrating ${"legacy ".repeat(20)}records`;
  assert.ok(overlong.length > 120);
  const valid = [
    "checking CSV headers",
    "normalizing date columns",
    "validating UTF-8 files",
    "summarizing row counts",
    "flagging missing keys",
    "exporting audit summaries",
  ];

  const entry = makeEntry({
    description: [
      `Use when ${overlong}.`,
      `Use when ${valid[0]}.`,
      `Use when ${valid[0]}.`,
      `Use when ${valid[1]}.`,
      `Use when ${valid[2]}.`,
      `Use when ${valid[3]}.`,
      `Use when ${valid[4]}.`,
      `Use when ${valid[5]}.`,
    ].join(" "),
  });

  const safe = inferFieldsWithoutUseCaseCutoff(entry);
  assert.deepEqual(safe.useCases, {
    value: valid.slice(0, 5),
    origin: "worked-out",
  });
  assert.doesNotThrow(() => checkIndexEntry(safe));
});

test("stated labels survive unchanged and negated matches remain skipped", () => {
  const overlong = "k".repeat(130);
  const stated = ["manual onboarding checklist"];
  const withStated = makeEntry({
    description: `Do not use when skipping review. Use when ${overlong}. Use when auditing exports.`,
    useCases: { value: stated, origin: "stated" },
  });

  const result = inferFieldsWithoutUseCaseCutoff(withStated);
  assert.deepEqual(result.useCases, {
    value: stated,
    origin: "stated",
  });
  assert.doesNotThrow(() => checkIndexEntry(result));

  // Previously worked-out labels on the input are recomputed and cleared when overlong.
  const withStaleWorkedOut = makeEntry({
    description: `Do not use when skipping review. Use when ${overlong}.`,
    useCases: { value: ["stale fragment"], origin: "worked-out" },
  });
  assert.equal(
    inferFieldsWithoutUseCaseCutoff(withStaleWorkedOut).useCases,
    undefined,
  );
});

test("discarded fragments cannot become useCase filter matches", () => {
  const overlong =
    "purging quarantine buckets and rotating signing tokens across federated edge nodes during maintenance windows only after dual approval";
  assert.ok(overlong.length > 120);
  const shortComplete = "inspecting local manifest files";
  const rawEntry = makeEntry({
    id: "skill:filter-check",
    name: "bucket-helper",
    description: `Use when ${overlong}. Use when ${shortComplete}.`,
  });

  const withCutoff = inferFields(rawEntry);
  const withoutCutoff = inferFieldsWithoutUseCaseCutoff(rawEntry);

  // Confirm the buggy clipped output would match the fragment word "purging".
  assert.equal(
    searchIndex([withCutoff], { filters: { useCase: "purging" } }).total,
    1,
  );

  // Cutoff-free output does not match the discarded fragment.
  assert.equal(
    searchIndex([withoutCutoff], { filters: { useCase: "purging" } }).total,
    0,
  );

  // The later complete match still matches as a useCase filter.
  const completeHit = searchIndex([withoutCutoff], {
    filters: { useCase: "manifest" },
  });
  assert.equal(completeHit.total, 1);
  assert.equal(completeHit.hits[0].id, "skill:filter-check");
  assert.deepEqual(completeHit.hits[0].matched, [
    { field: "useCase", word: "manifest" },
  ]);
});

test("categories, tasks, and ranking remain unchanged", () => {
  const first = makeEntry({
    id: "skill:alpha",
    name: "audit-security",
    description:
      "Audit security configurations for vulnerabilities. Use when checking permissions.",
  });
  const second = makeEntry({
    id: "skill:beta",
    name: "security-helper",
    description:
      "Scan security policies. Use when auditing repositories and verifying controls.",
  });

  for (const entry of [first, second]) {
    const baseline = inferFields(entry);
    const updated = inferFieldsWithoutUseCaseCutoff(entry);
    assert.deepEqual(updated.category, baseline.category);
    assert.deepEqual(updated.tasks, baseline.tasks);
    assert.deepEqual(updated.useCases, baseline.useCases);
  }

  const baselineRanking = searchIndex(
    [inferFields(first), inferFields(second)],
    { text: "security" },
  ).hits.map((hit) => hit.id);

  const updatedRanking = searchIndex(
    [
      inferFieldsWithoutUseCaseCutoff(first),
      inferFieldsWithoutUseCaseCutoff(second),
    ],
    { text: "security" },
  ).hits.map((hit) => hit.id);

  assert.deepEqual(updatedRanking, baselineRanking);
});
