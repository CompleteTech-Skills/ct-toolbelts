import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  createReportAvailabilityTracker,
  formatAvailabilityMessage,
  observeOtherItemsReport,
  otherItemsReportAvailabilitySection,
} from "../packages/picker/src/other-items-report-availability.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function collectTags(node, found = []) {
  if (typeof node === "string") return found;
  found.push(node.tag.toLowerCase());
  for (const child of node.children) {
    collectTags(child, found);
  }
  return found;
}

function collectAttrs(node, found = []) {
  if (typeof node === "string") return found;
  found.push({ tag: node.tag.toLowerCase(), attrs: node.attrs });
  for (const child of node.children) {
    collectAttrs(child, found);
  }
  return found;
}

test("distinguishes unsupported, supported empty, and supported unknown sizes", () => {
  const unsupported = observeOtherItemsReport(
    createReportAvailabilityTracker(),
    { supported: false, reason: "agent omitted inventory" },
  );
  const empty = observeOtherItemsReport(createReportAvailabilityTracker(), {
    supported: true,
    items: [],
  });
  const unknown = observeOtherItemsReport(createReportAvailabilityTracker(), {
    supported: true,
    items: [
      { kind: "tool", name: "alpha", tokens: null },
      { kind: "skill", name: "beta", tokens: null },
    ],
  });

  assert.equal(unsupported.state.kind, "initial-unsupported");
  assert.equal(unsupported.state.currentSummary, null);
  assert.match(unsupported.message, /reporting gap/i);
  assert.match(unsupported.message, /agent omitted inventory/);

  assert.equal(empty.state.kind, "initial-supported");
  assert.deepEqual(empty.state.currentSummary, {
    count: 0,
    knownTokens: 0,
    unknownSizes: 0,
  });
  assert.match(empty.message, /no items outside tool belts are reported/i);
  assert.doesNotMatch(empty.message, /reporting gap/i);

  assert.equal(unknown.state.kind, "initial-supported");
  assert.deepEqual(unknown.state.currentSummary, {
    count: 2,
    knownTokens: 0,
    unknownSizes: 2,
  });
  assert.match(unknown.message, /2 items: size not known/i);
  assert.doesNotMatch(unknown.message, /about 0 tokens/i);

  const unsupportedHtml = renderNodes([unsupported.section]);
  const emptyHtml = renderNodes([empty.section]);
  const unknownHtml = renderNodes([unknown.section]);
  assert.notEqual(unsupportedHtml, emptyHtml);
  assert.notEqual(emptyHtml, unknownHtml);
  assert.match(unsupportedHtml, /This agent does not report them/);
  assert.match(emptyHtml, /None reported/);
  assert.match(unknownHtml, /2 items: Size not known/);
});

test("distinguishes known zero tokens from missing null size", () => {
  const zeroOnly = observeOtherItemsReport(createReportAvailabilityTracker(), {
    supported: true,
    items: [{ kind: "tool", name: "zero-tool", tokens: 0 }],
  });
  const nullOnly = observeOtherItemsReport(createReportAvailabilityTracker(), {
    supported: true,
    items: [{ kind: "tool", name: "null-tool", tokens: null }],
  });
  const mixed = observeOtherItemsReport(createReportAvailabilityTracker(), {
    supported: true,
    items: [
      { kind: "tool", name: "zero-tool", tokens: 0 },
      { kind: "skill", name: "null-skill", tokens: null },
    ],
  });

  assert.deepEqual(zeroOnly.state.currentSummary, {
    count: 1,
    knownTokens: 0,
    unknownSizes: 0,
  });
  assert.match(zeroOnly.message, /1 item: about 0 tokens \(estimate\)/);
  assert.doesNotMatch(zeroOnly.message, /size not known/i);

  assert.deepEqual(nullOnly.state.currentSummary, {
    count: 1,
    knownTokens: 0,
    unknownSizes: 1,
  });
  assert.match(nullOnly.message, /1 item: size not known/i);
  assert.doesNotMatch(nullOnly.message, /about 0 tokens/i);

  assert.deepEqual(mixed.state.currentSummary, {
    count: 2,
    knownTokens: 0,
    unknownSizes: 1,
  });
  assert.match(
    mixed.message,
    /2 items: about 0 tokens \(estimate\), plus 1 item of unknown size/,
  );

  const zeroHtml = renderNodes([zeroOnly.section]);
  const nullHtml = renderNodes([nullOnly.section]);
  assert.match(zeroHtml, /1 item: about 0 tokens \(estimate\)/);
  assert.match(nullHtml, /1 item: Size not known/);
});

