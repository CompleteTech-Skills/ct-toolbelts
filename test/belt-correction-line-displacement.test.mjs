import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const validCommit = "0123456789abcdef0123456789abcdef01234567";
const badCommit = "0123456789abcdef";
const validFingerprint = `sha256:${"a".repeat(64)}`;
const badFingerprint = "sha256:bad";
const originFix = "Add exactly one package or URL origin.";
const commitFix =
  "Use a full commit ID of 40 or 64 lowercase hexadecimal characters.";
const fingerprintFix =
  "Use sha256: followed by exactly 64 lowercase hexadecimal characters.";

function flowDraft(commit = badCommit, includeMarkers = true) {
  const marker = (name) => (includeMarkers ? `# MARK:${name}\n\n` : "");
  return [
    "format_version: 1",
    'name: "line-displacement"',
    'version: "1.0.0"',
    'description: "A belt corrected over several drafts."',
    "items: [",
    "  { kind: skill, name: site-check, repo: github.com/example-org/skills,",
    `    path: skills/site-check,\n${marker("skill-commit")}    commit: ${JSON.stringify(commit)} },`,
    "  { kind: tool, server: site-tools, package: npm:@example-org/site-tools@1.0.0, tools: [",
    `    { name: search_site, fingerprint: ${validFingerprint} }`,
    "  ] },",
    `${marker("later-server")}  { kind: tool, server: site-tools-next, tools: [`,
    `    { name: search_sites, fingerprint: ${validFingerprint} },`,
    `    { name: search_site,\n${marker("later-tool")}      fingerprint: ${badFingerprint} }`,
    "  ] }",
    "]",
  ].join("\n");
}

function blockDraft({
  commit = validCommit,
  packageLine = false,
  markers = true,
} = {}) {
  const marker = (name) => (markers ? `# MARK:${name}\n\n` : "");
  return [
    "format_version: 1",
    'name: "line-displacement"',
    'version: "1.0.0"',
    'description: "A belt corrected over several drafts."',
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/skills",
    "    path: skills/site-check",
    `${marker("skill-commit")}    commit: ${JSON.stringify(commit)}`,
    "  - kind: tool",
    "    server: site-tools",
    "    package: npm:@example-org/site-tools@1.0.0",
    "    tools:",
    "      - name: search_site",
    `        fingerprint: ${validFingerprint}`,
    `${marker("later-server")}  - kind: tool`,
    "    server: site-tools-next",
    ...(packageLine ? [`    package: ${JSON.stringify(packageLine)}`] : []),
    "    tools:",
    "      - name: search_sites",
    `        fingerprint: ${validFingerprint}`,
    "      - name: search_site",
    `${marker("later-tool")}        fingerprint: ${badFingerprint}`,
  ].join("\n");
}

function markedLine(text, marker) {
  const lines = text.split(/\r?\n/);
  const markerIndex = lines.findIndex((line) =>
    line.includes(`# MARK:${marker}`),
  );
  assert.notEqual(markerIndex, -1, `fixture marker ${marker} must exist`);
  return markerIndex + 3;
}

function valueLine(text, exact, occurrence = 0) {
  const lines = text.split(/\r?\n/);
  const lineIndex = lines
    .map((line, index) => (line.includes(exact) ? index : -1))
    .filter((index) => index !== -1)[occurrence];
  assert.notEqual(lineIndex, -1, `fixture value ${exact} must exist`);
  return lineIndex + 1;
}

function assertInvalid(result, expected) {
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  assert.deepEqual(
    result.problems.map(({ field, line, fix }) => ({ field, line, fix })),
    expected,
  );
}

test("correction diagnostics follow each item as complete drafts change layout and lines", () => {
  const initialText = flowDraft();
  const initial = readBelt(initialText, "portable");
  assertInvalid(initial, [
    {
      field: "items[0].commit",
      line: markedLine(initialText, "skill-commit"),
      fix: commitFix,
    },
    {
      field: "items[2].tools[1].fingerprint",
      line: markedLine(initialText, "later-tool"),
      fix: fingerprintFix,
    },
    {
      field: "items[2]",
      line: markedLine(initialText, "later-server"),
      fix: originFix,
    },
  ]);

  // The contributor rewrites the inline item collection as a block collection
  // and corrects the skill commit in the same complete draft.
  const blockText = blockDraft();
  const blockResult = readBelt(blockText, "portable");
  assertInvalid(blockResult, [
    {
      field: "items[2].tools[1].fingerprint",
      line: markedLine(blockText, "later-tool"),
      fix: fingerprintFix,
    },
    {
      field: "items[2]",
      line: markedLine(blockText, "later-server"),
      fix: originFix,
    },
  ]);

  // Removing comments and blank lines above the remaining errors moves their
  // source locations. Their fields and fixes must stay with their own items.
  const cleanedText = blockText
    .replace(/^\s*# MARK:[^\r\n]*\r?\n/gm, "")
    .replace(/\n{2,}/g, "\n");
  const cleanedResult = readBelt(cleanedText, "portable");
  assertInvalid(cleanedResult, [
    {
      field: "items[2].tools[1].fingerprint",
      line: valueLine(cleanedText, `fingerprint: ${badFingerprint}`),
      fix: fingerprintFix,
    },
    {
      field: "items[2]",
      line: valueLine(cleanedText, "- kind: tool", 1),
      fix: originFix,
    },
  ]);
  assert.notEqual(
    cleanedResult.problems[0].line,
    blockResult.problems[0].line,
    "cleaning the draft must displace the remaining tool diagnostic",
  );

  const withOriginText = blockDraft({
    markers: false,
    packageLine: "npm:@example-org/site-tools-next@2.3.4",
  });
  const withOrigin = readBelt(withOriginText, "portable");
  assertInvalid(withOrigin, [
    {
      field: "items[2].tools[1].fingerprint",
      line: valueLine(withOriginText, `fingerprint: ${badFingerprint}`),
      fix: fingerprintFix,
    },
  ]);

  const validText = blockDraft({
    markers: false,
    packageLine: "npm:@example-org/site-tools-next@2.3.4",
  }).replace(badFingerprint, validFingerprint);
  const valid = readBelt(validText, "portable");
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.belt.items, [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/skills",
      path: "skills/site-check",
      commit: validCommit,
    },
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.0.0",
      tools: [{ name: "search_site", fingerprint: validFingerprint }],
    },
    {
      kind: "tool",
      server: "site-tools-next",
      package: "npm:@example-org/site-tools-next@2.3.4",
      tools: [
        { name: "search_sites", fingerprint: validFingerprint },
        { name: "search_site", fingerprint: validFingerprint },
      ],
    },
  ]);
});
