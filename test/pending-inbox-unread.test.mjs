import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createPendingInboxUnread } from "../packages/picker/src/pending-inbox-unread.ts";

function request(id, overrides = {}) {
  return {
    kind: "approval",
    itemId: `skill:${id}`,
    itemName: "Writer Skill",
    version: "1.0.0",
    operation: "load",
    reason: "Needs review",
    id,
    askedAt: "2026-12-30T10:00:00.000Z",
    status: "waiting",
    answeredAt: null,
    ...overrides,
  };
}

function fixture(entries = []) {
  let current = entries;
  let fail = false;
  return {
    set(entriesNext) {
      current = entriesNext;
    },
    fail(value) {
      fail = value;
    },
    reader: {
      async list() {
        if (fail) throw new Error("read failed");
        return current;
      },
    },
  };
}

test("next opens unread details and keeps viewed requests waiting with their details", async () => {
  const download = request("download", {
    operation: "download",
    reason: "Download approval",
    version: "1.1.0",
  });
  const load = request("load", { reason: "Load approval" });
  const source = fixture([download, load]);
  const inbox = createPendingInboxUnread(source.reader);

  const first = await inbox.next();
  assert.equal(first.status, "detail");
  assert.equal(first.request.id, "download");
  assert.equal(first.request.operation, "download");
  assert.equal(first.request.version, "1.1.0");
  assert.match(renderNodes(first.view.body), /Download approval/);

  const list = await inbox.open();
  assert.equal(list.status, "list");
  assert.deepEqual(
    list.requests.map(({ request: entry, viewed }) => [entry.id, viewed]),
    [
      ["download", true],
      ["load", false],
    ],
  );
  assert.equal(list.requests[0].request.status, "waiting");
  assert.equal(list.requests[0].request.answeredAt, null);

  const second = await inbox.next();
  assert.equal(second.status, "detail");
  assert.equal(second.request.id, "load");
  assert.equal((await inbox.next()).status, "complete");
});

test("same item name replacement is unread and separate download and load requests stay distinct", async () => {
  const first = request("old", {
    itemName: "Same",
    operation: "download",
    askedAt: "2026-12-30T09:59:00.000Z",
  });
  const load = request("load", {
    itemName: "Same",
    operation: "load",
    reason: "Load reason",
    askedAt: "2026-12-30T10:00:00.000Z",
  });
  const source = fixture([first, load]);
  const inbox = createPendingInboxUnread(source.reader);
  assert.equal((await inbox.next()).request.id, "old");
  const replacement = request("new", {
    itemName: "Same",
    version: "2.0.0",
    operation: "download",
    reason: "New version",
    askedAt: "2026-12-30T10:01:00.000Z",
  });
  source.set([replacement, load]);
  assert.equal((await inbox.next()).request.id, "load");
  assert.equal((await inbox.next()).request.id, "new");
});

test("failed refresh marks nothing, and next sees an arrival after all visible requests were opened", async () => {
  const initial = request("one");
  const source = fixture([initial]);
  const inbox = createPendingInboxUnread(source.reader);
  source.fail(true);
  assert.equal((await inbox.next()).status, "unavailable");
  source.fail(false);
  assert.equal((await inbox.next()).request.id, "one");
  assert.equal((await inbox.next()).status, "complete");
  const arriving = request("two", { askedAt: "2026-12-30T10:01:00.000Z" });
  source.set([initial, arriving]);
  assert.equal((await inbox.next()).request.id, "two");
});

test("answered entries disappear during navigation and a fresh inbox has no read history", async () => {
  const original = request("one");
  const source = fixture([original]);
  const inbox = createPendingInboxUnread(source.reader);
  assert.equal((await inbox.next()).status, "detail");
  source.set([
    { ...original, status: "approved", answeredAt: "2026-12-30T10:02:00.000Z" },
  ]);
  assert.equal((await inbox.open()).requests.length, 0);
  source.set([original]);
  const freshVisit = createPendingInboxUnread(source.reader);
  assert.equal((await freshVisit.next()).status, "detail");
});

test("a failed detail open does not mark the request viewed", async () => {
  const current = request("one");
  const source = fixture([current]);
  const inbox = createPendingInboxUnread(source.reader);
  source.fail(true);
  assert.equal((await inbox.next()).status, "unavailable");
  source.fail(false);
  assert.equal((await inbox.open()).requests[0].viewed, false);
});
