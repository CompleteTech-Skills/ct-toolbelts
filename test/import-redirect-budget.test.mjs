import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";

const enc = new TextEncoder();
const commit = "0123456789abcdef0123456789abcdef01234567";
const fingerprint = `sha256:${"a".repeat(64)}`;
const text = JSON.stringify({
  format_version: 1,
  name: "redirect-budget",
  version: "1.0.0",
  description: "Café 🧰",
  items: [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/skills",
      path: "skills/site-check",
      commit,
    },
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.0.0",
      tools: [{ name: "check_links", fingerprint }],
    },
  ],
});
const bytes = enc.encode(text);

function response(chunks, { status = 200, location, onCancel } = {}) {
  let index = 0;
  return {
    status,
    headers: new Headers(location ? { location } : undefined),
    body: {
      getReader() {
        return {
          read() {
            if (index < chunks.length) {
              return Promise.resolve({ done: false, value: chunks[index++] });
            }
            return Promise.resolve({ done: true, value: undefined });
          },
          cancel() {
            onCancel?.();
            return Promise.resolve();
          },
        };
      },
      cancel() {
        onCancel?.();
        return Promise.resolve();
      },
    },
  };
}

function noFile() {
  throw new Error("unexpected file open");
}

async function noPartialPreview(result) {
  assert.equal(result.status, "failed");
  for (const key of ["rows", "belt", "text", "description"]) {
    assert.equal(Object.hasOwn(result, key), false, `unexpected ${key}`);
  }
  let writes = 0;
  assert.deepEqual(
    await storeReviewedImport({
      preview: result,
      choice: "save",
      library: { put: async () => (writes++, { status: "invalid" }) },
    }),
    { status: "invalid-preview" },
  );
  assert.equal(writes, 0);
}

test("redirect preview shares one total deadline across every stage", async (t) => {
  t.mock.timers.enable(["setTimeout"]);
  const seen = [];
  let opened = 0;
  const resultPromise = previewImport(
    { kind: "link", url: "https://belts.example.test/start" },
    {
      openFile: async () => {
        opened++;
        return noFile();
      },
      fetch: async (input, init) => {
        assert.equal(init.redirect, "manual");
        assert.equal(init.credentials, "omit");
        seen.push(String(input));
        t.mock.timers.tick(4);
        const destinations = ["/one", "../two", "/final"];
        if (seen.length <= destinations.length) {
          return response([], {
            status: 302,
            location: destinations[seen.length - 1],
          });
        }
        return {
          ...response([bytes]),
          body: {
            getReader() {
              let read = false;
              return {
                read() {
                  if (!read) {
                    read = true;
                    t.mock.timers.tick(6);
                    return Promise.resolve({ done: false, value: bytes });
                  }
                  return Promise.resolve({ done: true, value: undefined });
                },
                cancel() {
                  return Promise.resolve();
                },
              };
            },
          },
        };
      },
    },
    { timeoutMs: 20 },
  );
  const result = await resultPromise;

  assert.equal(result.status, "failed");
  assert.equal(result.reason, "timed-out");
  assert.deepEqual(seen, [
    "https://belts.example.test/start",
    "https://belts.example.test/one",
    "https://belts.example.test/two",
    "https://belts.example.test/final",
  ]);
  assert.equal(opened, 0);
  await noPartialPreview(result);
});

test("accepts three relative HTTPS redirects and matches the local file preview", async () => {
  const seen = [];
  let cancelledRedirects = 0;
  const link = await previewImport(
    { kind: "link", url: "https://belts.example.test/start" },
    {
      openFile: noFile,
      fetch: async (input) => {
        seen.push(String(input));
        const locations = ["/folder/one", "../two", "./final"];
        if (seen.length <= locations.length) {
          return response([], {
            status: 307,
            location: locations[seen.length - 1],
            onCancel: () => cancelledRedirects++,
          });
        }
        return response([
          bytes.slice(0, 17),
          bytes.slice(17, 49),
          bytes.slice(49),
        ]);
      },
    },
    { timeoutMs: 1_000, maxBytes: bytes.byteLength },
  );

  let fileIndex = 0;
  const file = await previewImport(
    { kind: "file", path: "synthetic-belt.json" },
    {
      fetch: async () => {
        throw new Error("unexpected fetch");
      },
      openFile: async () => ({
        isFile: true,
        chunks: {
          [Symbol.asyncIterator]() {
            return {
              next: async () =>
                fileIndex++ === 0
                  ? { done: false, value: bytes }
                  : { done: true, value: undefined },
            };
          },
        },
      }),
    },
    { timeoutMs: 1_000, maxBytes: bytes.byteLength },
  );

  assert.equal(link.status, "preview");
  assert.equal(file.status, "preview");
  assert.deepEqual(link.rows, file.rows);
  assert.equal(link.text, text);
  assert.equal(link.description, "Café 🧰");
  assert.deepEqual(seen, [
    "https://belts.example.test/start",
    "https://belts.example.test/folder/one",
    "https://belts.example.test/two",
    "https://belts.example.test/final",
  ]);
  assert.equal(cancelledRedirects, 3);
});

test("rejects one redirect beyond the supported limit without preview rows", async () => {
  const seen = [];
  let cancelled = 0;
  const result = await previewImport(
    { kind: "link", url: "https://belts.example.test/0" },
    {
      openFile: noFile,
      fetch: async (input) => {
        seen.push(String(input));
        return response([], {
          status: 302,
          location: `/${seen.length}`,
          onCancel: () => cancelled++,
        });
      },
    },
  );

  await noPartialPreview(result);
  assert.equal(result.reason, "bad-redirect");
  assert.equal(seen.length, 4);
  assert.equal(cancelled, 4);
});

test("rejects a chunk that crosses the byte limit inside a multibyte character", async () => {
  const characterStart = bytes.indexOf(enc.encode("é")[0]);
  assert.notEqual(characterStart, -1);
  const maxBytes = characterStart + 1;
  assert.equal(bytes[characterStart + 1] & 0b1100_0000, 0b1000_0000);
  let cancelled = 0;
  const result = await previewImport(
    { kind: "link", url: "https://belts.example.test/chunked" },
    {
      openFile: noFile,
      fetch: async () =>
        response([bytes.slice(0, maxBytes), bytes.slice(maxBytes)], {
          onCancel: () => cancelled++,
        }),
    },
    { maxBytes },
  );

  await noPartialPreview(result);
  assert.equal(result.reason, "too-large");
  assert.equal(cancelled, 1);
});
