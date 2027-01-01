import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildBeltDiagnosticOutline } from "../packages/core/src/belt-diagnostic-outline.ts";

const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const ALPHA_BAD_CHECK = "sha256:alpha-bad-check";
const ALPHA_BAD_AUDIT = "sha256:alpha-bad-audit";
const BETA_BAD_CHECK = "sha256:beta-bad-check";
const BETA_BAD_AUDIT = "sha256:beta-bad-audit";
const EXPECTED_FIX_PATTERN =
  /sha256: followed by exactly 64 lowercase hexadecimal characters/i;

function makeBelt(
  items,
  { name = "server-reorder-history", version = "1.0.0" } = {},
) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: "${version}"`,
    'description: "Synthetic belt for server reordering repair history tests."',
    "items:",
    ...items,
    "",
  ].join("\n");
}

function toolServer(
  name,
  tools,
  origin = `package: npm:@example-org/${name}@1.0.0`,
) {
  const lines = [
    "  - kind: tool",
    `    server: ${name}`,
    ...(origin ? [`    ${origin}`] : []),
    "    tools:",
  ];
  for (const tool of tools) {
    lines.push(`      - name: ${tool.name}`);
    lines.push(`        fingerprint: ${tool.fingerprint}`);
  }
  return lines;
}

function stripStatus(diagnostic) {
  return {
    line: diagnostic.line,
    field: diagnostic.field,
    message: diagnostic.message,
    fix: diagnostic.fix,
  };
}

function sortProblems(problems) {
  return [...problems].sort(
    (left, right) =>
      left.line - right.line ||
      left.field.localeCompare(right.field) ||
      left.message.localeCompare(right.message) ||
      left.fix.localeCompare(right.fix),
  );
}

function lineContaining(text, marker) {
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => line.includes(marker));
  assert.notEqual(index, -1, `Expected marker in document: ${marker}`);
  return index + 1;
}

function assertMatchesFreshReadAndOutline(text, revisionEntry) {
  const fresh = readBelt(text, "portable");
  const outline = buildBeltDiagnosticOutline(fresh);

  assert.equal(Object.hasOwn(revisionEntry, "belt"), false);
  assert.equal(revisionEntry.ok, fresh.ok);
  assert.equal(outline.ok, fresh.ok);

  if (fresh.ok) {
    assert.deepEqual(revisionEntry.diagnostics, []);
    assert.deepEqual(outline.groups, []);
    return;
  }

  const expectedFromRead = sortProblems(fresh.problems);
  const expectedFromOutline = sortProblems(
    outline.groups.flatMap((group) => group.problems),
  );
  const actualFromHistory = sortProblems(
    revisionEntry.diagnostics.map(stripStatus),
  );

  assert.equal(outline.totalProblems, fresh.problems.length);
  assert.deepEqual(actualFromHistory, expectedFromRead);
  assert.deepEqual(actualFromHistory, expectedFromOutline);
}

test("tracks fix, server/tool reordering, syntax interruption, recovery, and undo to original server", () => {
  // Rev 0: two addressable servers exposing identically named tools with
  // distinct invalid fingerprints.
  const rev0 = makeBelt([
    ...toolServer("alpha", [
      { name: "check_links", fingerprint: ALPHA_BAD_CHECK },
      { name: "run_audit", fingerprint: ALPHA_BAD_AUDIT },
    ]),
    ...toolServer("beta", [
      { name: "check_links", fingerprint: BETA_BAD_CHECK },
      { name: "run_audit", fingerprint: BETA_BAD_AUDIT },
    ]),
  ]);

  // Rev 1: fix only alpha's check_links; sibling errors remain unchanged.
  const rev1 = makeBelt([
    ...toolServer("alpha", [
      { name: "check_links", fingerprint: GOOD_FINGERPRINT },
      { name: "run_audit", fingerprint: ALPHA_BAD_AUDIT },
    ]),
    ...toolServer("beta", [
      { name: "check_links", fingerprint: BETA_BAD_CHECK },
      { name: "run_audit", fingerprint: BETA_BAD_AUDIT },
    ]),
  ]);

  // Rev 2: reorder both servers (beta first, alpha second) and reverse tools
  // inside both servers so every tool changes both itemIndex and toolIndex.
  const rev2 = makeBelt([
    ...toolServer("beta", [
      { name: "run_audit", fingerprint: BETA_BAD_AUDIT },
      { name: "check_links", fingerprint: BETA_BAD_CHECK },
    ]),
    ...toolServer("alpha", [
      { name: "run_audit", fingerprint: ALPHA_BAD_AUDIT },
      { name: "check_links", fingerprint: GOOD_FINGERPRINT },
    ]),
  ]);

  // Rev 3: temporarily interrupt parsing with tab indentation.
  const rev3Syntax = [
    "format_version: 1",
    "name: server-reorder-history",
    'version: "1.0.0"',
    'description: "Synthetic belt for server reordering repair history tests."',
    "items:",
    "\t- kind: tool",
    "\t  server: beta",
  ].join("\n");

  // Rev 4: recover parsing at the reordered state with alpha.check_links still fixed.
  const rev4Recovered = rev2;

  // Rev 5: undo the earlier fix to alpha.check_links at its new location
  // (items[1].tools[1]) while keeping the reordered layout.
  const rev5UndoAtNewLocation = makeBelt([
    ...toolServer("beta", [
      { name: "run_audit", fingerprint: BETA_BAD_AUDIT },
      { name: "check_links", fingerprint: BETA_BAD_CHECK },
    ]),
    ...toolServer("alpha", [
      { name: "run_audit", fingerprint: ALPHA_BAD_AUDIT },
      { name: "check_links", fingerprint: ALPHA_BAD_CHECK },
    ]),
  ]);

  const docs = [
    rev0,
    rev1,
    rev2,
    rev3Syntax,
    rev4Recovered,
    rev5UndoAtNewLocation,
  ];
  const history = buildBeltRepairUndoHistory(docs);

  assert.equal(Object.hasOwn(history, "belt"), false);
  assert.equal(history.revisionCount, docs.length);
  assert.equal(history.currentRevision, 5);
  assert.equal(history.currentOk, false);

  for (let i = 0; i < docs.length; i++) {
    assertMatchesFreshReadAndOutline(docs[i], history.revisions[i]);
  }

  // Revision 0: all four fingerprint errors are first reports.
  const r0 = history.revisions[0];
  assert.equal(r0.syntaxFailure, false);
  assert.equal(r0.diagnostics.length, 4);
  assert.equal(r0.resolved.length, 0);
  assert.equal(r0.deferred.length, 0);
  for (const diag of r0.diagnostics) {
    assert.equal(diag.status, "first-report");
    assert.equal(diag.earlierRevision, undefined);
    assert.equal(diag.resolvedAtRevision, undefined);
    assert.match(diag.fix, EXPECTED_FIX_PATTERN);
  }
  assert.deepEqual(
    r0.diagnostics.map((d) => d.field),
    [
      "items[0].tools[0].fingerprint",
      "items[0].tools[1].fingerprint",
      "items[1].tools[0].fingerprint",
      "items[1].tools[1].fingerprint",
    ],
  );

  // Revision 1: fixing alpha.check_links resolves only items[0].tools[0].fingerprint.
  const r1 = history.revisions[1];
  assert.equal(r1.syntaxFailure, false);
  assert.equal(r1.resolved.length, 1);
  assert.equal(r1.resolved[0].field, "items[0].tools[0].fingerprint");
  assert.equal(r1.resolved[0].line, lineContaining(rev0, ALPHA_BAD_CHECK));
  assert.equal(r1.diagnostics.length, 3);
  for (const diag of r1.diagnostics) {
    assert.equal(diag.status, "continuing");
    assert.equal(diag.earlierRevision, 0);
    assert.equal(diag.resolvedAtRevision, undefined);
    assert.match(diag.fix, EXPECTED_FIX_PATTERN);
  }

  // Revision 2: reordering moves all remaining sibling errors without resolving them.
  const r2 = history.revisions[2];
  assert.equal(r2.syntaxFailure, false);
  assert.equal(r2.resolved.length, 0);
  assert.equal(r2.diagnostics.length, 3);
  assert.deepEqual(
    r2.diagnostics.map((d) => d.field),
    [
      "items[0].tools[0].fingerprint",
      "items[0].tools[1].fingerprint",
      "items[1].tools[0].fingerprint",
    ],
  );
  const byFieldRev2 = new Map(r2.diagnostics.map((d) => [d.field, d]));
  assert.equal(
    byFieldRev2.get("items[0].tools[0].fingerprint").line,
    lineContaining(rev2, BETA_BAD_AUDIT),
  );
  assert.equal(
    byFieldRev2.get("items[0].tools[1].fingerprint").line,
    lineContaining(rev2, BETA_BAD_CHECK),
  );
  assert.equal(
    byFieldRev2.get("items[1].tools[0].fingerprint").line,
    lineContaining(rev2, ALPHA_BAD_AUDIT),
  );
  for (const diag of r2.diagnostics) {
    assert.equal(diag.status, "continuing");
    assert.equal(diag.earlierRevision, 1);
    assert.equal(diag.resolvedAtRevision, undefined);
    assert.match(diag.fix, EXPECTED_FIX_PATTERN);
  }

  // Revision 3: syntax failure defers the 3 active field errors and never resolves them.
  const r3 = history.revisions[3];
  assert.equal(r3.ok, false);
  assert.equal(r3.syntaxFailure, true);
  assert.equal(r3.resolved.length, 0);
  assert.equal(r3.deferred.length, 3);
  assert.deepEqual(r3.deferred.map((p) => p.field).sort(), [
    "items[0].tools[0].fingerprint",
    "items[0].tools[1].fingerprint",
    "items[1].tools[0].fingerprint",
  ]);
  assert.equal(r3.diagnostics.length, 1);
  assert.equal(r3.diagnostics[0].status, "first-report");
  assert.equal(r3.diagnostics[0].field, "$");
  assert.match(r3.diagnostics[0].message, /Tab indentation/i);

  // Revision 4: recovery clears the syntax error and keeps sibling errors continuing
  // from revision 2 (never marked returned).
  const r4 = history.revisions[4];
  assert.equal(r4.syntaxFailure, false);
  assert.equal(r4.deferred.length, 0);
  assert.equal(r4.resolved.length, 1);
  assert.equal(r4.resolved[0].field, "$");
  assert.equal(r4.diagnostics.length, 3);
  const byFieldRev4 = new Map(r4.diagnostics.map((d) => [d.field, d]));
  assert.equal(
    byFieldRev4.get("items[0].tools[0].fingerprint").line,
    lineContaining(rev4Recovered, BETA_BAD_AUDIT),
  );
  assert.equal(
    byFieldRev4.get("items[0].tools[1].fingerprint").line,
    lineContaining(rev4Recovered, BETA_BAD_CHECK),
  );
  assert.equal(
    byFieldRev4.get("items[1].tools[0].fingerprint").line,
    lineContaining(rev4Recovered, ALPHA_BAD_AUDIT),
  );
  for (const diag of r4.diagnostics) {
    assert.equal(diag.status, "continuing");
    assert.equal(diag.earlierRevision, 2);
    assert.equal(diag.resolvedAtRevision, undefined);
    assert.match(diag.fix, EXPECTED_FIX_PATTERN);
  }

  // Revision 5: undoing alpha.check_links at its new location marks it returned
  // with alpha's original revision (0) and fix revision (1). Sibling errors keep
  // their own continuing history from revision 4.
  const r5 = history.revisions[5];
  assert.equal(r5.syntaxFailure, false);
  assert.equal(r5.resolved.length, 0);
  assert.equal(r5.deferred.length, 0);
  assert.equal(r5.diagnostics.length, 4);

  const byFieldRev5 = new Map(r5.diagnostics.map((d) => [d.field, d]));
  const returned = byFieldRev5.get("items[1].tools[1].fingerprint");
  assert.ok(
    returned,
    "Expected returned diagnostic at alpha's new check_links location",
  );
  assert.equal(returned.status, "returned");
  assert.equal(returned.earlierRevision, 0);
  assert.equal(returned.resolvedAtRevision, 1);
  assert.equal(
    returned.line,
    lineContaining(rev5UndoAtNewLocation, ALPHA_BAD_CHECK),
  );
  assert.match(returned.fix, EXPECTED_FIX_PATTERN);

  // Confirm the returned diagnostic's field path maps to server alpha / check_links
  // in the reordered document.
  const returnedLine = rev5UndoAtNewLocation.split("\n")[returned.line - 1];
  assert.match(returnedLine, new RegExp(ALPHA_BAD_CHECK));

  // Unchanged sibling errors keep their own history.
  for (const [field, marker] of [
    ["items[0].tools[0].fingerprint", BETA_BAD_AUDIT],
    ["items[0].tools[1].fingerprint", BETA_BAD_CHECK],
    ["items[1].tools[0].fingerprint", ALPHA_BAD_AUDIT],
  ]) {
    const sibling = byFieldRev5.get(field);
    assert.ok(sibling, `Expected continuing sibling diagnostic at ${field}`);
    assert.equal(sibling.status, "continuing");
    assert.equal(sibling.earlierRevision, 4);
    assert.equal(sibling.resolvedAtRevision, undefined);
    assert.equal(sibling.line, lineContaining(rev5UndoAtNewLocation, marker));
    assert.match(sibling.fix, EXPECTED_FIX_PATTERN);
  }

  // CRLF input produces the exact same history.
  const crlfHistory = buildBeltRepairUndoHistory(
    docs.map((doc) => doc.replaceAll("\n", "\r\n")),
  );
  assert.deepEqual(crlfHistory, history);
});

test("never silently pairs ambiguous repeated server/tool identities by row number", () => {
  // Two indistinguishable server entries sharing the same server name, package,
  // and tool name, each with an invalid fingerprint.
  const duplicateServersRev0 = makeBelt([
    ...toolServer("dup", [
      { name: "check_links", fingerprint: ALPHA_BAD_CHECK },
    ]),
    ...toolServer("dup", [
      { name: "check_links", fingerprint: BETA_BAD_CHECK },
    ]),
  ]);

  // Swap their row order across revisions.
  const duplicateServersRev1 = makeBelt([
    ...toolServer("dup", [
      { name: "check_links", fingerprint: BETA_BAD_CHECK },
    ]),
    ...toolServer("dup", [
      { name: "check_links", fingerprint: ALPHA_BAD_CHECK },
    ]),
  ]);

  // Interrupt parsing, then restore the swapped layout.
  const syntaxInterruption = [
    "format_version: 1",
    "name: server-reorder-history",
    'version: "1.0.0"',
    "items:",
    "\t- kind: tool",
  ].join("\n");

  const docs = [
    duplicateServersRev0,
    duplicateServersRev1,
    syntaxInterruption,
    duplicateServersRev1,
  ];
  const history = buildBeltRepairUndoHistory(docs);

  for (let i = 0; i < docs.length; i++) {
    assertMatchesFreshReadAndOutline(docs[i], history.revisions[i]);
  }

  for (const revIndex of [0, 1, 3]) {
    const fpDiags = history.revisions[revIndex].diagnostics.filter((d) =>
      d.field.endsWith(".fingerprint"),
    );
    assert.equal(fpDiags.length, 2);
    for (const diag of fpDiags) {
      assert.equal(diag.status, "ambiguous");
      assert.equal(diag.earlierRevision, undefined);
      assert.equal(diag.resolvedAtRevision, undefined);
      assert.match(diag.fix, EXPECTED_FIX_PATTERN);
      if (revIndex === 0) {
        assert.equal(diag.candidateRevisions, undefined);
      } else if (revIndex === 1) {
        assert.deepEqual(diag.candidateRevisions, [0]);
      } else {
        assert.deepEqual(diag.candidateRevisions, [0, 1]);
      }
    }
  }
});
