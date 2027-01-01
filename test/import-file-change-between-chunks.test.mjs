import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";
import {
  createImportReviewActionLoop,
  IMPORT_REVIEW_BACK_ACTION,
  IMPORT_REVIEW_CHOOSE_ACTION,
} from "../packages/picker/src/import-review-action-loop.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importReviewView,
  readImportReviewAction,
} from "../packages/picker/src/import-review-screen.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const filename = "site-kit.yaml";

function revision(major, pin) {
  const version = `${major}.0.0`;
  const skill = {
    kind: "skill",
    name: `check-site-v${major}`,
    provider: `example-v${major}`,
    repo: `github.com/example-v${major}/skills`,
    path: `skills/check-site-v${major}`,
    commit: pin.repeat(40),
  };
  const tool = {
    kind: "tool",
    server: `site-tools-v${major}`,
    tool: `check_links_v${major}`,
    address: `npm:site-tools@${version}`,
    fingerprint: `sha256:${pin.repeat(64)}`,
  };
  const text = `format_version: 1
name: site-kit
version: ${version}
description: Site checks v${major}
items:
  - kind: skill
    name: ${skill.name}
    repo: ${skill.repo}
    path: ${skill.path}
    commit: ${skill.commit}
  - kind: tool
    server: ${tool.server}
    package: ${tool.address}
    tools:
      - name: ${tool.tool}
        fingerprint: ${tool.fingerprint}
`;
  return { text, version, rows: [skill, tool] };
}

const first = revision(1, "a");
const replacement = revision(2, "b");
const comment = "# editing café";
const maxBytes = Buffer.byteLength(first.text + comment);
const readError = "synthetic reader interruption";

function controlledFile(t, ...parts) {
  // The last chunk and the result of the following read are independent.
  const waiting = Promise.withResolvers();
  const end = Promise.withResolvers();
  const chunks = {
    [Symbol.asyncIterator]() {
      return this;
    },
    next: t.mock.fn(async () => {
      if (parts.length)
        return { done: false, value: Buffer.from(parts.shift()) };
      waiting.resolve();
      return end.promise;
    }),
    return: t.mock.fn(async () => ({ done: true })),
  };
  return {
    chunks,
    waiting: waiting.promise,
    eof: () => end.resolve({ done: true }),
    interrupt: () => end.reject(new Error(readError)),
  };
}

function picker(t, ...files) {
  const expectedOpens = files.map(() => [filename]);
  const deps = {
    openFile: t.mock.fn(async () => ({
      isFile: true,
      chunks: files.shift().chunks,
    })),
    fetch: t.mock.fn(() => assert.fail("unexpected fetch for a local file")),
  };
  const library = {
    put: t.mock.fn(async () => assert.fail("unexpected library write")),
  };
  const results = [];
  const onSelect = t.mock.fn();
  const loop = createImportReviewActionLoop({
    async loadFixture(path) {
      const result = await previewImport({ kind: "file", path }, deps, {
        maxBytes,
      });
      results.push(result);
      return result;
    },
    onSelect,
  });
  t.after(() => {
    assert.equal(deps.fetch.mock.callCount(), 0);
    assert.deepEqual(
      deps.openFile.mock.calls.map((call) => call.arguments),
      expectedOpens,
    );
  });
  return {
    loop,
    results,
    onSelect,
    library,
    choose: () =>
      loop.actions[IMPORT_REVIEW_CHOOSE_ACTION]({ fixtureId: [filename] }),
  };
}

function continueValues(previewId) {
  return { action: [IMPORT_REVIEW_CONTINUE_ACTION], previewId: [previewId] };
}

function assertNoReview(html, allowedActions) {
  assert.deepEqual(
    Array.from(
      html.matchAll(/name="action" value="([^"]+)"/g),
      (m) => m[1],
    ).sort(),
    [...allowedActions].sort(),
  );
  assert.doesNotMatch(
    html,
    /<table|previewId|Continue to review|>Save\b|site-kit|Site checks/,
  );
  assertNoFirstRevision(html);
}

function assertNoFirstRevision(html) {
  assert.ok(!html.includes(first.version));
  for (const row of first.rows) {
    for (const [key, value] of Object.entries(row)) {
      if (key !== "kind") assert.ok(!html.includes(value), value);
    }
  }
  assert.ok(!html.includes(readError));
}

async function assertPending({ loop, results, onSelect }, file, loading) {
  const firstEvent = await Promise.race([
    file.waiting.then(() => "read"),
    loading.then(() => "settled"),
  ]);
  assert.equal(firstEvent, "read", "preview settled before the final read");
  assert.equal(file.chunks.next.mock.callCount(), 3);
  assert.deepEqual(results, []);
  assert.equal(loop.getCurrentPreviewId(), null);
  assertNoReview(await loop.page(), [
    IMPORT_REVIEW_CHOOSE_ACTION,
    IMPORT_REVIEW_CANCEL_ACTION,
  ]);
  await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION](
    continueValues("unfinished"),
  );
  assert.deepEqual(loop.getOutcome(), { status: "pending" });
  assert.equal(onSelect.mock.callCount(), 0);
}

