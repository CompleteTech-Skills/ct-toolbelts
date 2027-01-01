import test from "node:test";
import assert from "node:assert/strict";
import {
  advanceBeltCorrectionSession,
  createBeltCorrectionSyntaxSession,
} from "../packages/core/src/belt-correction-syntax-interruption.ts";

const goodFingerprint = "sha256:" + "a".repeat(64);
const badFingerprint = "sha256:bad";

function belt({
  name = "syntax-interruption",
  version = '"1.0.0"',
  description = '"A belt for syntax interruption tests."',
  items,
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "items:",
    ...items,
    "",
  ].join("\n");
}

function server(name, toolName, fingerprint = goodFingerprint) {
  return [
    "  - kind: tool",
    `    server: ${name}`,
    `    package: npm:@example-org/${name}@1.0.0`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
  ];
}

test("preserves previous field problems across an unfinished quote without exposing a belt", async (t) => {
  const session = createBeltCorrectionSyntaxSession("portable");

  await t.test("initial readable draft records field problems", () => {
    const first = session.submit(
      belt({
        version: '"bad-version"',
        items: [...server("alpha", "check", badFingerprint)],
      }),
    );

    assert.equal(first.ok, false);
    assert.equal(first.status, "validation_errors");
    assert.equal(Object.hasOwn(first, "belt"), false);
    assert.deepEqual(first.syntaxProblems, []);
    assert.equal(first.comparison, null);
    assert.deepEqual(
      first.outstandingProblems.map((p) => p.field),
      ["version", "items[0].tools[0].fingerprint"],
    );
  });

  await t.test(
    "unfinished quote reports syntax diagnostic and keeps prior field problems open",
    () => {
      const broken = session.submit(
        belt({
          version: '"1.0.0',
          items: [...server("alpha", "check", badFingerprint)],
        }),
      );

      assert.equal(broken.ok, false);
      assert.equal(broken.status, "unreadable");
      assert.equal(Object.hasOwn(broken, "belt"), false);
      assert.equal(broken.syntaxProblems.length, 1);
      assert.equal(broken.syntaxProblems[0].field, "version");
      assert.equal(broken.syntaxProblems[0].line, 3);
      assert.match(broken.syntaxProblems[0].message, /quoted scalar/i);
      assert.match(broken.syntaxProblems[0].fix, /close the quote/i);
      assert.deepEqual(broken.comparison.resolved, []);
      assert.deepEqual(broken.comparison.newlyReported, []);
      assert.deepEqual(
        broken.comparison.remaining.map((p) => p.field),
        ["version", "items[0].tools[0].fingerprint"],
      );
      assert.deepEqual(
        broken.outstandingProblems.map((p) => p.field),
        ["version", "items[0].tools[0].fingerprint"],
      );
    },
  );
});

