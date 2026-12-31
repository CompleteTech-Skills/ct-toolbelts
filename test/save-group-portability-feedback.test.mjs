import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import { rebaseSaveReviewSelection } from "../packages/picker/src/save-review-selection-rebase.ts";
import { SAVE_SELECTION_GROUP_FIELD } from "../packages/picker/src/save-selection-keyboard-groups.ts";
import {
  applySaveGroupPortabilityFeedback,
  saveGroupPortabilityFeedbackView,
} from "../packages/picker/src/save-group-portability-feedback.ts";

function question() {
  const tool = (server, name, origin = {}) => ({
    ref: { kind: "tool", id: `${server}/${name}` },
    item: {
      kind: "tool",
      server,
      ...origin,
      tools: [{ name, fingerprint: `sha256:${"a".repeat(64)}` }],
    },
  });
  const candidates = [
    {
      ref: { kind: "skill", id: "alpha/find" },
      item: {
        kind: "skill",
        name: "audit",
        repo: "github.com/example/skills",
        path: "skills/audit",
        commit: "a".repeat(40),
      },
    },
    tool("alpha", "find"),
    tool("alpha", "list"),
    tool("beta", "find"),
    tool("public", "find", { package: "npm:@example/public@1.0.0" }),
    tool("public", "list", { package: "npm:@example/public@1.0.0" }),
    tool("remote", "find", { url: "https://example.org/tools" }),
  ];
  return buildSaveQuestion({
    candidates,
    events: [0, 1].map((i) => ({
      type: "use",
      item: candidates[i].ref,
      time: "2026-12-30T10:00:00.000Z",
      round: 1,
    })),
    job: "Audit tools",
    takenNames: [],
  });
}

function edit(q, instruction, state = {}, fields = {}) {
  const change = applySaveGroupPortabilityFeedback(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      [SAVE_SELECTION_GROUP_FIELD]: [instruction],
      ...fields,
    },
    state,
  );
  assert.ok(change);
  const update = renderUpdate(
    saveGroupPortabilityFeedbackView(q, change.state),
  );
  assert.equal(update.announcement, change.announcement);
  assert.ok(update.main.includes(change.announcement));
  return { ...change, html: update.main };
}

test("used defaults show a partial group and only its selected local tools", () => {
  const q = question();
  const { main, announcement } = renderUpdate(
    saveGroupPortabilityFeedbackView(q),
  );
  assert.match(main, /name="name" value="audit-tools"/);
  assert.deepEqual(
    [...main.matchAll(/name="selected" value="(\d+)" checked/g)].map(
      (m) => m[1],
    ),
    ["0", "1"],
  );
  assert.match(main, /alpha tools: 1 of 2 selected/);
  assert.match(main, /alpha: find</);
  assert.doesNotMatch(main, /beta: find|alpha: find, list/);
  assert.match(announcement, /2 of 7 items selected overall/);
  assert.match(announcement, /local only.*alpha/i);
  assert.doesNotMatch(announcement, /beta|public|remote/);
  assert.match(main, /value="server:alpha:select" formnovalidate/);
  assert.match(main, /value="server:alpha:clear" formnovalidate/);
  assert.deepEqual(
    [...main.matchAll(/name="choice" value="([^"]+)"/g)].map((m) => m[1]),
    ["save", "not-now", "never-in-project"],
  );
});

test("edits keep manual choices and name, and only the last local clear restores portability", () => {
  const q = question();
  const fields = { name: ["  My draft  "], selected: ["2", "4", "6"] };
  const snapshot = structuredClone({ q, fields });
  const both = edit(q, "server:beta:select", {}, fields);
  assert.match(both.announcement, /4 of 7 items selected overall/);
  assert.match(both.announcement, /local only.*alpha, beta/i);
  assert.doesNotMatch(both.announcement, /public|remote/);
  assert.match(both.html, /alpha: list</);
  assert.match(both.html, /beta: find</);
  assert.match(both.html, /public tools: 1 of 2 selected/);

  const one = edit(q, "server:alpha:clear", both.state);
  assert.equal(one.portabilityRestored, false);
  assert.match(one.announcement, /alpha tools: 0 of 2 selected/);
  assert.match(one.announcement, /3 of 7 items selected overall/);
  assert.match(one.announcement, /local only.*beta/i);
  assert.doesNotMatch(one.announcement, /restored|local only.*alpha/i);
  assert.doesNotMatch(one.html, /alpha: list</);

  const cleared = edit(q, "server:beta:clear", one.state);
  assert.equal(cleared.portabilityRestored, true);
  assert.match(cleared.announcement, /2 of 7 items selected overall/);
  assert.match(cleared.announcement, /portability restored/i);
  assert.doesNotMatch(cleared.html, /beta: find|local only/i);
  assert.equal(cleared.state.name, fields.name[0]);
  assert.match(cleared.html, /value="  My draft  "/);
  assert.deepEqual(cleared.state.selected, [q.items[4].ref, q.items[6].ref]);
  assert.deepEqual({ q, fields }, snapshot);

  const portable = edit(q, "server:public:select", cleared.state);
  assert.match(portable.announcement, /portable/i);
  assert.doesNotMatch(portable.announcement, /restored|local only/i);
  assert.equal(portable.portabilityRestored, false);
  assert.deepEqual(portable.state.selected, [
    q.items[4].ref,
    q.items[6].ref,
    q.items[5].ref,
  ]);
});