async function assertRefused({ loop, onSelect, library }, result, update) {
  for (const key of ["belt", "text", "description", "rows"]) {
    assert.equal(Object.hasOwn(result, key), false, key);
  }
  assert.match(
    update.main,
    /No items were downloaded, saved, approved, or loaded/,
  );
  assertNoReview(update.main, [
    IMPORT_REVIEW_CANCEL_ACTION,
    IMPORT_REVIEW_BACK_ACTION,
  ]);
  assertNoReview(renderUpdate(importReviewView(result)).main, [
    IMPORT_REVIEW_CANCEL_ACTION,
  ]);
  assert.equal(loop.getCurrentPreviewId(), null);
  const values = continueValues("unfinished");
  const action = readImportReviewAction(values, result);
  assert.equal(action.status, "refreshed");
  assert.equal(action.reason, "not-previewable");
  await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION](values);
  assert.deepEqual(loop.getOutcome(), { status: "pending" });
  assert.equal(onSelect.mock.callCount(), 0);

  assert.deepEqual(
    await storeReviewedImport({ preview: result, choice: "save", library }),
    { status: "invalid-preview" },
  );
  assert.equal(library.put.mock.callCount(), 0);
}

async function assertReview(
  { loop, onSelect, library },
  preview,
  update,
  expected,
  suffix = "",
) {
  assert.equal(preview.status, "preview");
  assert.equal(preview.belt.name, "site-kit");
  assert.equal(preview.belt.version, expected.version);
  assert.equal(preview.text, expected.text + suffix);
  assert.deepEqual(preview.rows, expected.rows);
  assert.ok(update.main.includes(expected.version));
  for (const row of expected.rows) {
    for (const value of Object.values(row))
      assert.ok(update.main.includes(value), value);
  }
  const id = loop.getCurrentPreviewId();
  assert.ok(id);
  assert.ok(update.main.includes(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.ok(update.main.includes(id));
  assert.equal(onSelect.mock.callCount(), 0);
  await loop.actions[IMPORT_REVIEW_CONTINUE_ACTION](continueValues(id));
  assert.equal(onSelect.mock.callCount(), 1);
  const selected = loop.getOutcome();
  assert.deepEqual(selected, { status: "selected", previewId: id, preview });
  assert.equal(library.put.mock.callCount(), 0);

  // A save is a separate choice. Record only the call, without a backing store.
  library.put.mock.mockImplementationOnce(async (text, origin) => ({
    status: "stored",
    entry: {
      id: "fixture",
      name: "site-kit",
      version: expected.version,
      storedAt: "2026-01-01T00:00:00Z",
      text,
      origin,
    },
  }));
  const saved = await storeReviewedImport({
    preview: selected.preview,
    choice: "save",
    library,
  });
  assert.equal(saved.status, "stored");
  assert.deepEqual(
    library.put.mock.calls.map((call) => call.arguments),
    [[expected.text + suffix, "imported"]],
  );
}

test("a complete belt and trailing comment at the byte limit need clean EOF before review", async (t) => {
  const file = controlledFile(t, first.text, comment);
  const state = picker(t, file);
  const loading = state.choose();
  await assertPending(state, file, loading);
  file.eof();
  const update = await loading;
  await assertReview(state, state.results[0], update, first, comment);
  assert.equal(file.chunks.return.mock.callCount(), 0);
});

test("a read error in the trailing comment discards the belt and retry reviews only the new version", async (t) => {
  const file = controlledFile(t, first.text, comment);
  const fresh = controlledFile(t, replacement.text);
  const state = picker(t, file, fresh);
  const loading = state.choose();
  await assertPending(state, file, loading);
  file.interrupt();
  const update = await loading;
  const [failed] = state.results;
  assert.equal(failed.status, "failed");
  assert.equal(failed.reason, "unreachable");
  assert.ok(!failed.message.includes(readError));
  assert.equal(file.chunks.return.mock.callCount(), 1);
  await assertRefused(state, failed, update);

  await state.loop.actions[IMPORT_REVIEW_BACK_ACTION]({});
  fresh.eof();
  const reviewed = await state.choose();
  await assertReview(state, state.results[1], reviewed, replacement);
  assertNoFirstRevision(reviewed.main);
  assert.equal(fresh.chunks.return.mock.callCount(), 0);
});

test("a final unknown field invalidates the entire file at EOF", async (t) => {
  const file = controlledFile(t, first.text, "trusted: true\n");
  const state = picker(t, file);
  const loading = state.choose();
  await assertPending(state, file, loading);
  file.eof();
  const update = await loading;
  const [invalid] = state.results;
  assert.equal(invalid.status, "invalid");
  assert.deepEqual(
    invalid.problems.map((p) => p.field),
    ["trusted"],
  );
  assert.equal(file.chunks.return.mock.callCount(), 0);
  await assertRefused(state, invalid, update);
});

test("a final comment one byte over the limit stops the read without review", async (t) => {
  const file = controlledFile(t, first.text, comment + "!");
  const state = picker(t, file);
  file.eof();
  const update = await state.choose();
  assert.equal(file.chunks.next.mock.callCount(), 2);
  const [failed] = state.results;
  assert.equal(failed.status, "failed");
  assert.equal(failed.reason, "too-large");
  assert.equal(file.chunks.return.mock.callCount(), 1);
  await assertRefused(state, failed, update);
});
