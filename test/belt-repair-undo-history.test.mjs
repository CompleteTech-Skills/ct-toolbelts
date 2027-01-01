import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltRepairUndoHistory } from "../packages/core/src/belt-repair-undo-history.ts";

const GOOD_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BAD_COMMIT = "0123456789abcdef";
const GOOD_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const BAD_FINGERPRINT = "sha256:bad";

function makeBelt(items, { name = "undo-history", version = "1.0.0" } = {}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: "${version}"`,
    'description: "A belt for undo and redo diagnostic tests."',
    "items:",
    ...items,
    "",
  ].join("\n");
}

function skill(name, commit = GOOD_COMMIT, path = name) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${path}`,
    `    commit: ${commit}`,
  ];
}

function server(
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

test("distinguishes first report from returned problem across A to B to A", () => {
  const revA = makeBelt([...skill("site-check", BAD_COMMIT)]);
  const revB = makeBelt([...skill("site-check", GOOD_COMMIT)]);

  const history = buildBeltRepairUndoHistory([revA, revB, revA]);

  assert.equal(history.revisionCount, 3);
  assert.equal(history.currentRevision, 2);
  assert.equal(history.currentOk, false);
  assert.equal(Object.hasOwn(history, "belt"), false);

  // Revision 0: first report
  const r0 = history.revisions[0];
  assert.equal(r0.ok, false);
  assert.equal(r0.syntaxFailure, false);
  assert.equal(r0.diagnostics.length, 1);
  assert.equal(r0.diagnostics[0].status, "first-report");
  assert.equal(r0.diagnostics[0].earlierRevision, undefined);
  assert.equal(r0.diagnostics[0].field, "items[0].commit");
  assert.equal(r0.diagnostics[0].line, 10);
  assert.match(r0.diagnostics[0].fix, /40 or 64 lowercase hexadecimal/i);
  assert.equal(r0.resolved.length, 0);

  // Revision 1: valid, resolves revision 0's error
  const r1 = history.revisions[1];
  assert.equal(r1.ok, true);
  assert.equal(r1.syntaxFailure, false);
  assert.equal(r1.diagnostics.length, 0);
  assert.equal(r1.resolved.length, 1);
  assert.equal(r1.resolved[0].field, "items[0].commit");
  assert.equal(Object.hasOwn(r1, "belt"), false);

  // Revision 2: undone back to A, problem returns with earlier revision reference
  const r2 = history.revisions[2];
  assert.equal(r2.ok, false);
  assert.equal(r2.syntaxFailure, false);
  assert.equal(r2.diagnostics.length, 1);
  assert.equal(r2.diagnostics[0].status, "returned");
  assert.equal(r2.diagnostics[0].earlierRevision, 0);
  assert.equal(r2.diagnostics[0].resolvedAtRevision, 1);
  assert.equal(r2.diagnostics[0].field, "items[0].commit");
  assert.equal(r2.diagnostics[0].line, 10);
  assert.match(r2.diagnostics[0].fix, /40 or 64 lowercase hexadecimal/i);

  assert.deepEqual(history.diagnostics, r2.diagnostics);
});

test("tracks a deleted and restored tool after rearranging servers", () => {
  const rev0 = makeBelt([
    ...server("alpha", [
      { name: "check_links", fingerprint: BAD_FINGERPRINT },
      { name: "check_images", fingerprint: GOOD_FINGERPRINT },
    ]),
    ...server("beta", [{ name: "run_scan", fingerprint: GOOD_FINGERPRINT }]),
  ]);

  // Rearrange servers (beta first, alpha second) and delete check_links
  const rev1 = makeBelt([
    ...server("beta", [{ name: "run_scan", fingerprint: GOOD_FINGERPRINT }]),
    ...server("alpha", [
      { name: "check_images", fingerprint: GOOD_FINGERPRINT },
    ]),
  ]);

  // Restore check_links with the same bad fingerprint under rearranged alpha
  const rev2 = makeBelt([
    ...server("beta", [{ name: "run_scan", fingerprint: GOOD_FINGERPRINT }]),
    ...server("alpha", [
      { name: "check_links", fingerprint: BAD_FINGERPRINT },
      { name: "check_images", fingerprint: GOOD_FINGERPRINT },
    ]),
  ]);

  const history = buildBeltRepairUndoHistory([rev0, rev1, rev2]);

  assert.equal(history.revisions[0].diagnostics.length, 1);
  assert.equal(history.revisions[0].diagnostics[0].status, "first-report");
  assert.equal(
    history.revisions[0].diagnostics[0].field,
    "items[0].tools[0].fingerprint",
  );

  assert.equal(history.revisions[1].ok, true);
  assert.equal(history.revisions[1].resolved.length, 1);
  assert.equal(
    history.revisions[1].resolved[0].field,
    "items[0].tools[0].fingerprint",
  );

  const restored = history.revisions[2].diagnostics;
  assert.equal(restored.length, 1);
  assert.equal(restored[0].status, "returned");
  assert.equal(restored[0].earlierRevision, 0);
  assert.equal(restored[0].resolvedAtRevision, 1);
  assert.equal(restored[0].field, "items[1].tools[0].fingerprint");
  assert.equal(restored[0].line, 17);
  assert.match(restored[0].fix, /sha256:/i);
});

test("keeps a renamed skill diagnostic active", () => {
  const rev0 = makeBelt([...skill("site-check", BAD_COMMIT)]);
  const rev1 = makeBelt([...skill("site-checker", BAD_COMMIT, "site-check")]);

  const history = buildBeltRepairUndoHistory([rev0, rev1]);
  const current = history.revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].status, "continuing");
  assert.equal(current.diagnostics[0].earlierRevision, 0);
  assert.equal(current.resolved.length, 0);
});

