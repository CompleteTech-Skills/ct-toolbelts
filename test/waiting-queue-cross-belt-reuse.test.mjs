import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nodeSettingsFiles } from "../packages/core/src/settings-file.ts";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";
import { createWaitingRequests } from "../packages/core/src/waiting-requests.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { listPendingRequests } from "../packages/picker/src/pending-request-review.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  CANCEL_PENDING_REQUESTS_ACTION,
  OPEN_PENDING_REQUEST_ACTION,
  createReopenedPendingNavigation,
} from "../packages/picker/src/reopened-pending-navigation.ts";

async function makeTempQueueStorage(t) {
  const rawDir = await mkdtemp(join(tmpdir(), "ct-waiting-cross-belt-"));
  const dir = await realpath(rawDir);
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return {
    files: nodeSettingsFiles(),
    waitingPath: join(dir, "settings", "waiting.json"),
  };
}

function makeQueue(storage, { now, prefix }) {
  let nextId = 0;
  return createWaitingQueueReopen({
    path: storage.waitingPath,
    files: storage.files,
    now: () => new Date(now),
    newId: () => `${prefix}-${++nextId}`,
  });
}

function selectionOf(request) {
  return {
    itemId: request.itemId,
    operation: request.operation,
    version: request.version,
  };
}

function assertMatchesWaitingMessageAndPicker(message, html, request) {
  assert.equal(typeof message, "string");
  assert.ok(message.includes(request.itemName));
  assert.match(message, /waiting for the user/i);
  assert.match(message, /not loaded/i);
  assert.match(message, /do not treat it as approved/i);
  assert.match(message, /carry on with other work/i);
  assert.ok(html.includes(`name="requestId" value="${request.id}"`));
  assert.ok(html.includes(request.itemId));
  assert.ok(html.includes(request.version));
}

function assertNoUnansweredRequestAccepted(requests, nowIso) {
  const waiting = requests.filter((entry) => entry.status === "waiting");
  for (const entry of waiting) {
    assert.notEqual(entry.status, "approved");
    assert.equal(entry.answeredAt, null);
  }
  const checker = createWaitingRequests({
    now: () => new Date(nowIso),
    newId: () => "check-only",
    saved: { format: 1, requests: waiting },
  });
  for (const entry of waiting) {
    assert.equal(
      checker.take(entry.id, {
        kind: entry.kind,
        itemId: entry.itemId,
        version: entry.version,
        operation: entry.operation,
      }),
      false,
    );
  }
}

