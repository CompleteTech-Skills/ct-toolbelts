import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";

const enc = new TextEncoder();
const MAX_BYTES = 256 * 1024;
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const FILE_PATH = "/virtual/parity-belt.yaml";
const LINK_URL = "https://belts.example.com/parity-belt.yaml";

const EXPECTED_DESCRIPTION = "Byte ceiling parity café 日本語 🧰";

const BASE_BELT_YAML = `format_version: 1
name: byte-budget-parity
version: 1.0.0
description: "${EXPECTED_DESCRIPTION}"
license: CC-BY-4.0
items:
  - kind: skill
    name: alpha-check
    repo: github.com/example-org/alpha-skills
    path: skills/alpha-check
    commit: ${COMMIT_A}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.2.3
    tools:
      - name: check_links
        fingerprint: ${FP_A}
      - name: check_headers
        fingerprint: ${FP_B}
  - kind: skill
    name: beta-check
    repo: github.com/other-org/beta-skills
    path: skills/beta-check
    commit: ${COMMIT_B}
`;

const EXPECTED_ROWS = [
  {
    kind: "skill",
    name: "alpha-check",
    provider: "example-org",
    repo: "github.com/example-org/alpha-skills",
    path: "skills/alpha-check",
    commit: COMMIT_A,
  },
  {
    kind: "tool",
    server: "site-tools",
    tool: "check_links",
    fingerprint: FP_A,
    address: "npm:@example-org/site-tools@1.2.3",
  },
  {
    kind: "tool",
    server: "site-tools",
    tool: "check_headers",
    fingerprint: FP_B,
    address: "npm:@example-org/site-tools@1.2.3",
  },
  {
    kind: "skill",
    name: "beta-check",
    provider: "other-org",
    repo: "github.com/other-org/beta-skills",
    path: "skills/beta-check",
    commit: COMMIT_B,
  },
];

function byteLength(text) {
  return enc.encode(text).byteLength;
}

/**
 * Pad a valid YAML belt with permitted `#` comments containing multibyte UTF-8
 * characters (2-, 3-, and 4-byte code points) to hit `targetBytes` exactly.
 */
function buildPaddedBelt(targetBytes) {
  const baseBytes = byteLength(BASE_BELT_YAML);
  let remaining = targetBytes - baseBytes;
  assert.ok(remaining >= 128, "base belt must fit below target byte ceiling");

  const lines = [];
  const multibyteBlock = "# pad café 日本語 🧭\n";
  const blockBytes = byteLength(multibyteBlock);

  while (remaining >= blockBytes + 16) {
    lines.push(multibyteBlock);
    remaining -= blockBytes;
  }

  // Fill the remainder with a final ASCII comment line so the byte count matches exactly.
  assert.ok(remaining >= 3, "remaining bytes must fit '# \\n'");
  lines.push(`# ${"p".repeat(remaining - 3)}\n`);

  const text = BASE_BELT_YAML + lines.join("");
  assert.equal(byteLength(text), targetBytes);
  return text;
}

/**
 * Split `bytes` into fixed-size chunks (using a prime step that does not align
 * with 2-, 3-, or 4-byte UTF-8 sequences) and verify at least one multibyte
 * character is split across a chunk boundary.
 */
function splitAcrossMultibyte(bytes, chunkSize = 16381) {
  const chunks = [];
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    chunks.push(
      bytes.slice(offset, Math.min(offset + chunkSize, bytes.byteLength)),
    );
  }
  const hasSplitChar = chunks.some((chunk, index) => {
    if (index === chunks.length - 1 || chunk.byteLength === 0) return false;
    const last = chunk[chunk.byteLength - 1];
    const next = chunks[index + 1][0];
    const isUtf8Continuation = (b) => (b & 0xc0) === 0x80;
    const isUtf8Lead = (b) => (b & 0xc0) === 0xc0;
    return (
      isUtf8Continuation(next) && (isUtf8Lead(last) || isUtf8Continuation(last))
    );
  });
  assert.equal(
    hasSplitChar,
    true,
    "expected at least one multibyte UTF-8 character to span chunk boundaries",
  );
  return chunks;
}

function makeSmallChunkSplit(bytes) {
  // Split specifically inside the 4-byte emoji in the description of the base belt.
  const marker = enc.encode("🧰");
  let idx = -1;
  for (let i = 0; i <= bytes.byteLength - marker.byteLength; i++) {
    let match = true;
    for (let j = 0; j < marker.byteLength; j++) {
      if (bytes[i + j] !== marker[j]) {
        match = false;
        break;
      }
    }
    if (match) {
      idx = i;
      break;
    }
  }
  assert.ok(idx > 0, "expected multibyte emoji in base belt description");
  return [bytes.slice(0, idx + 2), bytes.slice(idx + 2)];
}

function assertNoPreviewFields(result) {
  for (const key of ["belt", "text", "description", "rows"]) {
    assert.equal(Object.hasOwn(result, key), false, `unexpected key ${key}`);
  }
}

