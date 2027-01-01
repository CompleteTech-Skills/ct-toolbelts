import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";
import { readBeltWithDiagnosticTabStopLocations } from "../packages/core/src/belt-diagnostic-tab-stop-locations.ts";

const MODE = "local";
const EOL = "\r\n";
const TAB_WIDTHS = [4, 8];
const BAD_FINGERPRINT = "sha256:bad";
const GOOD_FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const GOOD_FINGERPRINT_B = `sha256:${"b".repeat(64)}`;

function toolFlow(server, toolName, fingerprint, sep = "\t") {
  return `{"kind": "tool",${sep}"server": "${server}",${sep}"package": "npm:@example-org/${server}@1.0.0",${sep}"tools": [{"name": "${toolName}",${sep}"fingerprint": "${fingerprint}"}]}`;
}

function expectedPosition(source, lineNumber, needle, tabWidth) {
  const lines = source.split(EOL);
  const line = lines[lineNumber - 1];
  assert.notEqual(line, undefined, `missing line ${lineNumber}`);
  const utf16Index = line.indexOf(needle);
  assert.notEqual(
    utf16Index,
    -1,
    `missing ${JSON.stringify(needle)} on line ${lineNumber}`,
  );
  const prefix = line.slice(0, utf16Index);
  const column = [...prefix].length + 1;
  let displayColumn = 1;
  for (const ch of prefix) {
    if (ch === "\t") {
      displayColumn += tabWidth - ((displayColumn - 1) % tabWidth);
    } else {
      displayColumn += 1;
    }
  }
  const lineStartOffset =
    Buffer.byteLength(lines.slice(0, lineNumber - 1).join(EOL), "utf8") +
    (lineNumber > 1 ? EOL.length : 0);
  const byteOffset = lineStartOffset + Buffer.byteLength(prefix, "utf8");
  return {
    column,
    displayColumn,
    marker: `${" ".repeat(displayColumn - 1)}^`,
    byteOffset,
  };
}

function assertNoPartialBelt(value, label) {
  assert.equal(value.ok, false, `${label}: expected failure`);
  assert.equal(
    Object.hasOwn(value, "belt"),
    false,
    `${label}: invalid revision must not yield a partial belt`,
  );
}

function assertMatchesTabStopReader(source, revisionState, expectations) {
  assert.equal(revisionState.ok, false);
  assert.equal(Object.hasOwn(revisionState, "belt"), false);

  for (const tabWidth of TAB_WIDTHS) {
    const located = readBeltWithDiagnosticTabStopLocations(
      source,
      MODE,
      tabWidth,
    );
    assertNoPartialBelt(
      located,
      `revision ${revisionState.revision} tabWidth=${tabWidth}`,
    );
    assert.equal(
      revisionState.diagnostics.length,
      expectations.length,
      `revision ${revisionState.revision}: unexpected diagnostic count`,
    );

    for (let i = 0; i < expectations.length; i++) {
      const exp = expectations[i];
      const histDiag = revisionState.diagnostics[i];
      const tabDiag = located.problems[i];

      assert.equal(histDiag.status, exp.status);
      assert.equal(histDiag.field, exp.field);
      assert.equal(histDiag.line, exp.line);
      assert.equal(tabDiag.field, exp.field);
      assert.equal(tabDiag.line, exp.line);
      assert.equal(tabDiag.fix, histDiag.fix);
      assert.equal(tabDiag.message, histDiag.message);

      if (exp.earlierRevision !== undefined) {
        assert.equal(histDiag.earlierRevision, exp.earlierRevision);
      }
      if (exp.resolvedAtRevision !== undefined) {
        assert.equal(histDiag.resolvedAtRevision, exp.resolvedAtRevision);
      }
      if (exp.candidateRevisions !== undefined) {
        assert.deepEqual(histDiag.candidateRevisions, exp.candidateRevisions);
      }

      const pos = expectedPosition(source, exp.line, exp.needle, tabWidth);
      assert.equal(tabDiag.column, pos.column);
      assert.equal(tabDiag.displayColumn, pos.displayColumn);
      assert.equal(tabDiag.marker, pos.marker);
      assert.equal(tabDiag.byteOffset, pos.byteOffset);
      assert.ok(
        Buffer.from(source, "utf8")
          .subarray(tabDiag.byteOffset)
          .toString("utf8")
          .startsWith(exp.needle),
        `revision ${revisionState.revision} tabWidth=${tabWidth}: byteOffset must point at ${exp.needle}`,
      );
    }
  }
}

