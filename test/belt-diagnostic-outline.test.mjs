import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  buildBeltDiagnosticModeOutline,
  formatBeltDiagnosticModeOutline,
} from "../packages/core/src/belt-diagnostic-mode-outline.ts";
import {
  buildBeltDiagnosticOutline,
  formatBeltDiagnosticOutline,
} from "../packages/core/src/belt-diagnostic-outline.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const VALID_FINGERPRINT_B = `sha256:${"b".repeat(64)}`;

function lineOf(text, needle) {
  const index = text.split(/\r?\n/).findIndex((line) => line.includes(needle));
  assert.notEqual(index, -1, `missing needle ${JSON.stringify(needle)}`);
  return index + 1;
}

test("groups two malformed servers and nested tools ordered by first affected line", () => {
  const yaml = [
    "format_version: 1",
    "name: multi-server-errors",
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    "    server: alpha tools",
    "    package: npm:@example-org/alpha@latest",
    "    tools:",
    "      - name: good_tool",
    `        fingerprint: ${VALID_FINGERPRINT}`,
    "      - name: bad tool name",
    "        fingerprint: sha256:short",
    "  - kind: tool",
    "    server: beta-tools",
    "    package: npm:@example-org/beta@1.0.0",
    "    url: https://mcp.example.org/beta",
    "    tools:",
    "      - name: check_status",
    "        fingerprint: sha256:not-hex",
  ].join("\n");

  const result = readBelt(yaml, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);

  const outline = buildBeltDiagnosticOutline(result);
  assert.equal(outline.ok, false);
  assert.equal(Object.hasOwn(outline, "belt"), false);
  assert.equal(outline.totalProblems, result.problems.length);

  assert.deepEqual(
    outline.groups.map((group) => group.id),
    ["items[0]", "items[0].tools[1]", "items[1]", "items[1].tools[0]"],
  );

  // Verify firstLine matches actual document lines and ordering is non-decreasing.
  assert.equal(
    outline.groups[0].firstLine,
    lineOf(yaml, "server: alpha tools"),
  );
  assert.equal(
    outline.groups[1].firstLine,
    lineOf(yaml, "name: bad tool name"),
  );
  assert.equal(
    outline.groups[2].firstLine,
    lineOf(yaml, "server: beta-tools") - 1,
  );
  assert.equal(
    outline.groups[3].firstLine,
    lineOf(yaml, "fingerprint: sha256:not-hex"),
  );

  for (let i = 1; i < outline.groups.length; i++) {
    assert.ok(outline.groups[i - 1].firstLine <= outline.groups[i].firstLine);
  }

  // Every original problem is preserved with its exact field, line, message, and fix.
  const flattened = outline.groups.flatMap((group) => group.problems);
  assert.equal(flattened.length, result.problems.length);
  for (const original of result.problems) {
    assert.ok(
      flattened.some(
        (entry) =>
          entry.line === original.line &&
          entry.field === original.field &&
          entry.message === original.message &&
          entry.fix === original.fix,
      ),
      `missing problem ${original.field} on line ${original.line}`,
    );
  }

  const text = formatBeltDiagnosticOutline(result);
  assert.match(text, /Item 1 \(items\[0\]\) \(first line 6\):/);
  assert.match(text, /items\[0\]\.server:/);
  assert.match(text, /items\[0\]\.package:/);
  assert.match(text, /Item 1, tool 2 \(items\[0\]\.tools\[1\]\)/);
  assert.match(text, /items\[0\]\.tools\[1\]\.name:/);
  assert.match(text, /items\[0\]\.tools\[1\]\.fingerprint:/);
  assert.match(text, /Item 2 \(items\[1\]\)/);
  assert.match(text, /Conflicting origins/);
  assert.match(text, /Item 2, tool 1 \(items\[1\]\.tools\[0\]\)/);
  assert.match(text, /items\[1\]\.tools\[0\]\.fingerprint:/);
  assert.match(text, /fix:/);
});

