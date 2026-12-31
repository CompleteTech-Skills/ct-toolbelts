import assert from "node:assert/strict";
import test from "node:test";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { createRetainedSessionRequestReview } from "../packages/picker/src/retained-session-request-review.ts";
import { createSearchPickerActionLoop } from "../packages/picker/src/search-picker-action-loop.ts";

const skill = {
  id: "guide",
  kind: "skill",
  name: "Layout <guide>",
  tokens: 30,
  loaded: false,
  inContext: true,
};
const tool = {
  ...skill,
  id: "check",
  kind: "tool",
  name: "Check links",
  tokens: 80,
};
const snapshot = (items) => ({ items, newSession: { supported: true } });

async function setup(
  initial = snapshot([skill]),
  readSnapshot = () => initial,
  onRequest,
) {
  const requests = [];
  const queries = [];
  const search = createSearchPickerActionLoop({
    search(text) {
      queries.push(text);
      const rows = [
        {
          id: "result",
          kind: "skill",
          name: "Check pages",
          provider: "Example",
          sources: ["saved"],
          trust: "Unknown",
          scores: [],
        },
      ];
      return {
        text,
        rows,
        skipped: [],
        state: {
          state: "offline",
          text,
          rows,
          skipped: [],
          selectedIds: ["result"],
        },
        skillsById: new Map(),
        beltsById: new Map(),
      };
    },
    resolveItems: assert.fail,
    previewScore: assert.fail,
  });
  const picker = createRetainedSessionRequestReview({
    search,
    initial,
    readSnapshot,
    onRequest:
      onRequest ??
      ((intent) => {
        requests.push(intent);
      }),
  });
  const results = await picker.actions.search({
    action: ["search"],
    text: ["pages & links"],
  });
  const submit = (values) => picker.actions[values.action[0]](values);
  const open = () => submit(form(picker, "new-session"));
  return { picker, requests, queries, results, submit, open };
}

// Submit the fields produced by the picker, including the original section's confirmation.
function form(picker, action) {
  function visit(node) {
    if (typeof node === "string") return;
    if (node.tag === "form") {
      const fields = {};
      for (const { tag, attrs } of node.children) {
        if (tag === "input" && attrs.type === "hidden") {
          (fields[attrs.name] ??= []).push(attrs.value);
        }
      }
      if (fields.action?.[0] === action) return fields;
    }
    for (const child of node.children) {
      const fields = visit(child);
      if (fields) return fields;
    }
  }
  for (const node of picker.currentView().body) {
    const fields = visit(node);
    if (fields) return fields;
  }
  assert.fail(`Missing form for ${action}`);
}

test("a partial unload opens a read-only review of only the retained items", async () => {
  const initial = snapshot([
    skill,
    tool,
    { ...tool, id: "shared", name: "Shared", loaded: true },
    { ...tool, id: "gone", name: "Gone", inContext: false },
    { ...tool, id: "code", name: "Unseen", definitionInContext: false },
  ]);
  const before = structuredClone(initial);
  const { picker, results, open, requests } = await setup(initial);
  assert.match(results.main, /Unloaded, still in context/);
  assert.match(await picker.page(), /Start a new session/);
  const review = await open();
  assert.match(review.title, /new session/i);
  assert.match(review.main, /without this conversation/i);
  assert.match(
    review.main,
    /Check links.*80 tokens.*Layout &lt;guide&gt;.*30 tokens/,
  );
  assert.match(review.announcement, /load score/);
  assert.doesNotMatch(
    review.main,
    /Shared|Gone|Unseen|checkbox|value="(?:unload|load-items|new-session|search)"/,
  );
  assert.match(review.main, /Request a new session/);
  assert.match(review.main, /Back to search/);
  assert.deepEqual(requests, []);
  assert.deepEqual(initial, before);
});