test("reports gap start, repeated missing reports, reason change, and recovery without claiming adds or removals", () => {
  const s0 = createReportAvailabilityTracker();

  const r1 = observeOtherItemsReport(s0, {
    supported: true,
    items: [{ kind: "tool", name: "before", tokens: 120 }],
  });
  assert.equal(r1.state.kind, "initial-supported");
  assert.equal(r1.state.consecutiveMissingReports, 0);

  const r2 = observeOtherItemsReport(r1.tracker, {
    supported: false,
    reason: "timeout",
  });
  assert.equal(r2.state.kind, "gap-started");
  assert.equal(r2.state.consecutiveMissingReports, 1);
  assert.match(r2.message, /reporting gap started/i);
  assert.match(r2.message, /timeout/);
  assert.match(r2.message, /1 missing report/);

  const r3 = observeOtherItemsReport(r2.tracker, {
    supported: false,
    reason: "timeout",
  });
  assert.equal(r3.state.kind, "gap-continued");
  assert.equal(r3.state.consecutiveMissingReports, 2);
  assert.match(r3.message, /reporting gap continues/i);
  assert.match(r3.message, /2 missing reports consecutive/);

  const r4 = observeOtherItemsReport(r3.tracker, {
    supported: false,
    reason: "unsupported version",
  });
  assert.equal(r4.state.kind, "gap-reason-changed");
  assert.equal(r4.state.previousReason, "timeout");
  assert.equal(r4.state.currentReason, "unsupported version");
  assert.equal(r4.state.consecutiveMissingReports, 3);
  assert.match(r4.message, /changed reason/i);
  assert.match(r4.message, /timeout/);
  assert.match(r4.message, /unsupported version/);
  assert.match(r4.message, /3 missing reports consecutive/);

  const r5 = observeOtherItemsReport(r4.tracker, {
    supported: true,
    items: [
      { kind: "tool", name: "after", tokens: 200 },
      { kind: "skill", name: "extra", tokens: null },
    ],
  });
  assert.equal(r5.state.kind, "recovered");
  assert.equal(r5.state.previousReason, "unsupported version");
  assert.equal(r5.state.previousMissingReports, 3);
  assert.equal(r5.state.consecutiveMissingReports, 0);
  assert.match(r5.message, /recovered after 3 missing reports/i);
  assert.match(
    r5.message,
    /2 items: about 200 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(r5.message, /changes during the gap are unknown/i);
  assert.doesNotMatch(r5.message, /\b(added|removed|increased|decreased)\b/i);

  const r5Html = renderNodes([r5.section]);
  assert.match(
    r5Html,
    /2 items: about 200 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.doesNotMatch(r5Html, /\b(added|removed)\b/i);

  // Next supported report after recovery returns to steady-supported.
  const r6 = observeOtherItemsReport(r5.tracker, {
    supported: true,
    items: [{ kind: "tool", name: "after", tokens: 200 }],
  });
  assert.equal(r6.state.kind, "steady-supported");
  assert.doesNotMatch(r6.message, /recovered/i);
});

test("recovery to an empty supported inventory avoids claiming items were removed", () => {
  const s0 = createReportAvailabilityTracker();
  const r1 = observeOtherItemsReport(s0, {
    supported: true,
    items: [{ kind: "tool", name: "before", tokens: 100 }],
  });
  const r2 = observeOtherItemsReport(r1.tracker, {
    supported: false,
    reason: "offline",
  });
  const r3 = observeOtherItemsReport(r2.tracker, {
    supported: true,
    items: [],
  });

  assert.equal(r3.state.kind, "recovered");
  assert.equal(r3.state.previousMissingReports, 1);
  assert.match(r3.message, /recovered after 1 missing report/i);
  assert.match(
    r3.message,
    /no items outside tool belts are currently reported/i,
  );
  assert.match(r3.message, /changes during the gap are unknown/i);
  assert.doesNotMatch(r3.message, /\b(added|removed)\b/i);
});

test("fresh session does not carry gap or recovery state from an earlier session", () => {
  const sessionA = createReportAvailabilityTracker();
  const a1 = observeOtherItemsReport(sessionA, {
    supported: false,
    reason: "old reason",
  });
  const a2 = observeOtherItemsReport(a1.tracker, {
    supported: false,
    reason: "old reason",
  });
  assert.equal(a2.state.consecutiveMissingReports, 2);

  const sessionB = createReportAvailabilityTracker();
  const b1 = observeOtherItemsReport(sessionB, {
    supported: true,
    items: [{ kind: "tool", name: "fresh", tokens: 50 }],
  });
  assert.equal(b1.state.kind, "initial-supported");
  assert.equal(b1.state.previousReason, null);
  assert.equal(b1.state.previousMissingReports, 0);
  assert.equal(b1.state.consecutiveMissingReports, 0);
  assert.doesNotMatch(b1.message, /recovered|gap|old reason/i);

  const b2 = observeOtherItemsReport(sessionB, {
    supported: false,
    reason: "new reason",
  });
  assert.equal(b2.state.kind, "initial-unsupported");
  assert.equal(b2.state.consecutiveMissingReports, 1);
  assert.doesNotMatch(b2.message, /old reason/i);
});

test("exposes no interactive or unload controls and keeps prior tracker immutable", () => {
  const initial = createReportAvailabilityTracker();
  const reports = [
    {
      supported: true,
      items: [
        { kind: "tool", name: "t1", tokens: 100 },
        { kind: "skill", name: "s1", tokens: null },
      ],
    },
    { supported: false, reason: "no API" },
    { supported: true, items: [] },
  ];
  const forbiddenTags = new Set(["button", "form", "input", "select", "a"]);

  let tracker = initial;
  for (const report of reports) {
    const result = observeOtherItemsReport(tracker, report);
    const tags = collectTags(result.section);
    for (const tag of tags) {
      assert.equal(
        forbiddenTags.has(tag),
        false,
        `Forbidden tag found: ${tag}`,
      );
    }
    for (const entry of collectAttrs(result.section)) {
      assert.notEqual(entry.attrs.type, "checkbox");
      assert.equal(Object.hasOwn(entry.attrs, "href"), false);
    }
    const standalone = otherItemsReportAvailabilitySection(
      report,
      result.state,
    );
    assert.deepEqual(standalone, result.section);
    assert.equal(formatAvailabilityMessage(result.state), result.message);
    tracker = result.tracker;
  }

  assert.equal(initial.previous, null);
  assert.equal(initial.consecutiveMissingReports, 0);
});

test("escapes hostile reasons and item names when rendered", () => {
  const hostile = `<script>alert("x")</script>&'`;
  const r1 = observeOtherItemsReport(createReportAvailabilityTracker(), {
    supported: false,
    reason: hostile,
  });
  const r2 = observeOtherItemsReport(r1.tracker, {
    supported: false,
    reason: "<b>changed</b>",
  });
  const html = renderNodes([r2.section]);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /<b>changed<\/b>/);
  assert.match(
    html,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/,
  );
  assert.match(html, /&lt;b&gt;changed&lt;\/b&gt;/);
});

test("rejects invalid token sizes with RangeError and leaves tracker unchanged", () => {
  const tracker = createReportAvailabilityTracker();
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "10"]) {
    assert.throws(
      () =>
        observeOtherItemsReport(tracker, {
          supported: true,
          items: [{ kind: "tool", name: "bad", tokens: bad }],
        }),
      RangeError,
    );
  }
  assert.equal(tracker.previous, null);
  assert.equal(tracker.consecutiveMissingReports, 0);
});

test("reuses otherItemsSection and stays separate from load score", async () => {
  const source = await readFile(
    new URL(
      "../packages/picker/src/other-items-report-availability.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(source, /\botherItemsSection\b/);
  assert.match(source, /\bsummarizeOtherItems\b/);
  assert.doesNotMatch(source, /load-score/);
  assert.doesNotMatch(source, /LoadItem/);
});