test("returned error after repair, move, and syntax error points to new tab columns (local)", () => {
  // Rev 0: two similar invalid fingerprint fields in flow syntax with tabs,
  // multibyte text before the field, and CRLF endings.
  const makeRev = ({ description, items, item1Prefix, item2Prefix }) =>
    [
      "{",
      '"format_version": 1,\t"name": "undo-tab-columns",\t"version": "1.0.0",',
      `"description": "${description}",\t"items": [${item1Prefix}${items[0]},`,
      `${item2Prefix}${items[1]}]`,
      "}",
      "",
    ].join(EOL);

  const r0 = makeRev({
    description: "café 🧰",
    items: [
      toolFlow("alpha", "check_alpha", BAD_FINGERPRINT, "\t"),
      toolFlow("beta", "check_beta", BAD_FINGERPRINT, "\t"),
    ],
    item1Prefix: "\t",
    item2Prefix: "\t",
  });

  // Rev 1: repair alpha; beta remains invalid.
  const r1 = makeRev({
    description: "café 🧰",
    items: [
      toolFlow("alpha", "check_alpha", GOOD_FINGERPRINT_A, "\t"),
      toolFlow("beta", "check_beta", BAD_FINGERPRINT, "\t"),
    ],
    item1Prefix: "\t",
    item2Prefix: "\t",
  });

  // Rev 2: move surviving invalid item (beta) to items[0] on line 3.
  const r2 = makeRev({
    description: "café 🧰 日本語",
    items: [
      toolFlow("beta", "check_beta", BAD_FINGERPRINT, "\t"),
      toolFlow("alpha", "check_alpha", GOOD_FINGERPRINT_A, "\t"),
    ],
    item1Prefix: "\t\t",
    item2Prefix: "\t",
  });

  // Rev 3: temporary syntax error (unclosed flow document).
  const r3 = r2.replace(/\}\r\n$/, "");

  // Rev 4: restore alpha's invalid fingerprint on line 4 at a different column
  // (more leading tabs and spaces after legal flow-syntax separation).
  const r4 = makeRev({
    description: "日本語 🚀 updated café",
    items: [
      toolFlow("beta", "check_beta", BAD_FINGERPRINT, "\t\t"),
      toolFlow("alpha", "check_alpha", BAD_FINGERPRINT, " \t"),
    ],
    item1Prefix: "\t",
    item2Prefix: "  \t\t",
  });

  // Rev 5: clean final local belt.
  const r5 = makeRev({
    description: "日本語 🚀 updated café",
    items: [
      toolFlow("beta", "check_beta", GOOD_FINGERPRINT_B, "\t\t"),
      toolFlow("alpha", "check_alpha", GOOD_FINGERPRINT_A, " \t"),
    ],
    item1Prefix: "\t",
    item2Prefix: "  \t\t",
  });

  const revisions = [r0, r1, r2, r3, r4, r5];
  const history = buildBeltRepairUndoHistory(revisions, MODE);

  assert.equal(history.revisionCount, revisions.length);
  assert.equal(history.currentRevision, 5);
  assert.equal(history.currentOk, true);
  assert.deepEqual(history.diagnostics, []);
  assert.deepEqual(history.deferred, []);
  assert.equal(Object.hasOwn(history, "belt"), false);

  // Confirm multibyte prefix actually separates UTF-8 byte offset from UTF-16
  // index and code-point column on line 3.
  const line3R0 = r0.split(EOL)[2];
  const fpKey = '"fingerprint"';
  const fpPrefixR0 = line3R0.slice(0, line3R0.indexOf(fpKey));
  assert.ok(
    Buffer.byteLength(fpPrefixR0, "utf8") > fpPrefixR0.length,
    "UTF-8 byte length must exceed UTF-16 length before field",
  );
  assert.ok(
    fpPrefixR0.length > [...fpPrefixR0].length,
    "UTF-16 length must exceed code-point count because of surrogate pair",
  );

  // Rev 0: both invalid fingerprints first-reported on lines 3 and 4.
  assertMatchesTabStopReader(r0, history.revisions[0], [
    {
      status: "first-report",
      field: "items[0].tools[0].fingerprint",
      line: 3,
      needle: fpKey,
    },
    {
      status: "first-report",
      field: "items[1].tools[0].fingerprint",
      line: 4,
      needle: fpKey,
    },
  ]);

  // Rev 1: alpha resolved, beta continues.
  assert.equal(history.revisions[1].resolved.length, 1);
  assert.equal(
    history.revisions[1].resolved[0].field,
    "items[0].tools[0].fingerprint",
  );
  assertMatchesTabStopReader(r1, history.revisions[1], [
    {
      status: "continuing",
      field: "items[1].tools[0].fingerprint",
      line: 4,
      needle: fpKey,
      earlierRevision: 0,
    },
  ]);

  // Rev 2: beta moved to items[0] on line 3, still continuing.
  assertMatchesTabStopReader(r2, history.revisions[2], [
    {
      status: "continuing",
      field: "items[0].tools[0].fingerprint",
      line: 3,
      needle: fpKey,
      earlierRevision: 1,
    },
  ]);

  // Rev 3: temporary syntax failure defers beta without resolving it, and
  // yields no partial belt from either API.
  const r3State = history.revisions[3];
  assert.equal(r3State.ok, false);
  assert.equal(r3State.syntaxFailure, true);
  assert.equal(Object.hasOwn(r3State, "belt"), false);
  assert.equal(r3State.resolved.length, 0);
  assert.equal(r3State.deferred.length, 1);
  assert.equal(r3State.deferred[0].field, "items[0].tools[0].fingerprint");
  for (const tabWidth of TAB_WIDTHS) {
    assertNoPartialBelt(
      readBeltWithDiagnosticTabStopLocations(r3, MODE, tabWidth),
      `rev 3 tabWidth=${tabWidth}`,
    );
  }

  // Rev 4: syntax error resolved, beta continues at items[0], alpha returns at
  // items[1] on line 4 in a different column than Rev 0.
  assert.equal(history.revisions[4].syntaxFailure, false);
  assert.ok(
    history.revisions[4].resolved.some((problem) => problem.field === "$"),
    "syntax error should be marked resolved once flow syntax parses again",
  );
  assertMatchesTabStopReader(r4, history.revisions[4], [
    {
      status: "continuing",
      field: "items[0].tools[0].fingerprint",
      line: 3,
      needle: fpKey,
      earlierRevision: 2,
    },
    {
      status: "returned",
      field: "items[1].tools[0].fingerprint",
      line: 4,
      needle: fpKey,
      earlierRevision: 0,
      resolvedAtRevision: 1,
    },
  ]);

  // Confirm the returned alpha error moved to a different column and display
  // column at both tab widths, and that tab widths 4 and 8 produce distinct
  // expanded columns for the current text.
  const r0Alpha4 = readBeltWithDiagnosticTabStopLocations(r0, MODE, 4)
    .problems[0];
  const r0Alpha8 = readBeltWithDiagnosticTabStopLocations(r0, MODE, 8)
    .problems[0];
  const r4Alpha4 = readBeltWithDiagnosticTabStopLocations(r4, MODE, 4)
    .problems[1];
  const r4Alpha8 = readBeltWithDiagnosticTabStopLocations(r4, MODE, 8)
    .problems[1];
  assert.notEqual(r4Alpha4.column, r0Alpha4.column);
  assert.notEqual(r4Alpha4.displayColumn, r0Alpha4.displayColumn);
  assert.notEqual(r4Alpha8.displayColumn, r0Alpha8.displayColumn);
  assert.notEqual(r4Alpha4.displayColumn, r4Alpha8.displayColumn);
  assert.notEqual(r4Alpha4.line, r0Alpha4.line);

  // Rev 5: clean document succeeds in local mode and returns the full belt.
  for (const tabWidth of TAB_WIDTHS) {
    const clean = readBeltWithDiagnosticTabStopLocations(r5, MODE, tabWidth);
    assert.equal(clean.ok, true);
    assert.equal(clean.belt.name, "undo-tab-columns");
    assert.equal(clean.belt.items.length, 2);
  }
});

