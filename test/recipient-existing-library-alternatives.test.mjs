import test from "node:test";
import assert from "node:assert/strict";
import { inspectRecipientExistingLibraryReferences } from "../packages/picker/src/recipient-existing-library-alternatives.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OTHER_COMMIT = "1123456789abcdef0123456789abcdef01234567";
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

function skillBelt({
  name,
  origin = "saved",
  commit = COMMIT,
  repo = "github.com/example-org/skills",
  path = "skills/check",
}) {
  return {
    id: `${origin}-${name}`,
    origin,
    storedAt: "2026-12-30T12:00:00.000Z",
    name,
    version: "1.0.0",
    text: `format_version: 1\nname: ${name}\nversion: 1.0.0\ndescription: Check a site.\nlicense: MIT\nitems:\n  - kind: skill\n    name: site-check\n    repo: ${repo}\n    path: ${path}\n    commit: ${commit}\n`,
  };
}

function toolBelt({
  name,
  origin = "saved",
  server = "local-checks",
  packageName = null,
  url = null,
  tools,
}) {
  const address = packageName
    ? `    package: ${packageName}\n`
    : url
      ? `    url: ${url}\n`
      : "";
  return {
    id: `${origin}-${name}`,
    origin,
    storedAt: "2026-12-30T12:00:00.000Z",
    name,
    version: "1.0.0",
    text: `format_version: 1\nname: ${name}\nversion: 1.0.0\ndescription: Run checks.\nlicense: MIT\nitems:\n  - kind: tool\n    server: ${server}\n${address}    tools:\n${tools.map(([tool, fingerprint]) => `      - name: ${tool}\n        fingerprint: ${fingerprint}\n`).join("")}`,
  };
}

test("matches exact skill folder and commit, not a different version or same name in another repo", () => {
  const unavailable = {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example-org/skills",
    path: "skills/check",
    commit: COMMIT,
  };
  const result = inspectRecipientExistingLibraryReferences(unavailable, {
    entries: [
      skillBelt({ name: "exact" }),
      skillBelt({ name: "wrong-version", commit: OTHER_COMMIT }),
      skillBelt({
        name: "same-name-other-repo",
        repo: "github.com/other/skills",
      }),
      skillBelt({ name: "same-folder-other-path", path: "skills/other" }),
    ],
  });
  assert.deepEqual(
    result.references.map(({ name }) => name),
    ["exact"],
  );
  assert.match(result.explanation, /does not mean you have access/i);
});

test("matches server origin, tool names, and fingerprints; reports multiple affected tools", () => {
  const unavailable = {
    kind: "tool",
    server: "local-checks",
    package: "npm:@example-org/checks@1.2.3",
    tools: [
      { name: "scan", fingerprint: FP_1 },
      { name: "report", fingerprint: FP_2 },
    ],
  };
  const result = inspectRecipientExistingLibraryReferences(unavailable, {
    entries: [
      toolBelt({
        name: "matching-belt",
        origin: "imported",
        packageName: "npm:@example-org/checks@1.2.3",
        tools: [
          ["scan", FP_1],
          ["report", FP_2],
        ],
      }),
      toolBelt({
        name: "wrong-fingerprint",
        packageName: "npm:@example-org/checks@1.2.3",
        tools: [
          ["scan", FP_1],
          ["report", `sha256:${"3".repeat(64)}`],
        ],
      }),
      toolBelt({
        name: "wrong-address",
        packageName: "npm:@example-org/checks@9.0.0",
        tools: [
          ["scan", FP_1],
          ["report", FP_2],
        ],
      }),
    ],
  });
  assert.deepEqual(
    result.references.map(({ name, origin, tools }) => ({
      name,
      origin,
      tools,
    })),
    [
      { name: "matching-belt", origin: "imported", tools: ["scan", "report"] },
      { name: "wrong-fingerprint", origin: "saved", tools: ["scan"] },
    ],
  );
});

test("ignores unreadable library entries and reports the count", () => {
  const result = inspectRecipientExistingLibraryReferences(
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/skills",
      path: "skills/check",
      commit: COMMIT,
    },
    { entries: [skillBelt({ name: "unreadable", commit: "bad" })] },
  );
  assert.deepEqual(result.references, []);
  assert.equal(result.unreadableCount, 1);
});

test("returns an empty reference list when the supplied snapshot has no match", () => {
  const result = inspectRecipientExistingLibraryReferences(
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/skills",
      path: "skills/check",
      commit: COMMIT,
    },
    { entries: [] },
  );
  assert.deepEqual(result.references, []);
  assert.match(result.explanation, /no matching saved belts/i);
});
