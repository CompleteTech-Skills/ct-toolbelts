import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const hash = "sha256:" + "a".repeat(64);

function lineOf(text, needle, occurrence = 1) {
  const lines = text.split(/\r?\n/);
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(needle)) {
      seen++;
      if (seen === occurrence) return i + 1;
    }
  }
  throw new Error(`Could not find occurrence ${occurrence} of ${needle}`);
}

function assertNoPartialBelt(result) {
  assert.equal(result.ok, false);
  assert.equal("belt" in result, false);
  assert.ok(Array.isArray(result.problems) && result.problems.length > 0);
  for (const p of result.problems) {
    assert.ok(Number.isInteger(p.line) && p.line >= 1, JSON.stringify(p));
    assert.equal(typeof p.field, "string");
    assert.ok(p.field.length > 0, JSON.stringify(p));
    assert.equal(typeof p.message, "string");
    assert.ok(p.message.length > 0, JSON.stringify(p));
    assert.equal(typeof p.fix, "string");
    assert.ok(p.fix.length > 0, JSON.stringify(p));
  }
}

test("does not fabricate duplicate skill identities from missing fields in YAML and keeps later duplicate checks", () => {
  const text = [
    "format_version: 1",
    "name: mixed-skills",
    'version: "1.0.0"',
    "items:",
    "  - kind: skill",
    "    name: first-incomplete",
    `    commit: "${commit}"`,
    "  - kind: skill",
    "    name: second-incomplete",
    `    commit: "${commit}"`,
    "  - kind: skill",
    "    name: valid-first",
    "    repo: github.com/example-org/skills",
    "    path: skills/alpha",
    `    commit: "${commit}"`,
    "  - kind: skill",
    "    name: valid-repeat",
    "    repo: github.com/example-org/skills",
    "    path: skills/alpha",
    "    commit: not-a-commit",
  ].join("\n");

  const result = readBelt(text, "local");
  assertNoPartialBelt(result);

  const dupSkills = result.problems.filter((p) =>
    /Skill repository and path are repeated/.test(p.message),
  );
  assert.equal(dupSkills.length, 1, JSON.stringify(result.problems));
  assert.equal(dupSkills[0].field, "items[3]");
  assert.equal(dupSkills[0].line, lineOf(text, "  - kind: skill", 4));
  assert.match(dupSkills[0].fix, /Keep the first entry at items\[2\]/i);
  assert.match(
    dupSkills[0].fix,
    new RegExp(`line ${lineOf(text, "  - kind: skill", 3)}\\b`),
  );

  for (const field of [
    "items[0].repo",
    "items[0].path",
    "items[1].repo",
    "items[1].path",
  ]) {
    const missing = result.problems.find(
      (p) => p.field === field && /Required field is missing/.test(p.message),
    );
    assert.ok(missing, `Expected missing error for ${field}`);
    assert.match(missing.fix, /Add this required field/i);
  }
  assert.equal(
    result.problems.some(
      (p) => p.field === "items[3].commit" && /limits|format/.test(p.message),
    ),
    true,
  );
});

test("does not report skills with missing or non-string identity components as duplicates in JSON", () => {
  const doc = {
    format_version: 1,
    name: "incomplete-json-skills",
    version: "1.0.0",
    items: [
      { kind: "skill", name: "missing-both", commit },
      { kind: "skill", name: "null-both", repo: null, path: null, commit },
      { kind: "skill", name: "number-both", repo: 123, path: 456, commit },
      { kind: "skill", name: "empty-both", repo: "", path: "", commit },
      {
        kind: "skill",
        name: "missing-path-a",
        repo: "github.com/example-org/skills",
        commit,
      },
      {
        kind: "skill",
        name: "missing-path-b",
        repo: "github.com/example-org/skills",
        commit,
      },
      {
        kind: "skill",
        name: "real-a",
        repo: "github.com/example-org/skills",
        path: "skills/one",
        commit,
      },
      {
        kind: "skill",
        name: "real-b",
        repo: "github.com/example-org/skills",
        path: "skills/one",
        commit: "bad",
      },
    ],
  };
  const text = JSON.stringify(doc, null, 2);
  const result = readBelt(text, "local");
  assertNoPartialBelt(result);

  const dupSkills = result.problems.filter((p) =>
    /Skill repository and path are repeated/.test(p.message),
  );
  assert.equal(dupSkills.length, 1, JSON.stringify(result.problems));
  assert.equal(dupSkills[0].field, "items[7]");
  assert.equal(
    dupSkills[0].line,
    lineOf(text, '"name": "real-b"') - 2,
    JSON.stringify(dupSkills[0]),
  );
  assert.match(dupSkills[0].fix, /Keep the first entry at items\[6\]/i);
  assert.match(
    dupSkills[0].fix,
    new RegExp(`line ${lineOf(text, '"name": "real-a"') - 2}\\b`),
  );

  for (const field of [
    "items[0].repo",
    "items[0].path",
    "items[1].repo",
    "items[1].path",
    "items[2].repo",
    "items[2].path",
    "items[3].repo",
    "items[3].path",
    "items[4].path",
    "items[5].path",
    "items[7].commit",
  ]) {
    assert.ok(
      result.problems.some((p) => p.field === field),
      `Expected field error for ${field}`,
    );
  }
});

