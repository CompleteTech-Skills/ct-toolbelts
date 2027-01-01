import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  listPendingRequests,
  readPendingRequestSelection,
} from "../packages/picker/src/pending-request-review.ts";

const timestamp = "2026-12-30T10:00:00.000Z";

function makeClock() {
  let milliseconds = Date.parse(timestamp);
  return {
    now: () => new Date(milliseconds),
    advance(millisecondsToAdd) {
      milliseconds += millisecondsToAdd;
    },
  };
}

test("a returning person can find the same unanswered download through repeated queue reopenings", async (t) => {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "waiting-return-"));
  const root = await fs.realpath(temporary);
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const clock = makeClock();
  let nextId = 0;
  const queuePath = path.join(root, "waiting.json");
  const files = nodeSettingsFiles();
  const reopen = () =>
    createWaitingQueueReopen({
      path: queuePath,
      files,
      now: clock.now,
      newId: () => `request-${++nextId}`,
    });

  const originalInput = {
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Shared display name",
    version: "1.0.0",
    operation: "download",
    reason: "The initial download needs review",
  };
  const sameNameOtherInput = {
    kind: "approval",
    itemId: "skill:other-a",
    itemName: "Shared display name",
    version: "2.0.0",
    operation: "load",
    reason: "Unrelated item A needs review",
  };
  const otherInput = {
    kind: "approval",
    itemId: "skill:other-b",
    itemName: "Other item",
    version: "3.0.0",
    operation: "load",
    reason: "Unrelated item B needs review",
  };

  const firstSession = reopen();
  const original = await firstSession.add(originalInput);
  assert.equal(original.askedAt, timestamp);

  async function assertOriginalIsStillSelectable(queue, expectedIds) {
    const saved = await queue.list();
    const pending = listPendingRequests({ list: () => saved });
    assert.deepEqual(
      pending.map(({ id }) => id),
      expectedIds,
    );
    for (const request of pending) {
      const message = await queue.agentWaitingMessage(request.id);
      assert.match(message, new RegExp(request.itemName));
      assert.match(message, /waiting for the user/i);
      assert.match(message, /not loaded/i);
    }
    const selected = readPendingRequestSelection(
      {
        action: [OPEN_PENDING_REQUEST_ACTION],
        requestId: [original.id],
      },
      { list: () => saved },
    );
    assert.equal(selected.status, "open");
    assert.equal(selected.request.id, original.id);
    assert.equal(selected.request.operation, "download");
    assert.equal(selected.request.version, "1.0.0");
    assert.equal(selected.request.status, "waiting");
    assert.equal(selected.request.answeredAt, null);
  }

  await assertOriginalIsStillSelectable(reopen(), [original.id]);

  const secondSession = reopen();
  const sameNameOther = await secondSession.add(sameNameOtherInput);
  assert.equal(sameNameOther.askedAt, original.askedAt);
  assert.equal(
    await secondSession.decline(sameNameOther.id, sameNameOtherInput),
    "declined",
  );
  await assertOriginalIsStillSelectable(reopen(), [original.id]);

  const thirdSession = reopen();
  const other = await thirdSession.add(otherInput);
  assert.equal(other.askedAt, original.askedAt);
  assert.equal(await thirdSession.decline(other.id, otherInput), "declined");
  await assertOriginalIsStillSelectable(reopen(), [original.id]);

  const fourthSession = reopen();
  const newerVersion = await fourthSession.add({
    ...originalInput,
    version: "1.1.0",
    operation: "load",
    reason: "The newer version needs a load review",
  });
  assert.equal(newerVersion.askedAt, original.askedAt);
  await assertOriginalIsStillSelectable(reopen(), [
    original.id,
    newerVersion.id,
  ]);

  const beforeCancel = await reopen().list();
  const cancelled = readPendingRequestSelection(
    { action: [CANCEL_PENDING_REQUESTS_ACTION] },
    { list: () => beforeCancel },
  );
  assert.equal(cancelled.status, "cancelled");
  const afterCancel = reopen();
  await assertOriginalIsStillSelectable(afterCancel, [
    original.id,
    newerVersion.id,
  ]);

  assert.equal(
    await afterCancel.decline(newerVersion.id, {
      itemId: newerVersion.itemId,
      operation: newerVersion.operation,
      version: newerVersion.version,
    }),
    "declined",
  );
  const afterRefusal = reopen();
  await assertOriginalIsStillSelectable(afterRefusal, [original.id]);
  const finalRows = await afterRefusal.list();
  assert.deepEqual(
    finalRows.map(({ id, status, answeredAt }) => [id, status, answeredAt]),
    [
      [sameNameOther.id, "refused", timestamp],
      [other.id, "refused", timestamp],
      [newerVersion.id, "refused", timestamp],
      [original.id, "waiting", null],
    ],
  );

  clock.advance(20 * 365 * 24 * 60 * 60 * 1000);
  const yearsLater = reopen();
  await assertOriginalIsStillSelectable(yearsLater, [original.id]);
  assert.deepEqual(
    (await yearsLater.list()).find(({ id }) => id === original.id),
    original,
  );
});