test("cross-belt shared skill tuple deduplicates while keeping each belt's other waiting member distinct across reopens and a decline", async (t) => {
  const storage = await makeTempQueueStorage(t);
  const initialTime = "2026-12-30T10:00:00.000Z";
  const firstReopenTime = "2026-12-31T10:00:00.000Z";
  const secondReopenTime = "2027-01-15T10:00:00.000Z";

  const initialQueue = makeQueue(storage, {
    now: initialTime,
    prefix: "belt-init",
  });

  const sharedSkillInput = {
    kind: "approval",
    itemId: "skill:shared-check",
    itemName: "Shared Check",
    version: "1.2.0",
    operation: "load",
    reason: "Shared skill from belt alpha needs approval before loading",
  };
  const sharedFromAlpha = await initialQueue.add(sharedSkillInput);
  const alphaOther = await initialQueue.add({
    kind: "approval",
    itemId: "skill:alpha-report",
    itemName: "Alpha Report",
    version: "1.0.0",
    operation: "download",
    reason: "Alpha companion skill needs approval before downloading",
  });
  // Adding the exact same shared skill tuple while reviewing belt beta reuses the waiting request identity.
  const sharedFromBeta = await initialQueue.add({
    ...sharedSkillInput,
    reason: "Shared skill from belt beta needs approval before loading",
  });
  const betaOther = await initialQueue.add({
    kind: "approval",
    itemId: "skill:beta-summary",
    itemName: "Beta Summary",
    version: "2.1.0",
    operation: "load",
    reason: "Beta companion skill needs approval before loading",
  });

  assert.equal(sharedFromBeta.id, sharedFromAlpha.id);
  assert.equal(
    new Set([sharedFromAlpha.id, alphaOther.id, betaOther.id]).size,
    3,
  );
  assert.equal((await initialQueue.list()).length, 3);

  // First reopen: fresh handle reading temporary storage.
  const reopened1 = makeQueue(storage, {
    now: firstReopenTime,
    prefix: "reopen-1",
  });
  const nav1 = createReopenedPendingNavigation(reopened1);
  const opened1 = await nav1.open("Reopened after pause.");
  assert.equal(opened1.status, "ready");
  assert.deepEqual(accessibilityProblems(opened1.view), []);

  const html1 = renderNodes(opened1.view.body);
  assert.match(html1, /Unanswered requests: 3/);
  const list1 = await reopened1.list();
  assert.equal(list1.length, 3);
  assertNoUnansweredRequestAccepted(list1, firstReopenTime);

  for (const expected of [sharedFromAlpha, alphaOther, betaOther]) {
    const saved = list1.find((entry) => entry.id === expected.id);
    assert.ok(saved);
    assert.equal(saved.status, "waiting");
    assert.equal(saved.answeredAt, null);
    assert.equal(saved.itemId, expected.itemId);
    assert.equal(saved.version, expected.version);
    assert.equal(saved.operation, expected.operation);
    assertMatchesWaitingMessageAndPicker(
      await reopened1.agentWaitingMessage(expected.id),
      html1,
      expected,
    );
  }

  // A mismatched decline selection must not alter any waiting request.
  assert.equal(
    await reopened1.decline(alphaOther.id, {
      ...selectionOf(alphaOther),
      version: "9.9.9",
    }),
    "stale",
  );
  assert.equal(
    await reopened1.decline(sharedFromAlpha.id, {
      ...selectionOf(sharedFromAlpha),
      operation: "download",
    }),
    "stale",
  );
  assert.equal(
    (await reopened1.list()).every((entry) => entry.status === "waiting"),
    true,
  );

  // Synthetic decline of one distinct waiting member (belt alpha's companion).
  assert.equal(
    await reopened1.decline(alphaOther.id, selectionOf(alphaOther)),
    "declined",
  );
  assert.equal(await reopened1.agentWaitingMessage(alphaOther.id), undefined);

  // Trying to open the declined entry from the old picker refreshes to remaining choices.
  const staleOpen = await nav1.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [alphaOther.id],
  });
  assert.equal(staleOpen.status, "refreshed");
  assert.equal(staleOpen.reason, "stale-or-missing");
  assert.deepEqual(accessibilityProblems(staleOpen.view), []);
  const refreshedHtml = renderNodes(staleOpen.view.body);
  assert.match(refreshedHtml, /no longer waiting/i);
  assert.match(refreshedHtml, /Unanswered requests: 2/);
  assert.ok(
    !refreshedHtml.includes(`name="requestId" value="${alphaOther.id}"`),
  );

  // Second reopen: another fresh handle reading temporary storage.
  const reopened2 = makeQueue(storage, {
    now: secondReopenTime,
    prefix: "reopen-2",
  });
  const list2 = await reopened2.list();
  assert.equal(list2.length, 3);
  assertNoUnansweredRequestAccepted(list2, secondReopenTime);

  const declinedSaved = list2.find((entry) => entry.id === alphaOther.id);
  assert.ok(declinedSaved);
  assert.equal(declinedSaved.status, "refused");
  assert.equal(declinedSaved.answeredAt, firstReopenTime);
  assert.equal(await reopened2.agentWaitingMessage(alphaOther.id), undefined);

  const nav2 = createReopenedPendingNavigation(reopened2);
  const opened2 = await nav2.open();
  assert.equal(opened2.status, "ready");
  assert.deepEqual(accessibilityProblems(opened2.view), []);
  const html2 = renderNodes(opened2.view.body);
  assert.match(html2, /Unanswered requests: 2/);
  assert.ok(!html2.includes(`name="requestId" value="${alphaOther.id}"`));

  const pending2 = listPendingRequests({ list: () => list2 });
  assert.deepEqual(
    pending2.map((entry) => entry.id),
    [sharedFromAlpha.id, betaOther.id],
  );

  for (const remaining of [sharedFromAlpha, betaOther]) {
    const saved = list2.find((entry) => entry.id === remaining.id);
    assert.ok(saved);
    assert.equal(saved.status, "waiting");
    assert.equal(saved.answeredAt, null);
    assert.equal(saved.itemId, remaining.itemId);
    assert.equal(saved.itemName, remaining.itemName);
    assert.equal(saved.version, remaining.version);
    assert.equal(saved.operation, remaining.operation);
    assertMatchesWaitingMessageAndPicker(
      await reopened2.agentWaitingMessage(remaining.id),
      html2,
      remaining,
    );

    const openRemaining = await nav2.select({
      action: [OPEN_PENDING_REQUEST_ACTION],
      requestId: [remaining.id],
    });
    assert.equal(openRemaining.status, "open");
    assert.equal(Object.isFrozen(openRemaining.request), true);
    assert.equal(openRemaining.request.id, remaining.id);
    assert.equal(openRemaining.request.itemId, remaining.itemId);
    assert.equal(openRemaining.request.version, remaining.version);
    assert.equal(openRemaining.request.operation, remaining.operation);
    assert.equal(openRemaining.request.status, "waiting");
    assert.equal(openRemaining.request.answeredAt, null);
  }

  // Returning without answering keeps the remaining choices intact.
  const returned = await nav2.select({
    action: [CANCEL_PENDING_REQUESTS_ACTION],
  });
  assert.equal(returned.status, "cancelled");
  assert.deepEqual(accessibilityProblems(returned.view), []);
  const returnedHtml = renderNodes(returned.view.body);
  assert.match(returnedHtml, /Closed without answering/i);
  assert.ok(
    returnedHtml.includes(`name="requestId" value="${sharedFromAlpha.id}"`),
  );
  assert.ok(returnedHtml.includes(`name="requestId" value="${betaOther.id}"`));
  assert.ok(
    !returnedHtml.includes(`name="requestId" value="${alphaOther.id}"`),
  );
});

