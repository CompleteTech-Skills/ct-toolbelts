import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";
import { readBeltWithDiagnosticSelections } from "../packages/core/src/belt-diagnostic-selection-range.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const BAD_COMMIT_ALPHA = '"0123456789abcdef-alpha"';
const BAD_COMMIT_BETA = '"0123456789abcdef-beta"';
const BAD_FP_ALPHA = '"sha256:bad-alpha"';
const BAD_FP_BETA = '"sha256:bad-beta"';

function lineNumberAt(text, offset) {
  return text.slice(0, offset).split(/\r\n|\r|\n/).length;
}

function exactSingleIndex(text, needle) {
  const start = text.indexOf(needle);
  assert.notEqual(start, -1, `missing needle ${JSON.stringify(needle)}`);
  assert.equal(
    text.indexOf(needle, start + needle.length),
    -1,
    `expected unique occurrence of ${JSON.stringify(needle)}`,
  );
  return {
    start,
    end: start + needle.length,
    line: lineNumberAt(text, start),
  };
}

function skillFlowBelt({
  firstCommit,
  secondCommit,
  includeLocalServer = false,
  eol = "\n",
}) {
  const lines = [
    "format_version: 1",
    "name: field-swap-selection",
    'version: "1.0.0"',
    'description: "Non-BMP prefix 🧰🚀 café 日本語 before items."',
    "items:",
    `  - {kind: skill, name: "alpha", repo: "github.com/example-org/alpha-skills", path: "skills/alpha", commit: ${firstCommit}}`,
    `  - {kind: skill, name: "beta", repo: "github.com/example-org/beta-skills", path: "skills/beta", commit: ${secondCommit}}`,
  ];
  if (includeLocalServer) {
    lines.push(
      '  - {kind: tool, server: "local-helper", tools: [{name: "inspect", fingerprint: "' +
        VALID_FINGERPRINT +
        '"}]}',
    );
  }
  lines.push("");
  return lines.join(eol);
}

function toolFlowBelt({
  firstFp,
  secondFp,
  includeLocalServer = false,
  eol = "\n",
}) {
  const lines = [
    "format_version: 1",
    "name: tool-swap-selection",
    'version: "1.0.0"',
    'description: "Non-BMP header 🧭✨ café before tools."',
    "items:",
    `  - {kind: tool, server: "alpha-tools 🧰🚀 café", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "check_alpha", fingerprint: ${firstFp}}]}`,
    `  - {kind: tool, server: "beta-tools 🧭✨ 日本語", package: "npm:@example-org/beta@1.0.0", tools: [{name: "check_beta", fingerprint: ${secondFp}}]}`,
  ];
  if (includeLocalServer) {
    lines.push(
      `  - {kind: tool, server: "local-only", tools: [{name: "run_local", fingerprint: "${VALID_FINGERPRINT}"}]}`,
    );
  }
  lines.push("");
  return lines.join(eol);
}

function assertNoPartialBelt(value, label) {
  assert.equal(
    Object.hasOwn(value, "belt"),
    false,
    `${label} must not expose a partial belt`,
  );
}

function assertSelectionsMatchRevision(
  text,
  historyRevision,
  expectedItems,
  mode,
) {
  const selected = readBeltWithDiagnosticSelections(text, mode);
  assert.equal(selected.ok, false);
  assertNoPartialBelt(selected, `selected(${mode})`);
  assert.equal(historyRevision.ok, false);
  assert.equal(historyRevision.syntaxFailure, false);
  assertNoPartialBelt(historyRevision, `historyRevision(${mode})`);

  assert.equal(selected.problems.length, expectedItems.length);
  assert.equal(historyRevision.diagnostics.length, expectedItems.length);

  for (const expected of expectedItems) {
    const selProblem = selected.problems.find(
      (p) => p.field === expected.field,
    );
    const histDiag = historyRevision.diagnostics.find(
      (d) => d.field === expected.field,
    );
    assert.ok(selProblem, `missing selected diagnostic for ${expected.field}`);
    assert.ok(histDiag, `missing history diagnostic for ${expected.field}`);

    const loc = exactSingleIndex(text, expected.value);

    assert.equal(selProblem.line, loc.line);
    assert.equal(histDiag.line, loc.line);
    assert.equal(selProblem.message, histDiag.message);
    assert.equal(selProblem.fix, histDiag.fix);
    assert.match(selProblem.fix, expected.fixPattern);

    assert.ok(selProblem.selection, `missing selection for ${expected.field}`);
    assert.equal(selProblem.selection.kind, expected.kind ?? "value");
    assert.equal(selProblem.selection.start, loc.start);
    assert.equal(selProblem.selection.end, loc.end);
    assert.equal(
      text.slice(selProblem.selection.start, selProblem.selection.end),
      expected.value,
    );
  }
}

