import test from "node:test";
import assert from "node:assert/strict";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { updateBeltView } from "../packages/picker/src/update-belt-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  traceUpdateOfferOrigins,
  updateOfferOriginTraceView,
} from "../packages/picker/src/update-offer-origin-trace.ts";

const FP = (ch) => `sha256:${ch.repeat(64)}`;
const COMMIT = (ch) => ch.repeat(40);

const makeSkill = (name, repo, path, commit = COMMIT("a")) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit,
});

const makeTool = (name, fingerprint = FP("1")) => ({
  name,
  fingerprint,
});

const makeServer = (
  server,
  tools,
  pkg = `npm:@example-org/${server}@1.0.0`,
) => ({
  kind: "tool",
  server,
  package: pkg,
  tools,
});

const makeBelt = (items, name = "release-belt", version = "1.2.0") => ({
  format_version: 1,
  name,
  version,
  items,
});

const makeEntry = (belt, origin = "saved") => ({
  id: belt.name,
  name: belt.name,
  version: belt.version,
  origin,
  storedAt: "2026-12-30T00:00:00.000Z",
  text: JSON.stringify(belt, null, 2),
});

test("keeps multiple tools on one server separate and separates original items from gains", () => {
  const existingTool = makeTool("read_file", FP("1"));
  const addedToolA = makeTool("write_file", FP("2"));
  const addedToolB = makeTool("list_dir", FP("3"));
  const original = makeBelt([makeServer("fs-tools", [existingTool])]);
  const added = [makeServer("fs-tools", [addedToolA, addedToolB])];
  const offer = offerBeltUpdate(makeEntry(original), original, added);
  assert.ok(offer);

  const candidates = [
    {
      ref: { kind: "tool", id: "fs-server-ref" },
      item: makeServer("fs-tools", [existingTool, addedToolA, addedToolB]),
    },
  ];

  const trace = traceUpdateOfferOrigins(offer, candidates);
  assert.equal(trace.readOnly, true);
  assert.equal(trace.originalReadable, true);
  assert.equal(trace.unresolvedGains.length, 0);
  assert.equal(trace.gains.length, 2);
  assert.deepEqual(
    trace.gains.map((g) => g.label),
    ["fs-tools/write_file", "fs-tools/list_dir"],
  );
  for (const gain of trace.gains) {
    assert.equal(gain.status, "single-reference");
    assert.equal(gain.distinctRefCount, 1);
    assert.equal(gain.totalObservations, 1);
    assert.deepEqual(gain.contributingRefs, [
      { ref: { kind: "tool", id: "fs-server-ref" }, observations: 1 },
    ]);
    assert.equal(gain.hasConflicts, false);
  }
  assert.equal(trace.alreadyInOriginal.length, 1);
  assert.equal(trace.alreadyInOriginal[0].label, "fs-tools/read_file");
  assert.equal(trace.alreadyInOriginal[0].relation, "exact-match");
});

test("keeps equal display names separate by repository and path", () => {
  const originalSkill = makeSkill(
    "helper",
    "github.com/example-org/alpha",
    "skills/helper",
    COMMIT("1"),
  );
  const newSkillAlpha = makeSkill(
    "helper",
    "github.com/example-org/beta",
    "skills/helper",
    COMMIT("2"),
  );
  const newSkillGamma = makeSkill(
    "helper",
    "github.com/example-org/gamma",
    "skills/helper",
    COMMIT("3"),
  );

  const original = makeBelt([originalSkill]);
  const offer = offerBeltUpdate(makeEntry(original), original, [
    newSkillAlpha,
    newSkillGamma,
  ]);
  assert.ok(offer);

  const candidates = [
    { ref: { kind: "skill", id: "ref-orig" }, item: originalSkill },
    { ref: { kind: "skill", id: "ref-beta" }, item: newSkillAlpha },
    { ref: { kind: "skill", id: "ref-gamma" }, item: newSkillGamma },
  ];

  const trace = traceUpdateOfferOrigins(offer, candidates);
  assert.equal(trace.gains.length, 2);
  assert.equal(trace.alreadyInOriginal.length, 1);

  const betaGain = trace.gains.find(
    (g) => g.identity.kind === "skill" && g.identity.repo.endsWith("/beta"),
  );
  const gammaGain = trace.gains.find(
    (g) => g.identity.kind === "skill" && g.identity.repo.endsWith("/gamma"),
  );
  assert.ok(betaGain);
  assert.ok(gammaGain);
  assert.deepEqual(betaGain.contributingRefs, [
    { ref: { kind: "skill", id: "ref-beta" }, observations: 1 },
  ]);
  assert.deepEqual(gammaGain.contributingRefs, [
    { ref: { kind: "skill", id: "ref-gamma" }, observations: 1 },
  ]);
  assert.deepEqual(trace.alreadyInOriginal[0].matchingRefs, [
    { ref: { kind: "skill", id: "ref-orig" }, observations: 1 },
  ]);
});

