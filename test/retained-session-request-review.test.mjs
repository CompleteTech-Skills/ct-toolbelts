import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  createRetainedSessionRequestReview,
  createRetainedSessionSearch,
} from "../packages/picker/src/retained-session-request-review.ts";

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
  const delays = new Map();
  const search = createRetainedSessionSearch({
    async search(text) {
      queries.push(text);
      if (delays.has(text)) await delays.get(text);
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
      rows.push({ ...rows[0], id: "other", kind: "tool", name: "Scan pages" });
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
  return { picker, search, requests, queries, results, submit, open, delays };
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

// FormData includes controls linked to a form by ID, even outside the form.
// Reproduce its formdata event so the picker script sees the live form edits.
function pickerBrowser(picker, edits = {}) {
  const nodes = picker.currentView().body;
  const picks = nodes.find((node) => node.attrs?.id === "pick-items-form");
  const pickFields = picks && form(picker, "pick-items");
  let input;
  const controls = [];
  function collect(node) {
    if (typeof node === "string") return;
    if (node.attrs.id === "search-text") input = { ...node.attrs };
    if (
      picks &&
      node.attrs.form === picks.attrs.id &&
      node.attrs.type === "checkbox"
    ) {
      controls.push({ ...node.attrs });
    }
    node.children.forEach(collect);
  }
  nodes.forEach(collect);
  for (const [id, checked] of Object.entries(edits)) {
    controls.find((control) => control.value === id).checked = checked;
  }

  const listeners = {};
  const main = { innerHTML: renderUpdate(picker.currentView()).main };
  const announcement = { textContent: "" };
  class Form {
    constructor(fields) {
      this.fields = fields;
    }
  }
  const document = {
    addEventListener(type, listener) {
      listeners[type] = listener;
    },
    getElementById(id) {
      if (id === "main") return main;
      if (id === "announcement") return announcement;
      if (id === "search-text") return input;
      return id === picks?.attrs.id ? picks : null;
    },
    querySelector: () => null,
  };
  class PickerFormData extends FormData {
    constructor(target) {
      super();
      const values = target === picks ? pickFields : target.fields;
      for (const [name, entries] of Object.entries(values)) {
        for (const entry of entries) this.append(name, entry);
      }
      if (target === picks) {
        for (const { name, value, checked } of controls) {
          if (checked) this.append(name, value);
        }
      }
      listeners.formdata?.({ formData: this, target });
    }
  }
  const values = (data) =>
    Object.fromEntries([...data.keys()].map((key) => [key, data.getAll(key)]));
  const fetch = async (_, { body }) => {
    const update = await picker.actions[body.get("action")](values(body));
    return { ok: true, json: async () => update };
  };
  new Function(
    "document",
    "HTMLFormElement",
    "HTMLElement",
    "FormData",
    "fetch",
    picker.script,
  )(document, Form, class {}, PickerFormData, fetch);
  return {
    main,
    announcement,
    input,
    submit: (fields) =>
      listeners.submit({ target: new Form(fields), preventDefault() {} }),
    serialize: (fields) => values(new PickerFormData(new Form(fields))),
  };
}

function editedOffer(picker, edits) {
  return pickerBrowser(picker, edits).serialize(form(picker, "new-session"));
}

// Compare search content independently of the review wrapper's hidden fields.
function searchContent(html) {
  return html.replaceAll(
    /<input type="hidden" name="reviewGeneration" value="\d+">/g,
    "",
  );
}

function assertRenewedOffer(before, after) {
  const field = /name="offer" value="(\d+)"/;
  assert.match(after.main, field);
  assert.notEqual(after.main.match(field)[1], before.main.match(field)[1]);
  assert.deepEqual(
    { ...after, main: searchContent(after.main).replace(field, "") },
    { ...before, main: searchContent(before.main).replace(field, "") },
  );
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
  assertRenewedOffer(results, back);
  await submit(old);
  const again = await open();
  assert.deepEqual(await submit(old), again);
  assert.deepEqual(queries, ["pages & links"]);
  assert.deepEqual(requests, []);
});

test("Back and delivery restore unsent search edits without changing the submitted search", async () => {
  for (const action of ["cancel-new-session", "request-new-session"]) {
    for (const draft of ['  draft & "links"', ""]) {
      const { picker, search, queries, requests } = await setup();
      const browser = pickerBrowser(picker, { other: true });
      browser.input.value = draft;
      await browser.submit(form(picker, "new-session"));
      await browser.submit(form(picker, action));

      const escaped = draft ? "  draft &amp; &quot;links&quot;" : "";
      assert.ok(
        browser.main.innerHTML.includes(`name="text" value="${escaped}"`),
      );
      assert.match(
        browser.main.innerHTML,
        /Check pages.*Scan pages.*2 selected results/,
      );
      assert.equal(search.currentSnapshot().state.text, "pages & links");
      assert.deepEqual(queries, ["pages & links"]);
      assert.equal(requests.length, action === "request-new-session" ? 1 : 0);
      await browser.submit({ action: ["search"], text: ["another"] });
      assert.match(browser.main.innerHTML, /name="text" value="another"/);
    }
  }
});

for (const [reason, withdrawn] of [
  ["empty list", snapshot([])],
  [
    "unsupported session",
    {
      items: [skill],
      newSession: { supported: false, reason: "Session unavailable" },
    },
  ],
]) {
  test(`an offer withdrawn in transit preserves the draft and checks for an ${reason}`, async () => {
    const { picker, submit, requests, queries } = await setup();
    const browser = pickerBrowser(picker, { result: false, other: true });
    browser.input.value = "new draft";
    const offer = browser.serialize(form(picker, "new-session"));
    picker.receiveSnapshot(withdrawn);
    picker.receiveSnapshot(withdrawn);
    const result = await submit(offer);

    assert.match(result.main, /name="text" value="new draft"/);
    assert.doesNotMatch(result.main, /value="result"[^>]* checked/);
    assert.match(result.main, /value="other"[^>]* checked/);
    assert.match(result.main, /1 selected result: 0 skills, 1 tool/);
    assert.doesNotMatch(result.main, /value="(?:request-)?new-session"/);
    if (!withdrawn.newSession.supported)
      assert.match(result.announcement, /Session unavailable/);
    assert.deepEqual(queries, ["pages & links"]);
    assert.deepEqual(requests, []);
  });

  test(`an offer withdrawn for an ${reason} expires when the offer returns`, async () => {
    const { picker, submit, results } = await setup();
    const stale = editedOffer(picker, { result: false });
    picker.receiveSnapshot(withdrawn);
    const latest = picker.receiveSnapshot(snapshot([skill]));
    assertRenewedOffer(results, latest);
    assert.deepEqual(await submit(stale), latest);
  });
}

test("a draft survives review even when a search error leaves no checkboxes", async () => {
  const { picker, submit } = await setup();
  await submit({ action: ["search"], text: [""] });
  const browser = pickerBrowser(picker);
  browser.input.value = "try again";
  await browser.submit(form(picker, "new-session"));
  await browser.submit(form(picker, "cancel-new-session"));
  assert.match(browser.main.innerHTML, /value="try again".*Search failed/);
});

test("an offer without a pick form cannot restore rows from a failed search's old snapshot", async () => {
  const { picker, submit } = await setup();
  await submit({ action: ["search"], text: [""] });
  await submit({
    ...form(picker, "new-session"),
    selection: ["present"],
    item: ["other"],
  });
  const back = await submit(form(picker, "cancel-new-session"));
  assert.match(back.main, /Search failed/);
  assert.doesNotMatch(back.main, /Check pages/);
});

test("a newer failed search replaces the draft even when the controller keeps the old snapshot", async () => {
  const { picker, search, submit } = await setup();
  const browser = pickerBrowser(picker);
  browser.input.value = "old draft";
  await browser.submit(form(picker, "new-session"));
  await search.actions.search({ action: ["search"], text: [""] });
  const back = await submit(form(picker, "cancel-new-session"));
  assert.match(back.main, /name="text" value="".*Search failed/);
});

test("Back keeps an explicitly empty selection without running a preview", async () => {
  const { picker, submit, queries, requests } = await setup();
  const review = await submit(editedOffer(picker, { result: false }));
  assert.match(review.main, /Request a new session/);
  const back = await submit(form(picker, "cancel-new-session"));
  assert.doesNotMatch(back.main, /<input[^>]* checked/);
  assert.match(back.main, /No individual results selected/);
  assert.deepEqual(queries, ["pages & links"]);
  assert.deepEqual(requests, []);
});

test("checked results and the summary survive review and reset on a new search", async () => {
  const { picker, submit, queries } = await setup();
  await submit(editedOffer(picker, { other: true }));
  const back = await submit(form(picker, "cancel-new-session"));
  assert.match(back.main, /value="other"[^>]* checked/);
  assert.match(back.main, /2 selected results: 1 skill, 1 tool/);
  await submit(editedOffer(picker, { result: false }));
  const returned = await submit(form(picker, "request-new-session"));
  assert.doesNotMatch(returned.main, /value="result"[^>]* checked/);
  assert.match(returned.main, /value="other"[^>]* checked/);
  assert.match(returned.main, /1 selected result: 0 skills, 1 tool/);
  assert.deepEqual(queries, ["pages & links"]);
  const next = await submit({ action: ["search"], text: ["another"] });
  assert.doesNotMatch(next.main, /value="other"[^>]* checked/);
  assert.match(next.main, /value="result"[^>]* checked/);
});

test("restoring edits keeps the search controller's notice", async () => {
  const { picker, submit } = await setup();
  const message = await submit({ action: ["pick-items"], item: ["other"] });
  assert.match(message.announcement, /no longer available/);
  await submit(editedOffer(picker, { result: true }));
  const back = await submit(form(picker, "cancel-new-session"));
  assert.equal(back.announcement, message.announcement);
  assert.match(back.main, /no longer available/);
  assert.match(back.main, /2 selected results/);
});

test("a review opened during another search cannot restore the old results over it", async () => {
  const { picker, submit } = await setup();
  const offer = editedOffer(picker, { other: true });
  const next = submit({ action: ["search"], text: ["another"] });
  await submit(offer);
  await next;
  const back = await submit(form(picker, "cancel-new-session"));
  assert.match(back.main, /value="another"/);
  assert.doesNotMatch(back.main, /value="other"[^>]* checked/);
});

test("Back before a search finishes delivers its results through the latest browser submission", async () => {
  const { picker, delays, requests } = await setup();
  const browser = pickerBrowser(picker, { other: true });
  const offer = form(picker, "new-session");
  const slow = Promise.withResolvers();
  delays.set("slow", slow.promise);
  const searching = browser.submit({ action: ["search"], text: ["slow"] });
  // A snapshot can render the loading screen before the offer arrives.
  picker.receiveSnapshot(snapshot([skill]));
  await browser.submit(offer);
  assert.match(browser.main.innerHTML, /Back to search/);
  const back = browser.submit(form(picker, "cancel-new-session"));
  slow.resolve();
  await Promise.all([searching, back]);

  assert.match(browser.main.innerHTML, /value="slow".*Check pages/);
  assert.doesNotMatch(browser.main.innerHTML, /value="other"[^>]* checked/);
  assert.match(browser.announcement.textContent, /Offline\. 2 results/);
  assert.deepEqual(requests, []);
});

test("an older search finishing cannot make repeated Back miss the current search error", async () => {
  const { picker, delays } = await setup();
  const browser = pickerBrowser(picker);
  const offer = form(picker, "new-session");
  const first = Promise.withResolvers();
  const last = Promise.withResolvers();
  delays.set("first", first.promise);
  delays.set("last", last.promise);
  const older = browser.submit({ action: ["search"], text: ["first"] });
  const newer = browser.submit({ action: ["search"], text: ["last"] });
  await browser.submit(offer);
  first.resolve();
  await older;
  const back = form(picker, "cancel-new-session");
  const once = browser.submit(back);
  const twice = browser.submit(back);
  last.reject(new Error("Source unavailable"));
  await Promise.all([newer, once, twice]);
  assert.match(browser.main.innerHTML, /Search failed: Source unavailable/);
  assert.match(browser.announcement.textContent, /Source unavailable/);
});

test("confirmation returns the completed search with its delivery notice", async () => {
  const { picker, delays, requests } = await setup();
  const browser = pickerBrowser(picker);
  const offer = form(picker, "new-session");
  const slow = Promise.withResolvers();
  delays.set("slow", slow.promise);
  const searching = browser.submit({ action: ["search"], text: ["slow"] });
  await browser.submit(offer);
  const confirming = browser.submit(form(picker, "request-new-session"));
  await new Promise(setImmediate);
  assert.equal(requests.length, 1);
  picker.receiveSnapshot(snapshot([skill]));
  slow.resolve();
  await Promise.all([searching, confirming]);
  assert.match(browser.main.innerHTML, /value="slow".*Check pages/);
  assert.match(browser.announcement.textContent, /New session requested/);
});

for (const action of ["cancel-new-session", "request-new-session", "search"]) {
  for (const firstDone of ["older", "newer"]) {
    test(`${action} follows a superseding direct search when the ${firstDone} query finishes first`, async () => {
      const { picker, search, delays, requests } = await setup();
      const browser = pickerBrowser(picker);
      const older = Promise.withResolvers();
      const newer = Promise.withResolvers();
      delays.set("older", older.promise);
      delays.set("newer", newer.promise);
      const query = { action: ["search"], text: ["older"] };
      let oldSearch;
      let submission;
      if (action === "search") {
        submission = browser.submit(query);
      } else {
        await browser.submit(form(picker, "new-session"));
        oldSearch = search.actions.search(query);
        submission = browser.submit(form(picker, action));
      }
      let finished = false;
      submission.then(() => {
        finished = true;
      });
      await new Promise(setImmediate);
      assert.equal(requests.length, action === "request-new-session" ? 1 : 0);
      const newSearch = search.actions.search({
        action: ["search"],
        text: ["newer"],
      });
      if (firstDone === "older") older.resolve();
      else newer.resolve();
      await new Promise(setImmediate);
      const finishedAfterFirst = finished;
      older.resolve();
      newer.resolve();
      await Promise.all([oldSearch, newSearch, submission]);

      assert.equal(finishedAfterFirst, firstDone === "newer");
      assert.match(
        browser.main.innerHTML,
        /value="newer".*Check pages.*Scan pages/,
      );
      assert.match(browser.announcement.textContent, /Offline\. 2 results/);
      if (action === "request-new-session")
        assert.match(browser.announcement.textContent, /New session requested/);
    });
  }
}

for (const text of ["another", "pages & links"]) {
  test(`an offer delayed until "${text}" is displayed cannot swallow the next browser search`, async () => {
    const { picker, submit, queries } = await setup();
    const delay = Promise.withResolvers();
    const browser = pickerBrowser(
      {
        ...picker,
        actions: {
          ...picker.actions,
          async "new-session"(values) {
            await delay.promise;
            return submit(values);
          },
        },
      },
      { result: false, other: true },
    );
    const old = form(picker, "new-session");
    browser.input.value = "stale draft";
    const delayed = browser.submit(old);
    await browser.submit({ ...form(picker, "search"), text: [text] });
    const displayed = browser.main.innerHTML;
    assert.match(displayed, /value="result"[^>]* checked/);
    assert.doesNotMatch(displayed, /value="other"[^>]* checked|stale draft/);
    const nextSearch = form(picker, "search");
    const fresh = form(picker, "new-session");

    delay.resolve();
    await delayed;
    assert.equal(browser.main.innerHTML, displayed);
    const afterDelay = renderUpdate(picker.currentView()).main;
    await browser.submit({ ...nextSearch, text: ["third"] });
    assert.deepEqual(queries, ["pages & links", text, "third"]);
    assert.match(
      browser.main.innerHTML,
      /name="text" value="third".*Check pages/,
    );
    assert.equal(afterDelay, displayed);
    assert.notDeepEqual(fresh.offer, old.offer);
  });
}

test("a pending retry cannot revive an offer retired by a completed direct search", async () => {
  const { picker, search, submit, delays } = await setup();
  const old = form(picker, "new-session");
  const query = { action: ["search"], text: ["another"] };
  await search.actions.search(query);
  const slow = Promise.withResolvers();
  delays.set("another", slow.promise);
  const retry = search.actions.search(query);
  const delayed = submit(old);
  slow.resolve();
  await retry;

  const latest = await delayed;
  assert.match(latest.main, /value="another".*Check pages/);
  assert.doesNotMatch(latest.main, /Request a new session/);
  const fresh = form(picker, "new-session");
  assert.notDeepEqual(fresh.offer, old.offer);
  assert.match((await submit(fresh)).main, /Request a new session/);
});

test("only the generation that rendered an offer can open its review", async () => {
  const { picker, submit, results } = await setup();
  const offer = form(picker, "new-session");
  for (const searchGeneration of [
    undefined,
    ["old"],
    [...offer.searchGeneration, "old"],
  ]) {
    assert.deepEqual(await submit({ ...offer, searchGeneration }), results);
  }
  assert.match((await submit(offer)).main, /Request a new session/);
});

test("an offer cannot attach an empty selection to a replacement snapshot from the search controller", async () => {
  const { picker, search, submit } = await setup();
  const browser = pickerBrowser(picker, { result: false });
  browser.input.value = "stale draft";
  const old = browser.serialize(form(picker, "new-session"));
  await search.actions.search({ action: ["search"], text: ["another"] });
  const back = await submit(old);
  assert.match(back.main, /value="another"/);
  assert.match(back.main, /value="result"[^>]* checked/);
  assert.match(back.main, /1 selected result: 1 skill, 0 tools/);
});

for (const timing of ["before", "during"]) {
  test(`a direct selection ${timing} review keeps the controller's checks, summary and notice`, async () => {
    const { picker, search, submit } = await setup();
    const offer = editedOffer(picker, {});
    if (timing === "during") await submit(offer);
    const latest = await search.actions["pick-items"]({
      action: ["pick-items"],
      item: ["other"],
    });
    const back = await submit(
      timing === "before" ? offer : form(picker, "cancel-new-session"),
    );
    assert.match(back.announcement, /no longer available/);
    assert.ok(searchContent(back.main).startsWith(latest.main));
    assert.doesNotMatch(back.main, /value="result"[^>]* checked/);
    assert.match(back.main, /value="other"[^>]* checked/);
    assert.match(back.main, /1 selected result: 0 skills, 1 tool/);
  });

  test(`a direct failed retry ${timing} review replaces the draft even for the same query`, async () => {
    const { picker, search, submit, delays } = await setup();
    const browser = pickerBrowser(picker);
    browser.input.value = "unsubmitted draft";
    const offer = browser.serialize(form(picker, "new-session"));
    if (timing === "during") await submit(offer);
    const text = "pages & links";
    delays.set(text, Promise.reject(new Error("Source unavailable")));
    await search.actions.search({ action: ["search"], text: [text] });
    const back = await submit(
      timing === "before" ? offer : form(picker, "cancel-new-session"),
    );
    assert.match(
      back.main,
      /name="text" value="pages &amp; links".*Search failed: Source unavailable/,
    );
    assert.doesNotMatch(back.main, /unsubmitted draft/);
  });
}

test("a repeated controller error invalidates edits even when the rendered search is identical", async () => {
  const { picker, search, submit, delays } = await setup();
  const query = { action: ["search"], text: ["pages & links"] };
  delays.set(query.text[0], Promise.reject(new Error("Source unavailable")));
  const first = await search.actions.search(query);
  const browser = pickerBrowser(picker);
  browser.input.value = "unsubmitted draft";
  await browser.submit(form(picker, "new-session"));
  assert.deepEqual(await search.actions.search(query), first);

  const back = await submit(form(picker, "cancel-new-session"));
  assert.match(
    back.main,
    /name="text" value="pages &amp; links".*Source unavailable/,
  );
});

test("Back waits for a direct retry and drops edits made while the search was loading", async () => {
  const { picker, search, submit, delays } = await setup();
  const text = "pages & links";
  const retry = Promise.withResolvers();
  delays.set(text, retry.promise);
  const searching = search.actions.search({ action: ["search"], text: [text] });
  const browser = pickerBrowser(picker);
  browser.input.value = "unsubmitted draft";
  await browser.submit(form(picker, "new-session"));
  const back = submit(form(picker, "cancel-new-session"));
  retry.reject(new Error("Source unavailable"));
  await searching;
  assert.match(
    (await back).main,
    /name="text" value="pages &amp; links".*Search failed: Source unavailable/,
  );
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

test("new retained identities require a fresh confirmation even if the whole list changes", async () => {
  for (const items of [
    [{ ...skill, loaded: true }, tool],
    [skill, tool],
    [{ ...skill, id: "another-guide" }],
    [{ ...skill, kind: "tool" }],
  ]) {
    let reads = 0;
    const { picker, open, submit, requests } = await setup(
      snapshot([skill]),
      () => {
        reads++;
        return snapshot(items);
      },
    );
    await open();
    const old = form(picker, "request-new-session");
    const refreshed = await submit(old);
    assert.deepEqual(requests, []);
    assert.match(refreshed.announcement, /changed/i);
    if (items.includes(tool)) assert.match(refreshed.main, /Check links/);
    if (items[0].loaded) assert.doesNotMatch(refreshed.main, /Layout/);
    const current = form(picker, "request-new-session");
    assert.notDeepEqual(current.review, old.review);
    assert.deepEqual(await submit(old), refreshed);
    assert.equal(reads, 1);
    await submit(current);
    assert.equal(reads, 2);
    assert.equal(requests.length, 1);
    assert.deepEqual(
      requests[0].retained.map((item) => item.id).sort(),
      items
        .filter((item) => !item.loaded)
        .map((item) => item.id)
        .sort(),
    );
  }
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
  const back = form(picker, "cancel-new-session");
  const cancelled = await submit(back);
  assertRenewedOffer(results, cancelled);
  assert.deepEqual(await submit(back), cancelled);
  pending.resolve(snapshot([tool]));
  assert.deepEqual(await first, cancelled);
  assert.deepEqual(await second, cancelled);
  assert.equal(reads, 1);
  assert.deepEqual(requests, []);
  assert.deepEqual(renderUpdate(picker.currentView()), cancelled);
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

test("repeated equivalent observations keep one confirmation and one delivery", async () => {
  const read = Promise.withResolvers();
  let reads = 0;
  const { picker, open, submit, requests } = await setup(
    snapshot([skill, tool]),
    () => {
      reads++;
      return read.promise;
    },
  );
  const review = await open();
  const confirm = form(picker, "request-new-session");
  const first = submit(confirm);
  for (let i = 0; i < 3; i++) {
    const observed = picker.receiveSnapshot(
      snapshot([
        { ...tool },
        { ...skill, id: "loaded", loaded: true },
        { ...skill },
      ]),
    );
    assert.deepEqual(observed, review);
  }
  const second = submit(confirm);
  read.resolve(snapshot([skill, tool]));
  const result = await first;
  assert.deepEqual(await second, result);
  assert.match(result.announcement, /New session requested/);
  assert.equal(reads, 1);
  assert.equal(requests.length, 1);
});

test("a stale late read conflicting with a push requires a fresh confirmation", async () => {
  const read = Promise.withResolvers();
  let reads = 0;
  const { picker, open, submit, requests } = await setup(
    snapshot([skill]),
    () => (++reads === 1 ? read.promise : snapshot([skill])),
  );
  await open();
  const old = form(picker, "request-new-session");
  const confirmation = submit(old);
  picker.receiveSnapshot(snapshot([{ ...skill }]));
  read.resolve(snapshot([tool]));
  const result = await confirmation;
  assert.match(result.main, /Layout &lt;guide&gt;/);
  assert.doesNotMatch(result.main, /Check links/);
  assert.match(result.announcement, /try again/i);
  assert.deepEqual(requests, []);
  assert.deepEqual(await submit(old), result);
  assert.equal(reads, 1);
  const retried = await submit(form(picker, "request-new-session"));
  assert.match(retried.announcement, /New session requested/);
  assert.equal(reads, 2);
  assert.deepEqual(
    requests.map(({ retained }) => retained.map((item) => item.id)),
    [["guide"]],
  );
});

for (const [change, latest] of [
  ["a reload", snapshot([{ ...skill, loaded: true }])],
  [
    "support ending",
    {
      items: [skill],
      newSession: { supported: false, reason: "Session unavailable" },
    },
  ],
]) {
  test(`a read sampling ${change} after an identical push stops delivery`, async () => {
    const ready = Promise.withResolvers();
    let live = snapshot([skill]);
    const { picker, open, submit, requests } = await setup(live, async () => {
      await ready.promise;
      return live;
    });
    await open();
    const confirmation = submit(form(picker, "request-new-session"));
    picker.receiveSnapshot(live);
    live = latest;
    ready.resolve();
    const result = await confirmation;
    assert.deepEqual(requests, []);
    assert.match(result.announcement, /try again/i);
    const retried = await submit(form(picker, "request-new-session"));
    assert.doesNotMatch(retried.main, /value="(?:request-)?new-session"/);
    assert.match(
      retried.announcement,
      /no unloaded items|Session unavailable/i,
    );
    assert.deepEqual(requests, []);
  });
}

test("an unchanged observation keeps Back and refresh errors on the same review", async () => {
  const { picker, open, submit, requests } = await setup(
    snapshot([skill]),
    () => {
      throw new Error("unavailable");
    },
  );
  await open();
  const back = form(picker, "cancel-new-session");
  const failed = await submit(form(picker, "request-new-session"));
  assert.deepEqual(picker.receiveSnapshot(snapshot([skill])), failed);
  assert.match((await submit(back)).main, /pages &amp; links/);
  assert.deepEqual(requests, []);
});

test("changes to a reviewed row or support still cancel a pending confirmation", async () => {
  for (const changed of [
    snapshot([{ ...skill, id: "replacement" }]),
    snapshot([{ ...skill, kind: "tool" }]),
    snapshot([{ ...skill, name: "Renamed" }]),
    snapshot([{ ...skill, tokens: 31 }]),
    { items: [skill], newSession: { supported: false, reason: "Unavailable" } },
  ]) {
    const read = Promise.withResolvers();
    const { picker, open, submit, requests } = await setup(
      snapshot([skill]),
      () => read.promise,
    );
    await open();
    const confirm = form(picker, "request-new-session");
    const first = submit(confirm);
    picker.receiveSnapshot(snapshot([skill]));
    const latest = picker.receiveSnapshot(changed);
    if (changed.newSession.supported)
      assert.notDeepEqual(
        form(picker, "request-new-session").review,
        confirm.review,
      );
    else assert.match(latest.announcement, /Unavailable/);
    read.resolve(snapshot([skill]));
    assert.deepEqual(await first, latest);
    assert.deepEqual(await submit(confirm), latest);
    assert.deepEqual(requests, []);
  }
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

test("Back does not wait for a refresh superseded by an empty snapshot", async () => {
  const read = Promise.withResolvers();
  const { picker, open, submit, requests } = await setup(
    snapshot([skill]),
    () => read.promise,
  );
  await open();
  const back = form(picker, "cancel-new-session");
  const confirming = submit(form(picker, "request-new-session"));
  const latest = picker.receiveSnapshot(snapshot([]));
  assert.deepEqual(await submit(back), latest);
  read.resolve(snapshot([skill]));
  assert.deepEqual(await confirming, latest);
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

async function startDelivery() {
  const entered = Promise.withResolvers();
  const delivery = Promise.withResolvers();
  let calls = 0;
  const { picker, open, submit } = await setup(
    snapshot([skill]),
    undefined,
    () => {
      calls++;
      entered.resolve();
      return delivery.promise;
    },
  );
  await open();
  const confirm = form(picker, "request-new-session");
  const back = form(picker, "cancel-new-session");
  const first = submit(confirm);
  await entered.promise;
  return {
    picker,
    open,
    submit,
    confirm,
    back,
    first,
    delivery,
    calls: () => calls,
  };
}

for (const fails of [true, false]) {
  test(`a second Request arriving after delivery keeps the ${fails ? "failure" : "success"} across equivalent snapshots`, async () => {
    const delay = Promise.withResolvers();
    let calls = 0;
    const { picker, open, submit } = await setup(
      snapshot([skill]),
      undefined,
      () => {
        calls++;
        if (fails) throw new Error("not delivered");
      },
    );
    await open();
    let submissions = 0;
    const browser = pickerBrowser({
      ...picker,
      actions: {
        ...picker.actions,
        async "request-new-session"(values) {
          if (++submissions === 2) await delay.promise;
          return submit(values);
        },
      },
    });
    const confirm = form(picker, "request-new-session");
    const first = browser.submit(confirm);
    const second = browser.submit(confirm);
    await first;
    // The script ignores the first response because the second click is newer.
    assert.match(browser.main.innerHTML, /Request a new session/);
    picker.receiveSnapshot(snapshot([{ ...skill }]));
    const observed = picker.receiveSnapshot(
      snapshot([{ ...tool, loaded: true }, skill]),
    );
    delay.resolve();
    await second;

    const outcome = fails ? /could not confirm/i : /session requested/i;
    assert.match(browser.main.innerHTML, outcome);
    assert.match(browser.announcement.textContent, outcome);
    assert.equal(browser.main.innerHTML, observed.main);
    assert.equal(browser.announcement.textContent, observed.announcement);
    assert.equal(calls, 1);
  });

  test(`repeat confirmation and Back share the delayed ${fails ? "failure" : "success"} across snapshots`, async () => {
    for (const items of [undefined, [skill], [tool], []]) {
      const { picker, submit, confirm, back, first, delivery, calls } =
        await startDelivery();
      if (items) picker.receiveSnapshot(snapshot(items));
      const second = submit(confirm);
      const last = submit(back);
      if (fails) delivery.reject(new Error("not delivered"));
      else delivery.resolve();
      const result = await first;
      const message = fails ? /could not confirm/i : /session requested/i;
      assert.match(result.announcement, message);
      assert.match(result.main, message);
      if (items && !items.includes(skill))
        assert.doesNotMatch(result.main, /Layout/);
      if (items?.includes(tool)) assert.match(result.main, /Check links/);
      assert.deepEqual(await second, result);
      assert.deepEqual(await last, result);
      assert.deepEqual(await submit(confirm), result);
      assert.equal(calls(), 1);
    }
  });
}

test("a settled delivery notice follows the current support state until the reason changes", async () => {
  const { picker, first, delivery, submit, back } = await startDelivery();
  const unavailable = (reason) => ({
    items: [skill],
    newSession: { supported: false, reason },
  });
  picker.receiveSnapshot(unavailable("Offline"));
  delivery.reject(new Error("not delivered"));
  const result = await first;
  assert.match(result.announcement, /could not confirm/i);
  assert.deepEqual(picker.receiveSnapshot(unavailable("Offline")), result);
  assert.deepEqual(await submit(back), result);

  const changed = picker.receiveSnapshot(unavailable("Disabled"));
  assert.match(changed.announcement, /Disabled/);
  assert.doesNotMatch(
    changed.main + changed.announcement,
    /could not confirm/i,
  );
});

test("a fresh interaction or changed session supersedes a settled delivery notice", async () => {
  for (const change of [
    ({ picker }) =>
      picker.receiveSnapshot(snapshot([{ ...skill, tokens: 31 }])),
    ({ picker }) =>
      picker.receiveSnapshot({
        items: [skill],
        newSession: { supported: false, reason: "Unavailable" },
      }),
    ({ open }) => open(),
    ({ picker }) =>
      picker.actions.search({ action: ["search"], text: ["another"] }),
    ({ search }) =>
      search.actions.search({ action: ["search"], text: ["another"] }),
  ]) {
    const state = await setup();
    const { picker, open, submit } = state;
    await open();
    const confirm = form(picker, "request-new-session");
    const result = await submit(confirm);
    assert.match(result.announcement, /New session requested/);
    await change(state);
    const latest = await submit(confirm);
    assert.doesNotMatch(
      latest.main + latest.announcement,
      /New session requested/,
    );
    assert.equal(state.requests.length, 1);
  }
});

test("Back expires earlier search forms even when the results stay the same", async () => {
  const { picker, open, submit, queries } = await setup();
  const earlier = form(picker, "search");
  await open();
  const back = await submit(form(picker, "cancel-new-session"));
  assert.deepEqual(await submit({ ...earlier, text: ["earlier"] }), back);
  await submit({ ...form(picker, "search"), text: ["later"] });
  assert.deepEqual(queries, ["pages & links", "later"]);
});

test("a newer search or review supersedes the pending delivery notice", async () => {
  for (const newReview of [true, false]) {
    const { picker, open, submit, first, delivery } = await startDelivery();
    const latest = newReview
      ? await open()
      : await submit({ ...form(picker, "search"), text: ["another"] });
    if (!newReview) assert.match(latest.main, /name="text" value="another"/);
    delivery.reject(new Error("not delivered"));
    assert.deepEqual(await first, latest);
    assert.deepEqual(renderUpdate(picker.currentView()), latest);
  }
});

for (const fails of [false, true]) {
  test(`a delayed duplicate offer cannot hide delivery ${fails ? "failure" : "success"} or overwrite edits`, async () => {
    const delay = Promise.withResolvers();
    const delivery = Promise.withResolvers();
    let calls = 0;
    const { picker, submit } = await setup(snapshot([skill]), undefined, () => {
      calls++;
      return delivery.promise;
    });
    let first = true;
    const browser = pickerBrowser({
      ...picker,
      actions: {
        ...picker.actions,
        async "new-session"(values) {
          if (first) {
            first = false;
            await delay.promise;
          }
          return submit(values);
        },
      },
    });
    const offer = form(picker, "new-session");
    browser.input.value = "stale draft";
    const delayed = browser.submit(offer);
    browser.input.value = "current draft";
    await browser.submit(offer);
    const confirming = browser.submit(form(picker, "request-new-session"));
    await new Promise(setImmediate);
    assert.equal(calls, 1);
    delay.resolve();
    await new Promise(setImmediate);
    if (fails) delivery.reject(new Error("delivery failed"));
    else delivery.resolve();
    await Promise.all([delayed, confirming]);
    const outcome = fails ? /could not confirm/i : /session requested/i;
    assert.match(browser.main.innerHTML, outcome);
    assert.match(browser.announcement.textContent, outcome);
    assert.match(browser.main.innerHTML, /current draft/);
    assert.doesNotMatch(
      browser.main.innerHTML,
      /stale draft|Request a new session/,
    );
    assert.equal(calls, 1);
    assert.notDeepEqual(form(picker, "new-session").offer, offer.offer);
    assert.equal((await submit(offer)).main, browser.main.innerHTML);
  });
}

test("only one copy of an offer can open a review, even after Back", async () => {
  const { picker, submit, results } = await setup();
  const offer = editedOffer(picker, { result: false });
  for (const invalid of [undefined, ["old"], [...(offer.offer ?? []), "old"]]) {
    assert.deepEqual(await submit({ ...offer, offer: invalid }), results);
  }
  await submit(offer);
  const back = await submit(form(picker, "cancel-new-session"));
  assert.deepEqual(await submit({ ...offer, item: ["result"] }), back);
  assert.match(back.main, /No individual results selected/);
  assert.match(
    (await submit(form(picker, "new-session"))).main,
    /Request a new session/,
  );
});

async function setupPreviews(state = "results", onRequest = () => {}, partial) {
  const item = {
    id: "links",
    kind: "skill",
    name: "Link checker",
    provider: "Example",
    sources: ["saved"],
    trust: "Unknown",
    scores: [],
  };
  const belt = { ...item, id: "website", kind: "belt", name: "Website checks" };
  const rows = [item, belt];
  const previews = [];
  const targets = [];
  const search = createRetainedSessionSearch({
    search: (text) => ({
      text,
      rows,
      skipped: partial?.skipped ?? [],
      state: { state, text, rows, skipped: [], ...partial },
      skillsById: new Map([[item.id, item]]),
      beltsById: new Map([[belt.id, belt]]),
    }),
    resolveItems(target) {
      previews.push(target.kind);
      return {
        ok: true,
        value: {
          name: target.kind === "belt" ? belt.name : item.name,
          items: [{ ...item, tokens: 40 }],
        },
      };
    },
    previewScore: ({ target }) => {
      targets.push(target);
      return {
        score: calculateLoadScore({
          items: [{ kind: "skill", tokens: 40, loaded: true }],
          totalContext: 10000,
        }),
        estimate: false,
        personPresent: true,
      };
    },
  });
  const picker = createRetainedSessionRequestReview({
    search,
    initial: snapshot([skill]),
    readSnapshot: () => snapshot([skill]),
    onRequest,
  });
  const submit = (values) => picker.actions[values.action[0]](values);
  await submit({ action: ["search"], text: ["check websites"] });
  return { picker, search, submit, previews, targets };
}

for (const action of ["cancel-new-session", "request-new-session"]) {
  test(`${action} keeps the skipped-source selection warning separate from preview picks`, async () => {
    const partial = {
      skipped: [{ source: "beta", reason: "timeout", message: "Timed out" }],
      selectedIds: ["b1"],
    };
    let deliveries = 0;
    const { picker, search, submit, targets } = await setupPreviews(
      "results",
      () => {
        deliveries++;
      },
      partial,
    );
    const warning = /1 selected item could not be checked.*beta/;
    const original = renderUpdate(picker.currentView());
    assert.match(original.main, warning);
    assert.match(original.announcement, warning);

    for (const checked of [false, true, false]) {
      const browser = pickerBrowser(picker, { links: checked });
      await browser.submit(form(picker, "new-session"));
      await browser.submit(form(picker, action));
      assert.match(browser.main.innerHTML, warning);
      assert.match(browser.announcement.textContent, warning);
      assert.match(
        browser.main.innerHTML,
        checked
          ? /1 selected result: 1 skill/
          : /No individual results selected/,
      );
      assert.equal(
        /value="links"[^>]* checked/.test(browser.main.innerHTML),
        checked,
      );
      assert.deepEqual(search.currentSnapshot().state.selectedIds, ["b1"]);
      if (checked) {
        const { item } = editedOffer(picker, {});
        assert.deepEqual(item, ["links"]);
        const preview = await submit({ ...form(picker, "pick-items"), item });
        assert.match(preview.main, /Load score/);
        assert.deepEqual(
          targets.map((target) => target.ids),
          [["links"]],
        );
        const back = await submit(form(picker, "search-picker-back"));
        assert.match(back.main, warning);
        assert.match(back.announcement, warning);
      }
    }
    assert.equal(deliveries, action === "request-new-session" ? 3 : 0);
    partial.selectedIds = [];
    const next = await submit({ ...form(picker, "search"), text: ["new"] });
    assert.doesNotMatch(next.main + next.announcement, /could not be checked/);
  });
}

for (const action of ["search", "pick-items", "view-belt"]) {
  for (const fails of [false, true]) {
    test(`a pre-review ${action} arriving during delivery preserves the ${fails ? "failure" : "success"} notice`, async () => {
      const delay = Promise.withResolvers();
      const entered = Promise.withResolvers();
      const delivery = Promise.withResolvers();
      let calls = 0;
      const { picker, search, submit, previews } = await setupPreviews(
        "offline",
        () => {
          calls++;
          entered.resolve();
          return delivery.promise;
        },
      );
      const browser = pickerBrowser({
        ...picker,
        actions: {
          ...picker.actions,
          async [action](values) {
            await delay.promise;
            return submit(values);
          },
        },
      });
      const earlier = form(picker, action);
      if (action === "search") earlier.text = ["earlier"];
      if (action === "pick-items") earlier.item = ["links"];
      const revision = search.currentRevision().id;
      const delayed = browser.submit(earlier);
      browser.input.value = "current draft";
      await browser.submit(form(picker, "new-session"));
      const confirming = browser.submit(form(picker, "request-new-session"));
      await entered.promise;
      delay.resolve();
      await delayed;
      if (fails) delivery.reject(new Error("not delivered"));
      else delivery.resolve();
      await confirming;

      const outcome = fails ? /could not confirm/i : /session requested/i;
      assert.match(browser.announcement.textContent, outcome);
      assert.match(browser.main.innerHTML, outcome);
      assert.match(browser.main.innerHTML, /name="text" value="current draft"/);
      assert.equal(search.currentRevision().id, revision);
      assert.deepEqual(previews, []);
      assert.equal(calls, 1);
    });
  }
}

test("a delayed preview Back cannot erase a completed delivery notice", async () => {
  const { picker, submit } = await setupPreviews();
  await submit(form(picker, "view-belt"));
  const back = form(picker, "search-picker-back");
  await submit(back);
  await submit(form(picker, "new-session"));
  const result = await submit(form(picker, "request-new-session"));
  assert.match(result.announcement, /session requested/i);
  assert.deepEqual(await submit(back), result);
});

for (const checked of [false, true]) {
  test(`review saves a ${checked ? "new" : "cleared"} pick through a successful belt preview`, async () => {
    const { picker, search, submit, previews } = await setupPreviews(
      checked ? "offline" : "results",
    );
    if (!checked) {
      const preview = await submit({
        ...form(picker, "pick-items"),
        item: ["links"],
      });
      assert.match(preview.main, /Load score/);
      await submit(form(picker, "search-picker-back"));
    }
    await submit(editedOffer(picker, { links: checked }));
    const returned = await submit(
      form(picker, checked ? "request-new-session" : "cancel-new-session"),
    );
    const summary = checked
      ? /1 selected result: 1 skill/
      : /No individual results selected/;
    assert.match(returned.main, summary);
    assert.deepEqual(previews, checked ? [] : ["items"]);
    const preview = await submit(form(picker, "view-belt"));
    assert.match(preview.main, /Website checks.*Load score/);
    const back = await submit(form(picker, "search-picker-back"));
    assert.match(back.main, summary);
    assert.equal(/value="links"[^>]* checked/.test(back.main), checked);
    assert.match(renderUpdate(search.currentView()).main, summary);
    assert.match(await search.page(), summary);
    assert.deepEqual(previews, checked ? ["belt"] : ["items", "belt"]);
  });
}

for (const action of ["view-belt", "pick-items"]) {
  test(`an offer arriving while ${action} opens cannot put a review over the preview`, async () => {
    const { picker, submit } = await setupPreviews();
    const offer = form(picker, "new-session");
    const values = form(picker, action);
    if (action === "pick-items") values.item = ["links"];
    const preview = submit(values);
    const late = await submit(offer);
    assert.match(late.main, /Load score.*Back to search results/);
    assert.deepEqual(late, await preview);
  });

  test(`${action} score preview neither offers nor accepts a session review`, async () => {
    const { picker, submit } = await setupPreviews();
    const stale = form(picker, "new-session");
    const values = form(picker, action);
    if (action === "pick-items") values.item = ["links"];
    const preview = await submit(values);
    assert.match(preview.main, /Load score.*Back to search results/);
    assert.doesNotMatch(
      preview.main,
      /Start a new session|value="new-session"/,
    );
    assert.deepEqual(await submit(stale), preview);
    const back = await submit(form(picker, "search-picker-back"));
    assert.match(back.main, /check websites.*Start a new session/);
    assert.deepEqual(await submit(stale), back);
    assert.match(
      (await submit(form(picker, "new-session"))).main,
      /Back to search/,
    );
  });
}

test("only valid picks replace the saved selection on the shared controller", async () => {
  const { picker, search, submit } = await setupPreviews();
  await submit(editedOffer(picker, { links: true }));
  await submit(form(picker, "cancel-new-session"));
  for (const item of [["website"], ["links", "links"], ["missing"]]) {
    await submit({
      ...form(picker, "new-session"),
      selection: ["present"],
      item,
    });
    const back = await submit(form(picker, "cancel-new-session"));
    assert.match(back.main, /1 selected result: 1 skill/);
  }
  await search.actions["view-belt"](form(picker, "view-belt"));
  const back = await search.actions["search-picker-back"](
    form(picker, "search-picker-back"),
  );
  assert.match(back.main, /value="links"[^>]* checked/);
  const cleared = await search.actions["pick-items"]({
    action: ["pick-items"],
  });
  assert.match(cleared.main, /No individual results selected/);
  assert.doesNotMatch(cleared.main, /value="links"[^>]* checked/);
});