test("keeps a renamed skill diagnostic active alongside a valid sibling", () => {
  const rev0 = makeBelt([
    ...skill("site-check", BAD_COMMIT),
    ...skill("helper"),
  ]);
  const rev1 = makeBelt([
    ...skill("site-checker", BAD_COMMIT, "site-check"),
    ...skill("helper"),
  ]);

  const current = buildBeltRepairUndoHistory([rev0, rev1]).revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].status, "continuing");
  assert.equal(current.diagnostics[0].earlierRevision, 0);
  assert.equal(current.resolved.length, 0);
});

test("keeps a renamed tool diagnostic active alongside a valid sibling", () => {
  const rev0 = makeBelt([
    ...server("alpha", [
      { name: "check_links", fingerprint: BAD_FINGERPRINT },
      { name: "helper", fingerprint: GOOD_FINGERPRINT },
    ]),
  ]);
  const rev1 = makeBelt([
    ...server("alpha", [
      { name: "check_link", fingerprint: BAD_FINGERPRINT },
      { name: "helper", fingerprint: GOOD_FINGERPRINT },
    ]),
  ]);

  const current = buildBeltRepairUndoHistory([rev0, rev1]).revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].status, "continuing");
  assert.equal(current.diagnostics[0].earlierRevision, 0);
  assert.equal(current.resolved.length, 0);
});

test("keeps a tool diagnostic active when its server is renamed", () => {
  const rev0 = makeBelt([
    ...server("alpha", [{ name: "check_links", fingerprint: BAD_FINGERPRINT }]),
  ]);
  const rev1 = makeBelt([
    ...server("alpha-renamed", [
      { name: "check_links", fingerprint: BAD_FINGERPRINT },
    ]),
  ]);

  const current = buildBeltRepairUndoHistory([rev0, rev1]).revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].status, "continuing");
  assert.equal(current.diagnostics[0].earlierRevision, 0);
  assert.equal(current.resolved.length, 0);
});

const alphaUrl = "url: https://mcp.example.org/a";
const gammaUrl = "url: https://mcp.example.org/g";

function badToolBelt(serverName, toolName, origin) {
  return makeBelt(
    server(
      serverName,
      [{ name: toolName, fingerprint: BAD_FINGERPRINT }],
      origin,
    ),
  );
}

test("separates unrelated URL tools and recognizes the original error on undo", () => {
  const alpha = badToolBelt("alpha", "check", alphaUrl);
  const gamma = badToolBelt("gamma", "other", gammaUrl);
  const {
    revisions: [initial, replacement, undo],
  } = buildBeltRepairUndoHistory([alpha, gamma, alpha]);

  assert.equal(initial.diagnostics.length, 1);
  const { status, ...problem } = initial.diagnostics[0];
  assert.equal(status, "first-report");
  assert.equal(problem.field, "items[0].tools[0].fingerprint");
  assert.deepEqual(replacement.diagnostics, [
    { ...problem, status: "first-report" },
  ]);
  assert.deepEqual(replacement.resolved, [problem]);
  assert.deepEqual(undo.diagnostics, [
    {
      ...problem,
      status: "returned",
      earlierRevision: 0,
      resolvedAtRevision: 1,
    },
  ]);
  assert.deepEqual(undo.resolved, [problem]);
});