test("selection ranges track swapped quoted skill commits after non-BMP text across fix, undo, and redo", () => {
  const commitFixPattern = /40 or 64 lowercase hexadecimal/i;

  const revInitial = skillFlowBelt({
    firstCommit: BAD_COMMIT_ALPHA,
    secondCommit: BAD_COMMIT_BETA,
  });
  const revSwapped = skillFlowBelt({
    firstCommit: BAD_COMMIT_BETA,
    secondCommit: BAD_COMMIT_ALPHA,
  });
  const revFixedOne = skillFlowBelt({
    firstCommit: VALID_COMMIT,
    secondCommit: BAD_COMMIT_ALPHA,
  });

  const revisions = [
    revInitial,
    revSwapped,
    revFixedOne,
    revSwapped,
    revFixedOne,
  ];
  const history = buildBeltRepairUndoHistory(revisions, "portable");

  assert.equal(history.revisionCount, 5);
  assert.equal(history.currentRevision, 4);
  assert.equal(history.currentOk, false);
  assertNoPartialBelt(history, "history");

  // Rev 0: initial positions
  assertSelectionsMatchRevision(
    revInitial,
    history.revisions[0],
    [
      {
        field: "items[0].commit",
        value: BAD_COMMIT_ALPHA,
        fixPattern: commitFixPattern,
      },
      {
        field: "items[1].commit",
        value: BAD_COMMIT_BETA,
        fixPattern: commitFixPattern,
      },
    ],
    "portable",
  );
  assert.ok(
    history.revisions[0].diagnostics.every((d) => d.status === "first-report"),
  );

  // Rev 1: offending lines swapped between the two items, same diagnostic count (2)
  assert.equal(
    history.revisions[1].diagnostics.length,
    history.revisions[0].diagnostics.length,
  );
  assertSelectionsMatchRevision(
    revSwapped,
    history.revisions[1],
    [
      {
        field: "items[0].commit",
        value: BAD_COMMIT_BETA,
        fixPattern: commitFixPattern,
      },
      {
        field: "items[1].commit",
        value: BAD_COMMIT_ALPHA,
        fixPattern: commitFixPattern,
      },
    ],
    "portable",
  );
  for (const diag of history.revisions[1].diagnostics) {
    assert.equal(diag.status, "continuing");
    assert.equal(diag.earlierRevision, 0);
  }

  // Rev 2: fix item 0, item 1 keeps its swapped offending value
  assertSelectionsMatchRevision(
    revFixedOne,
    history.revisions[2],
    [
      {
        field: "items[1].commit",
        value: BAD_COMMIT_ALPHA,
        fixPattern: commitFixPattern,
      },
    ],
    "portable",
  );
  assert.equal(history.revisions[2].resolved.length, 1);
  assert.equal(history.revisions[2].resolved[0].field, "items[0].commit");
  assert.equal(history.revisions[2].diagnostics[0].status, "continuing");

  // Rev 3: undo back to swapped state
  assertSelectionsMatchRevision(
    revSwapped,
    history.revisions[3],
    [
      {
        field: "items[0].commit",
        value: BAD_COMMIT_BETA,
        fixPattern: commitFixPattern,
      },
      {
        field: "items[1].commit",
        value: BAD_COMMIT_ALPHA,
        fixPattern: commitFixPattern,
      },
    ],
    "portable",
  );
  const returnedDiag = history.revisions[3].diagnostics.find(
    (d) => d.field === "items[0].commit",
  );
  assert.equal(returnedDiag?.status, "returned");
  assert.equal(returnedDiag?.resolvedAtRevision, 2);
  assert.equal(
    history.revisions[3].diagnostics.find((d) => d.field === "items[1].commit")
      ?.status,
    "continuing",
  );

  // Rev 4: redo fix on item 0
  assertSelectionsMatchRevision(
    revFixedOne,
    history.revisions[4],
    [
      {
        field: "items[1].commit",
        value: BAD_COMMIT_ALPHA,
        fixPattern: commitFixPattern,
      },
    ],
    "portable",
  );
  assert.equal(history.revisions[4].resolved.length, 1);
  assert.equal(history.revisions[4].resolved[0].field, "items[0].commit");
});