test("the same action and count announce changes between local servers and a portable namesake", () => {
  const q = question();
  const first = edit(q, "skills:select");
  const next = edit(q, "skills:select", first.state, { selected: ["3"] });
  const last = edit(q, "skills:select", next.state, { selected: ["4"] });
  for (const change of [first, next, last]) {
    assert.match(change.announcement, /2 of 7 items selected overall/);
  }
  assert.match(first.announcement, /local only.*alpha/i);
  assert.match(next.announcement, /local only.*beta/i);
  assert.doesNotMatch(next.announcement, /alpha/i);
  assert.match(last.announcement, /portable/i);
  assert.doesNotMatch(last.announcement, /local only|restored/i);
});

test("restoration uses the submitted checkboxes, including an empty form", () => {
  const q = question();
  const empty = edit(q, "server:alpha:clear", {}, { name: [""] });
  assert.deepEqual(empty.state.selected, []);
  assert.equal(empty.state.name, "");
  assert.equal(empty.portabilityRestored, false);
  assert.match(empty.announcement, /0 of 7 items selected overall/);
  assert.doesNotMatch(empty.html, /restored|still save this selection/i);

  const cleared = edit(q, "server:alpha:clear", empty.state, {
    selected: ["0", "2"],
  });
  assert.equal(cleared.portabilityRestored, true);
  assert.deepEqual(cleared.state.selected, [q.items[0].ref]);
  assert.match(cleared.announcement, /portability restored/i);
});

test("group editing ignores answers and invalid requests, and Not now never writes", async () => {
  const q = question();
  const edited = edit(q, "server:alpha:select");
  assert.match(edited.html, /alpha: find, list/);
  const snapshot = structuredClone(edited.state);
  const group = { [SAVE_SELECTION_GROUP_FIELD]: ["server:alpha:clear"] };
  for (const values of [
    {},
    { [SAVE_SELECTION_GROUP_FIELD]: ["server:missing:clear"] },
    { [SAVE_SELECTION_GROUP_FIELD]: ["skills:select", "skills:clear"] },
    { ...group, action: ["other"] },
    { ...group, choice: ["save"] },
    { choice: ["never-in-project"] },
    { choice: ["not-now"] },
  ]) {
    assert.equal(
      applySaveGroupPortabilityFeedback(q, values, edited.state),
      null,
    );
  }
  assert.deepEqual(edited.state, snapshot);
  let writes = 0;
  const cancelled = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      selected: ["0", "1", "2"],
    },
    async () => {
      writes++;
      throw new Error("Unexpected write");
    },
  );
  assert.equal(cancelled.result.status, "not-saved");
  assert.equal(writes, 0);
});

test("a manual replacement of equal size refreshes the previous group feedback", () => {
  const q = question();
  const edited = edit(q, "skills:select");
  const update = renderUpdate(
    saveGroupPortabilityFeedbackView(q, {
      ...edited.state,
      selected: [q.items[0].ref, q.items[4].ref],
    }),
  );
  assert.match(update.announcement, /2 of 7 items selected overall/);
  assert.match(update.announcement, /portable/i);
  assert.doesNotMatch(update.main, /local only/i);
});