test("cancel restores the same results and an old confirmation cannot submit a later review", async () => {
  const { picker, open, submit, results, queries, requests } = await setup(
    snapshot([skill]),
    assert.fail,
  );
  await open();
  const old = form(picker, "request-new-session");
  const back = await submit(form(picker, "cancel-new-session"));
  assert.deepEqual(back, results);
  await submit(old);
  const again = await open();
  assert.deepEqual(await submit(old), again);
  assert.deepEqual(queries, ["pages & links"]);
  assert.deepEqual(requests, []);
});

test("request refreshes before reporting intent and returns to the same selected search", async () => {
  const latest = snapshot([
    { ...tool, loaded: true },
    { ...skill, tokens: 42 },
  ]);
  const { picker, open, submit, requests, queries } = await setup(
    snapshot([skill, tool]),
    () => latest,
  );
  await open();
  const confirm = form(picker, "request-new-session");
  const returned = await submit(confirm);
  assert.deepEqual(requests, [
    {
      type: "new-session",
      retained: [{ id: skill.id, kind: "skill", name: skill.name, tokens: 42 }],
    },
  ]);
  assert.match(returned.main, /value="pages &amp; links"/);
  assert.match(
    returned.main,
    /Offline.*Check pages.*value="result"[^>]*checked/,
  );
  assert.match(
    returned.main,
    /Layout &lt;guide&gt;.*42 tokens.*Unloaded, still in context/,
  );
  assert.match(returned.announcement, /requested/i);
  assert.match(returned.announcement, /still use context/i);
  assert.doesNotMatch(
    returned.main + returned.announcement,
    /Check links|cleared|session (?:has )?started/i,
  );
  assert.deepEqual(queries, ["pages & links"]);
  assert.deepEqual(await submit(confirm), returned);
  assert.equal(requests.length, 1);
  assert.match(
    (await picker.actions.search({ action: ["search"], text: ["another"] }))
      .main,
    /value="another"/,
  );
});

test("losing the last retained item during review withdraws the offer without reporting a request", async () => {
  const { picker, open, submit, requests } = await setup(snapshot([tool]), () =>
    snapshot([{ ...tool, definitionInContext: false }]),
  );
  await open();
  const result = await submit(form(picker, "request-new-session"));
  assert.match(result.main, /pages &amp; links/);
  assert.match(result.announcement, /no .*retained/i);
  assert.doesNotMatch(
    result.main + result.announcement,
    /Check links|new-session|cleared|still in the conversation/i,
  );
  assert.deepEqual(requests, []);
});

test("unsupported sessions explain why, including when support changes during review", async () => {
  const unavailable = {
    items: [skill],
    newSession: { supported: false, reason: "Unavailable in <panel>" },
  };
  const { results, submit, requests } = await setup(unavailable, assert.fail);
  assert.match(
    results.main,
    /Unavailable in &lt;panel&gt;.*Start a new session in your agent/,
  );
  assert.doesNotMatch(results.main, /value="new-session"/);
  assert.deepEqual(
    await submit({ action: ["new-session"], confirm: ["yes"] }),
    results,
  );
  assert.deepEqual(requests, []);
  const active = await setup(snapshot([skill]), () => unavailable);
  await active.open();
  const result = await active.submit(
    form(active.picker, "request-new-session"),
  );
  assert.match(result.main, /Unavailable in &lt;panel&gt;/);
  assert.doesNotMatch(result.main, /value="(?:request-)?new-session"/);
  assert.deepEqual(active.requests, []);
});

test("only the exact offer and current review can reach the snapshot reader", async () => {
  let reads = 0;
  const { picker, open, submit, results, requests } = await setup(
    snapshot([skill]),
    () => {
      reads++;
      return snapshot([skill]);
    },
  );
  for (const confirm of [undefined, ["no"], ["yes", "yes"]]) {
    assert.deepEqual(
      await submit({ action: ["new-session"], confirm }),
      results,
    );
  }
  const review = await open();
  const valid = form(picker, "request-new-session");
  for (const fields of [
    { confirm: [] },
    { confirm: ["yes", "yes"] },
    { review: ["stale"] },
    { action: ["request-new-session", "cancel-new-session"] },
  ]) {
    assert.deepEqual(await submit({ ...valid, ...fields }), review);
  }
  assert.equal(reads, 0);
  assert.deepEqual(requests, []);
});