function makeFileHarness(chunks) {
  let openCalls = 0;
  let reads = 0;
  let returnCalls = 0;
  const deps = {
    openFile: async (path) => {
      assert.equal(path, FILE_PATH);
      openCalls++;
      let index = 0;
      return {
        isFile: true,
        chunks: {
          [Symbol.asyncIterator]() {
            return {
              next() {
                if (index < chunks.length) {
                  reads++;
                  return Promise.resolve({
                    done: false,
                    value: chunks[index++],
                  });
                }
                return Promise.resolve({ done: true, value: undefined });
              },
              return() {
                returnCalls++;
                return Promise.resolve({ done: true, value: undefined });
              },
            };
          },
        },
      };
    },
    fetch: async () => {
      throw new Error("fetch must not be called for file imports");
    },
  };
  return {
    deps,
    stats: () => ({ openCalls, reads, returnCalls }),
  };
}

function makeLinkHarness(chunks, declaredLength) {
  let fetchCalls = 0;
  let reads = 0;
  let cancelCalls = 0;
  const deps = {
    openFile: async () => {
      throw new Error("openFile must not be called for link imports");
    },
    fetch: async (url, init) => {
      assert.equal(url, LINK_URL);
      assert.equal(init?.redirect, "manual");
      assert.equal(init?.credentials, "omit");
      fetchCalls++;
      const headers = new Headers();
      if (declaredLength !== undefined) {
        headers.set("content-length", String(declaredLength));
      }
      let index = 0;
      return {
        status: 200,
        headers,
        body: {
          getReader() {
            return {
              read() {
                if (index < chunks.length) {
                  reads++;
                  return Promise.resolve({
                    done: false,
                    value: chunks[index++],
                  });
                }
                return Promise.resolve({ done: true, value: undefined });
              },
              cancel() {
                cancelCalls++;
                return Promise.resolve();
              },
            };
          },
          cancel() {
            cancelCalls++;
            return Promise.resolve();
          },
        },
      };
    },
  };
  return {
    deps,
    stats: () => ({ fetchCalls, reads, cancelCalls }),
  };
}

function assertSuccessfulPreview(result, expectedText) {
  assert.equal(result.status, "preview");
  assert.equal(result.text, expectedText);
  assert.equal(byteLength(result.text), MAX_BYTES);
  assert.equal(result.belt.name, "byte-budget-parity");
  assert.equal(result.description, EXPECTED_DESCRIPTION);
  assert.deepEqual(result.rows, EXPECTED_ROWS);
}

function assertSmallPreview(result) {
  assert.equal(result.status, "preview");
  assert.equal(result.text, BASE_BELT_YAML);
  assert.equal(result.description, EXPECTED_DESCRIPTION);
  assert.deepEqual(result.rows, EXPECTED_ROWS);
}

test("exact 256 KiB ceiling succeeds identically for file and HTTPS links with and without content-length", async () => {
  const exactText = buildPaddedBelt(MAX_BYTES);
  const exactBytes = enc.encode(exactText);
  // Start with a split inside the multibyte description, then split the rest across boundaries.
  const firstSplit = makeSmallChunkSplit(exactBytes.slice(0, 1024));
  const restChunks = splitAcrossMultibyte(exactBytes.slice(1024), 16381);
  const chunks = [firstSplit[0], firstSplit[1], ...restChunks];

  const file = makeFileHarness(chunks);
  const linkWithLength = makeLinkHarness(chunks, MAX_BYTES);
  const linkWithoutLength = makeLinkHarness(chunks, undefined);

  const fileResult = await previewImport(
    { kind: "file", path: FILE_PATH },
    file.deps,
  );
  const linkWithLengthResult = await previewImport(
    { kind: "link", url: LINK_URL },
    linkWithLength.deps,
  );
  const linkWithoutLengthResult = await previewImport(
    { kind: "link", url: LINK_URL },
    linkWithoutLength.deps,
  );

  assertSuccessfulPreview(fileResult, exactText);
  assertSuccessfulPreview(linkWithLengthResult, exactText);
  assertSuccessfulPreview(linkWithoutLengthResult, exactText);

  assert.deepEqual(fileResult, linkWithLengthResult);
  assert.deepEqual(fileResult, linkWithoutLengthResult);

  assert.deepEqual(file.stats(), {
    openCalls: 1,
    reads: chunks.length,
    returnCalls: 0,
  });
  assert.deepEqual(linkWithLength.stats(), {
    fetchCalls: 1,
    reads: chunks.length,
    cancelCalls: 0,
  });
  assert.deepEqual(linkWithoutLength.stats(), {
    fetchCalls: 1,
    reads: chunks.length,
    cancelCalls: 0,
  });
});