test("handles consecutive unreadable drafts, reordered tool rows, corrected version, new mistake, and clean final draft", () => {
  const session = createBeltCorrectionSyntaxSession("portable");

  const draft1 = belt({
    version: '"bad-version"',
    items: [
      ...server("alpha", "lint", badFingerprint),
      ...server("beta", "format", goodFingerprint),
    ],
  });
  const step1 = session.submit(draft1);
  assert.equal(step1.ok, false);
  assert.equal(step1.status, "validation_errors");
  assert.equal(Object.hasOwn(step1, "belt"), false);
  assert.deepEqual(
    step1.outstandingProblems.map((p) => p.field),
    ["version", "items[0].tools[0].fingerprint"],
  );

  // Unreadable draft 1: unfinished quote in description.
  const unreadable1 = session.submit(
    belt({
      version: '"1.0.0"',
      description: '"unfinished description',
      items: [
        ...server("alpha", "lint", badFingerprint),
        ...server("beta", "format", goodFingerprint),
      ],
    }),
  );
  assert.equal(unreadable1.ok, false);
  assert.equal(unreadable1.status, "unreadable");
  assert.equal(Object.hasOwn(unreadable1, "belt"), false);
  assert.equal(unreadable1.syntaxProblems.length, 1);
  assert.equal(unreadable1.syntaxProblems[0].field, "description");
  assert.deepEqual(unreadable1.comparison.resolved, []);
  assert.equal(unreadable1.lastReadable.text, draft1);

  // Unreadable draft 2: tab indentation.
  const unreadable2 = session.submit(
    [
      "format_version: 1",
      "name: syntax-interruption",
      'version: "1.0.0"',
      "items:",
      "\t- kind: tool",
      "",
    ].join("\n"),
  );
  assert.equal(unreadable2.ok, false);
  assert.equal(unreadable2.status, "unreadable");
  assert.equal(Object.hasOwn(unreadable2, "belt"), false);
  assert.equal(unreadable2.syntaxProblems.length, 1);
  assert.match(unreadable2.syntaxProblems[0].message, /tab indentation/i);
  assert.deepEqual(unreadable2.comparison.resolved, []);
  assert.equal(unreadable2.lastReadable.text, draft1);

  // Unreadable draft 3: duplicate mapping key.
  const unreadable3 = session.submit(
    [
      "format_version: 1",
      "name: syntax-interruption",
      'version: "1.0.0"',
      'version: "1.0.1"',
      "items:",
      ...server("alpha", "lint", badFingerprint),
      "",
    ].join("\n"),
  );
  assert.equal(unreadable3.ok, false);
  assert.equal(unreadable3.status, "unreadable");
  assert.equal(Object.hasOwn(unreadable3, "belt"), false);
  assert.equal(unreadable3.syntaxProblems.length, 1);
  assert.match(unreadable3.syntaxProblems[0].message, /duplicate/i);
  assert.deepEqual(unreadable3.comparison.resolved, []);
  assert.deepEqual(
    unreadable3.outstandingProblems.map((p) => p.field),
    ["version", "items[0].tools[0].fingerprint"],
  );
  assert.equal(unreadable3.lastReadable.text, draft1);

  // Readable again: version fixed, tool rows reordered, unrelated new mistake added on gamma.
  const recoveredText = belt({
    version: '"1.0.0"',
    items: [
      ...server("beta", "format", goodFingerprint),
      "  # comment shifts alpha down",
      ...server("alpha", "lint", badFingerprint),
      ...server("gamma", "scan", badFingerprint),
    ],
  });
  const recovered = session.submit(recoveredText);
  assert.equal(recovered.ok, false);
  assert.equal(recovered.status, "validation_errors");
  assert.equal(Object.hasOwn(recovered, "belt"), false);
  assert.deepEqual(recovered.syntaxProblems, []);
  assert.deepEqual(
    recovered.comparison.resolved.map((p) => p.field),
    ["version"],
  );
  assert.deepEqual(
    recovered.comparison.remaining.map((p) => p.field),
    ["items[1].tools[0].fingerprint"],
  );
  assert.equal(recovered.comparison.remaining[0].line, 18);
  assert.match(recovered.comparison.remaining[0].fix, /sha256:/i);
  assert.deepEqual(
    recovered.comparison.newlyReported.map((p) => p.field),
    ["items[2].tools[0].fingerprint"],
  );
  assert.equal(recovered.comparison.newlyReported[0].line, 24);
  assert.match(recovered.comparison.newlyReported[0].fix, /sha256:/i);
  assert.equal(recovered.lastReadable.text, recoveredText);

  // Clean final draft clears all outstanding problems and returns a usable belt.
  const clean = session.submit(
    belt({
      version: '"1.0.0"',
      items: [
        ...server("beta", "format", goodFingerprint),
        ...server("alpha", "lint", goodFingerprint),
        ...server("gamma", "scan", goodFingerprint),
      ],
    }),
  );
  assert.equal(clean.ok, true);
  assert.equal(clean.status, "valid");
  assert.deepEqual(clean.syntaxProblems, []);
  assert.deepEqual(clean.outstandingProblems, []);
  assert.deepEqual(clean.comparison.remaining, []);
  assert.deepEqual(clean.comparison.newlyReported, []);
  assert.equal(clean.comparison.resolved.length, 2);
  assert.equal(clean.belt.name, "syntax-interruption");
  assert.equal(clean.belt.version, "1.0.0");
  assert.equal(clean.belt.items.length, 3);
});

test("handles an initial unreadable draft and prevents caller mutation of retained state", () => {
  const first = advanceBeltCorrectionSession(null, 'version: "unterminated\n');
  assert.equal(first.ok, false);
  assert.equal(first.status, "unreadable");
  assert.equal(Object.hasOwn(first, "belt"), false);
  assert.equal(first.lastReadable, null);
  assert.equal(first.syntaxProblems.length, 1);
  assert.deepEqual(first.outstandingProblems, []);
  assert.deepEqual(first.comparison, {
    remaining: [],
    resolved: [],
    newlyReported: [],
  });

  const session = createBeltCorrectionSyntaxSession("portable");
  const readable = belt({
    version: '"bad-version"',
    items: [...server("alpha", "lint", goodFingerprint)],
  });
  const step1 = session.submit(readable);
  assert.equal(step1.ok, false);
  assert.equal(step1.status, "validation_errors");

  // Mutating returned objects must not corrupt the retained snapshot.
  step1.outstandingProblems.pop();
  step1.lastReadable.text = "corrupted";
  if (!step1.lastReadable.result.ok) {
    step1.lastReadable.result.problems.length = 0;
  }

  const step2 = session.submit('version: "unterminated\n');
  assert.equal(step2.status, "unreadable");
  assert.equal(step2.outstandingProblems.length, 1);
  assert.equal(step2.outstandingProblems[0].field, "version");
  assert.equal(step2.lastReadable.text, readable);
});

test("preserves CRLF readable drafts across syntax interruptions", () => {
  const session = createBeltCorrectionSyntaxSession("portable");
  const crlfDraft = belt({
    version: '"bad-version"',
    items: [...server("alpha", "lint", badFingerprint)],
  }).replaceAll("\n", "\r\n");

  const step1 = session.submit(crlfDraft);
  assert.equal(step1.ok, false);
  assert.equal(step1.status, "validation_errors");

  const step2 = session.submit('name: "broken\r\n');
  assert.equal(step2.ok, false);
  assert.equal(step2.status, "unreadable");
  assert.equal(Object.hasOwn(step2, "belt"), false);
  assert.deepEqual(step2.comparison.resolved, []);
  assert.deepEqual(
    step2.outstandingProblems.map((p) => p.field),
    ["version", "items[0].tools[0].fingerprint"],
  );
});