test("keeps repeated field names in different items separated under their own groups", () => {
  const yaml = [
    "format_version: 1",
    "name: repeated-fields",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: first-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/first",
    "    commit: abc123",
    "  - kind: skill",
    "    name: second-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/second",
    "    commit: def456",
    "  - kind: tool",
    "    server: alpha",
    "    package: npm:@example-org/alpha@1.0.0",
    "    tools:",
    "      - name: inspect",
    "        fingerprint: sha256:bad1",
    "  - kind: tool",
    "    server: alpha",
    "    package: npm:@example-org/alpha-two@1.0.0",
    "    tools:",
    "      - name: inspect",
    "        fingerprint: sha256:bad2",
  ].join("\n");

  const result = readBelt(yaml, "portable");
  assert.equal(result.ok, false);

  const outline = buildBeltDiagnosticOutline(result);
  assert.equal(outline.ok, false);

  assert.deepEqual(
    outline.groups.map((group) => group.id),
    [
      "items[0]",
      "items[1]",
      "items[2].tools[0]",
      "items[3]",
      "items[3].tools[0]",
    ],
  );

  assert.deepEqual(
    outline.groups[0].problems.map((p) => p.field),
    ["items[0].commit"],
  );
  assert.deepEqual(
    outline.groups[1].problems.map((p) => p.field),
    ["items[1].commit"],
  );
  assert.deepEqual(
    outline.groups[2].problems.map((p) => p.field),
    ["items[2].tools[0].fingerprint"],
  );
  assert.deepEqual(
    outline.groups[3].problems.map((p) => p.field),
    ["items[3].server"],
  );
  assert.deepEqual(
    outline.groups[4].problems.map((p) => p.field),
    ["items[3].tools[0].fingerprint"],
  );
});

test("groups root header problems separately and distinguishes multiple fields on the same line", () => {
  const json = JSON.stringify({
    format_version: 2,
    name: "BAD NAME",
    version: "not-semver",
    code_mode: true,
    items: [
      {
        kind: "tool",
        server: "BAD SERVER",
        url: "https://256.1.1.1/",
        tools: [
          {
            name: "bad tool",
            fingerprint: "sha256:oops",
          },
        ],
      },
    ],
  });

  const result = readBelt(json, "portable");
  assert.equal(result.ok, false);

  const outline = buildBeltDiagnosticOutline(result);
  assert.equal(outline.ok, false);

  // All problems occur on line 1; deterministic tie-breaking places header before item before tool.
  assert.deepEqual(
    outline.groups.map((group) => group.id),
    ["header", "items[0]", "items[0].tools[0]"],
  );
  assert.equal(outline.groups[0].firstLine, 1);
  assert.equal(outline.groups[1].firstLine, 1);
  assert.equal(outline.groups[2].firstLine, 1);

  assert.deepEqual(
    outline.groups[0].problems.map((p) => p.field),
    ["code_mode", "format_version", "name", "version"],
  );
  assert.ok(
    outline.groups[1].problems.some((p) => p.field === "items[0].server"),
  );
  assert.ok(outline.groups[1].problems.some((p) => p.field === "items[0].url"));
  assert.deepEqual(
    outline.groups[2].problems.map((p) => p.field),
    ["items[0].tools[0].fingerprint", "items[0].tools[0].name"],
  );

  const text = formatBeltDiagnosticOutline(result);
  const headerLines = text
    .split("\n")
    .filter((line) => line.startsWith("  - line 1 | "));
  assert.ok(headerLines.length >= 8);
  assert.ok(headerLines.some((line) => line.includes("| code_mode:")));
  assert.ok(headerLines.some((line) => line.includes("| format_version:")));
  assert.ok(headerLines.some((line) => line.includes("| name:")));
  assert.ok(headerLines.some((line) => line.includes("| version:")));
  assert.ok(headerLines.some((line) => line.includes("| items[0].server:")));
  assert.ok(headerLines.some((line) => line.includes("| items[0].url:")));
});

test("keeps unclassified syntax errors visible without guessing an item", () => {
  const tabbedYaml = [
    "format_version: 1",
    "name: tabbed-belt",
    "version: 1.0.0",
    "items:",
    "\t- kind: skill",
    `\t  name: site-check`,
  ].join("\n");

  const result = readBelt(tabbedYaml, "portable");
  assert.equal(result.ok, false);

  const outline = buildBeltDiagnosticOutline(result);
  assert.equal(outline.ok, false);
  assert.equal(outline.groups.length, 1);
  assert.equal(outline.groups[0].kind, "unclassified");
  assert.equal(outline.groups[0].id, "unclassified");
  assert.equal(outline.groups[0].itemIndex, undefined);
  assert.equal(outline.groups[0].toolIndex, undefined);
  assert.equal(outline.groups[0].firstLine, 5);
  assert.equal(outline.groups[0].problems[0].field, "$");

  const text = formatBeltDiagnosticOutline(result);
  assert.match(
    text,
    /Unclassified syntax or document problems \(first line 5\):/,
  );
  assert.match(text, /line 5 \| \$: Tab indentation is not supported\./);
  assert.doesNotMatch(text, /Item 1/);

  const emptyResult = readBelt("   \n\n  ", "portable");
  const emptyOutline = buildBeltDiagnosticOutline(emptyResult);
  assert.equal(emptyOutline.ok, false);
  assert.equal(emptyOutline.groups[0].kind, "unclassified");
  assert.equal(emptyOutline.groups[0].problems[0].field, "$");
});