for (const refresh of ["rebuilt", "updated in place"]) {
  test(`a question ${refresh} can remove the address of a selected tool`, () => {
    const q = question();
    const edited = edit(q, "server:remote:select", { selected: [] });
    assert.match(edited.announcement, /The selection is portable/);

    const refreshed = refresh === "rebuilt" ? question() : q;
    delete refreshed.items[6].item.url;
    const { main, announcement } = renderUpdate(
      saveGroupPortabilityFeedbackView(refreshed, edited.state),
    );
    assert.match(announcement, /1 of 7 items selected overall/);
    assert.match(announcement, /Local only\. No address for remote\./);
    assert.ok(main.includes(announcement));
    assert.match(main, /1 addressless local server is selected/);
    assert.doesNotMatch(main, /portable|restored/i);
  });
}

test("clearing the only selected local tool prompts for an item", () => {
  const cleared = edit(
    question(),
    "server:alpha:clear",
    {},
    { selected: ["1"] },
  );
  assert.equal(cleared.portabilityRestored, false);
  assert.match(
    cleared.announcement,
    /0 of 7 items selected overall\. Select at least one item to save\./,
  );
  assert.doesNotMatch(
    cleared.html,
    /portable|restored|local only|still save this selection/i,
  );
});

test("an empty draft prompts for an item even when a previous selection disappeared", () => {
  const q = question();
  const edited = edit(q, "server:remote:select", { selected: [] });
  const refreshed = question();
  refreshed.items.pop();
  for (const state of [{ selected: [] }, edited.state]) {
    const { main, announcement } = renderUpdate(
      saveGroupPortabilityFeedbackView(refreshed, state),
    );
    assert.match(
      announcement,
      /0 of 6 items selected overall\. Select at least one item to save\./,
    );
    assert.ok(main.includes(announcement));
    assert.doesNotMatch(
      main,
      /portable|restored|local only|still save this selection/i,
    );
  }
});

test("updated group counts invalidate feedback even when the overall count stays the same", () => {
  const q = question();
  const edited = edit(q, "server:alpha:clear");
  assert.match(edited.announcement, /1 used member is unchecked/);

  q.items[1].checked = false;
  const { main, announcement } = renderUpdate(
    saveGroupPortabilityFeedbackView(q, edited.state),
  );
  assert.match(
    main,
    /alpha tools: 0 of 2 selected; 0 used members are unchecked/,
  );
  assert.match(announcement, /1 of 7 items selected overall/);
  assert.doesNotMatch(announcement, /1 used member is unchecked/);
  assert.doesNotMatch(main, /1 used member is unchecked/);
});

test("rebasing after the last local server disappears drops its group warning", () => {
  const q = question();
  q.items = [q.items[0], q.items[4], q.items[5], q.items[3]];
  const edited = edit(
    q,
    "server:beta:select",
    {},
    { selected: ["0", "1", "2"] },
  );
  assert.match(
    edited.announcement,
    /4 of 4 items selected overall\. Local only/,
  );

  const refreshed = { ...q, items: q.items.slice(0, 3) };
  const rebased = rebaseSaveReviewSelection(q, edited.state, refreshed);
  const { main, announcement } = renderUpdate(
    saveGroupPortabilityFeedbackView(refreshed, rebased),
  );
  assert.equal(
    announcement,
    "3 of 3 items selected overall. The selection is portable.",
  );
  assert.ok(main.includes(announcement));
  assert.doesNotMatch(main, /4 of 4|local only|beta/i);
});

test("a name error stays separate from matching and refreshed group feedback", () => {
  const q = question();
  const edited = edit(q, "server:alpha:select", { name: "bad name" });
  const message = "Invalid belt name.";
  const state = { ...edited.state, message };
  const same = renderUpdate(saveGroupPortabilityFeedbackView(q, state));
  assert.equal(same.announcement, `${message} ${edited.announcement}`);
  assert.ok(same.main.includes(edited.announcement));
  assert.ok(same.main.includes(message));

  const changed = renderUpdate(
    saveGroupPortabilityFeedbackView(q, {
      ...state,
      selected: [q.items[0].ref],
    }),
  );
  assert.equal(
    changed.announcement,
    `${message} 1 of 7 items selected overall. The selection is portable.`,
  );
  assert.ok(changed.main.includes(message));
  assert.doesNotMatch(changed.main, /local only/i);

  const next = applySaveGroupPortabilityFeedback(
    q,
    {
      [SAVE_SELECTION_GROUP_FIELD]: ["server:alpha:clear"],
    },
    state,
  );
  assert.equal(next.state.message, message);
  assert.equal(
    renderUpdate(saveGroupPortabilityFeedbackView(q, next.state)).announcement,
    `${message} ${next.announcement}`,
  );
});

