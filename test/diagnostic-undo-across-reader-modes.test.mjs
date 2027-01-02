import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";
import { readBeltWithDiagnosticByteLocations } from "../packages/core/src/belt-diagnostic-byte-locations.ts";

const GOOD_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function document({ origin, commit, eol = "\r\n" }) {
  return [
    "format_version: 1",
    "name: share-history",
    'version: "1.0.0"',
    'description: "café 🧭 saved locally"',
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${commit}`,
    "  - kind: tool",
    "    server: local-tools",
    ...(origin ? [`    package: npm:@example-org/local-tools@1.2.3`] : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${GOOD_FINGERPRINT}`,
    "",
  ].join(eol);
}

const revisions = [
  document({ commit: "0123456789abcdef" }),
  document({ origin: true, commit: "0123456789abcdef" }),
  document({ origin: true, commit: GOOD_COMMIT }),
  document({ commit: GOOD_COMMIT }),
];

function assertRevisionMatchesReader(text, revision, mode) {
  const current = readBeltWithDiagnosticByteLocations(text, mode);
  assert.equal(revision.ok, current.ok);
  assert.deepEqual(
    revision.diagnostics.map(({ field, line, message, fix }) => ({
      field,
      line,
      message,
      fix,
    })),
    current.ok
      ? []
      : current.problems.map(({ field, line, message, fix }) => ({
          field,
          line,
          message,
          fix,
        })),
  );

  if (current.ok) {
    assert.equal(Object.hasOwn(current, "problems"), false);
    assert.ok(current.belt);
    return;
  }

  assert.equal(Object.hasOwn(current, "belt"), false);
  for (const problem of current.problems) {
    assert.equal(typeof problem.byteOffset, "number");
    const key =
      problem.field === "items[0].commit" ? "commit:" : "- kind: tool";
    const lineStart = text.indexOf(key);
    assert.notEqual(lineStart, -1);
    assert.equal(
      problem.byteOffset,
      Buffer.byteLength(text.slice(0, lineStart), "utf8"),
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

test("undoing only an added origin replays fresh local and portable diagnostics", () => {
  for (const mode of ["local", "portable"]) {
    const history = buildBeltRepairUndoHistory(revisions, mode);
    assert.equal(history.revisionCount, revisions.length);
    assert.deepEqual(
      history.revisions.map(({ ok }) => ok),
      mode === "local"
        ? [false, false, true, true]
        : [false, false, true, false],
    );

    for (const [index, text] of revisions.entries()) {
      assertRevisionMatchesReader(text, history.revisions[index], mode);
    }

    assert.deepEqual(
      history.revisions.map(({ diagnostics }) =>
        diagnostics.map(({ field }) => field),
      ),
      mode === "local"
        ? [["items[0].commit"], ["items[0].commit"], [], []]
        : [
            ["items[0].commit", "items[1]"],
            ["items[0].commit"],
            [],
            ["items[1]"],
          ],
    );
    if (mode === "portable") {
      assert.equal(history.revisions[3].diagnostics[0]?.status, "returned");
    }
  }
});