test("compares local and portable selections when an addressless local server is present", () => {
  const commitFixPattern = /40 or 64 lowercase hexadecimal/i;
  const originFixPattern = /Add exactly one package or URL origin/i;

  const revInitial = skillFlowBelt({
    firstCommit: BAD_COMMIT_ALPHA,
    secondCommit: BAD_COMMIT_BETA,
    includeLocalServer: true,
    eol: "\r\n",
  });
  const revSwapped = skillFlowBelt({
    firstCommit: BAD_COMMIT_BETA,
    secondCommit: BAD_COMMIT_ALPHA,
    includeLocalServer: true,
    eol: "\r\n",
  });
  const revFixedOne = skillFlowBelt({
    firstCommit: BAD_COMMIT_BETA,
    secondCommit: VALID_COMMIT,
    includeLocalServer: true,
    eol: "\r\n",
  });

  const revisions = [
    revInitial,
    revSwapped,
    revFixedOne,
    revSwapped,
    revFixedOne,
  ];
  const localHistory = buildBeltRepairUndoHistory(revisions, "local");
  const portableHistory = buildBeltRepairUndoHistory(revisions, "portable");

  assertNoPartialBelt(localHistory, "localHistory");
  assertNoPartialBelt(portableHistory, "portableHistory");

  const expectedByRevision = [
    [
      {
        field: "items[0].commit",
        value: BAD_COMMIT_ALPHA,
        fixPattern: commitFixPattern,
      },
      {
        field: "items[1].commit",
        value: BAD_COMMIT_BETA,
        fixPattern: commitFixPattern,
      },
    ],
    [
      {
        field: "items[0].commit",
        value: BAD_COMMIT_BETA,
        fixPattern: commitFixPattern,
      },
      {
        field: "items[1].commit",
        value: BAD_COMMIT_ALPHA,
        fixPattern: commitFixPattern,
      },
    ],
    [
      {
        field: "items[0].commit",
        value: BAD_COMMIT_BETA,
        fixPattern: commitFixPattern,
      },
    ],
    [
      {
        field: "items[0].commit",
        value: BAD_COMMIT_BETA,
        fixPattern: commitFixPattern,
      },
      {
        field: "items[1].commit",
        value: BAD_COMMIT_ALPHA,
        fixPattern: commitFixPattern,
      },
    ],
    [
      {
        field: "items[0].commit",
        value: BAD_COMMIT_BETA,
        fixPattern: commitFixPattern,
      },
    ],
  ];

  const localServerLine =
    '  - {kind: tool, server: "local-helper", tools: [{name: "inspect", fingerprint: "' +
    VALID_FINGERPRINT +
    '"}]}';

  for (let i = 0; i < revisions.length; i++) {
    const text = revisions[i];
    const sharedExpected = expectedByRevision[i];

    // Local mode reports only the commit diagnostics.
    assertSelectionsMatchRevision(
      text,
      localHistory.revisions[i],
      sharedExpected,
      "local",
    );

    // Portable mode reports the exact same commit diagnostics plus the local server origin error.
    assertSelectionsMatchRevision(
      text,
      portableHistory.revisions[i],
      [
        ...sharedExpected,
        {
          field: "items[2]",
          value: localServerLine,
          kind: "line",
          fixPattern: originFixPattern,
        },
      ],
      "portable",
    );

    // Shared diagnostics must have identical selection ranges across local and portable modes.
    const localSel = readBeltWithDiagnosticSelections(text, "local");
    const portableSel = readBeltWithDiagnosticSelections(text, "portable");
    assert.equal(localSel.ok, false);
    assert.equal(portableSel.ok, false);
    assertNoPartialBelt(localSel, `localSel[${i}]`);
    assertNoPartialBelt(portableSel, `portableSel[${i}]`);
    assert.equal(portableSel.problems.length, localSel.problems.length + 1);

    for (const localProblem of localSel.problems) {
      const portableProblem = portableSel.problems.find(
        (p) => p.field === localProblem.field,
      );
      assert.ok(portableProblem);
      assert.deepEqual(portableProblem, localProblem);
    }
  }
});