test("selecting incompatible versions and clearing the last local tool both require one origin", () => {
  const q = question();
  q.items[5].item.package = "npm:@example/public@2.0.0";
  const selected = edit(q, "server:public:select", { selected: [] });
  const cleared = edit(q, "server:beta:clear", selected.state, {
    selected: ["3", "4", "5"],
  });
  assert.equal(cleared.portabilityRestored, false);
  for (const change of [selected, cleared]) {
    assert.match(
      change.announcement,
      /2 of 7 items selected overall.*conflict.*public.*one origin/i,
    );
    assert.doesNotMatch(
      change.html,
      /portable|restored|still save this selection/i,
    );
  }

  const resolved = edit(q, "server:beta:clear", cleared.state, {
    selected: ["3", "4"],
  });
  assert.equal(resolved.portabilityRestored, true);
  assert.match(resolved.html, /still save this selection locally/i);
  assert.doesNotMatch(resolved.announcement, /conflict/i);
});

test("in-place origin conflicts replace cached feedback and keep missing addresses visible", () => {
  const q = question();
  const edited = edit(
    q,
    "server:public:select",
    {},
    { selected: ["0", "1", "2"] },
  );
  assert.match(edited.announcement, /Local only.*alpha/);
  q.items[2].item.url = "https://example.org/alpha";
  q.items[5].item.package = "npm:@example/public@2.0.0";
  const { main, announcement } = renderUpdate(
    saveGroupPortabilityFeedbackView(q, edited.state),
  );
  assert.match(announcement, /conflict.*alpha.*public.*one origin/i);
  assert.match(announcement, /No address for alpha/);
  assert.doesNotMatch(main, /still save this selection/i);
});

async function trySave(q, selected, name = q.suggestedName) {
  return submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [name],
      selected,
    },
    async (text) => {
      const parsed = readBelt(text, "local");
      return parsed.ok
        ? { status: "stored", entry: { id: "test" } }
        : { status: "invalid", problems: parsed.problems };
    },
  );
}

function assertBlocked(change, reason) {
  assert.equal(change.portabilityRestored, false);
  assert.match(change.announcement, reason);
  assert.doesNotMatch(
    change.html,
    /portable|restored|still save this selection/i,
  );
}

function sharedServerRef() {
  const q = question();
  const [, alpha, , beta, , , remote] = q.items;
  alpha.checked = false;
  alpha.ref.id = beta.ref.id = "find";
  beta.item.url = "https://example.org/beta";
  remote.ref.id = "other";
  q.items = [alpha, beta, remote];
  return q;
}

test("clearing unchecked alpha keeps the checked beta row with the same reference", async () => {
  const q = sharedServerRef();
  const fields = { name: ["my-draft"], selected: ["1", "2"] };
  const before = structuredClone({ q, fields });
  const change = edit(q, "server:alpha:clear", {}, fields);
  assert.deepEqual(change.state.selected, [q.items[1].ref, q.items[2].ref]);
  assert.equal(change.state.name, fields.name[0]);
  assertBlocked(change, /2 of 3 items selected overall.*refresh/i);
  assert.equal(change.impact.hasAddresslessTools, false);
  assert.doesNotMatch(change.html, /value="0" checked|No address for alpha/);
  assert.match(change.html, /value="1" checked/);
  assert.match(change.html, /value="2" checked/);
  assert.match(change.html, /beta tools: 1 of 1 selected/);
  assert.match(
    (await trySave(q, fields.selected)).view.announcement,
    /refresh/i,
  );
  assert.deepEqual({ q, fields }, before);

  const next = edit(q, "server:remote:clear", change.state);
  assertBlocked(next, /1 of 3 items selected overall.*refresh/i);
  assert.doesNotMatch(next.html, /value="0" checked/);
  assert.match(next.html, /value="1" checked/);
});

test("selecting alpha does not check beta through a shared reference", () => {
  const q = sharedServerRef();
  const change = edit(q, "server:alpha:select", { selected: [] });
  assertBlocked(change, /1 of 3 items selected overall.*refresh/i);
  assert.deepEqual(change.group.refs, [q.items[0].ref]);
  assert.match(change.html, /value="0" checked/);
  assert.doesNotMatch(change.html, /value="1" checked/);
  assert.match(change.announcement, /No address for alpha/);
});

