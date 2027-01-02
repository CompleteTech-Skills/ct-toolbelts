import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { createNoticeSchemaFindReturn } from "../packages/picker/src/notice-schema-find-return.ts";
import { toolSchemaComparisonSection } from "../packages/picker/src/notice-tool-schema-comparison.ts";
import {
  applyNoticeUnreadChangeReturnAction,
  createNoticeUnreadChangeReturn,
  OPEN_CHANGE_COMPARISON_ACTION as OPEN,
  RETURN_TO_CHANGE_LIST_ACTION as BACK,
} from "../packages/picker/src/notice-unread-change-return.ts";
import { FIND_NOTICE_VERSION_ACTION as FIND } from "../packages/picker/src/notice-version-find.ts";

const decision = {
  outcome: "soft-warning",
  reason: "already-approved-updated-version",
  requiresHumanApproval: false,
};
const link = "https://example.test/changes/north";
const skill = {
  decision,
  folder: "skills/audit",
  changedItem: {
    kind: "skill",
    name: "audit",
    repository: "example/skills",
    previousCommit: "a".repeat(40),
    currentCommit: "b".repeat(40),
  },
};

function definition(...names) {
  return {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: Object.fromEntries(
        names.map((name) => [name, { type: "string" }]),
      ),
    },
  };
}

async function fixture() {
  const shared = definition("id");
  const north = { before: shared, after: definition("id", "region") };
  const south = { before: definition("id", "legacy"), after: shared };
  async function tool(server, { before, after }) {
    return {
      decision,
      changedItem: {
        kind: "tool",
        server,
        name: "lookup",
        previousFingerprint: await toolFingerprint(before),
        currentFingerprint: await toolFingerprint(after),
        changedFields: ["inputSchema"],
      },
    };
  }

  // The skill keeps match positions different from unread-list positions.
  const unread = createNoticeUnreadChangeReturn([
    skill,
    await tool("north", north),
    await tool("south", south),
  ]);
  const [audit, first, second] = unread.entries;
  // Core tool notices have no URL by default. Supply one on just this notice.
  const linked = { ...first, notice: { ...first.notice, changesUrl: link } };
  const state = { ...unread, entries: [audit, linked, second] };
  const evidence = new Map([
    [first.changeKey, north],
    [second.changeKey, south],
  ]);
  return {
    state,
    evidence,
    first: linked,
    second,
    query: first.previousVersion,
  };
}

function find(picker, version) {
  return picker.actions[FIND]({ action: [FIND], version: [version] });
}
function inspect(picker, entry) {
  return picker.actions[OPEN]({ action: [OPEN], change: [entry.changeKey] });
}
function back(picker) {
  return picker.actions[BACK]({ action: [BACK] });
}

function assertRestored(update, query, index) {
  assert.match(update.main, new RegExp(`name="version"[^>]*value="${query}"`));
  const rows = [
    ...update.main.matchAll(/<li id="version-match-\d+"[^>]*>.*?<\/li>/gs),
  ].map((match) => match[0]);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /north.*Exact match in previous version/);
  assert.match(rows[1], /south.*Exact match in current version/);
  assert.match(rows[index], /aria-current="true"/);
  assert.doesNotMatch(rows[1 - index], /aria-current/);
  assert.match(update.announcement, new RegExp(`position ${index + 1} of 2`));
  assert.doesNotMatch(update.main, /Input changes/);
}

test("inspect both sides of a shared version and return to the exact unread match", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () =>
    assert.fail("unexpected request"),
  );
  const { state, evidence, first, second, query } = await fixture();
  const original = structuredClone(state);
  const picker = createNoticeSchemaFindReturn(state, evidence);
  assert.match(await picker.page(), /Find warnings/);
  const results = await find(picker, query);
  assert.equal(results.main.match(/Inspect comparison/g).length, 2);

  for (const [index, entry] of [first, second].entries()) {
    const { main } = await inspect(picker, entry);
    assert.ok(main.includes(`lookup on server ${entry.server}`));
    assert.ok(
      main.includes(`Previous version: <code>${entry.previousVersion}</code>`),
    );
    assert.ok(
      main.includes(`current version: <code>${entry.currentVersion}</code>`),
    );
    assert.match(main, /Input changes/);
    assert.match(main, /return-to-change-list/);
    assert.doesNotMatch(main, /approve|dismiss|mark-reviewed/i);
    if (index === 0) {
      assert.ok(main.includes(`href="${link}"`));
      assert.match(main, /Added: region\./);
      assert.doesNotMatch(main, /south|legacy/);
    } else {
      assert.match(main, /Removed: legacy\./);
      assert.doesNotMatch(main, /north|region|href=/);
    }
    assertRestored(await back(picker), query, index);
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(state, original);
});