test("selection ranges track swapped quoted tool fingerprints after non-BMP text across undo and redo", () => {
  const serverFixPattern = /Use text matching the documented belt format/i;
  const fpFixPattern = /sha256:/i;

  const revInitial = toolFlowBelt({
    firstFp: BAD_FP_ALPHA,
    secondFp: BAD_FP_BETA,
  });
  const revSwapped = toolFlowBelt({
    firstFp: BAD_FP_BETA,
    secondFp: BAD_FP_ALPHA,
  });
  const revFixedOne = toolFlowBelt({
    firstFp: VALID_FINGERPRINT,
    secondFp: BAD_FP_ALPHA,
  });

  const revisions = [
    revInitial,
    revSwapped,
    revFixedOne,
    revSwapped,
    revFixedOne,
  ];
  const history = buildBeltRepairUndoHistory(revisions, "portable");

  assertNoPartialBelt(history, "toolHistory");
  assert.equal(history.revisionCount, 5);
  assert.equal(history.currentOk, false);

  // Swap preserves diagnostic count (4) while exchanging quoted fingerprint selections after non-BMP text on the same line.
  assert.equal(
    history.revisions[0].diagnostics.length,
    history.revisions[1].diagnostics.length,
  );

  const serverErrors = [
    {
      field: "items[0].server",
      value: '"alpha-tools 🧰🚀 café"',
      fixPattern: serverFixPattern,
    },
    {
      field: "items[1].server",
      value: '"beta-tools 🧭✨ 日本語"',
      fixPattern: serverFixPattern,
    },
  ];

  assertSelectionsMatchRevision(
    revInitial,
    history.revisions[0],
    [
      serverErrors[0],
      {
        field: "items[0].tools[0].fingerprint",
        value: BAD_FP_ALPHA,
        fixPattern: fpFixPattern,
      },
      serverErrors[1],
      {
        field: "items[1].tools[0].fingerprint",
        value: BAD_FP_BETA,
        fixPattern: fpFixPattern,
      },
    ],
    "portable",
  );
  assertSelectionsMatchRevision(
    revSwapped,
    history.revisions[1],
    [
      serverErrors[0],
      {
        field: "items[0].tools[0].fingerprint",
        value: BAD_FP_BETA,
        fixPattern: fpFixPattern,
      },
      serverErrors[1],
      {
        field: "items[1].tools[0].fingerprint",
        value: BAD_FP_ALPHA,
        fixPattern: fpFixPattern,
      },
    ],
    "portable",
  );
  assertSelectionsMatchRevision(
    revFixedOne,
    history.revisions[2],
    [
      serverErrors[0],
      serverErrors[1],
      {
        field: "items[1].tools[0].fingerprint",
        value: BAD_FP_ALPHA,
        fixPattern: fpFixPattern,
      },
    ],
    "portable",
  );
  assertSelectionsMatchRevision(
    revSwapped,
    history.revisions[3],
    [
      serverErrors[0],
      {
        field: "items[0].tools[0].fingerprint",
        value: BAD_FP_BETA,
        fixPattern: fpFixPattern,
      },
      serverErrors[1],
      {
        field: "items[1].tools[0].fingerprint",
        value: BAD_FP_ALPHA,
        fixPattern: fpFixPattern,
      },
    ],
    "portable",
  );
  assertSelectionsMatchRevision(
    revFixedOne,
    history.revisions[4],
    [
      serverErrors[0],
      serverErrors[1],
      {
        field: "items[1].tools[0].fingerprint",
        value: BAD_FP_ALPHA,
        fixPattern: fpFixPattern,
      },
    ],
    "portable",
  );
});