test("matches simultaneous server and tool renames by their distinct URLs", () => {
  const tool = (serverName, name, origin) =>
    server(serverName, [{ name, fingerprint: BAD_FINGERPRINT }], origin);
  const history = buildBeltRepairUndoHistory([
    makeBelt([
      ...tool("alpha", "check", alphaUrl),
      ...tool("gamma", "other", gammaUrl),
    ]),
    makeBelt([
      ...tool("delta", "scan", gammaUrl),
      ...tool("beta", "lint", alphaUrl),
    ]),
  ]);
  assert.equal(history.diagnostics.length, 2);
  for (const diagnostic of history.diagnostics) {
    assert.equal(diagnostic.status, "continuing");
    assert.equal(diagnostic.earlierRevision, 0);
  }
  assert.deepEqual(history.resolved, []);
});

test("does not match unrelated local tools through a missing origin", () => {
  const history = buildBeltRepairUndoHistory(
    [badToolBelt("alpha", "check", null), badToolBelt("gamma", "other", null)],
    "local",
  );
  assert.equal(history.diagnostics.length, 1);
  assert.equal(history.diagnostics[0].status, "first-report");
  assert.equal(history.resolved.length, 1);
  assert.equal(history.resolved[0].field, "items[0].tools[0].fingerprint");
});

test("server-level errors cannot match through an absent tool name", () => {
  const invalidServer = (name) =>
    makeBelt(
      server(
        name,
        [{ name: "check", fingerprint: GOOD_FINGERPRINT }],
        `package: npm:${name}@latest`,
      ),
    );
  const history = buildBeltRepairUndoHistory([
    invalidServer("alpha"),
    invalidServer("gamma"),
  ]);
  assert.equal(history.diagnostics.length, 1);
  assert.equal(history.diagnostics[0].field, "items[0].package");
  assert.equal(history.diagnostics[0].status, "first-report");
  assert.equal(history.resolved.length, 1);
  assert.equal(history.resolved[0].field, "items[0].package");
});

test("a missing server name cannot link unrelated tools", () => {
  const unnamed = (name) =>
    badToolBelt(name, name).replace(`    server: ${name}\n`, "");
  const history = buildBeltRepairUndoHistory([
    unnamed("alpha"),
    unnamed("gamma"),
  ]);
  assert.deepEqual(
    history.diagnostics.map((d) => [d.field, d.status]),
    [
      ["items[0].server", "first-report"],
      ["items[0].tools[0].fingerprint", "first-report"],
    ],
  );
  assert.equal(history.resolved.length, 2);
});

test("unnamed skills at different locations have separate diagnostics", () => {
  const unnamed = (name) =>
    makeBelt(skill(name, BAD_COMMIT).filter((line) => !line.includes("name:")));
  const history = buildBeltRepairUndoHistory([
    unnamed("alpha"),
    unnamed("gamma"),
  ]);
  assert.deepEqual(
    history.diagnostics.map((d) => [d.field, d.status]),
    [
      ["items[0].name", "first-report"],
      ["items[0].commit", "first-report"],
    ],
  );
  assert.equal(history.resolved.length, 2);
});

test("a former package cannot link unrelated tools after switching to a URL", () => {
  const oldPackage = "package: npm:original@1.0.0";
  const history = buildBeltRepairUndoHistory([
    badToolBelt("alpha", "check", oldPackage),
    badToolBelt("alpha", "check", alphaUrl),
    badToolBelt("gamma", "other", oldPackage),
  ]);
  assert.equal(history.revisions[1].diagnostics[0].status, "continuing");
  assert.equal(history.diagnostics[0].status, "first-report");
  assert.equal(history.resolved.length, 1);
});

test("an incomplete skill location cannot link different skills", () => {
  const noPath = (name) =>
    makeBelt(skill(name, BAD_COMMIT).filter((line) => !line.includes("path:")));
  const history = buildBeltRepairUndoHistory([
    noPath("alpha"),
    noPath("gamma"),
  ]);
  assert.deepEqual(
    history.diagnostics.map((d) => [d.field, d.status]),
    [
      ["items[0].path", "first-report"],
      ["items[0].commit", "first-report"],
    ],
  );
  assert.equal(history.resolved.length, 2);
});