test("absent, partial, mismatched or failed evidence keeps the warning and its link", async () => {
  const { state, evidence, first, second, query } = await fixture();
  const { before, after } = evidence.get(first.changeKey);
  const fail = async () => {
    throw new Error("local failure");
  };
  for (const [pair, compare] of [
    [undefined],
    [{ before }],
    [{ after }],
    [evidence.get(second.changeKey)],
    [{ before, after }, fail],
  ]) {
    const definitions = new Map([
      [second.changeKey, evidence.get(second.changeKey)],
    ]);
    if (pair) definitions.set(first.changeKey, pair);
    const picker = createNoticeSchemaFindReturn(state, definitions, compare);
    await find(picker, query);
    const { main } = await inspect(picker, first);
    assert.match(main, /lookup on server north/);
    assert.ok(main.includes(first.previousVersion));
    assert.ok(main.includes(first.currentVersion));
    assert.ok(main.includes(`href="${link}"`));
    assert.match(main, /Changed fields: inputSchema/);
    assert.match(main, /Schema details are unavailable/);
    assert.doesNotMatch(main, /Input changes|legacy|region|local failure/);
    assertRestored(await back(picker), query, 0);
  }
});

test("finishing the first comparison last cannot replace the second or its return target", async () => {
  const { state, evidence, first, second, query } = await fixture();
  const release = Promise.withResolvers();
  const completed = [];
  const picker = createNoticeSchemaFindReturn(
    state,
    evidence,
    async (notice, before, after) => {
      const section = await toolSchemaComparisonSection(notice, before, after);
      if (notice.server === "north") await release.promise;
      completed.push(notice.server);
      return section;
    },
  );
  await find(picker, query);
  const older = inspect(picker, first);
  const newest = await inspect(picker, second);
  assert.match(newest.main, /south.*Removed: legacy\./);
  assert.doesNotMatch(newest.main, /north|region|href=/);
  release.resolve();
  assert.deepEqual(await older, newest);
  assert.deepEqual(completed, ["south", "north"]);
  assert.ok((await picker.page()).includes(newest.main));
  assertRestored(await back(picker), query, 1);
});

test("return and a new search invalidate a pending inspection even when the same change reopens", async () => {
  const { state, evidence, first, query } = await fixture();
  const release = Promise.withResolvers();
  const picker = createNoticeSchemaFindReturn(
    state,
    evidence,
    async (...args) => {
      await release.promise;
      return toolSchemaComparisonSection(...args);
    },
  );
  await find(picker, query);
  const older = inspect(picker, first);
  assertRestored(await back(picker), query, 0);
  await find(picker, first.currentVersion);
  evidence.delete(first.changeKey);
  const reopened = await inspect(picker, first);
  release.resolve();
  assert.deepEqual(await older, reopened);
  assert.doesNotMatch(reopened.main, /Input changes/);
  const returned = await back(picker);
  assert.match(returned.main, /Exact match in current version/);
  assert.doesNotMatch(returned.main, /south/);
});

test("only a current exact match can request local definitions and skill links still work", async (t) => {
  const { state, evidence, first, query } = await fixture();
  const read = t.mock.method(evidence, "get");
  const picker = createNoticeSchemaFindReturn(state, evidence);
  assert.deepEqual(
    Object.keys(picker.actions).sort(),
    [FIND, OPEN, BACK].sort(),
  );
  const empty = await find(picker, query.slice(0, 20));
  assert.match(empty.main, /No current update warnings/);
  assert.deepEqual(await inspect(picker, first), empty);

  const matches = await find(picker, query);
  for (const values of [
    { action: ["approve"], change: [first.changeKey] },
    { action: [OPEN], change: [first.changeKey, first.changeKey] },
    { action: [OPEN], change: [query] },
    { action: [OPEN, OPEN], change: [first.changeKey] },
  ]) {
    assert.deepEqual(await picker.actions[OPEN](values), matches);
  }
  const audit = state.entries[0];
  assert.deepEqual(await inspect(picker, audit), matches);
  await find(picker, audit.previousVersion);
  const detail = await inspect(picker, audit);
  assert.ok(detail.main.includes(`href="${audit.notice.changesUrl}"`));
  assert.doesNotMatch(detail.main, /Input changes/);
  assert.equal(read.mock.callCount(), 0);
});

test("after a redraw, only a restored match receives keyboard focus", async () => {
  const { state, evidence, query, second } = await fixture();
  const picker = createNoticeSchemaFindReturn(state, evidence);
  let redraw;
  let html;
  const focused = [];
  const main = {
    querySelector(selector) {
      assert.equal(selector, 'li[aria-current="true"] button');
      const row = html.match(
        /<li id="(version-match-\d+)"[^>]*aria-current="true"[^>]*>.*?<button/,
      );
      return row ? { focus: () => focused.push(row[1]) } : null;
    },
  };
  const document = {
    addEventListener() {},
    getElementById: (id) => (id === "main" ? main : null),
  };
  class Observer {
    constructor(callback) {
      redraw = callback;
    }
    observe(target, options) {
      assert.equal(target, main);
      assert.equal(options.childList, true);
    }
  }
  new Function("document", "MutationObserver", picker.script)(
    document,
    Observer,
  );
  for (const update of [
    await find(picker, query),
    await inspect(picker, second),
    await back(picker),
  ]) {
    html = update.main;
    redraw();
  }
  assert.deepEqual(focused, ["version-match-2"]);
});

test("starting a search from an open unread detail does not inherit its return target", async () => {
  const { state, evidence, query, second } = await fixture();
  const open = applyNoticeUnreadChangeReturnAction(state, {
    action: [OPEN],
    change: [second.changeKey],
  });
  const picker = createNoticeSchemaFindReturn(open, evidence);
  const results = await find(picker, query);
  assert.deepEqual(await back(picker), results);
});
