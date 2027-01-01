import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareBeltCorrectionSession } from "../packages/core/src/belt-correction-session.ts";
import { trackBeltDiagnosticEdits } from "../packages/core/src/belt-diagnostic-edit-tracking.ts";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";

const BAD_FINGERPRINT = "sha256:bad";
const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function jsonDocument(items) {
  return JSON.stringify({
    format_version: 1,
    name: "presentation-roundtrip",
    version: "1.0.0",
    description: "A synthetic belt for presentation changes.",
    items,
  });
}

function tool(server, fingerprint) {
  return {
    kind: "tool",
    server,
    package: `npm:@example-org/${server}@1.0.0`,
    tools: [{ name: "check", fingerprint }],
  };
}

const jsonStart = jsonDocument([
  tool("alpha", BAD_FINGERPRINT),
  tool("beta", BAD_FINGERPRINT),
]);

const yamlEdit = [
  "format_version: 1",
  "name: presentation-roundtrip",
  'version: "1.0.0"',
  'description: "A synthetic belt for presentation changes."',
  "items:",
  "  - kind: tool",
  "    server: alpha",
  "    package: npm:@example-org/alpha@1.0.0",
  "    tools:",
  "      - name: check",
  `        fingerprint: ${GOOD_FINGERPRINT}`,
  "  - kind: tool",
  "    server: beta",
  "    package: npm:@example-org/beta@1.0.0",
  "    tools:",
  "      - name: check",
  `        fingerprint: ${BAD_FINGERPRINT}`,
  "  - kind: tool",
  "    server: gamma",
  "    package: npm:@example-org/gamma@1.0.0",
  "    tools:",
  "      - name: check",
  `        fingerprint: ${BAD_FINGERPRINT}`,
  "",
].join("\n");

const interruptedYaml = yamlEdit.replace(
  "  - kind: tool\n    server: gamma",
  "\t- kind: tool\n\t  server: gamma",
);

const jsonFinal = jsonDocument([
  tool("alpha", GOOD_FINGERPRINT),
  tool("beta", GOOD_FINGERPRINT),
]);

function exactRead(text) {
  const result = readBelt(text, "portable");
  if (!result.ok) assert.equal(Object.hasOwn(result, "belt"), false);
  return result;
}

function sourceExcerpt(text, line) {
  return text.split(/\r?\n/)[line - 1];
}

function assertDiagnosticMatchesSource(diagnostic, text, result, expected) {
  assert.equal(result.ok, false);
  const problem = result.problems.find(
    (candidate) =>
      candidate.field === diagnostic.field &&
      candidate.line === diagnostic.line &&
      candidate.message === diagnostic.message &&
      candidate.fix === diagnostic.fix,
  );
  assert.ok(
    problem,
    `history diagnostic must match independent read: ${diagnostic.field}`,
  );
  assert.equal(diagnostic.line, expected.line, diagnostic.field);
  assert.equal(sourceExcerpt(text, diagnostic.line), expected.excerpt);
  if (expected.server) {
    assert.equal(
      sourceExcerpt(text, diagnostic.line - 4),
      `    server: ${expected.server}`,
    );
  }
}