test("distinct belt-scoped identities for the same skill name and version stay disambiguated across reopens and a decline", async (t) => {
  const storage = await makeTempQueueStorage(t);
  const initialTime = "2026-12-30T10:00:00.000Z";
  const firstReopenTime = "2026-12-31T12:00:00.000Z";
  const secondReopenTime = "2027-02-01T12:00:00.000Z";

  const initialQueue = makeQueue(storage, {
    now: initialTime,
    prefix: "scoped-init",
  });

  const alphaShared = await initialQueue.add({
    kind: "approval",
    itemId: "belt:alpha/skill:shared-check",
    itemName: "Shared Check",
    version: "1.2.0",
    operation: "load",
    reason: "Shared check in belt alpha needs approval",
  });
  const alphaOther = await initialQueue.add({
    kind: "approval",
    itemId: "belt:alpha/skill:lint-pass",
    itemName: "Lint Pass",
    version: "0.9.0",
    operation: "download",
    reason: "Lint pass in belt alpha needs approval",
  });
  const betaShared = await initialQueue.add({
    kind: "approval",
    itemId: "belt:beta/skill:shared-check",
    itemName: "Shared Check",
    version: "1.2.0",
    operation: "load",
    reason: "Shared check in belt beta needs approval",
  });
  const betaOther = await initialQueue.add({
    kind: "score",
    itemId: "belt:beta/skill:format-check",
    itemName: "Format Check",
    version: "3.0.1",
    operation: "load",
    reason: "Format check score question in belt beta",
  });

  const all = [alphaShared, alphaOther, betaShared, betaOther];
  assert.equal(new Set(all.map((entry) => entry.id)).size, 4);

  // First reopen checks that identical display name/version pairs are disambiguated by itemId.
  const reopened1 = makeQueue(storage, {
    now: firstReopenTime,
    prefix: "scoped-reopen-1",
  });
  const nav1 = createReopenedPendingNavigation(reopened1);
  const opened1 = await nav1.open();
  assert.equal(opened1.status, "ready");
  assert.deepEqual(accessibilityProblems(opened1.view), []);
  const html1 = renderNodes(opened1.view.body);
  assert.match(html1, /Unanswered requests: 4/);
  assert.ok(
    html1.includes(
      "Load approval: Shared Check (belt:alpha/skill:shared-check, 1.2.0)",
    ),
  );
  assert.ok(
    html1.includes(
      "Load approval: Shared Check (belt:beta/skill:shared-check, 1.2.0)",
    ),
  );
  assert.ok(
    html1.includes(
      "Open review for load approval of Shared Check (belt:alpha/skill:shared-check) 1.2.0",
    ),
  );
  assert.ok(
    html1.includes(
      "Open review for load approval of Shared Check (belt:beta/skill:shared-check) 1.2.0",
    ),
  );

  for (const entry of all) {
    assertMatchesWaitingMessageAndPicker(
      await reopened1.agentWaitingMessage(entry.id),
      html1,
      entry,
    );
  }

  // Decline only belt alpha's copy of the shared skill.
  assert.equal(
    await reopened1.decline(alphaShared.id, selectionOf(alphaShared)),
    "declined",
  );
  assert.equal(await reopened1.agentWaitingMessage(alphaShared.id), undefined);

  // Second reopen verifies belt beta's copy and both other belt members remain waiting.
  const reopened2 = makeQueue(storage, {
    now: secondReopenTime,
    prefix: "scoped-reopen-2",
  });
  const list2 = await reopened2.list();
  assert.equal(list2.length, 4);
  assertNoUnansweredRequestAccepted(list2, secondReopenTime);

  const declined = list2.find((entry) => entry.id === alphaShared.id);
  assert.equal(declined.status, "refused");
  assert.equal(declined.answeredAt, firstReopenTime);
  assert.equal(await reopened2.agentWaitingMessage(alphaShared.id), undefined);

  const nav2 = createReopenedPendingNavigation(reopened2);
  const opened2 = await nav2.open();
  assert.equal(opened2.status, "ready");
  assert.deepEqual(accessibilityProblems(opened2.view), []);
  const html2 = renderNodes(opened2.view.body);
  assert.match(html2, /Unanswered requests: 3/);
  assert.ok(!html2.includes(`name="requestId" value="${alphaShared.id}"`));

  const remaining = [alphaOther, betaShared, betaOther];
  for (const entry of remaining) {
    const saved = list2.find((candidate) => candidate.id === entry.id);
    assert.ok(saved);
    assert.equal(saved.status, "waiting");
    assert.equal(saved.answeredAt, null);
    assert.equal(saved.itemId, entry.itemId);
    assert.equal(saved.version, entry.version);
    assert.equal(saved.operation, entry.operation);
    assert.equal(saved.kind, entry.kind);
    assertMatchesWaitingMessageAndPicker(
      await reopened2.agentWaitingMessage(entry.id),
      html2,
      entry,
    );
  }

  // Opening beta's copy still returns beta's exact identity and leaves all three waiting.
  const openBetaShared = await nav2.select({
    action: [OPEN_PENDING_REQUEST_ACTION],
    requestId: [betaShared.id],
  });
  assert.equal(openBetaShared.status, "open");
  assert.equal(openBetaShared.request.id, betaShared.id);
  assert.equal(openBetaShared.request.itemId, "belt:beta/skill:shared-check");
  assert.equal(openBetaShared.request.version, "1.2.0");
  assert.equal(openBetaShared.request.operation, "load");

  // Returning to the remaining choices preserves all three waiting requests.
  const back = await nav2.select({
    action: [CANCEL_PENDING_REQUESTS_ACTION],
  });
  assert.equal(back.status, "cancelled");
  assert.deepEqual(accessibilityProblems(back.view), []);
  const backHtml = renderNodes(back.view.body);
  for (const entry of remaining) {
    assert.ok(backHtml.includes(`name="requestId" value="${entry.id}"`));
  }
  assert.ok(!backHtml.includes(`name="requestId" value="${alphaShared.id}"`));
  assert.equal(
    (await reopened2.list()).filter((entry) => entry.status === "waiting")
      .length,
    3,
  );
});
