import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  pendingRequestReviewView,
  readPendingRequestSelection,
} from "../packages/picker/src/pending-request-review.ts";

const start = "2026-12-30T10:00:00.000Z";

function makeClock() {
  let milliseconds = Date.parse(start);
  return {
    now: () => new Date(milliseconds),
    advance(ms) {
      milliseconds += ms;
    },
  };
}

function input(itemId, itemName, version, operation, reason) {
  return {
    kind: "approval",
    itemId,
    itemName,
    version,
    operation,
    reason,
  };
}

function tuple(request) {
  return [request.kind, request.itemId, request.version, request.operation];
}

test("waiting messages and rendered pending rows stay aligned after reopen and interrupted reads", async (t) => {
  const temporary = await fs.mkdtemp(
    path.join(os.tmpdir(), "waiting-continuity-"),
  );
  const root = await fs.realpath(temporary);
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const clock = makeClock();
  const queuePath = path.join(root, "waiting.json");
  const diskFiles = nodeSettingsFiles();
  let nextId = 0;
  let interruptNextRead = false;
  const files = {
    ...diskFiles,
    async read(filePath) {
      if (interruptNextRead) {
        interruptNextRead = false;
        throw new Error("interrupted read");
      }
      return diskFiles.read(filePath);
    },
  };
  const reopen = () =>
    createWaitingQueueReopen({
      path: queuePath,
      files,
      now: clock.now,
      newId: () => `waiting-${++nextId}`,
    });

  const expectedInputs = [
    input("skill:writer", "Writer Skill", "1.0.0", "load", "Load needs review"),
    input(
      "skill:writer",
      "Writer Skill",
      "1.0.0",
      "download",
      "Download needs review",
    ),
    input(
      "skill:writer-next",
      "Writer Skills",
      "1.0.1",
      "load",
      "Similar item needs review",
    ),
  ];
  const writer = reopen();
  const originals = [];
  for (const entry of expectedInputs) originals.push(await writer.add(entry));

  async function assertContinuity(queue) {
    const snapshot = await queue.list();
    const waiting = snapshot.filter((request) => request.status === "waiting");
    assert.deepEqual(waiting.map(tuple), expectedInputs.map(tuple));

    for (const request of waiting) {
      const message = await queue.agentWaitingMessage(request.id);
      assert.match(message, /waiting for the user/i);
      assert.match(message, /not loaded/i);
      assert.match(message, new RegExp(request.itemName));
    }

    // The async saved list is awaited before it is handed to the sync reader.
    const reader = { list: () => snapshot };
    const view = pendingRequestReviewView(reader);
    const rendered = renderNodes(view.body);
    const renderedIds = [
      ...rendered.matchAll(/name="requestId" value="([^"]+)"/g),
    ].map((match) => match[1]);
    assert.deepEqual(
      renderedIds,
      waiting.map((request) => request.id),
    );

    const selected = renderedIds.map((requestId) =>
      readPendingRequestSelection(
        {
          action: [OPEN_PENDING_REQUEST_ACTION],
          requestId: [requestId],
        },
        reader,
      ),
    );
    assert.deepEqual(
      selected.map((result) => {
        assert.equal(result.status, "open");
        return tuple(result.request);
      }),
      expectedInputs.map(tuple),
    );

    const cancelled = readPendingRequestSelection(
      { action: [CANCEL_PENDING_REQUESTS_ACTION] },
      reader,
    );
    assert.equal(cancelled.status, "cancelled");
    assert.deepEqual(
      (await queue.list()).map((request) => [
        request.id,
        request.status,
        request.answeredAt,
      ]),
      originals.map((request) => [request.id, "waiting", null]),
    );
  }

  await assertContinuity(reopen());

  const duplicate = await reopen().add({
    ...expectedInputs[0],
    itemName: "Renamed Writer Skill",
    reason: "Duplicate tuple with updated context",
  });
  assert.equal(duplicate.id, originals[0].id);
  await assertContinuity(reopen());

  interruptNextRead = true;
  await assert.rejects(reopen().list(), /interrupted read/);
  await assertContinuity(reopen());

  clock.advance(30 * 365 * 24 * 60 * 60 * 1000);
  await assertContinuity(reopen());
});