test("distinguishes repeated observations of one reference from multiple distinct references", () => {
  const repeatedSkill = makeSkill(
    "lint",
    "github.com/example-org/skills",
    "skills/lint",
    COMMIT("a"),
  );
  const corroboratedSkill = makeSkill(
    "format",
    "github.com/example-org/skills",
    "skills/format",
    COMMIT("b"),
  );
  const original = makeBelt([
    makeSkill(
      "base",
      "github.com/example-org/skills",
      "skills/base",
      COMMIT("0"),
    ),
  ]);
  const offer = offerBeltUpdate(makeEntry(original), original, [
    repeatedSkill,
    corroboratedSkill,
  ]);
  assert.ok(offer);

  const candidates = [
    { ref: { kind: "skill", id: "lint-1" }, item: repeatedSkill },
    { ref: { kind: "skill", id: "lint-1" }, item: repeatedSkill },
    { ref: { kind: "skill", id: "lint-1" }, item: repeatedSkill },
    { ref: { kind: "skill", id: "fmt-1" }, item: corroboratedSkill },
    { ref: { kind: "skill", id: "fmt-2" }, item: corroboratedSkill },
    { ref: { kind: "skill", id: "fmt-2" }, item: corroboratedSkill },
  ];

  const trace = traceUpdateOfferOrigins(offer, candidates);
  const lintGain = trace.gains.find((g) => g.label === "lint");
  const fmtGain = trace.gains.find((g) => g.label === "format");
  assert.ok(lintGain);
  assert.ok(fmtGain);

  assert.equal(lintGain.status, "single-reference");
  assert.equal(lintGain.distinctRefCount, 1);
  assert.equal(lintGain.totalObservations, 3);
  assert.deepEqual(lintGain.contributingRefs, [
    { ref: { kind: "skill", id: "lint-1" }, observations: 3 },
  ]);

  assert.equal(fmtGain.status, "multiple-references");
  assert.equal(fmtGain.distinctRefCount, 2);
  assert.equal(fmtGain.totalObservations, 3);
  assert.deepEqual(fmtGain.contributingRefs, [
    { ref: { kind: "skill", id: "fmt-1" }, observations: 1 },
    { ref: { kind: "skill", id: "fmt-2" }, observations: 2 },
  ]);
});

test("keeps identical tool names on different servers separate", () => {
  const alphaSearch = makeServer("server-alpha", [makeTool("search", FP("a"))]);
  const betaSearch = makeServer("server-beta", [makeTool("search", FP("b"))]);
  const original = makeBelt([alphaSearch]);
  const offer = offerBeltUpdate(makeEntry(original), original, [betaSearch]);
  assert.ok(offer);

  const candidates = [
    { ref: { kind: "tool", id: "alpha-ref" }, item: alphaSearch },
    { ref: { kind: "tool", id: "beta-ref" }, item: betaSearch },
  ];

  const trace = traceUpdateOfferOrigins(offer, candidates);
  assert.equal(trace.gains.length, 1);
  assert.equal(trace.gains[0].label, "server-beta/search");
  assert.deepEqual(trace.gains[0].contributingRefs, [
    { ref: { kind: "tool", id: "beta-ref" }, observations: 1 },
  ]);

  assert.equal(trace.alreadyInOriginal.length, 1);
  assert.equal(trace.alreadyInOriginal[0].label, "server-alpha/search");
  assert.equal(trace.alreadyInOriginal[0].relation, "exact-match");
  assert.deepEqual(trace.alreadyInOriginal[0].matchingRefs, [
    { ref: { kind: "tool", id: "alpha-ref" }, observations: 1 },
  ]);
});