for (const [field, index, modify] of [
  ["URL", 6, (item) => (item.url = "https://example.org/v2")],
  ["package", 4, (item) => (item.package = "npm:@example/public@2.0.0")],
  ["commit", 0, (item) => (item.commit = "b".repeat(40))],
  [
    "fingerprint",
    4,
    (item) => (item.tools[0].fingerprint = `sha256:${"b".repeat(64)}`),
  ],
]) {
  test(`a conflicting ${field} under one reference requires a refresh even with one checkbox`, async () => {
    const q = question();
    const first = q.items[index];
    const second = structuredClone(first);
    modify(second.item);
    q.items = [first, second];
    const group =
      first.item.kind === "skill" ? "skills" : `server:${first.item.server}`;
    const change = edit(q, `${group}:select`, { selected: [] });
    assertBlocked(change, /conflicting candidates.*refresh/i);
    assert.doesNotMatch(change.announcement, /choose one (origin|revision)/i);
    for (const i of [0, 1]) {
      const failed = await trySave(q, [String(i)]);
      assert.match(
        failed.view.announcement,
        /conflicting candidates.*refresh/i,
      );
      const update = renderUpdate(
        saveGroupPortabilityFeedbackView(q, {
          selected: [q.items[i].ref],
        }),
      );
      assert.match(update.announcement, /conflicting candidates.*refresh/i);
      assert.doesNotMatch(
        update.main,
        /(?:choose|only) one (origin|revision)/i,
      );
    }
  });
}

test("one reference can still expand to compatible tools at the same origin", async () => {
  const q = question();
  q.items = q.items.slice(4, 6);
  q.items[1].ref.id = q.items[0].ref.id;
  assert.equal((await trySave(q, ["0"])).result.status, "saved");
  const change = edit(q, "server:public:select");
  assert.match(change.announcement, /2 of 2 items selected overall.*portable/i);
  assert.doesNotMatch(change.html, /refresh/i);
});

test("a selected reference that becomes ambiguous in place still needs review", () => {
  const q = question();
  q.items = q.items.slice(4, 6);
  q.items[1].ref.id = q.items[0].ref.id;
  const change = edit(q, "server:public:select");
  q.items[1].item.package = "npm:@example/public@2.0.0";
  const update = renderUpdate(
    saveGroupPortabilityFeedbackView(q, change.state),
  );
  assert.match(update.announcement, /2 of 2 items selected overall.*refresh/i);
  assert.doesNotMatch(update.main, /portable|still save this selection/i);
});

test("conflicting fingerprints in one checkbox cannot be fixed by choosing a revision", async () => {
  const q = question();
  q.items = [q.items[6]];
  q.items[0].item.tools.push({
    name: "find",
    fingerprint: `sha256:${"b".repeat(64)}`,
  });
  assert.deepEqual((await trySave(q, ["0"])).result.problems, [
    "Conflict: remote/find",
  ]);
  const change = edit(q, "server:remote:select");
  assertBlocked(change, /conflicting revisions.*refresh/i);
  assert.doesNotMatch(change.html, /choose one revision/i);
});

for (const kind of ["skill", "tool"]) {
  test(`a conflicting ${kind} revision blocks restoration until one revision is removed`, async () => {
    const q = question();
    const row = q.items[kind === "skill" ? 0 : 4];
    const other = structuredClone(row);
    other.ref.id += "-other";
    if (kind === "skill") other.item.commit = "b".repeat(40);
    else other.item.tools[0].fingerprint = `sha256:${"b".repeat(64)}`;
    q.items = [row, other, q.items[1]];
    const failed = await trySave(q, ["0", "1"]);
    assert.deepEqual(failed.result.problems, [`Conflict: ${row.label}`]);

    const blocked = edit(
      q,
      "server:alpha:clear",
      {},
      { selected: ["0", "1", "2"] },
    );
    assertBlocked(blocked, /revision conflict/i);
    assert.ok(blocked.announcement.includes(row.label));
    assert.doesNotMatch(blocked.announcement, /origin conflict/i);

    const resolved = edit(
      q,
      "server:alpha:clear",
      {
        ...blocked.state,
        message: failed.view.announcement,
      },
      { selected: ["0", "2"] },
    );
    assert.equal(resolved.portabilityRestored, true);
    assert.doesNotMatch(resolved.html, /conflict/i);
    assert.match(resolved.html, /still save this selection locally/i);
  });
}