test("separates an unrelated failing skill from a deleted failing skill", () => {
  const rev0 = makeBelt([...skill("alpha", BAD_COMMIT)]).replace(
    "github.com/example-org/sample-skills",
    "github.com/org-a/repo-a",
  );
  const rev1 = makeBelt([...skill("beta", BAD_COMMIT)]).replace(
    "github.com/example-org/sample-skills",
    "github.com/org-b/repo-b",
  );

  const current = buildBeltRepairUndoHistory([rev0, rev1]).revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].status, "first-report");
  assert.equal(current.diagnostics[0].field, "items[0].commit");
  assert.equal(current.resolved.length, 1);
  assert.equal(current.resolved[0].field, "items[0].commit");
});

test("keeps another invalid tool fingerprint active while its sibling is fixed", () => {
  const rev0 = makeBelt([
    ...server("alpha", [
      { name: "check_links", fingerprint: BAD_FINGERPRINT },
      { name: "check_images", fingerprint: BAD_FINGERPRINT },
    ]),
  ]);
  const rev1 = makeBelt([
    ...server("alpha", [
      { name: "check_links", fingerprint: GOOD_FINGERPRINT },
      { name: "check_images", fingerprint: BAD_FINGERPRINT },
    ]),
  ]);

  const current = buildBeltRepairUndoHistory([rev0, rev1]).revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].field, "items[0].tools[1].fingerprint");
  assert.equal(current.diagnostics[0].status, "continuing");
  assert.equal(current.diagnostics[0].earlierRevision, 0);
  assert.equal(current.resolved.length, 1);
  assert.equal(current.resolved[0].field, "items[0].tools[0].fingerprint");
});

test("separates a fixed skill diagnostic from the same error on a new skill", () => {
  const rev0 = makeBelt([...skill("first", BAD_COMMIT)]);
  const rev1 = makeBelt([
    ...skill("first", GOOD_COMMIT),
    ...skill("other-check", BAD_COMMIT),
  ]);

  const current = buildBeltRepairUndoHistory([rev0, rev1]).revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].status, "first-report");
  assert.equal(current.diagnostics[0].field, "items[1].commit");
  assert.equal(current.resolved.length, 1);
  assert.equal(current.resolved[0].field, "items[0].commit");
});

test("separates a fixed tool diagnostic from the same error on a new tool", () => {
  const rev0 = makeBelt([
    ...server("alpha", [{ name: "first_tool", fingerprint: BAD_FINGERPRINT }]),
  ]);
  const rev1 = makeBelt([
    ...server("alpha", [
      { name: "first_tool", fingerprint: GOOD_FINGERPRINT },
      { name: "other_tool", fingerprint: BAD_FINGERPRINT },
    ]),
  ]);

  const current = buildBeltRepairUndoHistory([rev0, rev1]).revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].status, "first-report");
  assert.equal(current.diagnostics[0].field, "items[0].tools[1].fingerprint");
  assert.equal(current.resolved.length, 1);
  assert.equal(current.resolved[0].field, "items[0].tools[0].fingerprint");
});

test("keeps a tool diagnostic active when a sibling tool is renamed", () => {
  const rev0 = makeBelt([
    ...server("alpha", [
      { name: "check_links", fingerprint: BAD_FINGERPRINT },
      { name: "check_images", fingerprint: GOOD_FINGERPRINT },
    ]),
  ]);
  const rev1 = makeBelt([
    ...server("alpha", [
      { name: "check_links", fingerprint: BAD_FINGERPRINT },
      { name: "inspect_images", fingerprint: GOOD_FINGERPRINT },
    ]),
  ]);

  const history = buildBeltRepairUndoHistory([rev0, rev1]);
  const current = history.revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].status, "continuing");
  assert.equal(current.diagnostics[0].earlierRevision, 0);
  assert.equal(current.resolved.length, 0);
});