test("separates changed fingerprints and commits from exact matches and flags unresolved origins", () => {
  const existingTool = makeTool("check", FP("1"));
  const gainToolA = makeTool("scan", FP("2"));
  const gainToolB = makeTool("audit", FP("3"));
  const gainSkill = makeSkill(
    "review",
    "github.com/example-org/skills",
    "skills/review",
    COMMIT("4"),
  );
  const original = makeBelt([makeServer("sec-tools", [existingTool])]);
  const offer = offerBeltUpdate(makeEntry(original), original, [
    makeServer("sec-tools", [gainToolA, gainToolB]),
    gainSkill,
  ]);
  assert.ok(offer);

  const candidates = [
    // Conflicts with original tool fingerprint
    {
      ref: { kind: "tool", id: "orig-conflict" },
      item: makeServer("sec-tools", [makeTool("check", FP("9"))]),
    },
    // Same ref observed with exact match AND changed fingerprint for scan
    {
      ref: { kind: "tool", id: "scan-ref" },
      item: makeServer("sec-tools", [gainToolA]),
    },
    {
      ref: { kind: "tool", id: "scan-ref" },
      item: makeServer("sec-tools", [makeTool("scan", FP("8"))]),
    },
    // Only conflicting fingerprint supplied for audit -> unresolved
    {
      ref: { kind: "tool", id: "audit-conflict" },
      item: makeServer("sec-tools", [makeTool("audit", FP("7"))]),
    },
    // Different server origin for audit -> also conflicting
    {
      ref: { kind: "tool", id: "audit-origin-conflict" },
      item: makeServer(
        "sec-tools",
        [makeTool("audit", FP("3"))],
        "npm:@other-org/sec-tools@2.0.0",
      ),
    },
    // No matching candidate for review skill at all -> unresolved
  ];

  const trace = traceUpdateOfferOrigins(offer, candidates);

  assert.equal(trace.alreadyInOriginal.length, 1);
  assert.equal(trace.alreadyInOriginal[0].relation, "conflict");
  assert.equal(trace.alreadyInOriginal[0].conflictingRefs.length, 1);
  assert.equal(
    trace.alreadyInOriginal[0].conflictingRefs[0].reason,
    "different-fingerprint",
  );

  const scanGain = trace.gains.find((g) => g.label === "sec-tools/scan");
  const auditGain = trace.gains.find((g) => g.label === "sec-tools/audit");
  const reviewGain = trace.gains.find((g) => g.label === "review");
  assert.ok(scanGain);
  assert.ok(auditGain);
  assert.ok(reviewGain);

  assert.equal(scanGain.status, "single-reference");
  assert.equal(scanGain.hasConflicts, true);
  assert.equal(scanGain.contributingRefs.length, 1);
  assert.equal(scanGain.conflictingRefs.length, 1);
  assert.equal(scanGain.conflictingRefs[0].reason, "different-fingerprint");

  assert.equal(auditGain.status, "unresolved");
  assert.equal(auditGain.unresolvedReason, "only-conflicting-candidates");
  assert.equal(auditGain.conflictingRefs.length, 2);
  assert.deepEqual(
    auditGain.conflictingRefs.map((c) => c.reason),
    ["different-fingerprint", "different-server-origin"],
  );

  assert.equal(reviewGain.status, "unresolved");
  assert.equal(reviewGain.unresolvedReason, "no-matching-candidate");
  assert.equal(reviewGain.hasConflicts, false);

  assert.deepEqual(
    trace.unresolvedGains.map((g) => g.label),
    ["sec-tools/audit", "review"],
  );
});

test("reports incomplete evidence explicitly for unreadable original and unmatched candidates", () => {
  const newSkill = makeSkill(
    "deploy",
    "github.com/example-org/skills",
    "skills/deploy",
    COMMIT("c"),
  );
  const badOffer = {
    entry: {
      id: "broken",
      name: "broken",
      version: "1.0.0",
      origin: "saved",
      storedAt: "2026-12-30T00:00:00.000Z",
      text: "{not valid json",
    },
    gained: ["deploy"],
    conflicts: [],
    nextVersion: "1.1.0",
    items: [newSkill],
    choices: ["update", "save-as-new", "not-now"],
  };

  const candidates = [
    { ref: { kind: "tool", id: "wrong-kind" }, item: newSkill },
    {
      ref: { kind: "tool", id: "empty-server" },
      item: makeServer("empty-tools", []),
    },
    {
      ref: { kind: "skill", id: "extra" },
      item: makeSkill(
        "unused",
        "github.com/example-org/skills",
        "skills/unused",
        COMMIT("d"),
      ),
    },
  ];

  const trace = traceUpdateOfferOrigins(badOffer, candidates);
  assert.equal(trace.originalReadable, false);
  assert.equal(trace.gains.length, 1);
  assert.equal(trace.gains[0].status, "unresolved");
  assert.equal(trace.gains[0].unresolvedReason, "original-unreadable");
  assert.deepEqual(
    trace.unmatchedCandidates.map((u) => u.reason),
    ["kind-mismatch", "empty-tool-list", "not-in-offer"],
  );
});