test("changing a selected revision in place invalidates cached restoration alongside an origin conflict", () => {
  const q = question();
  const other = structuredClone(q.items[0]);
  other.ref.id = "other";
  q.items.push(other);
  const restored = edit(
    q,
    "server:alpha:clear",
    {},
    { selected: ["0", "1", "4", "5", "7"] },
  );
  assert.equal(restored.portabilityRestored, true);
  other.item.commit = "b".repeat(40);
  q.items[5].item.package = "npm:@example/public@2.0.0";
  const update = renderUpdate(
    saveGroupPortabilityFeedbackView(q, restored.state),
  );
  assert.match(update.announcement, /origin conflict for public/i);
  assert.match(update.announcement, /revision conflict for audit/i);
  assert.doesNotMatch(
    update.main,
    /portable|restored|still save this selection/i,
  );
});

test("a single reference pointing to different skill paths cannot be saved", async () => {
  const q = question();
  const other = structuredClone(q.items[0]);
  other.item.path = "skills/other";
  q.items.push(other);
  const failed = await trySave(q, ["0"]);
  assert.match(failed.view.announcement, /conflicting candidates/);
  assertBlocked(edit(q, "server:alpha:clear"), /conflicting candidates/i);
});

for (const [origin, field, reason] of [
  [
    { url: "http://example.org/tools" },
    "items[0].url",
    /invalid.*url.*remote/i,
  ],
  [
    { package: "npm:docs@latest" },
    "items[0].package",
    /invalid.*package.*remote/i,
  ],
  [
    { url: "https://example.org/tools", package: "npm:docs@1.0.0" },
    "items[0]",
    /invalid.*origin.*remote/i,
  ],
]) {
  test(`an invalid origin at ${field} differs from an omitted address`, async () => {
    const q = question();
    const remote = q.items[6].item;
    delete remote.url;
    Object.assign(remote, origin);
    const failed = await trySave(q, ["6"]);
    assert.equal(failed.result.problems[0].field, field);
    const mixed = edit(q, "server:remote:select");
    assertBlocked(mixed, reason);
    assert.match(mixed.announcement, /No address for alpha\./);
    const cleared = edit(q, "server:alpha:clear", mixed.state);
    assertBlocked(cleared, reason);
    assert.doesNotMatch(cleared.announcement, /no address|local only/i);

    const resolved = edit(q, "server:remote:clear", {
      ...cleared.state,
      message: failed.view.announcement,
    });
    assert.match(resolved.announcement, /selection is portable/i);
    assert.match(resolved.html, /still save this selection locally/i);
  });
}

for (const kind of ["skill", "tool"]) {
  test(`the ${kind} limit applies to merged entries at 50 and 51`, async () => {
    const q = question();
    const local = q.items[1];
    const template = q.items[kind === "skill" ? 0 : 4];
    q.items = Array.from({ length: 51 }, (_, i) => {
      const row = structuredClone(template);
      row.ref.id = String(i);
      if (kind === "skill") row.item.path = `skills/audit-${i}`;
      else row.item.tools[0].name = `find-${i}`;
      return row;
    });
    const duplicate = structuredClone(q.items[0]);
    duplicate.ref.id = "duplicate";
    q.items.push(duplicate, local);
    const fifty = [...Array.from({ length: 50 }, (_, i) => String(i)), "51"];
    const fiftyOne = [...fifty, "50"];
    assert.equal((await trySave(q, fifty)).result.status, "saved");
    const failed = await trySave(q, fiftyOne);
    assert.equal(
      failed.result.problems[0].field,
      kind === "skill" ? "items" : "items[0].tools",
    );
    const allowed = edit(
      q,
      "server:alpha:clear",
      {},
      { selected: [...fifty, "52"] },
    );
    assert.equal(allowed.portabilityRestored, true);
    assert.match(allowed.html, /still save this selection locally/i);
    const blocked = edit(q, "server:alpha:clear", allowed.state, {
      selected: [...fiftyOne, "52"],
    });
    assertBlocked(
      blocked,
      kind === "skill" ? /belt.*50 entries/i : /public.*50 tools/i,
    );
  });
}