test("keeps a duplicate tool diagnostic active when a valid skill is inserted above it", () => {
  const rev0 = makeBelt([
    ...server("alpha", [
      { name: "lint", fingerprint: GOOD_FINGERPRINT },
      { name: "lint", fingerprint: GOOD_FINGERPRINT },
    ]),
  ]);
  const rev1 = makeBelt([
    ...skill("site-check"),
    ...server("alpha", [
      { name: "lint", fingerprint: GOOD_FINGERPRINT },
      { name: "lint", fingerprint: GOOD_FINGERPRINT },
    ]),
  ]);

  const history = buildBeltRepairUndoHistory([rev0, rev1]);
  const before = history.revisions[0];
  const after = history.revisions[1];

  assert.equal(before.diagnostics.length, 2);
  assert.deepEqual(
    before.diagnostics.map((diagnostic) => diagnostic.field),
    ["items[0].tools[1]", "items[0].tools[1].name"],
  );
  assert.equal(after.diagnostics.length, 2);
  assert.deepEqual(
    after.diagnostics.map((diagnostic) => diagnostic.field),
    ["items[1].tools[1]", "items[1].tools[1].name"],
  );
  assert.ok(
    after.diagnostics.every((diagnostic) => diagnostic.status === "continuing"),
  );
  assert.ok(
    after.diagnostics.every((diagnostic) => diagnostic.earlierRevision === 0),
  );
  assert.equal(after.resolved.length, 0);
});

test("keeps a skill commit diagnostic active when its repository changes", () => {
  const rev0 = makeBelt([...skill("site-check", BAD_COMMIT)]);
  const rev1 = rev0.replace(
    "github.com/example-org/sample-skills",
    "github.com/another-org/sample-skills",
  );

  const history = buildBeltRepairUndoHistory([rev0, rev1]);
  const current = history.revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].field, "items[0].commit");
  assert.equal(current.diagnostics[0].status, "continuing");
  assert.equal(current.diagnostics[0].earlierRevision, 0);
  assert.equal(current.resolved.length, 0);
});

test("keeps a renamed tool diagnostic active", () => {
  const rev0 = makeBelt([
    ...server("alpha", [{ name: "check_links", fingerprint: BAD_FINGERPRINT }]),
  ]);
  const rev1 = makeBelt([
    ...server("alpha", [{ name: "check_link", fingerprint: BAD_FINGERPRINT }]),
  ]);

  const current = buildBeltRepairUndoHistory([rev0, rev1]).revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].status, "continuing");
  assert.equal(current.diagnostics[0].earlierRevision, 0);
  assert.equal(current.resolved.length, 0);
});

test("keeps a tool diagnostic active when its package is pinned", () => {
  const rev0 = makeBelt([
    ...server("alpha", [{ name: "check_links", fingerprint: BAD_FINGERPRINT }]),
  ]);
  const rev1 = makeBelt([
    ...server("alpha", [{ name: "check_links", fingerprint: BAD_FINGERPRINT }]),
  ]).replace("@1.0.0", "@2.0.0");

  const current = buildBeltRepairUndoHistory([rev0, rev1]).revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].status, "continuing");
  assert.equal(current.diagnostics[0].earlierRevision, 0);
  assert.equal(current.resolved.length, 0);
});

test("keeps a tool diagnostic active when an earlier tool is deleted", () => {
  const rev0 = makeBelt([
    ...server("alpha", [
      { name: "good_tool", fingerprint: GOOD_FINGERPRINT },
      { name: "check_images", fingerprint: BAD_FINGERPRINT },
    ]),
  ]);
  const rev1 = makeBelt([
    ...server("alpha", [
      { name: "check_images", fingerprint: BAD_FINGERPRINT },
    ]),
  ]);

  const current = buildBeltRepairUndoHistory([rev0, rev1]).revisions[1];

  assert.equal(current.diagnostics.length, 1);
  assert.equal(current.diagnostics[0].status, "continuing");
  assert.equal(current.diagnostics[0].earlierRevision, 0);
  assert.equal(current.diagnostics[0].field, "items[0].tools[0].fingerprint");
  assert.equal(current.resolved.length, 0);
});

