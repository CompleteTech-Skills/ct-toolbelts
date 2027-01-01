import assert from "node:assert/strict";
import test from "node:test";
import {
  OPEN_CHANGE_COMPARISON_ACTION as OPEN,
  RETURN_TO_CHANGE_LIST_ACTION as BACK,
  createNoticeUnreadChangeReturn,
} from "../packages/picker/src/notice-unread-change-return.ts";
import { createUpdateNoticePageActions } from "../packages/picker/src/update-notice-page-actions.ts";

const decision = {
  outcome: "soft-warning",
  reason: "already-approved-updated-version",
  requiresHumanApproval: false,
};
const repository = "github.com/example/checks";
const previous = "a".repeat(40);
const current = "b".repeat(40);
const newer = "c".repeat(40);

function skill(folder, currentCommit = current) {
  return {
    decision,
    folder,
    changedItem: {
      kind: "skill",
      name: "site-check",
      repository,
      previousCommit: previous,
      currentCommit,
    },
  };
}

const alpha = skill("skills/alpha");
const beta = skill("skills/beta");
const replacement = skill(alpha.folder, newer);
const tool = {
  decision,
  changedItem: {
    kind: "tool",
    name: "site_check",
    server: "sample",
    previousFingerprint: `sha256:${"1".repeat(64)}`,
    currentFingerprint: `sha256:${"2".repeat(64)}`,
    changedFields: ["description"],
  },
};
const initial = [alpha, beta, tool];

function changeKey(entry) {
  return createNoticeUnreadChangeReturn([entry]).entries[0].changeKey;
}

// Hold the first action's refresh. Each subsequent read uses the next list.
async function picker(...later) {
  const started = Promise.withResolvers();
  const deferred = Promise.withResolvers();
  let reads = 0;
  const { page, actions } = createUpdateNoticePageActions(() => {
    reads++;
    if (reads === 1) return initial;
    if (reads === 2) {
      started.resolve();
      return deferred.promise;
    }
    return later.shift() ?? initial;
  });
  await page();
  return {
    open: actions[OPEN],
    back: actions[BACK],
    started: started.promise,
    resolve: deferred.resolve,
    reject: deferred.reject,
    reads: () => reads,
  };
}

function assertComparison(update, label, from, to, url) {
  assert.equal(update.title, "Update warning comparison");
  assert.equal(
    update.announcement,
    `Inspecting ${label} (${from} to ${to}). Still unread.`,
  );
  assert.ok(update.main.includes(label));
  assert.deepEqual(
    Array.from(
      update.main.matchAll(/<code>([^<]+)<\/code>/g),
      (match) => match[1],
    ),
    [from, to],
  );
  assert.deepEqual(
    Array.from(update.main.matchAll(/href="([^"]+)"/g), (match) => match[1]),
    url ? [url] : [],
  );
}

function assertUnread(update, count) {
  assert.equal(update.title, "Update warnings");
  assert.equal(update.main.match(/data-unread="true"/g)?.length, count);
  assert.doesNotMatch(update.main, /Comparing (skill|tool)/);
}

test("each queued inspection and return keeps its own submission across reorders", async () => {
  const queue = await picker([beta, tool, alpha], [alpha, tool, beta]);
  const form = { action: [OPEN], change: [changeKey(alpha)] };
  const first = queue.open(form);
  await queue.started;

  form.change[0] = changeKey(beta);
  const second = queue.open(form);
  form.action[0] = BACK;
  const returned = queue.back(form);
  form.action[0] = OPEN;
  form.change[0] = changeKey(tool);
  assert.equal(queue.reads(), 2);
  queue.resolve([tool, beta, alpha]);

  const link = `https://${repository}/compare/${previous}...${current}`;
  assertComparison(
    await first,
    `site-check (skills/alpha) in ${repository}`,
    previous,
    current,
    link,
  );
  const label = `site-check (skills/beta) in ${repository}`;
  assertComparison(await second, label, previous, current, link);
  const list = await returned;
  assertUnread(list, 3);
  assert.equal(
    list.announcement,
    `Returned to ${label} (${previous} to ${current}) at position 3 of 3 (moved from position 1).`,
  );
  assert.match(list.main, /id="warning-row-3"[^>]*aria-current="true"/);
  assert.equal(queue.reads(), 4);
});

