import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { createWaitingQueueReopen } from "../packages/core/src/waiting-queue-reopen.ts";
import { createWaitingRequestHistory } from "../packages/picker/src/waiting-request-history.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createPendingReviewTerminalInbox } from "../packages/adapters/pi/src/pending-review-terminal-inbox.ts";

const waitingPath = resolve("settings", "waiting.json");

function createMemoryFiles(initialEntries = []) {
  const values = new Map(initialEntries);
  const locks = new Map();
  let writeCount = 0;

  return {
    values,
    get writeCount() {
      return writeCount;
    },
    resetWriteCount() {
      writeCount = 0;
    },
    exportSnapshotText() {
      const raw = values.get(waitingPath);
      if (raw === undefined) {
        throw new Error("Expected saved waiting fixture snapshot");
      }
      return raw;
    },
    api: {
      async read(path) {
        return values.has(path) ? values.get(path) : null;
      },
      async replace(path, text) {
        writeCount += 1;
        values.set(path, text);
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((done) => {
          release = done;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
    },
  };
}

function makeQueue(files, options = {}) {
  let nextId = 0;
  return createWaitingQueueReopen({
    path: waitingPath,
    files,
    now: options.now ?? (() => new Date("2026-12-30T10:00:00.000Z")),
    newId: options.newId ?? (() => `${options.prefix ?? "req"}-${++nextId}`),
  });
}

function makeInbox(snapshot) {
  const intents = [];
  const inbox = createPendingReviewTerminalInbox(snapshot, (intent) => {
    intents.push(intent);
  });
  return { inbox, intents };
}

function openFocusedRow(inbox) {
  inbox.handleInput("\t"); // focus rows
  inbox.handleInput("\t"); // focus actions
  inbox.handleInput("\r"); // open selected row
}

function assertWaitingMessage(message, itemName) {
  assert.equal(typeof message, "string");
  assert.ok(message.includes(itemName));
  assert.match(message, /waiting for the user/i);
  assert.match(message, /not loaded/i);
  assert.match(message, /Do not treat it as approved/i);
  assert.match(message, /carry on with other work/i);
}

function collectOpenButtons(renderedHistory) {
  return [...renderedHistory.matchAll(/Open pending entry ([^\s<]+)/g)].map(
    (match) => match[1],
  );
}

async function seedThreeRequests(files) {
  let tick = 0;
  const timestamps = [
    "2026-12-30T10:00:00.000Z",
    "2026-12-30T10:05:00.000Z",
    "2026-12-30T10:10:00.000Z",
  ];
  const queue = makeQueue(files.api, {
    prefix: "visit",
    now: () => new Date(timestamps[tick++] ?? timestamps.at(-1)),
  });
  const base = {
    kind: "approval",
    itemId: "skill:writer",
    itemName: "Writer Skill",
  };
  const v1Download = await queue.add({
    ...base,
    version: "1.0.0",
    operation: "download",
    reason: "Download version 1.0.0 needs approval",
  });
  const v1Load = await queue.add({
    ...base,
    version: "1.0.0",
    operation: "load",
    reason: "Load version 1.0.0 needs approval",
  });
  const v2Load = await queue.add({
    ...base,
    version: "2.0.0",
    operation: "load",
    reason: "Load version 2.0.0 needs approval",
  });
  return { queue, itemId: base.itemId, v1Download, v1Load, v2Load };
}

test("two visits reconcile history, inbox, and agentWaitingMessage across a partial decline", async () => {
  const firstFiles = createMemoryFiles();
  const {
    queue: visit1Queue,
    itemId,
    v1Download,
    v1Load,
    v2Load,
  } = await seedThreeRequests(firstFiles);
  firstFiles.resetWriteCount();

  // Visit 1: open history and terminal inbox with all three requests waiting.
  const history1 = createWaitingRequestHistory(visit1Queue);
  const opened1 = await history1.open(itemId);
  assert.equal(opened1.status, "ready");
  assert.deepEqual(
    opened1.requests.map((entry) => entry.id),
    [v1Download.id, v1Load.id, v2Load.id],
  );
  assert.ok(
    opened1.requests.every(
      (entry) => entry.status === "waiting" && entry.answeredAt === null,
    ),
  );
  const html1 = renderNodes(opened1.view.body);
  assert.match(html1, /Elapsed time does not answer a request/);
  assert.doesNotMatch(html1, /Resolved: refused|Resolved: approved/);
  assert.deepEqual(collectOpenButtons(html1), [
    v1Download.id,
    v1Load.id,
    v2Load.id,
  ]);

  const { inbox: inbox1, intents: intents1 } = makeInbox(
    await visit1Queue.list(),
  );
  assert.deepEqual(
    inbox1.snapshot().map((entry) => entry.id),
    [v1Download.id, v1Load.id, v2Load.id],
  );
  const inboxText1 = inbox1.render(80).join("\n");
  assert.match(inboxText1, /Unanswered requests: 3/);
  for (const request of [v1Download, v1Load, v2Load]) {
    assert.ok(inboxText1.includes(request.id));
    assertWaitingMessage(
      await visit1Queue.agentWaitingMessage(request.id),
      request.itemName,
    );
  }

  // Inspect one row, back out, and dismiss the first visit without answering.
  openFocusedRow(inbox1);
  assert.match(inbox1.render(80).join("\n"), /Operation: download/);
  assert.match(inbox1.render(80).join("\n"), /Exact version: 1\.0\.0/);
  inbox1.handleInput("\x1b"); // back to list
  inbox1.handleInput("\x1b"); // close inbox
  assert.deepEqual(intents1, [
    { type: "open", requestId: v1Download.id },
    { type: "back" },
    { type: "close" },
  ]);
  assert.equal(firstFiles.writeCount, 0);

  // Reopen from saved fixture data in a later session.
  const savedFixtureText = firstFiles.exportSnapshotText();
  const secondFiles = createMemoryFiles([[waitingPath, savedFixtureText]]);
  const visit2Queue = makeQueue(secondFiles.api, {
    prefix: "reopen",
    now: () => new Date("2036-12-30T10:00:00.000Z"),
  });

  const beforeDecline = await visit2Queue.list();
  assert.equal(beforeDecline.length, 3);
  assert.ok(
    beforeDecline.every(
      (entry) => entry.status === "waiting" && entry.answeredAt === null,
    ),
  );
  for (const request of [v1Download, v1Load, v2Load]) {
    assertWaitingMessage(
      await visit2Queue.agentWaitingMessage(request.id),
      request.itemName,
    );
  }

  // Record a simulated decline for just one request (v1 download).
  const declineResult = await visit2Queue.decline(v1Download.id, {
    itemId: v1Download.itemId,
    operation: v1Download.operation,
    version: v1Download.version,
  });
  assert.equal(declineResult, "declined");
  assert.equal(
    await visit2Queue.decline(v1Download.id, {
      itemId: v1Download.itemId,
      operation: v1Download.operation,
      version: v1Download.version,
    }),
    "already-answered",
  );
  secondFiles.resetWriteCount();

  // Visit 2: reconcile history, waiting inbox rows, and agentWaitingMessage.
  const history2 = createWaitingRequestHistory(visit2Queue);
  const opened2 = await history2.open(itemId);
  assert.equal(opened2.status, "ready");
  assert.deepEqual(
    opened2.requests.map((entry) => [entry.id, entry.status]),
    [
      [v1Download.id, "refused"],
      [v1Load.id, "waiting"],
      [v2Load.id, "waiting"],
    ],
  );
  const declinedEntry = opened2.requests.find(
    (entry) => entry.id === v1Download.id,
  );
  assert.equal(declinedEntry.answeredAt, "2036-12-30T10:00:00.000Z");

  const html2 = renderNodes(opened2.view.body);
  assert.match(html2, /Resolved: refused/);
  assert.match(html2, /Answered at/);
  assert.match(html2, /2036-12-30T10:00:00\.000Z/);
  assert.deepEqual(collectOpenButtons(html2), [v1Load.id, v2Load.id]);

  const { inbox: inbox2, intents: intents2 } = makeInbox(
    await visit2Queue.list(),
  );
  assert.deepEqual(
    inbox2.snapshot().map((entry) => entry.id),
    [v1Load.id, v2Load.id],
  );
  const inboxText2 = inbox2.render(80).join("\n");
  assert.match(inboxText2, /Unanswered requests: 2/);
  assert.ok(!inboxText2.includes(v1Download.id));
  assert.ok(inboxText2.includes(v1Load.id));
  assert.ok(inboxText2.includes(v2Load.id));

  assert.equal(await visit2Queue.agentWaitingMessage(v1Download.id), undefined);
  assertWaitingMessage(
    await visit2Queue.agentWaitingMessage(v1Load.id),
    v1Load.itemName,
  );
  assertWaitingMessage(
    await visit2Queue.agentWaitingMessage(v2Load.id),
    v2Load.itemName,
  );

  // Selecting the declined request from history refreshes instead of opening.
  const selectDeclined = await history2.select({
    action: ["open-pending-request"],
    requestId: [v1Download.id],
  });
  assert.equal(selectDeclined.status, "ready");
  assert.deepEqual(collectOpenButtons(renderNodes(selectDeclined.view.body)), [
    v1Load.id,
    v2Load.id,
  ]);

  // Selecting the remaining later-version request still opens its exact entry.
  const selectLater = await history2.select({
    action: ["open-pending-request"],
    requestId: [v2Load.id],
  });
  assert.equal(selectLater.status, "open");
  assert.equal(selectLater.request.id, v2Load.id);
  assert.equal(selectLater.request.version, "2.0.0");
  assert.equal(selectLater.request.operation, "load");
  assert.equal(selectLater.request.status, "waiting");

  // Dismissing the second visit settles nothing and writes nothing.
  inbox2.handleInput("\x1b");
  assert.deepEqual(intents2, [{ type: "close" }]);
  assert.equal(secondFiles.writeCount, 0);
});

test("when only the later version remains waiting, history and inbox isolate version 2.0.0", async () => {
  const files = createMemoryFiles();
  const { queue, itemId, v1Download, v1Load, v2Load } =
    await seedThreeRequests(files);

  const reopenedFiles = createMemoryFiles([
    [waitingPath, files.exportSnapshotText()],
  ]);
  let declineTick = 0;
  const declineTimes = ["2026-12-31T08:00:00.000Z", "2026-12-31T08:05:00.000Z"];
  const reopenedQueue = makeQueue(reopenedFiles.api, {
    prefix: "later-only",
    now: () => new Date(declineTimes[declineTick++] ?? declineTimes.at(-1)),
  });

  // Start with the inbox open on the v1 load row before both v1 requests are declined.
  const { inbox } = makeInbox(await reopenedQueue.list());
  inbox.handleInput("\t"); // rows
  inbox.handleInput("\u001b[B"); // move to v1Load
  inbox.handleInput("\t"); // actions
  inbox.handleInput("\r"); // open v1Load detail
  assert.match(inbox.render(80).join("\n"), new RegExp(v1Load.id));

  assert.equal(
    await reopenedQueue.decline(v1Download.id, {
      itemId: v1Download.itemId,
      operation: v1Download.operation,
      version: v1Download.version,
    }),
    "declined",
  );
  assert.equal(
    await reopenedQueue.decline(v1Load.id, {
      itemId: v1Load.itemId,
      operation: v1Load.operation,
      version: v1Load.version,
    }),
    "declined",
  );

  // Refresh the inbox: detail view must exit and show only v2Load (version 2.0.0).
  inbox.refresh(await reopenedQueue.list());
  const refreshedInboxText = inbox.render(80).join("\n");
  assert.match(refreshedInboxText, /no longer waiting/i);
  assert.match(refreshedInboxText, /Unanswered requests: 1/);
  assert.ok(refreshedInboxText.includes(v2Load.id));
  assert.ok(refreshedInboxText.includes("2.0.0"));
  assert.ok(!refreshedInboxText.includes(v1Download.id));
  assert.ok(!refreshedInboxText.includes(v1Load.id));
  assert.deepEqual(
    inbox.snapshot().map((entry) => entry.id),
    [v2Load.id],
  );

  // History preserves all three entries but offers open action only for v2Load.
  const history = createWaitingRequestHistory(reopenedQueue);
  const opened = await history.open(itemId);
  assert.equal(opened.status, "ready");
  assert.deepEqual(
    opened.requests.map((entry) => [entry.id, entry.version, entry.status]),
    [
      [v1Download.id, "1.0.0", "refused"],
      [v1Load.id, "1.0.0", "refused"],
      [v2Load.id, "2.0.0", "waiting"],
    ],
  );
  assert.deepEqual(collectOpenButtons(renderNodes(opened.view.body)), [
    v2Load.id,
  ]);

  // agentWaitingMessage is undefined for both declined v1 requests and active for v2.
  assert.equal(
    await reopenedQueue.agentWaitingMessage(v1Download.id),
    undefined,
  );
  assert.equal(await reopenedQueue.agentWaitingMessage(v1Load.id), undefined);
  assertWaitingMessage(
    await reopenedQueue.agentWaitingMessage(v2Load.id),
    v2Load.itemName,
  );

  // Original queue fixture remains untouched because we reopened from a separate snapshot copy.
  assert.equal(
    (await queue.list()).filter((entry) => entry.status === "waiting").length,
    3,
  );
});

test("stale or missing declines leave waiting requests intact without side effects", async () => {
  const files = createMemoryFiles();
  const { queue, itemId, v1Download, v1Load, v2Load } =
    await seedThreeRequests(files);
  files.resetWriteCount();

  assert.equal(
    await queue.decline(v1Download.id, {
      itemId,
      operation: v1Download.operation,
      version: "2.0.0", // wrong version
    }),
    "stale",
  );
  assert.equal(
    await queue.decline(v1Load.id, {
      itemId,
      operation: "download", // wrong operation
      version: v1Load.version,
    }),
    "stale",
  );
  assert.equal(
    await queue.decline("missing-request", {
      itemId,
      operation: "load",
      version: "2.0.0",
    }),
    "not-found",
  );

  const after = await queue.list();
  assert.equal(after.length, 3);
  assert.ok(
    after.every(
      (entry) => entry.status === "waiting" && entry.answeredAt === null,
    ),
  );
  assert.equal(v2Load.status, "waiting");

  const history = createWaitingRequestHistory(queue);
  const cancelled = await history.select({
    action: ["cancel-pending-requests"],
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(
    (await queue.list()).filter((entry) => entry.status === "waiting").length,
    3,
  );
});

test("terminal approved and refused entries are never shown as waiting in inbox or open buttons", async () => {
  const snapshot = [
    {
      id: "term-approved",
      kind: "approval",
      itemId: "skill:writer",
      itemName: "Writer Skill",
      version: "1.0.0",
      operation: "download",
      reason: "Already approved earlier",
      askedAt: "2026-12-30T09:00:00.000Z",
      status: "approved",
      answeredAt: "2026-12-30T09:05:00.000Z",
    },
    {
      id: "term-refused",
      kind: "approval",
      itemId: "skill:writer",
      itemName: "Writer Skill",
      version: "1.0.0",
      operation: "load",
      reason: "Already refused earlier",
      askedAt: "2026-12-30T09:10:00.000Z",
      status: "refused",
      answeredAt: "2026-12-30T09:15:00.000Z",
    },
    {
      id: "still-waiting",
      kind: "approval",
      itemId: "skill:writer",
      itemName: "Writer Skill",
      version: "2.0.0",
      operation: "load",
      reason: "Waiting for person",
      askedAt: "2026-12-30T09:20:00.000Z",
      status: "waiting",
      answeredAt: null,
    },
  ];

  const { inbox } = makeInbox(snapshot);
  assert.deepEqual(
    inbox.snapshot().map((entry) => entry.id),
    ["still-waiting"],
  );
  const renderedInbox = inbox.render(80).join("\n");
  assert.match(renderedInbox, /Unanswered requests: 1/);
  assert.ok(!renderedInbox.includes("term-approved"));
  assert.ok(!renderedInbox.includes("term-refused"));
  assert.ok(renderedInbox.includes("still-waiting"));

  const history = createWaitingRequestHistory({ list: async () => snapshot });
  const opened = await history.open("skill:writer");
  assert.equal(opened.status, "ready");
  const html = renderNodes(opened.view.body);
  assert.match(html, /Resolved: approved/);
  assert.match(html, /Resolved: refused/);
  assert.deepEqual(collectOpenButtons(html), ["still-waiting"]);

  for (const terminalId of ["term-approved", "term-refused"]) {
    const selected = await history.select({
      action: ["open-pending-request"],
      requestId: [terminalId],
    });
    assert.equal(selected.status, "ready");
    assert.deepEqual(collectOpenButtons(renderNodes(selected.view.body)), [
      "still-waiting",
    ]);
  }
});
