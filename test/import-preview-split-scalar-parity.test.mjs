import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";

const file = { kind: "file", path: "review.yaml" };
const link = { kind: "link", url: "https://belts.example.org/review.yaml" };
const commit = "0123456789abcdef0123456789abcdef01234567";
const scanPin = `sha256:${"a".repeat(64)}`;
const checkPin = `sha256:${"b".repeat(64)}`;
const remotePin = `sha256:${"c".repeat(64)}`;
const description = 'description: "Review café 🧰 \\u2192 publish"';
const yaml = [
  "format_version: 1",
  "name: site-review",
  "version: 1.0.0",
  description,
  "items:",
  "  - kind: skill",
  "    name: review",
  "    repo: github.com/example-org/skills",
  "    path: skills/review",
  `    commit: ${commit}`,
  "  - kind: tool",
  "    server: site-tools",
  "    package: npm:@example-org/site-tools@1.2.3",
  "    tools: [",
  `      {name: scan, fingerprint: ${scanPin}},`,
  `      {name: check, fingerprint: ${checkPin}}`,
  "    ]",
  "  - kind: tool",
  "    server: docs-tools",
  "    url: https://tools.example.org/mcp",
  "    tools:",
  "      - name: check",
  `        fingerprint: ${remotePin}`,
].join("\r\n");

function splitYaml(text, descriptionCut = ["\\u2192", 2]) {
  const bytes = Buffer.from(text);
  const chunks = [];
  let start = 0;
  // Search in byte order so the last chunk starts with the entire second server.
  for (const [marker, offset = 0] of [
    ["🧰", 2],
    descriptionCut,
    ["      {name: check"],
    ["  - kind: tool"],
  ]) {
    const index = bytes.indexOf(marker, start);
    assert.ok(index > start, `Missing split point at ${marker}`);
    const end = index + offset;
    chunks.push(bytes.subarray(start, end), new Uint8Array());
    start = end;
  }
  chunks.push(bytes.subarray(start));
  return chunks;
}

async function preview(source, chunks, maxBytes) {
  const calls = [];
  const result = await previewImport(
    source,
    {
      async openFile(path) {
        calls.push({ kind: "file", path });
        return {
          isFile: true,
          chunks: {
            async *[Symbol.asyncIterator]() {
              yield* chunks;
            },
          },
        };
      },
      async fetch(url) {
        calls.push({ kind: "link", url });
        return new Response(ReadableStream.from(chunks));
      },
    },
    { maxBytes },
  );
  assert.deepEqual(calls, [source]);
  return result;
}

async function checkParity(chunks, maxBytes) {
  const reference = await preview(file, [Buffer.concat(chunks)], maxBytes);
  for (const source of [file, link]) {
    const result = await preview(source, chunks, maxBytes);
    assert.deepEqual(result, reference, source.kind);
  }
  return reference;
}

test("split UTF-8, YAML escape and wrapped tool lines preserve the exact preview at the byte limit", async () => {
  const result = await checkParity(splitYaml(yaml), Buffer.byteLength(yaml));
  assert.equal(result.status, "preview");
  assert.equal(result.text, yaml);
  assert.equal(result.description, "Review café 🧰 → publish");
  assert.deepEqual(result.rows, [
    {
      kind: "skill",
      name: "review",
      provider: "example-org",
      repo: "github.com/example-org/skills",
      path: "skills/review",
      commit,
    },
    {
      kind: "tool",
      server: "site-tools",
      address: "npm:@example-org/site-tools@1.2.3",
      tool: "scan",
      fingerprint: scanPin,
    },
    {
      kind: "tool",
      server: "site-tools",
      address: "npm:@example-org/site-tools@1.2.3",
      tool: "check",
      fingerprint: checkPin,
    },
    {
      kind: "tool",
      server: "docs-tools",
      address: "https://tools.example.org/mcp",
      tool: "check",
      fingerprint: remotePin,
    },
  ]);
});

function assertNoPreview(result) {
  for (const key of ["rows", "belt", "text", "description"]) {
    assert.equal(key in result, false, `Unexpected preview field ${key}`);
  }
}

test("a split between folded block lines preserves the reader's rejection", async () => {
  const folded = yaml.replace(
    description,
    "description: >-\r\n  Review café 🧰\r\n  then publish",
  );
  const result = await checkParity(splitYaml(folded, ["  then publish"]));
  assert.equal(result.status, "invalid");
  assert.equal(result.problems[0].field, "description");
  assert.match(result.problems[0].message, /block scalars/i);
  assertNoPreview(result);
});

test("an incomplete final UTF-8 character after a valid belt yields no rows", async () => {
  // A decoder that silently drops or replaces the truncated character would accept the comment.
  const tail = Buffer.from("\r\n# 🧰").subarray(0, -1);
  const result = await checkParity([
    ...splitYaml(yaml),
    new Uint8Array(),
    tail,
  ]);
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "not-text");
  assertNoPreview(result);
});

test("a complete final server one byte over the limit yields no rows", async () => {
  const result = await checkParity(
    splitYaml(yaml),
    Buffer.byteLength(yaml) - 1,
  );
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "too-large");
  assertNoPreview(result);
});