test("one byte over ceiling fails identically with too-large, stops reading extra chunks, and allows a later small preview", async () => {
  const oversizedText = buildPaddedBelt(MAX_BYTES + 1);
  const oversizedBytes = enc.encode(oversizedText);
  const bodyChunks = splitAcrossMultibyte(oversizedBytes, 16381);
  const extraChunk = enc.encode("# unreachable trailing chunk\n");
  const chunksWithExtra = [...bodyChunks, extraChunk];

  const file = makeFileHarness(chunksWithExtra);
  const linkWithLength = makeLinkHarness(chunksWithExtra, MAX_BYTES + 1);
  const linkWithoutLength = makeLinkHarness(chunksWithExtra, undefined);

  const fileResult = await previewImport(
    { kind: "file", path: FILE_PATH },
    file.deps,
  );
  const linkWithLengthResult = await previewImport(
    { kind: "link", url: LINK_URL },
    linkWithLength.deps,
  );
  const linkWithoutLengthResult = await previewImport(
    { kind: "link", url: LINK_URL },
    linkWithoutLength.deps,
  );

  for (const result of [
    fileResult,
    linkWithLengthResult,
    linkWithoutLengthResult,
  ]) {
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "too-large");
    assert.match(result.message, /262144/);
    assertNoPreviewFields(result);
  }

  assert.deepEqual(fileResult, linkWithLengthResult);
  assert.deepEqual(fileResult, linkWithoutLengthResult);

  assert.deepEqual(file.stats(), {
    openCalls: 1,
    reads: bodyChunks.length,
    returnCalls: 1,
  });
  assert.deepEqual(linkWithLength.stats(), {
    fetchCalls: 1,
    reads: bodyChunks.length,
    cancelCalls: 1,
  });
  assert.deepEqual(linkWithoutLength.stats(), {
    fetchCalls: 1,
    reads: bodyChunks.length,
    cancelCalls: 1,
  });

  // A subsequent small preview succeeds on every path.
  const smallChunks = makeSmallChunkSplit(enc.encode(BASE_BELT_YAML));
  const retryFile = makeFileHarness(smallChunks);
  const retryLinkWithLength = makeLinkHarness(
    smallChunks,
    byteLength(BASE_BELT_YAML),
  );
  const retryLinkWithoutLength = makeLinkHarness(smallChunks, undefined);

  assertSmallPreview(
    await previewImport({ kind: "file", path: FILE_PATH }, retryFile.deps),
  );
  assertSmallPreview(
    await previewImport(
      { kind: "link", url: LINK_URL },
      retryLinkWithLength.deps,
    ),
  );
  assertSmallPreview(
    await previewImport(
      { kind: "link", url: LINK_URL },
      retryLinkWithoutLength.deps,
    ),
  );
});

test("final chunk crossing ceiling after a complete-looking belt fails with no partial preview and stops before extra chunks", async () => {
  const completeBeltText = buildPaddedBelt(MAX_BYTES);
  const completeBeltBytes = enc.encode(completeBeltText);
  // Final chunk pushes total length past the ceiling by adding a multibyte comment.
  const crossingChunk = enc.encode("# overflow café\n");
  const extraChunk = enc.encode("# must never be consumed\n");
  const chunks = [
    ...splitAcrossMultibyte(completeBeltBytes, 16381),
    crossingChunk,
    extraChunk,
  ];
  const expectedReads = chunks.length - 1;
  const totalBytes = completeBeltBytes.byteLength + crossingChunk.byteLength;

  const file = makeFileHarness(chunks);
  const linkWithLength = makeLinkHarness(chunks, totalBytes);
  const linkWithoutLength = makeLinkHarness(chunks, undefined);

  const fileResult = await previewImport(
    { kind: "file", path: FILE_PATH },
    file.deps,
  );
  const linkWithLengthResult = await previewImport(
    { kind: "link", url: LINK_URL },
    linkWithLength.deps,
  );
  const linkWithoutLengthResult = await previewImport(
    { kind: "link", url: LINK_URL },
    linkWithoutLength.deps,
  );

  for (const result of [
    fileResult,
    linkWithLengthResult,
    linkWithoutLengthResult,
  ]) {
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "too-large");
    assert.match(result.message, /262144/);
    assertNoPreviewFields(result);
  }

  assert.deepEqual(fileResult, linkWithLengthResult);
  assert.deepEqual(fileResult, linkWithoutLengthResult);

  assert.deepEqual(file.stats(), {
    openCalls: 1,
    reads: expectedReads,
    returnCalls: 1,
  });
  assert.deepEqual(linkWithLength.stats(), {
    fetchCalls: 1,
    reads: expectedReads,
    cancelCalls: 1,
  });
  assert.deepEqual(linkWithoutLength.stats(), {
    fetchCalls: 1,
    reads: expectedReads,
    cancelCalls: 1,
  });

  // Later small preview succeeds cleanly after the overflow failure.
  const smallChunks = makeSmallChunkSplit(enc.encode(BASE_BELT_YAML));
  const retryFile = makeFileHarness(smallChunks);
  const retryLink = makeLinkHarness(smallChunks, undefined);

  assertSmallPreview(
    await previewImport({ kind: "file", path: FILE_PATH }, retryFile.deps),
  );
  assertSmallPreview(
    await previewImport({ kind: "link", url: LINK_URL }, retryLink.deps),
  );
});