test("does not report servers missing names as duplicates and continues checking later servers and tools in YAML", () => {
  const text = [
    "format_version: 1",
    "name: mixed-servers",
    'version: "1.0.0"',
    "items:",
    "  - kind: tool",
    "    tools:",
    "      - name: read_file",
    `        fingerprint: ${hash}`,
    "      - name: read_file",
    `        fingerprint: ${hash}`,
    "  - kind: tool",
    "    tools:",
    "      - name: write_file",
    `        fingerprint: ${hash}`,
    "  - kind: tool",
    "    server: alpha",
    "    tools:",
    "      - name: shared_tool",
    `        fingerprint: ${hash}`,
    "  - kind: tool",
    "    server: alpha",
    "    extra: true",
    "    tools:",
    "      - name: shared_tool",
    `        fingerprint: ${hash}`,
  ].join("\n");

  const result = readBelt(text, "local");
  assertNoPartialBelt(result);

  const dupServers = result.problems.filter((p) =>
    /Server name is repeated/.test(p.message),
  );
  assert.equal(dupServers.length, 1, JSON.stringify(result.problems));
  assert.equal(dupServers[0].field, "items[3].server");
  assert.equal(dupServers[0].line, lineOf(text, "server: alpha", 2));
  assert.match(dupServers[0].fix, /first server at items\[2\]\.server/i);
  assert.match(
    dupServers[0].fix,
    new RegExp(`line ${lineOf(text, "server: alpha")}\\b`),
  );
  assert.match(dupServers[0].fix, /unique name/i);

  const dupTools = result.problems.filter((p) =>
    /Tool name is repeated on this server/.test(p.message),
  );
  assert.equal(dupTools.length, 1, JSON.stringify(result.problems));
  assert.equal(dupTools[0].field, "items[0].tools[1].name");
  assert.equal(dupTools[0].line, lineOf(text, "name: read_file", 2));
  assert.match(dupTools[0].fix, /first tool at items\[0\]\.tools\[0\]\.name/i);
  assert.match(
    dupTools[0].fix,
    new RegExp(`line ${lineOf(text, "name: read_file")}\\b`),
  );
  assert.match(dupTools[0].fix, /unique name/i);

  for (const field of ["items[0].server", "items[1].server"]) {
    assert.ok(
      result.problems.some(
        (p) => p.field === field && /Required field is missing/.test(p.message),
      ),
      `Expected missing server error for ${field}`,
    );
  }
  assert.ok(
    result.problems.some(
      (p) => p.field === "items[3].extra" && /Unknown field/.test(p.message),
    ),
  );
});

test("skips non-string or empty server and tool names while catching repeated valid names in JSON", () => {
  const doc = {
    format_version: 1,
    name: "mixed-json-servers",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: null,
        tools: [
          { name: "", fingerprint: hash },
          { name: "", fingerprint: "bad" },
          { name: 42, fingerprint: hash },
          { name: "list", fingerprint: hash },
          { name: "list", fingerprint: "bad" },
        ],
      },
      {
        kind: "tool",
        server: "",
        tools: [{ name: "list", fingerprint: hash }],
      },
      {
        kind: "tool",
        server: 123,
        tools: [{ name: "list", fingerprint: hash }],
      },
      {
        kind: "tool",
        server: "beta",
        tools: [{ name: "list", fingerprint: hash }],
      },
      {
        kind: "tool",
        server: "beta",
        tools: [{ name: "list", fingerprint: hash }],
      },
    ],
  };
  const text = JSON.stringify(doc, null, 2);
  const result = readBelt(text, "local");
  assertNoPartialBelt(result);

  const dupServers = result.problems.filter((p) =>
    /Server name is repeated/.test(p.message),
  );
  assert.equal(dupServers.length, 1, JSON.stringify(result.problems));
  assert.equal(dupServers[0].field, "items[4].server");
  assert.equal(dupServers[0].line, lineOf(text, '"server": "beta"', 2));

  const dupTools = result.problems.filter((p) =>
    /Tool name is repeated on this server/.test(p.message),
  );
  assert.equal(dupTools.length, 1, JSON.stringify(result.problems));
  assert.equal(dupTools[0].field, "items[0].tools[4].name");
  assert.equal(dupTools[0].line, lineOf(text, '"name": "list"', 2));
});

test("allows the same tool names on different valid servers", () => {
  const doc = {
    format_version: 1,
    name: "separate-servers",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "server-one",
        package: "npm:@example-org/one@1.0.0",
        tools: [
          { name: "search", fingerprint: hash },
          { name: "fetch", fingerprint: hash },
        ],
      },
      {
        kind: "tool",
        server: "server-two",
        package: "npm:@example-org/two@1.0.0",
        tools: [
          { name: "search", fingerprint: hash },
          { name: "fetch", fingerprint: hash },
        ],
      },
    ],
  };

  const result = readBelt(JSON.stringify(doc), "portable");
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.belt, doc);
});