test("read-only explanation agrees with updateBeltView for both update and save-as-new", () => {
  const original = makeBelt([
    makeSkill(
      "base",
      "github.com/example-org/skills",
      "skills/base",
      COMMIT("1"),
    ),
  ]);
  const addedSkill = makeSkill(
    "verify",
    "github.com/example-org/skills",
    "skills/verify",
    COMMIT("2"),
  );
  const addedServer = makeServer("ci-tools", [makeTool("run_checks", FP("a"))]);
  const offer = offerBeltUpdate(makeEntry(original), original, [
    addedSkill,
    addedServer,
  ]);
  assert.ok(offer);

  const candidates = [
    { ref: { kind: "skill", id: "s1" }, item: addedSkill },
    { ref: { kind: "tool", id: "t1" }, item: addedServer },
  ];
  const offerSnapshot = structuredClone(offer);
  const candidatesSnapshot = structuredClone(candidates);

  const screenHtml = renderPage(
    updateBeltView(offer, { name: "release-belt-copy" }),
  );
  const updateTrace = traceUpdateOfferOrigins(offer, candidates, {
    mode: "update",
  });
  const copyTrace = traceUpdateOfferOrigins(offer, candidates, {
    mode: "save-as-new",
    proposedName: "release-belt-copy",
  });
  const updateHtml = renderPage(
    updateOfferOriginTraceView(offer, candidates, { mode: "update" }),
  );
  const copyHtml = renderPage(
    updateOfferOriginTraceView(offer, candidates, {
      mode: "save-as-new",
      proposedName: "release-belt-copy",
    }),
  );

  // Inputs were not mutated.
  assert.deepEqual(offer, offerSnapshot);
  assert.deepEqual(candidates, candidatesSnapshot);

  // Views are strictly read-only.
  for (const html of [updateHtml, copyHtml]) {
    assert.doesNotMatch(html, /<form\b/i);
    assert.doesNotMatch(html, /<button\b/i);
    assert.doesNotMatch(html, /<input\b/i);
  }

  // Summary agrees with update screen for both modes.
  assert.equal(updateTrace.summary.originalName, offer.entry.name);
  assert.equal(updateTrace.summary.originalVersion, offer.entry.version);
  assert.equal(updateTrace.summary.targetName, offer.entry.name);
  assert.equal(updateTrace.summary.targetVersion, offer.nextVersion);
  assert.equal(updateTrace.summary.leavesOriginalUnchanged, false);

  assert.equal(copyTrace.summary.originalName, offer.entry.name);
  assert.equal(copyTrace.summary.originalVersion, offer.entry.version);
  assert.equal(copyTrace.summary.targetName, "release-belt-copy");
  assert.equal(copyTrace.summary.targetVersion, "1.0.0");
  assert.equal(copyTrace.summary.leavesOriginalUnchanged, true);

  // Both views list the exact same proposed additions shown on the update screen.
  assert.match(screenHtml, /release-belt/);
  assert.match(screenHtml, /1\.2\.0/);
  assert.match(screenHtml, /1\.3\.0/);
  assert.match(screenHtml, /verify/);
  assert.match(screenHtml, /run_checks/);

  assert.match(updateHtml, /release-belt \(version 1\.3\.0\)/);
  assert.match(
    copyHtml,
    /release-belt-copy \(new copy, version 1\.0\.0; original unchanged\)/,
  );
  for (const html of [updateHtml, copyHtml]) {
    assert.match(html, /verify/);
    assert.match(html, /ci-tools\/run_checks/);
    assert.match(html, /skill:s1/);
    assert.match(html, /tool:t1/);
  }
});