test("temporary syntax failure does not mark field errors fixed and final valid revision resolves all", () => {
  const rev0 = makeBelt([...skill("broken", BAD_COMMIT)], {
    version: "not-semver",
  });
  const rev1Malformed = [
    "format_version: 1",
    "name: undo-history",
    'version: "not-semver"',
    "items:",
    "\t- kind: skill",
    "\t  name: broken",
    "\t  repo: github.com/example-org/sample-skills",
    "\t  path: skills/broken",
    `\t  commit: ${BAD_COMMIT}`,
  ].join("\n");
  const rev2Valid = makeBelt([...skill("broken", GOOD_COMMIT)], {
    version: "1.0.0",
  });

  // Also test returning to the field errors right after the syntax failure
  const historyWithReturn = buildBeltRepairUndoHistory([
    rev0,
    rev1Malformed,
    rev0,
    rev2Valid,
  ]);

  // Revision 0: two first-report field errors
  assert.equal(historyWithReturn.revisions[0].syntaxFailure, false);
  assert.equal(historyWithReturn.revisions[0].diagnostics.length, 2);
  assert.ok(
    historyWithReturn.revisions[0].diagnostics.every(
      (d) => d.status === "first-report",
    ),
  );

  // Revision 1: syntax failure defers field errors instead of resolving them
  const r1 = historyWithReturn.revisions[1];
  assert.equal(r1.ok, false);
  assert.equal(r1.syntaxFailure, true);
  assert.equal(r1.resolved.length, 0);
  assert.equal(r1.deferred.length, 2);
  assert.equal(r1.diagnostics.length, 1);
  assert.equal(r1.diagnostics[0].status, "first-report");
  assert.equal(r1.diagnostics[0].field, "$");
  assert.match(r1.diagnostics[0].message, /Tab indentation/);

  // Revision 2: syntax failure clears, prior field errors continue (NOT returned)
  const r2 = historyWithReturn.revisions[2];
  assert.equal(r2.ok, false);
  assert.equal(r2.syntaxFailure, false);
  assert.equal(r2.deferred.length, 0);
  assert.equal(r2.resolved.length, 1);
  assert.equal(r2.resolved[0].field, "$");
  assert.equal(r2.diagnostics.length, 2);
  for (const diag of r2.diagnostics) {
    assert.equal(diag.status, "continuing");
    assert.equal(diag.earlierRevision, 0);
    assert.equal(diag.resolvedAtRevision, undefined);
  }

  // Revision 3: valid final revision resolves remaining field errors
  const r3 = historyWithReturn.revisions[3];
  assert.equal(r3.ok, true);
  assert.equal(r3.syntaxFailure, false);
  assert.equal(r3.diagnostics.length, 0);
  assert.equal(r3.deferred.length, 0);
  assert.equal(r3.resolved.length, 2);
  assert.equal(historyWithReturn.currentOk, true);
  assert.equal(Object.hasOwn(historyWithReturn, "belt"), false);
  assert.equal(Object.hasOwn(r3, "belt"), false);
});

test("avoids guessing when repeated sibling items are indistinguishable", () => {
  const repeated = makeBelt([
    ...skill("same", BAD_COMMIT),
    ...skill("same", BAD_COMMIT),
  ]);

  const history = buildBeltRepairUndoHistory([repeated, repeated]);

  const r1CommitDiags = history.revisions[1].diagnostics.filter((d) =>
    d.field.endsWith(".commit"),
  );
  assert.equal(r1CommitDiags.length, 2);
  for (const diag of r1CommitDiags) {
    assert.equal(diag.status, "ambiguous");
    assert.equal(diag.earlierRevision, undefined);
    assert.equal(diag.resolvedAtRevision, undefined);
    assert.deepEqual(diag.candidateRevisions, [0]);
    assert.ok(Number.isInteger(diag.line) && diag.line >= 1);
    assert.match(diag.fix, /40 or 64 lowercase hexadecimal/i);
  }
});

test("handles empty history, CRLF line endings, and never mutates or leaks a belt", () => {
  const empty = buildBeltRepairUndoHistory([]);
  assert.equal(empty.revisionCount, 0);
  assert.equal(empty.currentRevision, -1);
  assert.equal(empty.currentOk, false);
  assert.deepEqual(empty.diagnostics, []);
  assert.deepEqual(empty.revisions, []);
  assert.equal(Object.hasOwn(empty, "belt"), false);

  const revA = makeBelt([...skill("site-check", BAD_COMMIT)]);
  const revB = makeBelt([...skill("site-check", GOOD_COMMIT)]);
  const lf = buildBeltRepairUndoHistory([revA, revB, revA]);
  const crlf = buildBeltRepairUndoHistory([
    revA.replaceAll("\n", "\r\n"),
    revB.replaceAll("\n", "\r\n"),
    revA.replaceAll("\n", "\r\n"),
  ]);

  assert.deepEqual(crlf, lf);
});
