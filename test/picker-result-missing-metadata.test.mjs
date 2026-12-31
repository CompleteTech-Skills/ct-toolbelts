import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  resultMissingMetadataSection,
  summarizeResultMissingMetadata,
} from "../packages/picker/src/result-missing-metadata.ts";

function makeRow(overrides) {
  return {
    id: overrides.id,
    kind: overrides.kind ?? "skill",
    name: overrides.name ?? overrides.id,
    provider: overrides.provider ?? null,
    sources: overrides.sources ?? [],
    trust: overrides.trust ?? "Unverified",
    scores: overrides.scores ?? [],
    ...(overrides.description !== undefined
      ? { description: overrides.description }
      : {}),
  };
}

test("distinguishes missing provider, source without score, and query-skipped source in merged listings", () => {
  const rows = [
    makeRow({
      id: "alpha-1",
      name: "Formatter",
      provider: "example-org",
      sources: ["catalog", "registry"],
      trust: "Reviewed",
      scores: [{ source: "catalog", label: "Rating", value: 4, max: 5 }],
    }),
    makeRow({
      id: "alpha-2",
      name: "Linter",
      provider: null,
      sources: ["registry"],
      trust: "Community",
      scores: [],
    }),
  ];
  const skipped = [
    {
      source: "mirror",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ];

  const summary = summarizeResultMissingMetadata(rows, skipped);
  assert.equal(summary.rows.length, 2);
  assert.equal(summary.rows[0].missingProvider, false);
  assert.deepEqual(summary.rows[0].scoredSources, ["catalog"]);
  assert.deepEqual(summary.rows[0].sourcesWithoutScore, ["registry"]);
  assert.equal(summary.rows[1].missingProvider, true);
  assert.deepEqual(summary.rows[1].sourcesWithoutScore, ["registry"]);
  assert.deepEqual(summary.skipped, skipped);

  const html = renderNodes([resultMissingMetadataSection(rows, skipped)]);
  assert.match(html, /Skipped sources/);
  assert.match(html, /mirror: Timed out/);
  assert.match(html, /Provider not known/);
  assert.match(html, /Missing provider: Provider not known\./);
  assert.match(html, /registry: Listed this item without a score\./);
  assert.match(html, /catalog: Rating 4 \/ 5/);
  assert.match(html, /<dt>Trust<\/dt><dd>Reviewed<\/dd>/);
  assert.match(html, /<dt>Trust<\/dt><dd>Community<\/dd>/);
  assert.ok(html.indexOf("Formatter") < html.indexOf("Linter"));
});

test("keeps numeric zero and textual ratings visible with original units", () => {
  const rows = [
    makeRow({
      id: "zero-and-text",
      name: "Checker",
      provider: "acme",
      sources: ["alpha", "beta", "gamma"],
      trust: "Unverified",
      scores: [
        { source: "alpha", label: "Quality", value: 0, max: 10 },
        { source: "beta", label: "Grade", value: "4.5 stars" },
        { source: "gamma", label: "Signal", value: "0", max: 5 },
      ],
    }),
  ];

  const summary = summarizeResultMissingMetadata(rows, []);
  assert.deepEqual(summary.rows[0].sourcesWithoutScore, []);
  assert.deepEqual(summary.rows[0].scoredSources, ["alpha", "beta", "gamma"]);

  const html = renderNodes([resultMissingMetadataSection(rows, [])]);
  assert.match(html, /alpha: Quality 0 \/ 10/);
  assert.match(html, /beta: Grade 4\.5 stars/);
  assert.match(html, /gamma: Signal 0 \/ 5/);
  assert.match(
    html,
    /Provider and scores were reported by every listed source\./,
  );
  assert.doesNotMatch(html, /Listed this item without a score/);
});

test("preserves previously recorded rating in an offline snapshot", () => {
  const rows = [
    makeRow({
      id: "snap-1",
      name: "Saved Skill",
      provider: "snapshot-org",
      sources: ["local-cache"],
      trust: "Verified",
      scores: [
        { source: "remote-hub", label: "Stars", value: 12 },
        { source: "local-cache", label: "Quality", value: 0, max: 5 },
      ],
    }),
  ];
  const skipped = [
    {
      source: "remote-hub",
      reason: "offline",
      message: "Source is offline.",
    },
  ];

  const html = renderNodes([resultMissingMetadataSection(rows, skipped)]);
  assert.match(html, /remote-hub: Offline/);
  assert.match(
    html,
    /remote-hub: Stars 12 \(previously recorded; source skipped for this query\)/,
  );
  assert.match(html, /local-cache: Quality 0 \/ 5/);
  assert.match(html, /<dt>Trust<\/dt><dd>Verified<\/dd>/);
});

test("handles local item with no sources without claiming any source was unavailable", () => {
  const rows = [
    makeRow({
      id: "local-1",
      name: "Local Helper",
      provider: null,
      sources: [],
      trust: "Local",
      scores: [],
    }),
  ];

  const summary = summarizeResultMissingMetadata(rows, []);
  assert.equal(summary.rows[0].noSources, true);
  assert.equal(summary.rows[0].missingProvider, true);
  assert.deepEqual(summary.rows[0].sourcesWithoutScore, []);

  const html = renderNodes([resultMissingMetadataSection(rows, [])]);
  assert.match(html, /<dt>Sources<\/dt><dd>None<\/dd>/);
  assert.match(html, /<dt>Provider<\/dt><dd>Provider not known<\/dd>/);
  assert.match(html, /<dt>Trust<\/dt><dd>Local<\/dd>/);
  assert.match(html, /No sources were skipped for this query\./);
  assert.match(
    html,
    /No sources reported this item\. Missing source attribution does not mean a source was unavailable\./,
  );
});

test("never infers that a source returning no match was unavailable", () => {
  const rows = [
    makeRow({
      id: "r1",
      name: "Only In A",
      provider: "org-a",
      sources: ["source-a"],
      trust: "Unverified",
      scores: [{ source: "source-a", label: "Rating", value: 3, max: 5 }],
    }),
    makeRow({
      id: "r2",
      name: "Only In B",
      provider: "org-b",
      sources: ["source-b"],
      trust: "Unverified",
      scores: [{ source: "source-b", label: "Rating", value: "High" }],
    }),
  ];

  const html = renderNodes([resultMissingMetadataSection(rows, [])]);
  assert.match(html, /No sources were skipped for this query\./);
  assert.match(
    html,
    /A source absent from a result row is not assumed unavailable unless it appears under Skipped sources\./,
  );
  assert.doesNotMatch(html, /source-a: Offline|source-b: Offline/);
  assert.doesNotMatch(html, /source-a: Timed out|source-b: Timed out/);
  assert.doesNotMatch(html, /source-a: Listed this item without a score/);
  assert.doesNotMatch(html, /source-b: Listed this item without a score/);
});

test("reflects a retry filling in missing provider, score, and skipped source", () => {
  const retryAt = Date.UTC(2026, 11, 31, 1, 0, 0);
  const beforeRows = [
    makeRow({
      id: "retry-1",
      name: "Retryable Skill",
      provider: null,
      sources: ["primary"],
      trust: "Unverified",
      scores: [],
    }),
  ];
  const beforeSkipped = [
    {
      source: "secondary",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt,
    },
  ];

  const beforeHtml = renderNodes([
    resultMissingMetadataSection(beforeRows, beforeSkipped),
  ]);
  assert.match(
    beforeHtml,
    /secondary: Rate limit reached \(retry at 2026-12-31T01:00:00\.000Z\)/,
  );
  assert.match(beforeHtml, /Missing provider: Provider not known\./);
  assert.match(beforeHtml, /primary: Listed this item without a score\./);

  const afterRows = [
    makeRow({
      id: "retry-1",
      name: "Retryable Skill",
      provider: "verified-org",
      sources: ["primary", "secondary"],
      trust: "Unverified",
      scores: [
        { source: "primary", label: "Rating", value: 0, max: 5 },
        { source: "secondary", label: "Grade", value: "B+" },
      ],
    }),
  ];

  const afterHtml = renderNodes([resultMissingMetadataSection(afterRows, [])]);
  assert.match(afterHtml, /No sources were skipped for this query\./);
  assert.match(afterHtml, /<dt>Provider<\/dt><dd>verified-org<\/dd>/);
  assert.match(afterHtml, /primary: Rating 0 \/ 5/);
  assert.match(afterHtml, /secondary: Grade B\+/);
  assert.match(afterHtml, /<dt>Trust<\/dt><dd>Unverified<\/dd>/);
  assert.doesNotMatch(afterHtml, /Missing provider/);
  assert.doesNotMatch(afterHtml, /Listed this item without a score/);
});

test("escapes untrusted text, preserves input order, and does not mutate inputs", () => {
  const rows = [
    makeRow({
      id: "second-by-score",
      name: "<script>alert(1)</script>",
      provider: "<b>org</b>",
      sources: ["src"],
      trust: "Custom<Trust>",
      scores: [{ source: "src", label: "Score", value: "1 <i>pt</i>" }],
    }),
    makeRow({
      id: "first-by-score",
      name: "Plain Name",
      provider: "org",
      sources: ["src"],
      trust: "Reviewed",
      scores: [{ source: "src", label: "Score", value: 100 }],
    }),
  ];
  const snapshot = structuredClone(rows);
  const html = renderNodes([resultMissingMetadataSection(rows, [])]);

  assert.deepEqual(rows, snapshot);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;b&gt;org&lt;\/b&gt;/);
  assert.match(html, /Custom&lt;Trust&gt;/);
  assert.match(html, /1 &lt;i&gt;pt&lt;\/i&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.ok(
    html.indexOf("missing-metadata-row-0") <
      html.indexOf("missing-metadata-row-1"),
  );
  assert.ok(html.indexOf("alert(1)") < html.indexOf("Plain Name"));
});