for (const name of ["valid", "bad name"]) {
  test(`rebasing an empty Save onto a used tool rechecks selection errors for "${name}"`, async () => {
    const q = question();
    const remote = q.items[6];
    q.items = [q.items[4]];
    const failed = await trySave(q, [], name);
    assert.match(failed.view.announcement, /Select at least one item/);
    const draft = { name, selected: [], message: failed.view.announcement };
    const empty = renderUpdate(saveGroupPortabilityFeedbackView(q, draft));

    const refreshed = {
      ...q,
      items: [...q.items, { ...remote, checked: true }],
    };
    const rebased = rebaseSaveReviewSelection(q, draft, refreshed);
    const update = renderUpdate(
      saveGroupPortabilityFeedbackView(refreshed, rebased),
    );
    for (const text of [update.main, update.announcement]) {
      assert.match(
        text,
        /1 of 2 items selected overall\. The selection is portable\./,
      );
      assert.doesNotMatch(text, /Select at least one item/);
      assert.equal(text.includes("Invalid belt name."), name === "bad name");
    }
    assert.equal(
      empty.announcement.match(/Select at least one item/g)?.length,
      1,
    );
    assert.equal(
      (await trySave(refreshed, ["1"], name)).result.status,
      name === "valid" ? "saved" : "invalid",
    );
  });

  test(`selecting skills after an empty Save keeps only current errors for "${name}"`, async () => {
    const q = question();
    q.items = [q.items[0]];
    const failed = await trySave(q, [], name);
    assert.match(failed.view.announcement, /Select at least one item/);
    const change = applySaveGroupPortabilityFeedback(
      q,
      {
        [SAVE_SELECTION_GROUP_FIELD]: ["skills:select"],
      },
      { name, selected: [], message: failed.view.announcement },
    );
    const update = renderUpdate(
      saveGroupPortabilityFeedbackView(q, change.state),
    );
    assert.match(update.announcement, /1 of 1 items selected overall/);
    for (const text of [update.main, update.announcement]) {
      assert.doesNotMatch(text, /Select at least one item/);
      assert.equal(text.includes("Invalid belt name."), name === "bad name");
    }
    assert.equal(
      (await trySave(q, ["0"], name)).result.status,
      name === "valid" ? "saved" : "invalid",
    );
  });
}

test("rendering a corrected draft drops both obsolete errors from a failed Save", async () => {
  const q = question();
  const failed = await trySave(q, [], "bad name");
  assert.match(
    failed.view.announcement,
    /Invalid belt name.*Select at least one item/,
  );
  const update = renderUpdate(
    saveGroupPortabilityFeedbackView(q, {
      name: "corrected",
      selected: [q.items[0].ref],
      message: failed.view.announcement,
    }),
  );
  assert.equal(
    update.announcement,
    "1 of 7 items selected overall. The selection is portable.",
  );
  assert.doesNotMatch(
    update.main,
    /Invalid belt name|Select at least one item/,
  );
});

test("rebasing and editing preserve a write failure and a name conflict for the unchanged suggestion", async () => {
  const q = question();
  for (const put of [
    async () => {
      throw new Error("Write failed");
    },
    async () => ({ status: "exists" }),
  ]) {
    const failed = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        selected: ["0"],
      },
      put,
    );
    const refreshed = question();
    const rebased = rebaseSaveReviewSelection(
      q,
      {
        selected: [q.items[0].ref],
        message: failed.view.announcement,
      },
      refreshed,
    );
    const review = renderUpdate(
      saveGroupPortabilityFeedbackView(refreshed, rebased),
    );
    assert.ok(review.announcement.includes(failed.view.announcement));
    assert.ok(review.main.includes(failed.view.announcement));
    const change = applySaveGroupPortabilityFeedback(
      q,
      {
        [SAVE_SELECTION_GROUP_FIELD]: ["server:alpha:select"],
        name: [q.suggestedName],
        selected: ["0"],
      },
      { selected: [q.items[0].ref], message: failed.view.announcement },
    );
    const update = renderUpdate(
      saveGroupPortabilityFeedbackView(q, change.state),
    );
    assert.ok(update.announcement.includes(failed.view.announcement));
    assert.ok(update.main.includes(failed.view.announcement));
    if (failed.result.status === "name-taken") {
      const renamed = edit(q, "server:alpha:clear", change.state, {
        name: ["new-name"],
        selected: ["0", "1"],
      });
      assert.doesNotMatch(renamed.html, /already taken/);
    }
  }
});