test("a failed refresh leaves the review available for cancellation and reports nothing", async () => {
  const { picker, open, submit, requests } = await setup(
    snapshot([skill]),
    async () => {
      throw new Error("read failed");
    },
  );
  await open();
  const failed = await submit(form(picker, "request-new-session"));
  assert.match(failed.announcement, /could not refresh/i);
  assert.doesNotMatch(failed.main, /read failed/);
  assert.match(
    (await submit(form(picker, "cancel-new-session"))).main,
    /pages &amp; links/,
  );
  assert.deepEqual(requests, []);
});

test("cancellation supersedes an outstanding refresh, even with a double submit", async () => {
  const pending = Promise.withResolvers();
  let reads = 0;
  const { picker, open, submit, requests, results } = await setup(
    snapshot([skill]),
    () => {
      reads++;
      return pending.promise;
    },
  );
  await open();
  const confirm = form(picker, "request-new-session");
  const first = submit(confirm);
  const second = submit(confirm);
  await submit(form(picker, "cancel-new-session"));
  pending.resolve(snapshot([tool]));
  assert.deepEqual(await first, results);
  assert.deepEqual(await second, results);
  assert.equal(reads, 1);
  assert.deepEqual(requests, []);
  assert.deepEqual(renderUpdate(picker.currentView()), results);
});

test("a synchronous read failure can be retried and concurrent confirmations report once", async () => {
  let reads = 0;
  const { picker, open, submit, requests } = await setup(
    snapshot([skill]),
    () => {
      if (++reads === 1) throw new Error("unavailable");
      return snapshot([skill]);
    },
  );
  await open();
  const confirm = form(picker, "request-new-session");
  assert.match((await submit(confirm)).announcement, /could not refresh/i);
  assert.deepEqual(requests, []);
  const [one, two] = await Promise.all([submit(confirm), submit(confirm)]);
  assert.deepEqual(one, two);
  assert.equal(reads, 2);
  assert.equal(requests.length, 1);
  assert.match(one.announcement, /requested/i);
  const fresh = picker.receiveSnapshot(snapshot([]));
  assert.doesNotMatch(
    fresh.main + fresh.announcement,
    /requested|still in the conversation|new-session/i,
  );
});

test("a newer observation replaces an open review and supersedes a late refresh", async () => {
  const read = Promise.withResolvers();
  const { picker, open, submit, requests } = await setup(
    snapshot([skill, tool]),
    () => read.promise,
  );
  await open();
  const confirm = form(picker, "request-new-session");
  const pending = submit(confirm);
  const latest = picker.receiveSnapshot(
    snapshot([{ ...tool, loaded: true }, skill]),
  );
  assert.doesNotMatch(latest.main + latest.announcement, /Check links/);
  assert.match(latest.main, /Layout &lt;guide&gt;/);
  read.resolve(snapshot([tool]));
  assert.deepEqual(await pending, latest);
  assert.deepEqual(await submit(confirm), latest);
  const back = picker.receiveSnapshot(snapshot([]));
  assert.match(back.main, /pages &amp; links/);
  assert.doesNotMatch(back.main, /new-session/);
  assert.deepEqual(requests, []);
});

test("a caller that cannot receive the intent leaves the current search and retained rows intact", async () => {
  const { picker, open, submit } = await setup(
    snapshot([skill]),
    undefined,
    async () => {
      throw new Error("callback failed");
    },
  );
  await open();
  const result = await submit(form(picker, "request-new-session"));
  assert.match(
    result.main,
    /pages &amp; links.*Layout &lt;guide&gt;.*Unloaded, still in context/,
  );
  assert.match(result.announcement, /could not confirm/i);
  assert.doesNotMatch(result.main, /callback failed|session requested/i);
});
