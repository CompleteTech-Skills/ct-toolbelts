import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";

const enc = new TextEncoder();
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP = `sha256:${"a".repeat(64)}`;

const beltText = JSON.stringify({
  format_version: 1,
  name: "stream-empty-progress",
  version: "1.0.0",
  description: "Review café 🧰",
  items: [
    {
      kind: "skill",
      name: "alpha-skill",
      repo: "github.com/example-org/alpha-skills",
      path: "skills/alpha",
      commit: COMMIT,
    },
    {
      kind: "tool",
      server: "alpha-tools",
      package: "npm:@example-org/alpha-tools@1.0.0",
      tools: [
        { name: "inspect", fingerprint: FP },
        { name: "summarize", fingerprint: FP },
      ],
    },
  ],
});
const beltBytes = enc.encode(beltText);

const fileSource = { kind: "file", path: "/virtual/stream.json" };
const linkSource = {
  kind: "link",
  url: "https://belts.example.com/stream.json",
};

function fileDeps(makeIterator) {
  return {
    openFile: async () => ({
      isFile: true,
      chunks: {
        [Symbol.asyncIterator]: makeIterator,
      },
    }),
    fetch: async () => {
      throw new Error("file preview must not fetch");
    },
  };
}

function linkDeps(makeReader) {
  return {
    openFile: async () => {
      throw new Error("link preview must not open a file");
    },
    fetch: async () => ({
      status: 200,
      headers: new Headers(),
      body: {
        getReader: makeReader,
      },
    }),
  };
}

function assertCompletePreview(result) {
  assert.equal(result.status, "preview");
  assert.equal(result.text, beltText);
  assert.equal(result.description, "Review café 🧰");
  assert.equal(result.rows.length, 3);
  assert.equal(result.rows[0].kind, "skill");
  assert.equal(result.rows[0].name, "alpha-skill");
  assert.equal(result.rows[1].kind, "tool");
  assert.equal(result.rows[1].tool, "inspect");
  assert.equal(result.rows[2].kind, "tool");
  assert.equal(result.rows[2].tool, "summarize");
}

function assertSingleFailure(result, expectedReason) {
  assert.equal(result.status, "failed");
  assert.equal(result.reason, expectedReason);
  assert.equal("rows" in result, false);
  assert.equal("belt" in result, false);
  assert.equal("text" in result, false);
}

test("file and link readers preserve split multibyte characters across 1-byte chunks with intermittent empty reads", async () => {
  // Build chunks: 1 byte at a time, with several empty chunks before, between, and after.
  function makeSteps() {
    const steps = [new Uint8Array(0), new Uint8Array(0)];
    for (let i = 0; i < beltBytes.byteLength; i++) {
      steps.push(beltBytes.subarray(i, i + 1));
      if (i % 5 === 0) {
        steps.push(new Uint8Array(0));
        steps.push(new Uint8Array(0));
      }
    }
    steps.push(new Uint8Array(0));
    return steps;
  }

  for (const kind of ["file", "link"]) {
    const steps = makeSteps();
    let index = 0;
    let cleanedUp = 0;
    const result = await previewImport(
      kind === "file" ? fileSource : linkSource,
      kind === "file"
        ? fileDeps(() => ({
            next: () =>
              index < steps.length
                ? Promise.resolve({ done: false, value: steps[index++] })
                : Promise.resolve({ done: true, value: undefined }),
            return: () => {
              cleanedUp++;
              return Promise.resolve({ done: true, value: undefined });
            },
          }))
        : linkDeps(() => ({
            read: () =>
              index < steps.length
                ? Promise.resolve({ done: false, value: steps[index++] })
                : Promise.resolve({ done: true, value: undefined }),
            cancel: () => {
              cleanedUp++;
              return Promise.resolve();
            },
          })),
      { maxBytes: beltBytes.byteLength, timeoutMs: 5_000 },
    );

    assertCompletePreview(result);
    assert.equal(cleanedUp, 0, `${kind} completed normally without cancel`);
  }
});

test("file and link readers preserve copies of reused byte views across tiny chunks and empty reads", async () => {
  // Single 4-byte scratch buffer mutated in place on every read.
  for (const kind of ["file", "link"]) {
    const scratch = new Uint8Array(4);
    let offset = 0;
    let toggleEmpty = false;
    let done = false;

    const nextStep = () => {
      if (done) return Promise.resolve({ done: true, value: undefined });
      toggleEmpty = !toggleEmpty;
      if (toggleEmpty) {
        scratch.fill(0xff);
        return Promise.resolve({ done: false, value: scratch.subarray(1, 1) });
      }
      const end = Math.min(offset + 2, beltBytes.byteLength);
      const len = end - offset;
      scratch.fill(0xaa);
      scratch.set(beltBytes.subarray(offset, end), 1);
      offset = end;
      if (offset >= beltBytes.byteLength) done = true;
      return Promise.resolve({
        done: false,
        value: scratch.subarray(1, 1 + len),
      });
    };

    const result = await previewImport(
      kind === "file" ? fileSource : linkSource,
      kind === "file"
        ? fileDeps(() => ({
            next: nextStep,
            return: () => Promise.resolve({ done: true, value: undefined }),
          }))
        : linkDeps(() => ({
            read: nextStep,
            cancel: () => Promise.resolve(),
          })),
      { maxBytes: beltBytes.byteLength, timeoutMs: 5_000 },
    );

    assertCompletePreview(result);
  }
});