for (const [reason, latest, substitute] of [
  ["removed", [tool, beta], beta],
  ["replaced", [beta, tool, replacement], replacement],
]) {
  test(`a ${reason} comparison cannot be redirected while refreshing`, async () => {
    const queue = await picker();
    const form = { action: [OPEN], change: [changeKey(alpha)] };
    const pending = queue.open(form);
    await queue.started;
    form.change[0] = changeKey(substitute);
    queue.resolve(latest);

    const list = await pending;
    assertUnread(list, latest.length);
    assert.equal(list.announcement, `${latest.length} unread update warnings`);
    assert.doesNotMatch(list.main, /aria-current|Last viewed|Supersedes/);
    assert.match(list.main, /skills\/beta/);
    if (reason === "removed") {
      assert.doesNotMatch(list.main, /skills\/alpha/);
    } else {
      assert.ok(
        list.main.includes(
          `href="https://${repository}/compare/${previous}...${newer}"`,
        ),
      );
    }
  });
}

test("a failed read leaves the queued tool inspection intact and unread", async () => {
  const queue = await picker([tool, beta, alpha], initial);
  const form = { action: [OPEN], change: [changeKey(alpha)] };
  const failed = assert.rejects(queue.open(form), /read failed/);
  await queue.started;
  form.change[0] = changeKey(tool);
  const next = queue.open(form);
  form.action.length = 0;
  form.change[0] = changeKey(beta);
  queue.reject(new Error("read failed"));
  await failed;

  const detail = await next;
  const { previousFingerprint, currentFingerprint } = tool.changedItem;
  assertComparison(
    detail,
    "site_check on server sample",
    previousFingerprint,
    currentFingerprint,
  );
  assert.match(detail.main, /Changed fields: description/);
  const list = await queue.back({ action: [BACK] });
  assertUnread(list, 3);
  assert.match(list.main, /id="warning-row-3"[^>]*aria-current="true"/);
});

test("malformed submissions stay invalid even when their arrays are corrected", async () => {
  const key = changeKey(alpha);
  const repeatedAction = [OPEN, OPEN];
  const repeatedChange = [key, key];
  const missingChange = { action: [OPEN] };
  const unknownAction = ["unknown"];
  const invalid = [
    { action: [OPEN], change: repeatedChange },
    { action: repeatedAction, change: [key] },
    { action: [OPEN], change: key },
    { action: [OPEN], change: [null] },
    missingChange,
    { action: unknownAction, change: [key] },
    Object.create({ action: [OPEN], change: [key] }),
    null,
  ];
  const queue = await picker();
  const pending = invalid.map((values) => queue.open(values));
  await queue.started;
  repeatedAction.pop();
  repeatedChange.pop();
  missingChange.change = [key];
  unknownAction[0] = OPEN;
  queue.resolve(initial);

  for (const list of await Promise.all(pending)) {
    assertUnread(list, 3);
    assert.equal(list.announcement, "3 unread update warnings");
    assert.doesNotMatch(list.main, /aria-current/);
  }
});

test("a duplicate return action cannot dismiss a queued comparison", async () => {
  const queue = await picker();
  const opening = queue.open({ action: [OPEN], change: [changeKey(alpha)] });
  await queue.started;
  const action = [BACK, BACK];
  const invalidReturn = queue.back({ action });
  action.pop();
  queue.resolve(initial);

  const detail = await opening;
  assert.equal(detail.title, "Update warning comparison");
  assert.deepEqual(await invalidReturn, detail);
});
