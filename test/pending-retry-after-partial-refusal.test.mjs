import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  listPendingRequests,
  pendingRequestReviewView,
  readPendingRequestSelection,
} from "../packages/picker/src/pending-request-review.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeClock(start = "2026-12-30T10:00:00.000Z") {
  let time = Date.parse(start);
  return {
    now: () => new Date(time),
    advanceMs(milliseconds) {
      time += milliseconds;
    },
  };
}

function makeIds() {
  let next = 0;
  return () => `request-${++next}`;
}

async function makeFixture(t) {
  const rawDirectory = await fs.mkdtemp(
    path.join(os.tmpdir(), "ct-pending-partial-refusal-"),
  );
  const directory = await fs.realpath(rawDirectory);
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  const clock = makeClock();
  const ids = makeIds();
  const queuePath = path.join(directory, "waiting.json");
  const reopen = () =>
    createWaitingQueueReopen({
      path: queuePath,
      files: nodeSettingsFiles(),
      now: clock.now,
      newId: ids,
    });

  return { clock, reopen };
}

function request(itemId, itemName, version, operation) {
  return {
    kind: "approval",
    itemId,
    itemName,
    version,
    operation,
    reason: `${operation} ${itemName} ${version} needs a person's answer`,
  };
}

function review(queue) {
  const view = pendingRequestReviewView(queue);
  assert.deepEqual(accessibilityProblems(view), []);
  return { view, html: renderNodes(view.body) };
}

test("partial refusal, delayed retry, and cancelled review preserve sibling requests", async (t) => {
  const { clock, reopen } = await makeFixture(t);
  const writer = reopen();

  const declinedDownload = await writer.add(
    request("skill:writer", "Writer Skill", "1.0.0", "download"),
  );
  const siblingDownload = await writer.add(
    request("skill:writer", "Writer Skill", "2.0.0", "download"),
  );
  const firstLoad = await writer.add(
    request("skill:writer", "Writer Skill", "1.0.0", "load"),
  );
  const secondLoad = await writer.add(
    request("skill:writer", "Writer Skill", "2.0.0", "load"),
  );

  assert.match(
    await writer.agentWaitingMessage(declinedDownload.id),
    /is waiting for the user.*It was not loaded.*Do not treat it as approved/,
  );
  assert.match(
    await writer.agentWaitingMessage(firstLoad.id),
    /is waiting for the user/,
  );

  // Reopening the persisted fixture shows every original question still waiting.
  let reopened = reopen();
  let saved = await reopened.list();
  assert.deepEqual(
    listPendingRequests({ list: () => saved }).map((entry) => entry.id),
    [declinedDownload.id, siblingDownload.id, firstLoad.id, secondLoad.id],
  );
  assert.ok(saved.every((entry) => entry.status === "waiting"));

  const refused = await reopened.decline(declinedDownload.id, {
    itemId: declinedDownload.itemId,
    operation: declinedDownload.operation,
    version: declinedDownload.version,
  });
  assert.equal(refused, "declined");

  // A fresh handle reopens the saved refusal and proves it is absent from review.
  reopened = reopen();
  saved = await reopened.list();
  const afterRefusal = review({ list: () => saved });
  assert.match(afterRefusal.html, /Unanswered requests: 3/);
  assert.ok(!afterRefusal.html.includes(`value="${declinedDownload.id}"`));
  assert.equal(
    await reopened.agentWaitingMessage(declinedDownload.id),
    undefined,
  );
  for (const sibling of [siblingDownload, firstLoad, secondLoad]) {
    const current = saved.find((entry) => entry.id === sibling.id);
    assert.equal(current.status, "waiting");
    assert.equal(current.version, sibling.version);
    assert.equal(current.operation, sibling.operation);
    assert.equal(current.answeredAt, null);
  }

  // Unrelated work happens before the person returns; retrying creates a new ID.
  clock.advanceMs(2 * 60 * 60 * 1000);
  await reopened.add(request("skill:notes", "Notes Skill", "4.1.0", "load"));
  reopened = reopen();
  saved = await reopened.list();
  assert.ok(saved.some((entry) => entry.itemId === "skill:notes"));
  assert.equal(
    saved.find((entry) => entry.id === declinedDownload.id).status,
    "refused",
  );
  assert.ok(
    saved
      .filter((entry) => entry.id !== declinedDownload.id)
      .every((entry) => entry.status === "waiting"),
  );

  const retry = await reopened.add(
    request("skill:writer", "Writer Skill", "1.0.0", "download"),
  );
  assert.notEqual(retry.id, declinedDownload.id);
  assert.notEqual(retry.askedAt, declinedDownload.askedAt);
  assert.match(
    await reopened.agentWaitingMessage(retry.id),
    /is waiting for the user/,
  );

  // Reopen again and follow the rendered row for the new question by its identity.
  reopened = reopen();
  saved = await reopened.list();
  const afterRetry = review({ list: () => saved });
  assert.match(afterRetry.html, /Unanswered requests: 5/);
  assert.ok(afterRetry.html.includes(`value="${retry.id}"`));
  assert.ok(!afterRetry.html.includes(`value="${declinedDownload.id}"`));
  const selectedRetry = readPendingRequestSelection(
    {
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [retry.id],
    },
    { list: () => saved },
  );
  assert.equal(selectedRetry.status, "open");
  assert.equal(selectedRetry.request.id, retry.id);
  assert.equal(selectedRetry.request.version, "1.0.0");
  assert.equal(selectedRetry.request.operation, "download");
  assert.equal(selectedRetry.request.status, "waiting");
  assert.equal(selectedRetry.request.answeredAt, null);

  for (const sibling of [siblingDownload, firstLoad, secondLoad]) {
    const current = saved.find((entry) => entry.id === sibling.id);
    assert.equal(current.status, "waiting");
    assert.equal(current.version, sibling.version);
    assert.equal(current.operation, sibling.operation);
    assert.equal(current.answeredAt, null);
  }

  const cancelled = readPendingRequestSelection(
    {
      action: [CANCEL_PENDING_REQUESTS_ACTION],
    },
    { list: () => saved },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(accessibilityProblems(cancelled.view), []);
  assert.match(renderNodes(cancelled.view.body), /Unanswered requests: 5/);

  // Cancellation is navigation only; the persisted queue still has all five waits.
  reopened = reopen();
  saved = await reopened.list();
  assert.deepEqual(
    saved
      .filter((entry) => entry.status === "waiting")
      .map((entry) => [entry.itemId, entry.version, entry.operation]),
    [
      ["skill:writer", "2.0.0", "download"],
      ["skill:writer", "1.0.0", "load"],
      ["skill:writer", "2.0.0", "load"],
      ["skill:notes", "4.1.0", "load"],
      ["skill:writer", "1.0.0", "download"],
    ],
  );
});