test("preserves ambiguity when indistinguishable repairs recur across tab-shifted local revisions", () => {
  const makeAmbiguous = (fingerprints, prefixes, sep = "\t") =>
    [
      "{",
      '"format_version": 1,\t"name": "ambiguous-undo",\t"version": "1.0.0",',
      `"description": "café 🧰",\t"items": [${prefixes[0]}{"kind": "tool",${sep}"tools": [{"name": "check",${sep}"fingerprint": "${fingerprints[0]}"}]},`,
      `${prefixes[1]}{"kind": "tool",${sep}"tools": [{"name": "check",${sep}"fingerprint": "${fingerprints[1]}"}]}]`,
      "}",
      "",
    ].join(EOL);

  // Two indistinguishable addressless tool entries with identical invalid
  // fingerprint errors on lines 3 and 4.
  const r0 = makeAmbiguous([BAD_FINGERPRINT, BAD_FINGERPRINT], ["\t", "\t"]);
  // Repair only one of the two indistinguishable items; ambiguity must persist.
  const r1 = makeAmbiguous([GOOD_FINGERPRINT_A, BAD_FINGERPRINT], ["\t", "\t"]);
  // Temporary syntax error defers the ambiguous fingerprint diagnostic.
  const r2 = r1.replace(/\}\r\n$/, "");
  // Restore the second invalid fingerprint at new tab-indented columns.
  const r3 = makeAmbiguous(
    [BAD_FINGERPRINT, BAD_FINGERPRINT],
    ["\t\t", " \t\t"],
    "\t\t",
  );

  const history = buildBeltRepairUndoHistory([r0, r1, r2, r3], MODE);
  assert.equal(history.currentOk, false);
  assert.equal(Object.hasOwn(history, "belt"), false);

  const fpKey = '"fingerprint"';
  const r0State = history.revisions[0];
  assert.equal(r0State.ok, false);
  assert.equal(r0State.syntaxFailure, false);
  const r0FpDiags = r0State.diagnostics.filter((d) =>
    d.field.endsWith(".fingerprint"),
  );
  assert.equal(r0FpDiags.length, 2);
  assert.ok(r0FpDiags.every((d) => d.status === "ambiguous"));

  const r1State = history.revisions[1];
  assert.equal(r1State.ok, false);
  const r1FpDiags = r1State.diagnostics.filter((d) =>
    d.field.endsWith(".fingerprint"),
  );
  assert.equal(r1FpDiags.length, 1);
  assert.equal(r1FpDiags[0].status, "ambiguous");
  assert.deepEqual(r1FpDiags[0].candidateRevisions, [0]);

  const r2State = history.revisions[2];
  assert.equal(r2State.ok, false);
  assert.equal(r2State.syntaxFailure, true);
  assert.equal(r2State.resolved.length, 0);
  assert.ok(
    r2State.deferred.some((d) => d.field.endsWith(".fingerprint")),
    "syntax error must defer active ambiguous fingerprint diagnostic",
  );

  const r3State = history.revisions[3];
  assert.equal(r3State.ok, false);
  assert.equal(r3State.syntaxFailure, false);
  const r3FpDiags = r3State.diagnostics.filter((d) =>
    d.field.endsWith(".fingerprint"),
  );
  assert.equal(r3FpDiags.length, 2);
  assert.ok(r3FpDiags.every((d) => d.status === "ambiguous"));
  assert.ok(
    r3FpDiags.every((d) => d.candidateRevisions?.includes(0)),
    "ambiguous diagnostics must retain earlier candidate revisions",
  );

  // Every invalid revision must match tab-stop locations at both widths and
  // yield no partial belt.
  for (const [revIndex, source] of [r0, r1, r2, r3].entries()) {
    assert.equal(Object.hasOwn(history.revisions[revIndex], "belt"), false);
    for (const tabWidth of TAB_WIDTHS) {
      const located = readBeltWithDiagnosticTabStopLocations(
        source,
        MODE,
        tabWidth,
      );
      assertNoPartialBelt(
        located,
        `ambiguous rev ${revIndex} tabWidth=${tabWidth}`,
      );
      if (revIndex !== 2) {
        const expectedLine = revIndex === 1 ? 4 : 3;
        const fpProblem = located.problems.find(
          (p) => p.field.endsWith(".fingerprint") && p.line === expectedLine,
        );
        assert.ok(fpProblem);
        const pos = expectedPosition(source, expectedLine, fpKey, tabWidth);
        assert.equal(fpProblem.column, pos.column);
        assert.equal(fpProblem.displayColumn, pos.displayColumn);
        assert.equal(fpProblem.marker, pos.marker);
        assert.equal(fpProblem.byteOffset, pos.byteOffset);
      }
    }
  }
});