test("tracks diagnostics through JSON/YAML edits, syntax interruption, two undos, and final repair", () => {
  const sources = [
    jsonStart,
    yamlEdit,
    interruptedYaml,
    yamlEdit,
    jsonStart,
    jsonFinal,
  ];
  const reads = sources.map(exactRead);
  const history = buildBeltRepairUndoHistory(sources, "portable");

  assert.equal(history.revisionCount, sources.length);
  assert.equal(history.currentRevision, sources.length - 1);
  assert.equal(history.currentOk, true);
  assert.deepEqual(history.diagnostics, []);
  assert.deepEqual(history.deferred, []);
  assert.equal(Object.hasOwn(history, "belt"), false);

  const expectedFields = [
    ["items[0].tools[0].fingerprint", "items[1].tools[0].fingerprint"],
    ["items[1].tools[0].fingerprint", "items[2].tools[0].fingerprint"],
    ["$"],
    ["items[1].tools[0].fingerprint", "items[2].tools[0].fingerprint"],
    ["items[0].tools[0].fingerprint", "items[1].tools[0].fingerprint"],
    [],
  ];

  // These locations are specified independently of the reader. Both compact
  // JSON diagnostics occupy line 1; YAML lines identify their owning server.
  const jsonLocation = { line: 1, excerpt: jsonStart };
  const yamlBeta = {
    line: 17,
    excerpt: `        fingerprint: ${BAD_FINGERPRINT}`,
    server: "beta",
  };
  const yamlGamma = {
    line: 23,
    excerpt: `        fingerprint: ${BAD_FINGERPRINT}`,
    server: "gamma",
  };
  const expectedLocations = [
    [jsonLocation, jsonLocation],
    [yamlBeta, yamlGamma],
    [{ line: 18, excerpt: "\t- kind: tool" }],
    [yamlBeta, yamlGamma],
    [jsonLocation, jsonLocation],
    [],
  ];
  assert.equal(jsonStart.split("\n").length, 1);
  assert.equal(jsonFinal.split("\n").length, 1);

  for (let revision = 0; revision < sources.length; revision++) {
    const state = history.revisions[revision];
    assert.deepEqual(
      state.diagnostics.map((entry) => entry.field),
      expectedFields[revision],
    );
    if (!reads[revision].ok) {
      for (const [index, diagnostic] of state.diagnostics.entries()) {
        assertDiagnosticMatchesSource(
          diagnostic,
          sources[revision],
          reads[revision],
          expectedLocations[revision][index],
        );
      }
    } else {
      assert.deepEqual(state.diagnostics, []);
      assert.equal(Object.hasOwn(state, "belt"), false);
    }
  }

  assert.equal(history.revisions[0].syntaxFailure, false);
  assert.deepEqual(
    history.revisions[0].diagnostics.map(({ field, status }) => [
      field,
      status,
    ]),
    [
      ["items[0].tools[0].fingerprint", "first-report"],
      ["items[1].tools[0].fingerprint", "first-report"],
    ],
  );
  assert.equal(history.revisions[1].syntaxFailure, false);
  assert.deepEqual(
    history.revisions[1].diagnostics.map(({ field, status }) => [
      field,
      status,
    ]),
    [
      ["items[1].tools[0].fingerprint", "continuing"],
      ["items[2].tools[0].fingerprint", "first-report"],
    ],
  );
  assert.equal(history.revisions[1].resolved.length, 1);
  assert.equal(
    history.revisions[1].resolved[0].field,
    "items[0].tools[0].fingerprint",
  );

  const syntax = history.revisions[2];
  assert.equal(syntax.syntaxFailure, true);
  assert.equal(syntax.diagnostics.length, 1);
  assert.equal(syntax.diagnostics[0].field, "$");
  assert.equal(syntax.resolved.length, 0);
  assert.equal(syntax.deferred.length, 2);

  for (const revision of [3, 4]) {
    assert.equal(history.revisions[revision].syntaxFailure, false);
    assert.deepEqual(
      history.revisions[revision].diagnostics.map((entry) => entry.field),
      expectedFields[revision],
    );
  }
  assert.deepEqual(
    history.revisions[3].diagnostics.map((entry) => entry.status),
    ["continuing", "continuing"],
  );
  assert.deepEqual(
    history.revisions[4].diagnostics.map((entry) => entry.status),
    ["returned", "continuing"],
  );
  assert.deepEqual(
    history.revisions[3].diagnostics.map((entry) => entry.earlierRevision),
    [1, 1],
  );
  assert.deepEqual(
    history.revisions[4].diagnostics.map((entry) => entry.earlierRevision),
    [0, 3],
  );
  assert.equal(
    history.revisions[3].resolved.some((entry) => entry.field === "$"),
    true,
  );

  // Compare every adjacent pair using an independent read of each exact source.
  let lastReadableRevision = 0;
  for (let revision = 1; revision < sources.length; revision++) {
    const tracked = trackBeltDiagnosticEdits(
      reads[revision - 1],
      reads[revision],
    );
    assert.equal(tracked.previousOk, reads[revision - 1].ok);
    assert.equal(tracked.currentOk, reads[revision].ok);
    assert.deepEqual(history.revisions[revision].editSummary, tracked);
    if (history.revisions[revision].syntaxFailure) {
      assert.equal(history.revisions[revision].correctionSession, undefined);
    } else {
      const session = compareBeltCorrectionSession(
        reads[lastReadableRevision],
        sources[lastReadableRevision],
        reads[revision],
        sources[revision],
      );
      assert.deepEqual(history.revisions[revision].correctionSession, session);
      assert.equal(Object.hasOwn(session, "belt"), false);
      lastReadableRevision = revision;
    }
  }

  assert.equal(reads.at(-1).ok, true);
  assert.deepEqual(reads.at(-1).belt.items, [
    tool("alpha", GOOD_FINGERPRINT),
    tool("beta", GOOD_FINGERPRINT),
  ]);
});
