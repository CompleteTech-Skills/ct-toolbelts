import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";

const enc = new TextEncoder();
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP = `sha256:${"a".repeat(64)}`;
const beltText = JSON.stringify({
  format_version: 1,
  name: "reused-views",
  version: "1.0.0",
  description: "Review café 🧰",
  items: [
    {
      kind: "skill",
      name: "cafe-skill",
      repo: "github.com/example-org/skills",
      path: "skills/cafe",
      commit: COMMIT,
    },
    {
      kind: "tool",
      server: "tool-server",
      package: "npm:example-tool@1.0.0",
      tools: [
        { name: "one", fingerprint: FP },
        { name: "two", fingerprint: FP },
      ],
    },
  ],
});
const beltBytes = enc.encode(beltText);

function slices(bytes) {
  // Seven byte steps split the multibyte characters and leave a short tail.
  const parts = [];
  for (let offset = 0; offset < bytes.byteLength; offset += 7) {
    parts.push(bytes.subarray(offset, Math.min(offset + 7, bytes.byteLength)));
  }
  return parts;
}

function* makeReusedViews(bytes, { nodeBuffers = false } = {}) {
  const parts = slices(bytes);
  const backing = new Uint8Array(
    Math.max(...parts.map((part) => part.length)) + 8,
  );
  for (const part of parts) {
    backing.fill(0xcc);
    backing.set(part, 3);
    const visible = backing.subarray(3, 3 + part.length);
    yield nodeBuffers
      ? Buffer.from(visible.buffer, visible.byteOffset, visible.byteLength)
      : visible;
  }
}

function fileDeps(chunks, onReturn = () => {}) {
  return {
    openFile: async () => ({
      isFile: true,
      chunks: {
        [Symbol.asyncIterator]() {
          const iterator = chunks[Symbol.iterator]();
          return {
            async next() {
              return iterator.next();
            },
            async return() {
              onReturn();
              return { done: true, value: undefined };
            },
          };
        },
      },
    }),
    fetch: async () => {
      throw new Error("file preview must not fetch");
    },
  };
}

function responseDeps(chunks, onCancel = () => {}) {
  return {
    openFile: async () => {
      throw new Error("link preview must not open a file");
    },
    fetch: async () => ({
      status: 200,
      headers: new Headers(),
      body: {
        getReader() {
          const iterator = chunks[Symbol.iterator]();
          return {
            async read() {
              return iterator.next();
            },
            async cancel() {
              onCancel();
            },
          };
        },
      },
    }),
  };
}

const fileSource = { kind: "file", path: "/virtual/reused.json" };
const linkSource = {
  kind: "link",
  url: "https://belts.example.com/reused.json",
};

async function preview(source, deps, options) {
  return previewImport(source, deps, options);
}

test("file iterator copies visible reused views and preserves complete review rows", async () => {
  const expected = await preview(fileSource, fileDeps([beltBytes.slice()]));
  const actual = await preview(
    fileSource,
    fileDeps(makeReusedViews(beltBytes)),
  );
  assert.equal(expected.status, "preview");
  assert.deepEqual(actual, expected);
  assert.equal(actual.text, beltText);
  assert.equal(actual.description, "Review café 🧰");
  assert.deepEqual(
    actual.rows.map((row) => [row.kind, row.name ?? row.tool]),
    [
      ["skill", "cafe-skill"],
      ["tool", "one"],
      ["tool", "two"],
    ],
  );
});

test("response reader copies visible Node Buffer slices and preserves the same review", async () => {
  const expected = await preview(
    linkSource,
    responseDeps([Buffer.from(beltBytes)]),
  );
  const actual = await preview(
    linkSource,
    responseDeps(makeReusedViews(beltBytes, { nodeBuffers: true })),
  );
  assert.equal(expected.status, "preview");
  assert.deepEqual(actual, expected);
  assert.equal(actual.text, beltText);
});

test("reused views honor exact byte limits and cancel oversized reads", async () => {
  const exactFile = await preview(
    fileSource,
    fileDeps(makeReusedViews(beltBytes)),
    { maxBytes: beltBytes.byteLength },
  );
  const exactLink = await preview(
    linkSource,
    responseDeps(makeReusedViews(beltBytes, { nodeBuffers: true })),
    { maxBytes: beltBytes.byteLength },
  );
  assert.equal(exactFile.status, "preview");
  assert.deepEqual(exactLink, exactFile);

  let fileReturned = false;
  const oversizedFile = await preview(
    fileSource,
    fileDeps(makeReusedViews(beltBytes), () => {
      fileReturned = true;
    }),
    { maxBytes: beltBytes.byteLength - 1 },
  );
  let linkCancelled = false;
  const oversizedLink = await preview(
    linkSource,
    responseDeps(makeReusedViews(beltBytes, { nodeBuffers: true }), () => {
      linkCancelled = true;
    }),
    { maxBytes: beltBytes.byteLength - 1 },
  );
  assert.equal(oversizedFile.status, "failed");
  assert.equal(oversizedFile.reason, "too-large");
  assert.equal(oversizedLink.status, "failed");
  assert.equal(oversizedLink.reason, "too-large");
  assert.equal(fileReturned, true);
  assert.equal(linkCancelled, true);
});

test("cancellation and invalid UTF-8 return no partial preview", async () => {
  const controller = new AbortController();
  controller.abort();
  for (const [source, deps] of [
    [fileSource, fileDeps(makeReusedViews(beltBytes))],
    [
      linkSource,
      responseDeps(makeReusedViews(beltBytes, { nodeBuffers: true })),
    ],
  ]) {
    const cancelled = await preview(source, deps, {
      signal: controller.signal,
    });
    assert.deepEqual(cancelled, {
      status: "failed",
      reason: "cancelled",
      message: "Import was cancelled.",
    });
  }

  const invalid = Uint8Array.of(0x7b, 0x22, 0xff, 0x22, 0x7d);
  for (const result of [
    await preview(fileSource, fileDeps(makeReusedViews(invalid))),
    await preview(
      linkSource,
      responseDeps(makeReusedViews(invalid, { nodeBuffers: true })),
    ),
  ]) {
    assert.deepEqual(result, {
      status: "failed",
      reason: "not-text",
      message: "Belt content is not valid UTF-8 text.",
    });
  }
});