test("returns an empty outline and no partial belt for a corrected document", () => {
  const validYaml = [
    "format_version: 1",
    "name: repaired-belt",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    `    commit: ${VALID_COMMIT}`,
    "  - kind: tool",
    "    server: site-tools",
    "    package: npm:@example-org/site-tools@1.2.3",
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${VALID_FINGERPRINT}`,
    "      - name: check_headers",
    `        fingerprint: ${VALID_FINGERPRINT_B}`,
  ].join("\n");

  const result = readBelt(validYaml, "portable");
  assert.equal(result.ok, true);

  const outline = buildBeltDiagnosticOutline(result);
  assert.deepEqual(outline, { ok: true, groups: [] });
  assert.equal(Object.hasOwn(outline, "belt"), false);
  assert.equal(formatBeltDiagnosticOutline(result), "No validation problems.");
});

test("does not mutate the input result or return any leaked belt property on failure", () => {
  const yaml = [
    "format_version: 1",
    "name: immutable-check",
    "version: bad",
    "items:",
    "  - kind: unknown",
  ].join("\n");

  const result = readBelt(yaml, "portable");
  assert.equal(result.ok, false);
  const snapshot = structuredClone(result.problems);

  // Even if a caller attaches an unexpected belt property to a failed result,
  // the outline must ignore and omit it.
  const forged = { ...result, belt: { name: "should-not-leak" } };
  const outline = buildBeltDiagnosticOutline(forged);
  assert.equal(outline.ok, false);
  assert.equal(Object.hasOwn(outline, "belt"), false);

  outline.groups[0].problems[0].message = "mutated";
  assert.deepEqual(result.problems, snapshot);
});

test("handles quoted root fields containing dots or brackets as header problems", () => {
  const json = JSON.stringify({
    format_version: 1,
    name: "quoted-root",
    version: "1.0.0",
    "items[0].fake": true,
    items: [],
  });

  const result = readBelt(json, "portable");
  assert.equal(result.ok, false);

  const outline = buildBeltDiagnosticOutline(result);
  assert.equal(outline.ok, false);
  assert.deepEqual(
    outline.groups.map((group) => group.id),
    ["header"],
  );
  assert.ok(
    outline.groups[0].problems.some(
      (problem) => problem.field === '"items[0].fake"',
    ),
  );
  assert.ok(
    outline.groups[0].problems.some((problem) => problem.field === "items"),
  );
});

test("orders groups by first affected line even when an earlier item has a later error", () => {
  const raw = {
    ok: false,
    problems: [
      {
        line: 20,
        field: "items[0].commit",
        message: "Late problem in item 0.",
        fix: "Fix commit.",
      },
      {
        line: 9,
        field: "items[1].tools[0].fingerprint",
        message: "Earlier problem in item 1 tool 0.",
        fix: "Fix fingerprint.",
      },
      {
        line: 4,
        field: "version",
        message: "Earliest problem in header.",
        fix: "Fix version.",
      },
    ],
  };

  const outline = buildBeltDiagnosticOutline(raw);
  assert.equal(outline.ok, false);
  assert.deepEqual(
    outline.groups.map((group) => [group.id, group.firstLine]),
    [
      ["header", 4],
      ["items[1].tools[0]", 9],
      ["items[0]", 20],
    ],
  );
});

test("keeps diagnostic lines and groups stable for LF and CRLF documents", () => {
  const lf = [
    "format_version: 1",
    "name: line-ending-check",
    "version: invalid",
    "items:",
    "  - kind: skill",
    "    name: sample",
    "    repo: github.com/example-org/skills",
    "    path: skills/sample",
    "    commit: short",
  ].join("\n");

  const lfResult = readBelt(lf, "portable");
  const crlfResult = readBelt(lf.replaceAll("\n", "\r\n"), "portable");
  assert.equal(lfResult.ok, false);
  assert.equal(crlfResult.ok, false);
  assert.deepEqual(
    buildBeltDiagnosticOutline(crlfResult),
    buildBeltDiagnosticOutline(lfResult),
  );
  assert.equal(
    formatBeltDiagnosticOutline(crlfResult),
    formatBeltDiagnosticOutline(lfResult),
  );
});

test("combines local, portable, shared, item, and nested tool problems without duplication", () => {
  const yaml = [
    "format_version: 1",
    "name: mixed-modes",
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    "    server: machine-tools",
    "    tools:",
    "      - name: bad tool",
    `        fingerprint: ${VALID_FINGERPRINT}`,
    "  - kind: skill",
    "    name: broken-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/broken-skill",
    "    commit: short",
  ].join("\n");

  const local = readBelt(yaml, "local");
  const portable = readBelt(yaml, "portable");
  assert.equal(local.ok, false);
  assert.equal(portable.ok, false);

  const outline = buildBeltDiagnosticModeOutline(yaml);
  assert.equal(outline.ok, false);
  assert.equal(Object.hasOwn(outline, "belt"), false);
  assert.deepEqual(outline.totals, {
    local: local.problems.length,
    portable: portable.problems.length,
    shared: 2,
    localOnly: 0,
    portableOnly: 1,
  });
  assert.deepEqual(
    outline.groups.map((group) => group.id),
    ["items[0]", "items[0].tools[0]", "items[1]"],
  );
  const details = outline.groups.flatMap((group) => group.problems);
  assert.equal(
    details.length,
    outline.totals.shared +
      outline.totals.localOnly +
      outline.totals.portableOnly,
  );
  assert.equal(
    details.filter((problem) => problem.mode === "shared").length,
    2,
  );
  assert.equal(
    details.filter((problem) => problem.mode === "portable").length,
    1,
  );
  assert.ok(
    details.some(
      (problem) => problem.field === "items[0]" && problem.mode === "portable",
    ),
  );
  assert.ok(
    details.some(
      (problem) =>
        problem.field === "items[0].tools[0].name" && problem.mode === "shared",
    ),
  );
  assert.ok(
    details.some(
      (problem) =>
        problem.field === "items[1].commit" && problem.mode === "shared",
    ),
  );

  const formatted = formatBeltDiagnosticModeOutline(yaml);
  assert.match(
    formatted,
    /sharing \| line .*items\[0\]: Portable tool servers require an origin\./,
  );
  assert.match(
    formatted,
    /local and sharing \| line .*items\[0\]\.tools\[0\]\.name:/,
  );
  assert.match(formatted, /fix: Add exactly one package or URL origin\./);
});

test("reports a header-only failure as shared and verifies both reader totals", () => {
  const yaml = [
    "format_version: 1",
    "name: header-only",
    "version: invalid",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    `    commit: ${VALID_COMMIT}`,
  ].join("\n");
  const local = readBelt(yaml, "local");
  const portable = readBelt(yaml, "portable");
  assert.equal(local.ok, false);
  assert.equal(portable.ok, false);
  const outline = buildBeltDiagnosticModeOutline(yaml);
  assert.equal(outline.ok, false);
  assert.deepEqual(outline.totals, {
    local: local.problems.length,
    portable: portable.problems.length,
    shared: 1,
    localOnly: 0,
    portableOnly: 0,
  });
  assert.deepEqual(
    outline.groups.map((group) => group.id),
    ["header"],
  );
  assert.equal(outline.groups[0].problems[0].mode, "shared");
  assert.match(
    formatBeltDiagnosticModeOutline(yaml),
    /local and sharing \| line .*version:/,
  );
});

test("returns a clean portable belt without diagnostics or partial mode data", () => {
  const yaml = [
    "format_version: 1",
    "name: clean-portable",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/site-check",
    `    commit: ${VALID_COMMIT}`,
  ].join("\n");
  const result = buildBeltDiagnosticModeOutline(yaml);
  assert.equal(result.ok, true);
  assert.deepEqual(result.groups, []);
  assert.deepEqual(result.totals, {
    local: 0,
    portable: 0,
    shared: 0,
    localOnly: 0,
    portableOnly: 0,
  });
  assert.equal(
    formatBeltDiagnosticModeOutline(yaml),
    "No validation problems.",
  );
});
