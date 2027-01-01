import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";

const BAD_COMMIT = "0123456789abcdef";
const GOOD_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BAD_FINGERPRINT = "sha256:bad";
const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function document({
  description,
  commit = BAD_COMMIT,
  toolName = "bad tool",
  fingerprint = BAD_FINGERPRINT,
  eol = "\n",
  addressless = false,
}) {
  return [
    "format_version: 1",
    "name: repair-undo-bytes",
    'version: "1.0.0"',
    `description: "${description}"`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${commit}`,
    "  - kind: tool",
    "    server: sample-tools",
    ...(addressless
      ? []
      : ["    package: npm:@example-org/sample-tools@1.0.0"]),
    "    tools:",
    `      - name: "${toolName}"`,
    `        fingerprint: ${fingerprint}`,
    "",
  ].join(eol);
}

function expectedKey(text, field) {
  const [marker, key] =
    field === "items[0].commit"
      ? ["    commit:", "commit:"]
      : field === "items[1].tools[0].name"
        ? ["      - name:", "name:"]
        : field === "items[1].tools[0].fingerprint"
          ? ["        fingerprint:", "fingerprint:"]
          : field === "items[1]"
            ? ["  - kind: tool", "-"]
            : undefined;
  assert.ok(marker, `unexpected diagnostic field ${field}`);
  const lineIndex = text.indexOf(marker);
  assert.notEqual(lineIndex, -1, `missing ${marker}`);
  const keyIndex = lineIndex + marker.indexOf(key);
  return { key, index: keyIndex };
}

function assertRevisionMatchesReader(text, revision, mode = "portable") {
  const current = readBeltWithDiagnosticByteLocations(text, mode);
  assert.equal(current.ok, false);
  assert.equal(Object.hasOwn(current, "belt"), false);
  assert.equal(revision.ok, false);
  assert.equal(revision.syntaxFailure, false);
  assert.deepEqual(
    revision.diagnostics.map(({ field }) => field),
    current.problems.map(({ field }) => field),
  );

  for (const diagnostic of revision.diagnostics) {
    const problem = current.problems.find(
      ({ field }) => field === diagnostic.field,
    );
    assert.ok(problem);
    assert.equal(diagnostic.line, problem.line);
    assert.equal(diagnostic.fix, problem.fix);
    assert.equal(typeof problem.byteOffset, "number");
    const { key, index } = expectedKey(text, problem.field);
    assert.equal(
      problem.byteOffset,
      Buffer.byteLength(text.slice(0, index), "utf8"),
    );
    assert.equal(
      Buffer.from(text, "utf8")
        .subarray(problem.byteOffset)
        .toString("utf8")
        .startsWith(key),
      true,
    );
    assert.equal(
      Buffer.from(text, "utf8")
        .subarray(0, problem.byteOffset)
        .toString("utf8")
        .split(/\r\n|\r|\n/).length,
      problem.line,
    );
  }
}

test("undo and redo restore byte locations from each current revision", () => {
  const original = document({ description: "café 🧭 initial", eol: "\r\n" });
  const corrected = document({
    description: "café 🧭 edited ✨ above the invalid items",
    commit: GOOD_COMMIT,
    eol: "\n",
  });
  const history = buildBeltRepairUndoHistory(
    [original, corrected, original, corrected],
    "portable",
  );

  assert.equal(history.revisionCount, 4);
  assert.deepEqual(
    history.revisions.map(({ ok }) => ok),
    [false, false, false, false],
  );
  assert.deepEqual(
    history.revisions[0].diagnostics.map(({ field }) => field),
    [
      "items[0].commit",
      "items[1].tools[0].name",
      "items[1].tools[0].fingerprint",
    ],
  );
  assert.equal(history.revisions[1].resolved[0].field, "items[0].commit");
  assert.equal(history.revisions[2].diagnostics[0].field, "items[0].commit");
  assert.equal(history.revisions[2].diagnostics[0].status, "returned");
  assert.equal(history.revisions[2].diagnostics[0].earlierRevision, 0);
  assert.equal(history.revisions[3].resolved[0].field, "items[0].commit");

  for (const [index, text] of [
    original,
    corrected,
    original,
    corrected,
  ].entries()) {
    assertRevisionMatchesReader(text, history.revisions[index]);
  }
});

test("addressless server errors follow local and portable reader modes", () => {
  const text = document({
    description: "local addressless server",
    commit: GOOD_COMMIT,
    addressless: true,
    toolName: "inspect",
    fingerprint: GOOD_FINGERPRINT,
  });

  const local = readBeltWithDiagnosticByteLocations(text, "local");
  assert.equal(local.ok, true);
  assert.equal(local.belt.items.length, 2);

  const portable = readBeltWithDiagnosticByteLocations(text, "portable");
  assert.equal(portable.ok, false);
  assert.equal(Object.hasOwn(portable, "belt"), false);
  assert.deepEqual(
    portable.problems.map(({ field }) => field),
    ["items[1]"],
  );
  assert.equal(
    portable.problems[0].fix,
    "Add exactly one package or URL origin.",
  );

  const history = buildBeltRepairUndoHistory([text], "portable");
  assertRevisionMatchesReader(text, history.revisions[0]);
});