test("exact byte limit succeeds with trailing empty chunks and one byte over fails with cleanup", async () => {
  for (const kind of ["file", "link"]) {
    // Exact limit with trailing empty chunk
    {
      let sent = false;
      let empties = 0;
      let cleanedUp = 0;
      const nextStep = () => {
        if (!sent) {
          sent = true;
          return Promise.resolve({ done: false, value: beltBytes.slice() });
        }
        if (empties < 10) {
          empties++;
          return Promise.resolve({ done: false, value: new Uint8Array(0) });
        }
        return Promise.resolve({ done: true, value: undefined });
      };

      const result = await previewImport(
        kind === "file" ? fileSource : linkSource,
        kind === "file"
          ? fileDeps(() => ({
              next: nextStep,
              return: () => {
                cleanedUp++;
                return Promise.resolve({ done: true, value: undefined });
              },
            }))
          : linkDeps(() => ({
              read: nextStep,
              cancel: () => {
                cleanedUp++;
                return Promise.resolve();
              },
            })),
        { maxBytes: beltBytes.byteLength, timeoutMs: 5_000 },
      );

      assertCompletePreview(result);
      assert.equal(cleanedUp, 0);
    }

    // One byte over fails immediately and cleans up
    {
      let index = 0;
      let cleanedUp = 0;
      const steps = [
        beltBytes.subarray(0, beltBytes.byteLength - 1),
        new Uint8Array(0),
        beltBytes.subarray(beltBytes.byteLength - 1, beltBytes.byteLength),
        new Uint8Array([0x20]),
        new Uint8Array([0x20]),
      ];
      const nextStep = () =>
        index < steps.length
          ? Promise.resolve({ done: false, value: steps[index++] })
          : Promise.resolve({ done: true, value: undefined });

      const result = await previewImport(
        kind === "file" ? fileSource : linkSource,
        kind === "file"
          ? fileDeps(() => ({
              next: nextStep,
              return: () => {
                cleanedUp++;
                return Promise.resolve({ done: true, value: undefined });
              },
            }))
          : linkDeps(() => ({
              read: nextStep,
              cancel: () => {
                cleanedUp++;
                return Promise.resolve();
              },
            })),
        { maxBytes: beltBytes.byteLength, timeoutMs: 5_000 },
      );

      assertSingleFailure(result, "too-large");
      assert.equal(cleanedUp, 1, `${kind} must clean up on too-large`);
      assert.equal(
        index,
        4,
        `${kind} must stop reading once limit is exceeded`,
      );
    }
  }
});

test("deadline fires during an infinite chain of immediately resolved empty reads and cleans up", async () => {
  for (const kind of ["file", "link"]) {
    let reads = 0;
    let cleanedUp = 0;
    const empty = new Uint8Array(0);
    const nextStep = () => {
      reads++;
      return Promise.resolve({ done: false, value: empty });
    };

    const result = await previewImport(
      kind === "file" ? fileSource : linkSource,
      kind === "file"
        ? fileDeps(() => ({
            next: nextStep,
            return: () => {
              cleanedUp++;
              return Promise.resolve({ done: true, value: undefined });
            },
          }))
        : linkDeps(() => ({
            read: nextStep,
            cancel: () => {
              cleanedUp++;
              return Promise.resolve();
            },
          })),
      { maxBytes: 1024, timeoutMs: 30 },
    );

    assertSingleFailure(result, "timed-out");
    assert.equal(cleanedUp, 1, `${kind} must clean up on timeout`);
    assert.ok(reads > 0, `${kind} should have performed reads before timeout`);
  }
});

test("caller cancellation fires during an infinite chain of immediately resolved empty reads and cleans up", async () => {
  for (const kind of ["file", "link"]) {
    const controller = new AbortController();
    let reads = 0;
    let cleanedUp = 0;
    const empty = new Uint8Array(0);

    const timer = setTimeout(() => {
      controller.abort();
    }, 15);

    const nextStep = () => {
      reads++;
      return Promise.resolve({ done: false, value: empty });
    };

    try {
      const result = await previewImport(
        kind === "file" ? fileSource : linkSource,
        kind === "file"
          ? fileDeps(() => ({
              next: nextStep,
              return: () => {
                cleanedUp++;
                return Promise.resolve({ done: true, value: undefined });
              },
            }))
          : linkDeps(() => ({
              read: nextStep,
              cancel: () => {
                cleanedUp++;
                return Promise.resolve();
              },
            })),
        { maxBytes: 1024, timeoutMs: 5_000, signal: controller.signal },
      );

      assertSingleFailure(result, "cancelled");
      assert.equal(cleanedUp, 1, `${kind} must clean up on cancellation`);
      assert.ok(
        reads > 0,
        `${kind} should have performed reads before cancellation`,
      );
    } finally {
      clearTimeout(timer);
    }
  }
});

test("many immediately resolved empty reads stay bounded and succeed when stream completes", async () => {
  const emptyCount = 20_000;
  for (const kind of ["file", "link"]) {
    let emptiesRemaining = emptyCount;
    let sentPayload = false;
    const empty = new Uint8Array(0);
    const nextStep = () => {
      if (emptiesRemaining > 0) {
        emptiesRemaining--;
        return Promise.resolve({ done: false, value: empty });
      }
      if (!sentPayload) {
        sentPayload = true;
        return Promise.resolve({ done: false, value: beltBytes.slice() });
      }
      return Promise.resolve({ done: true, value: undefined });
    };

    const result = await previewImport(
      kind === "file" ? fileSource : linkSource,
      kind === "file"
        ? fileDeps(() => ({
            next: nextStep,
            return: () => Promise.resolve({ done: true, value: undefined }),
          }))
        : linkDeps(() => ({
            read: nextStep,
            cancel: () => Promise.resolve(),
          })),
      { maxBytes: beltBytes.byteLength, timeoutMs: 5_000 },
    );

    assertCompletePreview(result);
    assert.equal(emptiesRemaining, 0);
  }
});
