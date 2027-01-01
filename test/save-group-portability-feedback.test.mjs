import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeBeltItems } from "../packages/core/src/merge-belt-items.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import {
  PICKER_SCRIPT,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionAnswer,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import { previewSaveRebaseFileDifference } from "../packages/picker/src/save-rebase-file-difference.ts";
import {
  rebaseSaveReviewSelection,
  saveReviewSelectionRebaseView,
} from "../packages/picker/src/save-review-selection-rebase.ts";
import { submitSaveQuestionWithVersionReview } from "../packages/picker/src/save-review-version-binding.ts";
import { applySaveSelectionMixedGroupState } from "../packages/picker/src/save-selection-mixed-group-state.ts";
import { SAVE_SELECTION_GROUP_FIELD } from "../packages/picker/src/save-selection-keyboard-groups.ts";
import {
  applySaveGroupPortabilityFeedback,
  saveGroupPortabilityFeedbackView,
} from "../packages/picker/src/save-group-portability-feedback.ts";

function question(takenNames = []) {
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
    takenNames,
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

for (const inPlace of [false, true]) {
  test(`a posted group edit cannot check a replacement on a ${inPlace ? "mutated" : "rebuilt"} question`, async () => {
    const shown = sharedServerRef();
    const [alpha, beta, remote] = shown.items;
    shown.items = [alpha, remote];
    const before = edit(shown, "server:remote:select", {}, { selected: ["0"] });
    const posted = { name: ["typed"], selected: checkedIndexes(before.html) };
    assert.deepEqual(posted.selected, ["0", "1"]);

    const latest = inPlace ? shown : structuredClone(shown);
    Object.assign(latest.items[0].item, beta.item);
    latest.items[0].label = beta.label;
    latest.items[0].checked = true;
    assert.deepEqual(interactiveReview(latest, before.state).selected(), ["1"]);
    const after = edit(latest, "server:remote:clear", before.state, posted);
    const selected = checkedIndexes(after.html);
    assert.deepEqual(selected, []);
    assert.equal(after.state.name, "typed");
    assert.equal(after.portabilityRestored, false);
    assert.match(
      after.announcement,
      /0 of 2.*Select at least one.*fresh review/i,
    );
    assert.doesNotMatch(after.announcement, /portable|restored/i);
    assert.equal((await trySave(latest, selected)).result.status, "invalid");
  });
}

test("posted manual changes follow the shown rows across a reorder and a new group member", async () => {
  const shown = question();
  shown.items = [shown.items[1], shown.items[4], shown.items[6]];
  const { state } = edit(shown, "server:remote:select");
  const [alpha, other, remote] = structuredClone(shown.items);
  const next = { ...shown, items: [remote, question().items[2], other, alpha] };
  // Check public and uncheck remote before selecting all the shown alpha tools.
  const result = edit(next, "server:alpha:select", structuredClone(state), {
    name: ["manual"],
    selected: ["1"],
  });
  const selected = checkedIndexes(result.html);
  assert.deepEqual(selected, ["2", "3"]);
  assert.deepEqual(await savedItems(next, selected), [other.item, alpha.item]);
  assert.equal(result.selectedCount, 1);
  assert.equal(result.totalCount, 2);
  assert.match(
    result.announcement,
    /alpha tools: 1 of 2 selected.*2 of 4.*No address for alpha/,
  );
});

test("the first form and a live refresh bind identical posts to their own row lists", async () => {
  const q = sharedServerRef();
  const [alpha, beta, remote] = q.items;
  q.items = [alpha, remote];
  const first = saveGroupPortabilityFeedbackView(q);
  const post = (view) => {
    const review = interactiveReview(q, {}, view);
    review.check(0, true);
    review.check(1, true);
    return {
      ...Object.fromEntries(
        review.root
          .querySelectorAll('input[type="hidden"]')
          .map(({ name, value }) => [name, [value]]),
      ),
      name: ["typed"],
      selected: review.selected(),
    };
  };
  const oldFields = post(first);
  q.items[0] = beta;
  const fresh = saveGroupPortabilityFeedbackView(q, first.state);
  const newFields = post(fresh);
  const stale = edit(q, "server:remote:clear", first.state, oldFields);
  assert.deepEqual(checkedIndexes(stale.html), []);
  const current = edit(q, "server:remote:clear", first.state, newFields);
  assert.deepEqual(checkedIndexes(current.html), ["0"]);
  assert.deepEqual(await savedItems(q, checkedIndexes(current.html)), [
    beta.item,
  ]);
  assert.equal(
    applySaveGroupPortabilityFeedback(
      q,
      {
        ...oldFields,
        [SAVE_SELECTION_GROUP_FIELD]: ["server:remote:clear"],
      },
      fresh.state,
    ),
    null,
  );
});

test("a posted Clear still clears its shown group when only use defaults change", () => {
  const shown = linkedTools();
  const { state } = edit(shown, "server:alpha:select");
  const next = structuredClone(shown);
  next.items[2].checked = true;
  for (const row of next.items.slice(0, 2)) row.checked = false;
  const after = edit(next, "server:remote:clear", state, {
    name: ["typed"],
    selected: ["0", "1"],
  });
  assert.deepEqual(checkedIndexes(after.html), []);
  assert.match(
    after.announcement,
    /remote tools: 0 of 1 selected.*1 used member is unchecked/,
  );
});

test("posted checks from a rebased form cannot select a new compatible sibling", () => {
  const shown = linkedTools();
  shown.items.splice(1, 1);
  const before = rebaseSaveReviewSelection(
    shown,
    { selected: shown.items.map((row) => row.ref) },
    shown,
  );
  const latest = linkedTools();
  const changed = edit(latest, "server:remote:clear", before, {
    name: ["draft"],
    selected: interactiveReview(shown, before).selected(),
  });
  assert.deepEqual(checkedIndexes(changed.html), []);
  assert.match(changed.announcement, /fresh review/i);
});

test("a rejected Save and the portability review agree on exact conflicting rows", async () => {
  const q = sharedServerRef();
  const values = {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    selected: ["1", "2"],
  };
  const retry = await trySave(q, values.selected);
  assert.equal(retry.result.status, "invalid");
  assert.deepEqual(
    checkedIndexes(renderUpdate(retry.view).main),
    values.selected,
  );
  const answer = saveQuestionAnswer(q, values);
  const review = interactiveReview(q, answer);
  assert.deepEqual(review.selected(), values.selected);
  assert.match(
    review.announcement.textContent,
    /2 of 3.*conflicting candidates/i,
  );
  assert.doesNotMatch(review.announcement.textContent, /No address for alpha/);
  const next = edit(q, "server:remote:clear", answer);
  assert.deepEqual(checkedIndexes(next.html), ["1"]);
});

test("the plain save form keeps exact answers separate and withholds detached conflicting refs", () => {
  const q = sharedServerRef();
  const answer = saveQuestionAnswer(q, {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    selected: ["1", "2"],
  });
  const checks = (state) =>
    checkedIndexes(renderUpdate(saveQuestionView(q, state)).main);
  assert.deepEqual(checks(answer), ["1", "2"]);
  assert.deepEqual(checks(structuredClone(answer)), ["2"]);
  q.items[0].ref = q.items[1].ref;
  assert.deepEqual(checks(answer), ["2"]);
});

test("a new answer supersedes the snapshot for a different row with the same reference", () => {
  const q = sharedServerRef();
  const { state } = edit(q, "server:remote:select", {}, { selected: ["0"] });
  const answer = saveQuestionAnswer(q, {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    selected: ["1", "2"],
  });
  for (const old of [state, rebaseSaveReviewSelection(q, state, q)]) {
    const changed = { ...old, selected: answer.selected };
    const review = interactiveReview(q, changed);
    assert.deepEqual(review.selected(), ["1", "2"]);
    assert.doesNotMatch(
      review.announcement.textContent,
      /No address for alpha/,
    );
    const latest = structuredClone(q);
    latest.items.reverse();
    const rebase = rebaseSaveReviewSelection(q, changed, latest);
    assert.deepEqual(interactiveReview(latest, rebase).selected(), ["0", "1"]);
    assert.deepEqual(interactiveReview(q, old).selected(), ["0", "2"]);
  }
});

test("uncertain conflicting choices stay unchecked in the portability review", () => {
  const q = sharedServerRef();
  const old = edit(q, "server:remote:select", {}, { selected: ["0"] });
  const detached = structuredClone(old.state.selected);
  for (const state of [{}, old.state]) {
    const review = interactiveReview(q, { ...state, selected: detached });
    assert.deepEqual(review.selected(), ["2"]);
    assert.match(review.announcement.textContent, /fresh review/i);
    assert.doesNotMatch(
      review.announcement.textContent,
      /No address for alpha/,
    );
  }
  q.items[1].ref = q.items[0].ref;
  const review = interactiveReview(q, { selected: [q.items[1].ref] });
  assert.deepEqual(review.selected(), []);
  assert.match(review.announcement.textContent, /fresh review/i);
});

for (const chosen of ["0", "1"]) {
  test(`a stale Save carries only the posted row ${chosen} of a shared reference into the next Save`, async () => {
    const shown = sharedServerRef();
    const latest = sharedServerRef();
    latest.items.shift();
    const writes = [];
    const put = async (text) => {
      writes.push(JSON.parse(text));
      return { status: "stored", entry: { id: "test" } };
    };
    const values = {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["my-draft"],
      selected: [chosen, "2"],
    };
    const first = await submitSaveQuestionWithVersionReview(
      shown,
      values,
      latest,
      put,
    );
    assert.equal(first.status, "review-required");
    assert.deepEqual(writes, []);
    const selected = checkedIndexes(renderUpdate(first.view).main);
    assert.deepEqual(selected, chosen === "0" ? ["1"] : ["0", "1"]);
    assert.equal(first.rebase.removed[0].wasSelected, chosen === "0");
    const second = await submitSaveQuestionWithVersionReview(
      latest,
      { ...values, name: [first.rebase.name], selected },
      latest,
      put,
    );
    assert.equal(second.submission.result.status, "saved");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].name, "my-draft");
    assert.deepEqual(
      writes[0].items,
      selected.map((index) => latest.items[index].item),
    );
  });
}

test("a detached shared reference without a row snapshot stays unchecked even if the survivor is now used", () => {
  const shown = sharedServerRef();
  const latest = sharedServerRef();
  latest.items.shift();
  latest.items[0].checked = true;
  const draft = {
    selected: structuredClone([shown.items[0].ref, shown.items[2].ref]),
  };
  const rebase = rebaseSaveReviewSelection(shown, draft, latest);
  assert.equal(rebase.needsFreshReview, true);
  assert.deepEqual(rebase.selected, [latest.items[1].ref]);
  assert.deepEqual(
    checkedIndexes(renderUpdate(saveReviewSelectionRebaseView(rebase)).main),
    ["1"],
  );
  assert.deepEqual(interactiveReview(latest, rebase).selected(), ["1"]);
});

test("retrying a rejected Save cannot introduce an unchecked sibling before a refresh", async () => {
  const shown = sharedServerRef();
  const retry = await trySave(shown, ["0", "2"]);
  assert.equal(retry.result.status, "invalid");
  const review = interactiveReview(shown, {}, retry.view);
  assert.deepEqual(review.selected(), ["0", "2"]);
  assert.equal(
    review.root.querySelector('[data-save-attribution-item="1"]').hidden,
    true,
  );
  const latest = sharedServerRef();
  latest.items.shift();
  const first = await submitSaveQuestionWithVersionReview(
    shown,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      selected: review.selected(),
    },
    latest,
    assert.fail,
  );
  assert.deepEqual(checkedIndexes(renderUpdate(first.view).main), ["1"]);
});

test("rebasing after an in-place replacement does not let a new use default bypass the saved identity", () => {
  const shown = sharedServerRef();
  shown.items.splice(1, 1);
  const { state } = edit(
    shown,
    "server:remote:select",
    {},
    { selected: ["0"] },
  );
  shown.items[0] = sharedServerRef().items[1];
  const latest = structuredClone(shown);
  latest.items[0].checked = true;
  const rebase = rebaseSaveReviewSelection(shown, state, latest);
  assert.deepEqual(rebase.selected, [latest.items[1].ref]);
  assert.equal(rebase.needsFreshReview, true);
});

for (const [change, index, replace] of [
  [
    "server",
    1,
    (item) => {
      item.server = "beta";
      item.url = "https://example.org/beta";
    },
  ],
  [
    "tool name",
    1,
    (item) => {
      item.tools[0].name = "list";
    },
  ],
  [
    "skill repository",
    0,
    (item) => {
      item.repo = "github.com/example/other";
    },
  ],
  [
    "skill path",
    0,
    (item) => {
      item.path = "skills/other";
    },
  ],
]) {
  test(`changing the only candidate's ${change} cannot transfer its check through a group edit`, async () => {
    const q = question();
    q.items = [q.items[index], q.items[6]];
    const { state } = edit(
      q,
      "server:remote:select",
      {},
      { name: ["typed"], selected: ["0"] },
    );
    for (const latest of [structuredClone(q), q]) {
      replace(latest.items[0].item);
      const review = interactiveReview(latest, structuredClone(state));
      assert.deepEqual(review.selected(), ["1"]);
      assert.match(review.announcement.textContent, /1 of 2.*fresh review/i);
      assert.deepEqual(await savedItems(latest, review.selected()), [
        latest.items[1].item,
      ]);
      const cleared = edit(latest, "server:remote:clear", state);
      assert.deepEqual(checkedIndexes(cleared.html), []);
      assert.equal(cleared.state.name, "typed");
      assert.equal((await trySave(latest, [])).result.status, "invalid");
      review.check(0, true);
      assert.deepEqual(
        await savedItems(latest, review.selected()),
        latest.items.map((row) => row.item),
      );
    }
  });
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

test("a delayed group edit records manual changes made outside its group", () => {
  const q = question();
  q.items.forEach((row) => (row.checked = false));
  const alpha = edit(q, "server:alpha:select", {}, { selected: [] });
  // The rendered form is the source of truth for the next posted indexes.
  const rendered = saveGroupPortabilityFeedbackView(q, alpha.state);
  const state = rendered.state;
  q.items[1].checked = true; // a new use arrives before the post is handled
  const next = edit(q, "server:remote:select", state, {
    name: ["draft"],
    selected: ["3"], // manually swap alpha for HTTPS beta
  });
  assert.deepEqual(checkedIndexes(next.html), ["3", "6"]);
});

test("an incoming Save answer keeps selected row definitions through refresh", async () => {
  const shown = sharedServerRef();
  const latest = structuredClone(shown);
  latest.items = [latest.items[1], latest.items[2]];
  const result = await submitSaveQuestionWithVersionReview(
    shown,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["draft"],
      selected: ["0", "2"],
    },
    latest,
    async () => {
      throw new Error("stale answers must not write");
    },
  );
  assert.equal(result.status, "review-required");
  const rendered = saveGroupPortabilityFeedbackView(latest, result.rebase);
  assert.deepEqual(checkedIndexes(renderUpdate(rendered).main), ["1"]);
  const clear = edit(latest, "server:remote:clear", rendered.state, {
    name: ["draft"],
    selected: ["1"],
  });
  assert.deepEqual(checkedIndexes(clear.html), []);
});

test("group review keeps an unrecognized library validation error visible", () => {
  const q = question();
  const change = applySaveGroupPortabilityFeedback(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      [SAVE_SELECTION_GROUP_FIELD]: ["server:alpha:select"],
      selected: ["0", "1"],
    },
    { message: "Draft rejected.", selected: [q.items[0].ref] },
  );
  assert.ok(change);
  const update = renderUpdate(
    saveGroupPortabilityFeedbackView(q, change.state),
  );
  assert.match(update.main, /Draft rejected\./);
  assert.match(update.announcement, /Draft rejected\./);
  assert.match(change.announcement, /Draft rejected\./);
});

test("restoration checks the posted name against the portable size limit", () => {
  const candidates = [];
  for (let server = 0; server < 20; server++) {
    const name = `remote-${String(server).padStart(2, "0")}`;
    for (let index = 0; index < 50; index++) {
      const toolName = `tool-${String(server).padStart(2, "0")}-${String(index).padStart(2, "2")}`;
      candidates.push({
        ref: { kind: "tool", id: `${name}/${toolName}` },
        item: {
          kind: "tool",
          server: name,
          url: `https://example.org/${"a".repeat(2000)}`,
          tools: [
            {
              name: toolName + "x".repeat(128 - toolName.length),
              fingerprint: `sha256:${"a".repeat(64)}`,
            },
          ],
        },
      });
    }
  }
  candidates.push({
    ref: { kind: "tool", id: "local/tool" },
    item: {
      kind: "tool",
      server: "local",
      tools: [{ name: "tool", fingerprint: `sha256:${"b".repeat(64)}` }],
    },
  });
  candidates.push({
    ref: { kind: "skill", id: "skill:metadata" },
    item: {
      kind: "skill",
      name: "metadata",
      repo: "github.com/example/metadata",
      path: "skills/metadata",
      commit: "c".repeat(40),
      found_on: [
        `https://example.org/${"a".repeat(2000)}`,
        `https://example.org/${"b".repeat(2000)}`,
      ],
    },
  });
  const selectedItems = () => [
    ...candidates.slice(0, 1000).map(({ item }) => item),
    candidates[1001].item,
  ];
  const portableText = (name) =>
    JSON.stringify(
      {
        format_version: 1,
        name,
        version: "1.0.0",
        items: mergeBeltItems([], selectedItems()).items,
      },
      null,
      2,
    );
  let excess = Buffer.byteLength(portableText("job")) - 262144;
  assert.ok(excess > 0, String(excess));
  while (excess > 0) {
    const shorten = Math.min(2000, Math.ceil(excess / 20));
    for (let server = 0; server < 20; server++) {
      for (let index = 0; index < 50; index++)
        candidates[server * 50 + index].item.url =
          `https://example.org/${"a".repeat(2000 - shorten)}`;
    }
    excess = Buffer.byteLength(portableText("job")) - 262144;
  }
  if (excess < 0) {
    for (let index = 0; index < 50; index++)
      candidates[index].item.url += "a".repeat(-excess);
  }
  assert.equal(Buffer.byteLength(portableText("job")), 262144);
  const q = buildSaveQuestion({
    candidates,
    events: [
      {
        type: "use",
        item: candidates[1000].ref,
        time: "2026-12-30T10:00:00.000Z",
        round: 1,
      },
    ],
    job: "job",
    takenNames: [],
  });
  q.suggestedName = "job";
  const rows = [
    ...q.items.map((_, index) => String(index)).slice(0, 1000),
    "1001",
  ];
  const change = applySaveGroupPortabilityFeedback(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      [SAVE_SELECTION_GROUP_FIELD]: ["server:local:clear"],
      name: ["jobs"],
      selected: rows,
    },
    { selected: q.items.map((row) => row.ref) },
  );
  assert.ok(change);
  assert.equal(change.portabilityRestored, false);
  assert.match(change.announcement, /262,145|256 KB|portable size|exceeds/i);
  assert.doesNotMatch(
    change.announcement,
    /Portability restored|selection is portable/i,
  );
});

function checkedIndexes(html) {
  return [...html.matchAll(/name="selected" value="(\d+)" checked/g)].map(
    (match) => match[1],
  );
}

for (const cleared of ["alpha", "beta"]) {
  test(`cleared ${cleared} stays unchecked across rebuilds, reordering and another group edit`, () => {
    const q = sharedServerRef();
    const { state } = edit(
      q,
      `server:${cleared}:clear`,
      {},
      {
        name: ["my-draft"],
        selected: ["0", "1", "2"],
      },
    );
    const rebuilt = sharedServerRef();
    rebuilt.items.reverse();
    const row = rebuilt.items[cleared === "alpha" ? 1 : 2];
    row.item = Object.fromEntries(Object.entries(row.item).reverse());
    const kept = cleared === "alpha" ? "1" : "2";
    for (const draft of [
      structuredClone(state),
      rebaseSaveReviewSelection(q, state, rebuilt),
    ]) {
      const update = renderUpdate(
        saveGroupPortabilityFeedbackView(rebuilt, draft),
      );
      assert.deepEqual(checkedIndexes(update.main), ["0", kept]);
      assert.match(
        update.announcement,
        /2 of 3 items selected overall.*refresh/i,
      );
      const next = edit(rebuilt, "server:remote:clear", draft);
      assert.deepEqual(checkedIndexes(next.html), [kept]);
      assert.equal(next.state.name, "my-draft");
    }
  });
}

test("a surviving candidate never inherits a removed candidate's check on render, edit or Save", async () => {
  const q = sharedServerRef();
  const { state } = edit(
    q,
    "server:beta:clear",
    {},
    { selected: ["0", "1", "2"] },
  );
  const rebuilt = sharedServerRef();
  rebuilt.items.shift();
  const update = renderUpdate(saveGroupPortabilityFeedbackView(rebuilt, state));
  const checked = checkedIndexes(update.main);
  assert.deepEqual(checked, ["1"]);
  assert.match(update.announcement, /1 of 2 items selected overall.*portable/i);
  let saved;
  await submitSaveQuestion(
    rebuilt,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      selected: checked,
    },
    async (text) => {
      saved = readBelt(text, "portable");
      return { status: "stored", entry: { id: "reviewed" } };
    },
  );
  assert.deepEqual(saved.belt.items, [rebuilt.items[1].item]);
  assert.deepEqual(
    edit(rebuilt, "server:remote:clear", state).state.selected,
    [],
  );
});

test("shared reference choices use a snapshot even after the original item is edited in place", () => {
  const q = sharedServerRef();
  const { state } = edit(
    q,
    "server:alpha:clear",
    {},
    { selected: ["0", "1", "2"] },
  );
  q.items[1].item.tools[0].fingerprint = `sha256:${"c".repeat(64)}`;
  const changed = renderUpdate(saveGroupPortabilityFeedbackView(q, state));
  assert.deepEqual(checkedIndexes(changed.main), ["2"]);
  const original = renderUpdate(
    saveGroupPortabilityFeedbackView(sharedServerRef(), state),
  );
  assert.deepEqual(checkedIndexes(original.main), ["1", "2"]);
});

test("a local candidate that survives a shared reference still gets its own server details", () => {
  const q = sharedServerRef();
  const { state } = edit(
    q,
    "server:beta:clear",
    {},
    { selected: ["0", "1", "2"] },
  );
  q.items.splice(1, 1);
  const next = edit(q, "server:remote:clear", state);
  assert.deepEqual(checkedIndexes(next.html), ["0"]);
  assert.match(next.html, /alpha: find</);
  const restored = renderUpdate(
    saveGroupPortabilityFeedbackView(sharedServerRef(), next.state),
  );
  assert.deepEqual(checkedIndexes(restored.main), ["0"]);
});

for (const name of [["my-draft"], ["first", "second"]]) {
  test(`an unavailable checkbox warns on retry with ${name.length} submitted name(s) until corrected`, async () => {
    const q = sharedServerRef();
    let writes = 0;
    const failed = await submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        selected: ["2", "3"],
        name,
      },
      async () => {
        writes++;
      },
    );
    assert.equal(writes, 0);
    assert.equal(failed.result.status, "invalid");
    const message = failed.view.announcement;
    assert.match(message, /invalid or unavailable.*nothing was saved/i);
    const retry = {
      selected: [q.items[2].ref],
      name: name.length === 1 ? name[0] : "",
      message,
    };
    const update = renderUpdate(saveGroupPortabilityFeedbackView(q, retry));
    assert.deepEqual(checkedIndexes(update.main), ["2"]);
    for (const text of [update.main, update.announcement]) {
      assert.ok(text.includes(message));
      assert.match(text, /1 of 3 items selected overall.*portable/i);
    }
    const corrected = edit(q, "server:remote:clear", retry, {
      name: ["my-draft"],
      selected: ["2"],
    });
    assert.doesNotMatch(
      corrected.html,
      /unavailable|nothing was saved|Only one belt name/,
    );
    assert.match(corrected.announcement, /Select at least one/);
    assert.equal((await trySave(q, ["2"], "my-draft")).result.status, "saved");
  });
}

test("a rejected suggestion follows only the name that Save rejected", async () => {
  const q = question();
  const put = async (text) =>
    JSON.parse(text).name === q.suggestedName
      ? { status: "exists" }
      : { status: "stored", entry: { id: "retry" } };
  const values = {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    selected: ["6"],
  };
  const failed = await submitSaveQuestion(q, values, put);
  assert.equal(failed.result.status, "name-taken");
  const draft = {
    selected: [q.items[6].ref],
    message: failed.view.announcement,
  };
  const same = rebaseSaveReviewSelection(q, draft, question());
  const unchanged = renderUpdate(
    saveGroupPortabilityFeedbackView(same.question, same),
  );
  assert.match(unchanged.announcement, /already taken/);
  assert.match(unchanged.main, /already taken/);

  const refreshed = question([q.suggestedName]);
  const rebased = rebaseSaveReviewSelection(same.question, same, refreshed);
  assert.equal(rebased.name, "audit-tools-2");
  const update = renderUpdate(
    saveGroupPortabilityFeedbackView(refreshed, rebased),
  );
  assert.match(update.main, /name="name" value="audit-tools-2"/);
  for (const text of [update.main, update.announcement])
    assert.doesNotMatch(text, /already taken/);
  const edited = edit(refreshed, "server:alpha:clear", rebased);
  assert.doesNotMatch(edited.html, /already taken/);
  const retried = await submitSaveQuestion(
    refreshed,
    { ...values, name: [rebased.name] },
    put,
  );
  assert.equal(retried.result.status, "saved");
});

test("a group edit preserves which name was taken if the suggestion later changes in place", () => {
  const q = question();
  const change = applySaveGroupPortabilityFeedback(
    q,
    {
      [SAVE_SELECTION_GROUP_FIELD]: ["server:alpha:clear"],
    },
    { message: "That belt name is already taken." },
  );
  q.suggestedName = "audit-tools-2";
  const updated = renderUpdate(
    saveGroupPortabilityFeedbackView(q, change.state),
  );
  assert.doesNotMatch(updated.main, /already taken/);
  assert.doesNotMatch(updated.announcement, /already taken/);
});

// Run the picker listener against the controls and review regions in the page.
// Only the DOM operations used by the change listener are needed here.
function interactiveReview(
  q,
  state,
  view = saveGroupPortabilityFeedbackView(q, state),
) {
  class Element {
    constructor(tag, attrs = {}) {
      this.tag = tag;
      this.attrs = attrs;
      this.children = [];
      this.hidden = "hidden" in attrs;
      this.checked = "checked" in attrs;
      this.value = attrs.value;
      this.name = attrs.name;
    }
    getAttribute(key) {
      return this.attrs[key] ?? null;
    }
    get textContent() {
      return this.children
        .map((node) => (typeof node === "string" ? node : node.textContent))
        .join("");
    }
    set textContent(text) {
      this.children = [text];
    }
    replaceChildren(...nodes) {
      this.children = nodes;
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    querySelectorAll(selector) {
      const [, tag, attribute, value, condition] =
        /^(\w+)?(?:\[([\w-]+)(?:="([^"]*)")?\])?(:checked|:not\(\[hidden\]\))?$/.exec(
          selector,
        );
      return this.children.flatMap((node) => {
        if (typeof node === "string") return [];
        const match =
          (!tag || tag === node.tag) &&
          (!attribute || attribute in node.attrs) &&
          (value === undefined || node.attrs[attribute] === value) &&
          (!condition ||
            (condition === ":checked" ? node.checked : !node.hidden));
        return [...(match ? [node] : []), ...node.querySelectorAll(selector)];
      });
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }
  class Input extends Element {}
  class Form extends Element {}
  const page = renderPage(view);
  const root = new Element("main");
  const stack = [root];
  const decode = (text) =>
    text
      .replaceAll("&quot;", '"')
      .replaceAll("&#39;", "'")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&");
  const content = page.split('<main id="main">')[1].split("</main>")[0];
  for (const token of content.match(/<[^>]+>|[^<]+/g)) {
    if (token.startsWith("</")) {
      stack.pop();
      continue;
    }
    if (!token.startsWith("<")) {
      stack.at(-1).append(decode(token));
      continue;
    }
    const tag = token.match(/^<(\w+)/)[1];
    const attrs = Object.fromEntries(
      [...token.matchAll(/ ([\w-]+)(?:="([^"]*)")?/g)].map(([, key, value]) => [
        key,
        decode(value ?? ""),
      ]),
    );
    const Type = tag === "form" ? Form : tag === "input" ? Input : Element;
    const node = new Type(tag, attrs);
    stack.at(-1).append(node);
    if (tag !== "input") stack.push(node);
  }
  const form = root.querySelector("form");
  const name = form.querySelector('input[name="name"]');
  const inputs = form.querySelectorAll('input[name="selected"]');
  form.elements = [
    ...form.querySelectorAll("input"),
    ...form.querySelectorAll("button"),
  ];
  for (const input of [name, ...inputs]) input.form = form;
  const announcement = new Element("div");
  announcement.textContent = decode(
    page.match(/<div id="announcement"[^>]*>(.*?)<\/div>/)[1],
  );
  const listeners = {};
  const timers = new Set();
  let response;
  runInNewContext(PICKER_SCRIPT, {
    HTMLElement: Element,
    FormData: class {
      *[Symbol.iterator]() {}
    },
    URLSearchParams,
    HTMLFormElement: Form,
    HTMLInputElement: Input,
    document: {
      defaultView: {
        setTimeout(callback) {
          timers.add(callback);
          return callback;
        },
        clearTimeout(callback) {
          timers.delete(callback);
        },
      },
      querySelector: () => null,
      addEventListener(type, listener) {
        listeners[type] = listener;
      },
      getElementById(id) {
        return id === "announcement" ? announcement : root;
      },
      createElement: (tag) => new Element(tag),
    },
    fetch() {
      assert.ok(response, "Editing a draft must not submit the form");
      return { ok: true, json: async () => response };
    },
  });
  return {
    root,
    announcement,
    name,
    inputs,
    submitGroup(instruction, pending) {
      response = pending;
      const submitter = form
        .querySelectorAll("button")
        .find((button) => button.value === instruction);
      assert.equal(submitter.name, SAVE_SELECTION_GROUP_FIELD);
      return listeners.submit({ target: form, submitter, preventDefault() {} });
    },
    async repeatUpdate() {
      response = renderUpdate(view);
      await listeners.submit({ target: form, preventDefault() {} });
      response = undefined;
      assert.equal(timers.size, 1);
      assert.equal(announcement.textContent, "");
    },
    flushTimers() {
      for (const callback of timers) callback();
      timers.clear();
    },
    selected() {
      return inputs
        .filter((input) => input.checked)
        .map((input) => input.value);
    },
    check(index, checked) {
      inputs[index].checked = checked;
      listeners.change({ target: inputs[index] });
    },
    rename(value) {
      name.value = value;
      listeners.change({ target: name });
    },
  };
}

test("group actions protect the name and other checkboxes until the response settles", async () => {
  const q = question();
  q.items = [q.items[1], q.items[3], q.items[6]];
  const state = { name: "typed", selected: [q.items[0].ref, q.items[2].ref] };
  const instruction = "server:alpha:clear";
  const change = edit(q, instruction, state);
  const update = renderUpdate(
    saveGroupPortabilityFeedbackView(q, change.state),
  );
  assert.match(update.announcement, /Portability restored/);
  for (const success of [true, false]) {
    const review = interactiveReview(q, state);
    const pending = Promise.withResolvers();
    const submitted = review.submitGroup(instruction, pending.promise);
    assert.equal(review.name.disabled, true);
    assert.equal(review.inputs[1].disabled, true);
    if (success) pending.resolve(update);
    else pending.reject(new Error("offline"));
    await submitted;
    if (success) {
      assert.equal(review.root.innerHTML, update.main);
      assert.equal(review.announcement.textContent, update.announcement);
    } else {
      assert.match(review.announcement.textContent, /request failed/i);
      assert.equal(review.name.disabled, false);
      assert.equal(review.inputs[1].disabled, false);
      review.check(1, true);
      review.rename("edited");
      review.flushTimers();
      assert.equal(review.name.value, "edited");
      assert.match(
        review.announcement.textContent,
        /No address for alpha, beta/,
      );
    }
  }
});

test("a format error follows the name pattern while a taken-name error follows the exact rejected name", async () => {
  const q = question();
  const selected = [q.items[6].ref];
  const failed = await trySave(q, ["6"], "bad name");
  const review = interactiveReview(q, {
    selected,
    name: "bad name",
    message: failed.view.announcement,
  });
  for (const name of [
    "still invalid",
    "a".repeat(64),
    "a".repeat(65),
    "ok_1.2-3",
    "-bad",
    "",
  ]) {
    review.rename(name);
    review.flushTimers();
    const invalid = (await trySave(q, ["6"], name)).result.status === "invalid";
    const error = review.root.querySelector('[role="status"]');
    assert.equal(!error.hidden, invalid, name);
    assert.equal(
      error.textContent.includes("Invalid belt name."),
      invalid,
      name,
    );
    assert.equal(
      review.announcement.textContent.includes("Invalid belt name."),
      invalid,
      name,
    );
  }
  const taken = interactiveReview(q, {
    selected,
    name: "taken",
    message: "That belt name is already taken.",
  });
  for (const name of ["Taken", "bad name", "taken"]) {
    taken.rename(name);
    taken.flushTimers();
    assert.equal(
      taken.announcement.textContent.includes("already taken"),
      name === "taken",
    );
  }
});

test("manual checkbox changes refresh group counts, local tools and the live region without a submit", async () => {
  const q = question();
  q.items = [q.items[1], q.items[6]];
  const remote = edit(q, "server:remote:select", { selected: [] });
  const review = interactiveReview(q, remote.state);
  const { root, announcement } = review;
  assert.match(announcement.textContent, /1 of 2.*portable/);
  review.name.value = "typed-draft";
  review.check(0, true);
  for (const text of [root.textContent, announcement.textContent]) {
    assert.match(
      text,
      /2 of 2 items selected overall.*Local only.*No address for alpha/,
    );
    assert.doesNotMatch(text, /1 of 2 items selected overall|portable/i);
  }
  assert.match(
    root.textContent,
    /alpha tools: 1 of 1 selected; 0 used members are unchecked/,
  );
  assert.match(
    root.textContent,
    /1 addressless local server is selected.*alpha: find/,
  );
  assert.equal(
    root.querySelector('[data-save-attribution-item="0"]').hidden,
    false,
  );
  assert.equal(review.name.value, "typed-draft");
  assert.deepEqual(
    review.inputs.map((input) => input.checked),
    [true, true],
  );

  const saved = await submitSaveQuestion(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [review.name.value],
      selected: review.inputs
        .filter((input) => input.checked)
        .map((input) => input.value),
    },
    async (text) => {
      const local = readBelt(text, "local");
      assert.deepEqual(
        local.belt.items,
        q.items.map((row) => row.item),
      );
      assert.equal(readBelt(text, "portable").ok, false);
      return { status: "stored", entry: { id: "test" } };
    },
  );
  assert.equal(saved.result.status, "saved");
  review.check(0, false);
  assert.match(announcement.textContent, /1 of 2.*portable/i);
  assert.match(
    root.textContent,
    /alpha tools: 0 of 1 selected; 1 used member is unchecked/,
  );
  assert.doesNotMatch(
    root.textContent,
    /alpha: find|Local only|2 of 2 items selected overall/,
  );
  review.check(1, false);
  for (const text of [root.textContent, announcement.textContent]) {
    assert.match(text, /0 of 2 items selected overall.*Select at least one/);
    assert.doesNotMatch(text, /portable|still save this selection/i);
  }
});

test("manual changes replace server details and keep an invalid selection out of the portability claim", () => {
  const q = question();
  q.items[5].item.package = "npm:@example/public@2.0.0";
  q.items[6].item.url = "http://example.org/tools";
  const review = interactiveReview(q, { selected: [] });
  review.check(1, true);
  review.check(2, true);
  review.check(3, true);
  assert.match(review.announcement.textContent, /No address for alpha, beta/);
  assert.match(review.root.textContent, /alpha: find, list.*beta: find/);
  review.check(1, false);
  assert.match(review.root.textContent, /alpha: list/);
  review.check(2, false);
  review.check(3, false);
  review.check(4, true);
  review.check(5, true);
  assert.match(review.announcement.textContent, /conflict.*public/i);
  assert.doesNotMatch(
    review.root.textContent,
    /still save this selection|portable/i,
  );
  review.check(5, false);
  assert.match(review.announcement.textContent, /portable/);
  review.check(6, true);
  assert.match(review.announcement.textContent, /invalid.*url.*remote/i);
  assert.doesNotMatch(
    review.root.textContent,
    /still save this selection|portable/i,
  );
});

test("manual corrections clear an unavailable-row notice and a changed name clears its conflict", async () => {
  const q = sharedServerRef();
  const failed = await trySave(q, ["2", "3"]);
  const retry = interactiveReview(q, {
    selected: [q.items[2].ref],
    message: failed.view.announcement,
  });
  assert.match(retry.announcement.textContent, /unavailable/);
  retry.check(0, true);
  for (const text of [retry.root.textContent, retry.announcement.textContent]) {
    assert.match(text, /2 of 3.*refresh/i);
    assert.doesNotMatch(
      text,
      /unavailable|portable|still save this selection/i,
    );
  }
  const conflict = interactiveReview(q, {
    selected: [q.items[2].ref],
    message: "That belt name is already taken.",
  });
  conflict.check(2, false);
  assert.match(conflict.announcement.textContent, /already taken.*0 of 3/);
  conflict.rename("new-name");
  assert.doesNotMatch(conflict.root.textContent, /already taken/);
  assert.doesNotMatch(conflict.announcement.textContent, /already taken/);
});

test("a removed candidate cannot return through a still-selected sibling after rebase", () => {
  const q = sharedServerRef();
  const { state } = edit(
    q,
    "server:remote:select",
    {},
    { selected: ["0", "1"] },
  );
  const rebuilt = sharedServerRef();
  rebuilt.items.splice(1, 1);
  const retained = rebaseSaveReviewSelection(q, state, rebuilt);
  const again = rebaseSaveReviewSelection(rebuilt, retained, sharedServerRef());
  const update = renderUpdate(
    saveGroupPortabilityFeedbackView(again.question, again),
  );
  assert.deepEqual(checkedIndexes(update.main), ["0", "2"]);
});

test("changing an original row's reference cannot transfer its check to a different row", () => {
  const q = sharedServerRef();
  const { state } = edit(
    q,
    "server:beta:clear",
    {},
    { selected: ["0", "1", "2"] },
  );
  q.items[0].ref.id = "reassigned";
  const update = renderUpdate(saveGroupPortabilityFeedbackView(q, state));
  assert.deepEqual(checkedIndexes(update.main), ["2"]);
});

test("manual revision conflicts and merged tool limits agree with Save", async () => {
  const q = question();
  const first = q.items[4];
  const second = structuredClone(first);
  second.ref.id = "other";
  second.item.tools[0].fingerprint = `sha256:${"b".repeat(64)}`;
  const rest = structuredClone(q.items[5]);
  rest.item.tools = Array.from({ length: 50 }, (_, i) => ({
    ...rest.item.tools[0],
    name: "list-" + i,
  }));
  q.items = [first, second, rest];
  const review = interactiveReview(q, { selected: [first.ref] });
  review.check(1, true);
  assert.match(
    review.announcement.textContent,
    /revision conflict.*public\/find/i,
  );
  assert.equal((await trySave(q, ["0", "1"])).result.status, "invalid");
  review.check(1, false);
  review.check(2, true);
  assert.match(review.announcement.textContent, /public.*50 tools/);
  assert.equal((await trySave(q, ["0", "2"])).result.status, "invalid");
  review.check(0, false);
  assert.match(review.announcement.textContent, /1 of 3.*portable/i);
  assert.equal((await trySave(q, ["2"])).result.status, "saved");
});

test("a single checked copy of a repeated candidate stays a single check", () => {
  const q = sharedServerRef();
  q.items.push(structuredClone(q.items[1]));
  const change = edit(q, "server:remote:clear", {}, { selected: ["3"] });
  assert.deepEqual(checkedIndexes(change.html), ["3"]);
  const rebuilt = structuredClone(q);
  const rebased = rebaseSaveReviewSelection(q, change.state, rebuilt);
  const update = renderUpdate(
    saveGroupPortabilityFeedbackView(rebuilt, rebased),
  );
  assert.deepEqual(checkedIndexes(update.main), ["3"]);
});

async function savedItems(q, selected) {
  let items;
  const { result } = await submitSaveQuestion(
    q,
    { action: [SAVE_QUESTION_ACTION], choice: ["save"], selected },
    async (text) => {
      items = readBelt(text, "local").belt.items;
      return { status: "stored", entry: { id: "test" } };
    },
  );
  assert.equal(result.status, "saved");
  return items;
}

function linkedTools() {
  const q = question();
  q.items = [q.items[1], q.items[2], q.items[6]];
  q.items[1].ref.id = q.items[0].ref.id;
  q.items[1].checked = true;
  return q;
}

test("one group reference keeps all originally linked tools through reordering only", async () => {
  const shown = linkedTools();
  for (const row of shown.items) row.checked = false;
  const { state } = applySaveSelectionMixedGroupState(shown, {
    [SAVE_SELECTION_GROUP_FIELD]: ["server:alpha:select"],
  });
  assert.equal(state.selected.length, 1);
  const original = interactiveReview(shown, state).selected();
  assert.deepEqual(original, ["0", "1"]);
  const latest = structuredClone(shown);
  latest.items.unshift(latest.items.pop());
  for (const draft of [state, structuredClone(state)]) {
    const rebase = rebaseSaveReviewSelection(shown, draft, latest);
    assert.equal(rebase.reordered, true);
    assert.equal(rebase.needsFreshReview, false);
    assert.equal(rebase.carriedSelections.length, 2);
    const checks = interactiveReview(latest, rebase).selected();
    assert.deepEqual(checks, ["1", "2"]);
    assert.deepEqual(
      await savedItems(latest, checks),
      await savedItems(shown, original),
    );
  }
  const extra = structuredClone(latest.items[1]);
  extra.item.tools[0].name = "new";
  for (const items of [
    [...latest.items, extra],
    [...latest.items.slice(0, 2), extra],
  ]) {
    const rebase = rebaseSaveReviewSelection(shown, state, {
      ...latest,
      items,
    });
    assert.equal(rebase.needsFreshReview, true);
    assert.deepEqual(rebase.selected, []);
  }
});

test("untouched linked checks follow refreshed use defaults on a stale Save", async () => {
  const shown = linkedTools();
  const latest = structuredClone(shown);
  for (const row of latest.items) row.checked = !row.checked;
  const result = await submitSaveQuestionWithVersionReview(
    shown,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      selected: ["0", "1"],
    },
    latest,
    assert.fail,
  );
  assert.equal(result.status, "review-required");
  assert.deepEqual(checkedIndexes(renderUpdate(result.view).main), ["2"]);
  assert.deepEqual(result.rebase.carriedSelections, []);
  assert.deepEqual(
    result.rebase.followedDefaults,
    latest.items.map((row) => row.ref),
  );
  assert.doesNotMatch(
    renderUpdate(result.view).main,
    /Carried your explicit edits/,
  );
  const cleared = rebaseSaveReviewSelection(shown, { selected: [] }, latest);
  assert.equal(cleared.carriedDeselections.length, 2);
});

test("tracking a conflict does not turn used defaults or unresolved checks into edits", () => {
  const shown = sharedServerRef();
  shown.items[0].checked = shown.items[1].checked = true;
  const latest = sharedServerRef();
  const selected = shown.items.slice(0, 2).map((row) => row.ref);
  for (const draft of [
    { selected },
    edit(shown, "server:remote:clear").state,
  ]) {
    const rebase = rebaseSaveReviewSelection(shown, draft, latest);
    assert.deepEqual(rebase.selected, []);
    assert.deepEqual(rebase.carriedSelections, []);
    assert.deepEqual(
      rebase.followedDefaults,
      latest.items.map((row) => row.ref),
    );
  }
  const unresolved = rebaseSaveReviewSelection(
    shown,
    { selected: structuredClone(selected) },
    latest,
  );
  assert.deepEqual(unresolved.selected, []);
  assert.equal(unresolved.needsFreshReview, true);
  assert.deepEqual(unresolved.carriedDeselections, []);
});

function visibleAttribution(review) {
  return review.root
    .querySelectorAll("[data-save-attribution-group]")
    .filter((group) => !group.hidden)
    .map((group) => group.querySelector("h4").textContent);
}

for (const site of ["skillsmp", undefined]) {
  test(`the first checked skill supplies the discovery name with ${site ?? "no recorded site"}`, async () => {
    const q = question();
    const first = q.items[0];
    first.item.name = first.label = "old-check";
    if (site) first.item.found_on = [site];
    const second = structuredClone(first);
    second.ref.id = "other";
    second.item.commit = "b".repeat(40);
    second.item.name = second.label = "new-check";
    q.items = [first, second];
    const review = interactiveReview(q, { selected: [second.ref] });
    const visibleNames = () =>
      review.root
        .querySelectorAll("[data-save-attribution-item]:not([hidden])")
        .map((node) => node.textContent.split(" — ")[0]);
    const compare = async () => {
      const [saved] = await savedItems(q, review.selected());
      assert.deepEqual(
        visibleAttribution(review),
        saved.found_on ?? ["Selected skills without found_on"],
      );
      assert.deepEqual(visibleNames(), [saved.name]);
    };
    await compare();
    review.check(0, true);
    assert.deepEqual(visibleNames(), [first.item.name]);
    review.check(0, false);
    await compare();
    review.check(1, false);
    assert.deepEqual(visibleNames(), []);
    review.check(0, true);
    await compare();
  });
}

for (const linked of [true, false]) {
  test(`discovery sites match the saved folder as ${linked ? "linked" : "independent"} skill rows change`, async () => {
    const q = question();
    const first = q.items[0];
    const second = structuredClone(first);
    if (!linked) second.ref.id = "other";
    first.item.found_on = ["skills.sh"];
    second.item.found_on = ["skillsmp"];
    q.items = [first, second];
    const review = interactiveReview(q);
    async function compareSites() {
      const saved = await savedItems(q, review.selected());
      assert.equal(saved.length, 1);
      assert.deepEqual(visibleAttribution(review), saved[0].found_on);
    }
    await compareSites();
    review.check(0, false);
    if (linked) assert.deepEqual(visibleAttribution(review), []);
    else await compareSites();
    review.check(1, true);
    await compareSites();
    review.check(0, true);
    await compareSites();
  });
}

test("both compatible rows have visible attribution on the initial page", () => {
  const review = interactiveReview(linkedTools());
  assert.deepEqual(review.selected(), ["0", "1"]);
  for (const index of [0, 1]) {
    assert.equal(
      review.root.querySelector(`[data-save-attribution-item="${index}"]`)
        .hidden,
      false,
    );
  }
});

test("overlapping sites and missing attribution follow the first checked folder without hiding tools", async () => {
  const q = question();
  const first = q.items[0];
  const second = structuredClone(first);
  second.ref.id = "other";
  const third = structuredClone(first);
  third.ref.id = "third";
  second.item.found_on = ["skills.sh", "skillsmp"];
  third.item.found_on = ["skillsmp"];
  q.items = [first, second, third, q.items[6]];
  const review = interactiveReview(q, {
    selected: q.items.map((row) => row.ref),
  });
  for (const index of [0, 1, 2]) {
    const [skill, tool] = await savedItems(q, review.selected());
    assert.deepEqual(visibleAttribution(review), [
      ...(skill.found_on ?? ["Selected skills without found_on"]),
      "Selected tools (no skill discovery sites)",
    ]);
    assert.equal(tool.server, "remote");
    review.check(index, false);
  }
  assert.deepEqual(visibleAttribution(review), [
    "Selected tools (no skill discovery sites)",
  ]);
});

test("checking or clearing either linked tool updates the whole choice, group edits and Save", async () => {
  const q = linkedTools();
  const review = interactiveReview(q);
  review.check(1, false);
  assert.deepEqual(review.selected(), []);
  assert.match(review.announcement.textContent, /0 of 3.*Select at least one/);
  assert.doesNotMatch(review.root.textContent, /alpha: find/);
  for (const index of [0, 1]) {
    assert.equal(
      review.root.querySelector(`[data-save-attribution-item="${index}"]`)
        .hidden,
      true,
    );
  }
  const remote = edit(
    q,
    "server:remote:select",
    {},
    { name: ["typed"], selected: review.selected() },
  );
  assert.deepEqual(checkedIndexes(remote.html), ["2"]);
  assert.deepEqual(await savedItems(q, checkedIndexes(remote.html)), [
    q.items[2].item,
  ]);

  const next = interactiveReview(q, remote.state);
  next.check(0, true);
  assert.deepEqual(next.selected(), ["0", "1", "2"]);
  assert.match(next.announcement.textContent, /3 of 3.*Local only.*alpha/);
  assert.match(next.root.textContent, /alpha tools: 2 of 2.*alpha: find, list/);
  assert.equal(
    next.root.querySelector('[data-save-attribution-item="1"]').hidden,
    false,
  );
  const [alpha] = await savedItems(q, next.selected());
  assert.deepEqual(
    alpha.tools.map((tool) => tool.name),
    ["find", "list"],
  );
  next.check(0, false);
  assert.deepEqual(next.selected(), ["2"]);
  assert.match(next.announcement.textContent, /1 of 3.*portable/);
});

test("a newly shared reference cannot bring an unchecked tool into the draft on render or edit", async () => {
  const q = question();
  q.items = q.items.slice(4);
  const { state } = edit(q, "server:remote:select", {}, { selected: ["0"] });
  for (const current of [structuredClone(q), q]) {
    current.items[1].ref.id = current.items[0].ref.id;
    const review = interactiveReview(current, state);
    assert.deepEqual(review.selected(), ["2"]);
    assert.match(review.announcement.textContent, /1 of 3.*review/i);
    assert.deepEqual(await savedItems(current, review.selected()), [
      current.items[2].item,
    ]);
    const again = edit(current, "server:remote:select", state);
    assert.deepEqual(checkedIndexes(again.html), ["2"]);
    review.check(1, true);
    assert.deepEqual(review.selected(), ["0", "1", "2"]);
    assert.doesNotMatch(review.announcement.textContent, /fresh review/i);
  }
});

test("a newly used sibling of a reviewed tool needs a fresh check, even without candidate history", () => {
  const q = question();
  q.items = q.items.slice(4);
  const { state } = edit(q, "server:remote:select", {}, { selected: ["0"] });
  const refreshed = structuredClone(q);
  refreshed.items[1].ref.id = refreshed.items[0].ref.id;
  refreshed.items[0].checked = refreshed.items[1].checked = true;
  for (const draft of [state, { selected: state.selected }]) {
    const rebase = rebaseSaveReviewSelection(q, draft, refreshed);
    assert.deepEqual(rebase.selected, [q.items[2].ref]);
    assert.equal(rebase.needsFreshReview, true);
    assert.deepEqual(rebase.carriedSelections, [q.items[2].ref]);
    assert.equal(rebase.added[0].selected, false);
    const summary = renderUpdate(saveReviewSelectionRebaseView(rebase));
    assert.deepEqual(checkedIndexes(summary.main), ["2"]);
    assert.match(summary.main, /public\/list.*unchecked.*review/i);
    assert.doesNotMatch(summary.main, /unchecked: unused/i);
    const review = interactiveReview(refreshed, rebase);
    assert.deepEqual(review.selected(), ["2"]);
    assert.match(review.announcement.textContent, /fresh review/i);
    const again = rebaseSaveReviewSelection(
      refreshed,
      rebase,
      structuredClone(refreshed),
    );
    assert.deepEqual(again.selected, [q.items[2].ref]);
  }
});

test("a compatible replacement stays out of both forms, the file preview and Save until reviewed", async () => {
  const q = sharedServerRef();
  const { state } = edit(
    q,
    "server:alpha:clear",
    {},
    { selected: ["0", "1", "2"] },
  );
  const refreshed = sharedServerRef();
  const replacement = structuredClone(refreshed.items[1]);
  replacement.label = "beta/list";
  replacement.item.tools[0].name = "list";
  refreshed.items[0] = replacement;
  const rebase = rebaseSaveReviewSelection(q, state, refreshed);
  assert.deepEqual(rebase.selected, [refreshed.items[2].ref]);
  assert.deepEqual(rebase.carriedSelections, [refreshed.items[2].ref]);
  assert.equal(rebase.needsFreshReview, true);
  assert.equal(rebase.changed.length, 1);
  assert.equal(rebase.changed[0].previousItem.label, "alpha/find");
  assert.equal(rebase.changed[0].nextItem.label, "beta/list");
  const expected = [refreshed.items[2].item];
  const { refreshed: preview } = await previewSaveRebaseFileDifference(
    q,
    state,
    rebase,
  );
  assert.deepEqual(JSON.parse(preview.text).items, expected);
  for (const view of [
    saveReviewSelectionRebaseView(rebase),
    saveGroupPortabilityFeedbackView(refreshed, rebase),
  ]) {
    const review = interactiveReview(refreshed, rebase, view);
    assert.deepEqual(review.selected(), ["2"]);
    assert.match(review.announcement.textContent, /fresh review/i);
    assert.deepEqual(await savedItems(refreshed, review.selected()), expected);
    review.check(1, true);
    assert.deepEqual(review.selected(), ["0", "1", "2"]);
    const [beta] = await savedItems(refreshed, review.selected());
    assert.deepEqual(
      beta.tools.map((tool) => tool.name),
      ["list", "find"],
    );
  }
});

test("both rebase forms keep the same separate choices while the reference still conflicts", () => {
  const q = sharedServerRef();
  const { state } = edit(
    q,
    "server:alpha:clear",
    {},
    { selected: ["0", "1", "2"] },
  );
  const refreshed = sharedServerRef();
  const rebase = rebaseSaveReviewSelection(q, state, refreshed);
  const review = interactiveReview(
    refreshed,
    rebase,
    saveReviewSelectionRebaseView(rebase),
  );
  assert.deepEqual(review.selected(), ["1", "2"]);
  assert.equal(
    review.root.querySelector('[data-save-attribution-item="0"]').hidden,
    true,
  );
  assert.equal(
    review.root.querySelector('[data-save-attribution-item="1"]').hidden,
    false,
  );
  review.check(1, false);
  review.check(0, true);
  assert.deepEqual(review.selected(), ["0", "2"]);
});

test("a new fingerprint for the survivor of a conflict is a change requiring fresh review", () => {
  const q = sharedServerRef();
  const { state } = edit(
    q,
    "server:alpha:clear",
    {},
    { selected: ["0", "1", "2"] },
  );
  const next = sharedServerRef();
  next.items.shift();
  const first = rebaseSaveReviewSelection(q, state, next);
  assert.deepEqual(
    checkedIndexes(renderUpdate(saveReviewSelectionRebaseView(first)).main),
    ["0", "1"],
  );
  const refreshed = structuredClone(next);
  refreshed.items[0].item.tools[0].fingerprint = `sha256:${"b".repeat(64)}`;
  refreshed.items[0].checked = true;
  const rebase = rebaseSaveReviewSelection(next, first, refreshed);
  assert.equal(rebase.needsFreshReview, true);
  assert.deepEqual(rebase.removed, []);
  assert.deepEqual(rebase.added, []);
  assert.equal(rebase.changed.length, 1);
  assert.equal(rebase.changed[0].wasSelected, true);
  assert.deepEqual(rebase.selected, [next.items[1].ref]);
  const view = renderUpdate(saveReviewSelectionRebaseView(rebase));
  assert.match(view.main, /beta\/find.*previous:.*a{12}.*refreshed:.*b{12}/);
  assert.match(view.announcement, /fresh review/i);
});

test("a server with an empty row becomes valid when a sibling supplies its tools", async () => {
  const q = question();
  q.items = q.items.slice(4, 6);
  q.items[0].item.tools = [];
  const review = interactiveReview(q, { selected: [] });
  review.check(0, true);
  assert.match(review.announcement.textContent, /public.*between 1 and 50/);
  review.check(1, true);
  assert.match(review.announcement.textContent, /2 of 2.*portable/);
  assert.equal(
    review.root.querySelector('[aria-label="Portability impact"]').hidden,
    false,
  );
  assert.match(edit(q, "server:public:select").announcement, /portable/);
  assert.deepEqual(await savedItems(q, review.selected()), [q.items[1].item]);
  review.check(1, false);
  assert.match(review.announcement.textContent, /public.*between 1 and 50/);
});

test("manual validation identifies the bad fingerprint in the merged server", async () => {
  const q = question();
  q.items = [q.items[0], q.items[4], q.items[5]];
  q.items[2].item.tools[0].fingerprint = "bad";
  const review = interactiveReview(q, { selected: [] });
  for (const index of [0, 1, 2]) review.check(index, true);
  const failed = await trySave(q, review.selected());
  assert.equal(
    failed.result.problems[0].field,
    "items[1].tools[1].fingerprint",
  );
  assert.match(
    review.announcement.textContent,
    /items\[1\]\.tools\[1\]\.fingerprint/,
  );
  assert.doesNotMatch(review.announcement.textContent, /items\[0\]/);
  review.check(0, false);
  review.check(1, false);
  assert.match(
    review.announcement.textContent,
    /items\[0\]\.tools\[0\]\.fingerprint/,
  );
});

test("manual validation checks only the skill fields the merge keeps", async () => {
  const q = question();
  const first = q.items[0];
  const other = structuredClone(first);
  other.ref.id = "other";
  other.item.found_on = ["bad site"];
  q.items = [first, other];
  const review = interactiveReview(q, { selected: [] });
  review.check(1, true);
  assert.match(review.announcement.textContent, /found_on/);
  review.check(0, true);
  assert.match(review.announcement.textContent, /2 of 2.*portable/);
  assert.deepEqual(await savedItems(q, review.selected()), [first.item]);
  review.check(0, false);
  assert.match(review.announcement.textContent, /found_on/);
});

test("a queued group repeat cannot overwrite a later manual local-only warning", async () => {
  const q = question();
  q.items = [q.items[1], q.items[6]];
  const remote = edit(q, "server:remote:select", { selected: [] });
  const review = interactiveReview(q, remote.state);
  await review.repeatUpdate();
  review.check(0, true);
  assert.match(review.announcement.textContent, /2 of 2.*Local only.*alpha/);
  review.flushTimers();
  assert.match(review.announcement.textContent, /2 of 2.*Local only.*alpha/);
  assert.doesNotMatch(review.announcement.textContent, /portable/i);
});

test("reordered revisions under a shared reference match by server before reporting changes", () => {
  const q = sharedServerRef();
  const { state } = edit(
    q,
    "server:alpha:clear",
    {},
    { selected: ["0", "1", "2"] },
  );
  const refreshed = sharedServerRef();
  refreshed.items.reverse();
  for (const row of refreshed.items.slice(1)) {
    row.item.tools[0].fingerprint = `sha256:${"b".repeat(64)}`;
  }
  const rebase = rebaseSaveReviewSelection(q, state, refreshed);
  assert.deepEqual(
    rebase.changed.map(({ previousItem, nextItem, wasSelected }) => [
      previousItem.label,
      nextItem.label,
      wasSelected,
    ]),
    [
      ["beta/find", "beta/find", true],
      ["alpha/find", "alpha/find", false],
    ],
  );
  assert.deepEqual(rebase.added, []);
  assert.deepEqual(rebase.removed, []);
  assert.equal(rebase.needsFreshReview, true);
  assert.deepEqual(rebase.selected, [q.items[2].ref]);
});

test("interleaved tools use the positions of the expanded references in the saved file", async () => {
  const q = question();
  const extra = structuredClone(q.items[4]);
  extra.ref.id = "extra";
  extra.item.tools[0].name = "extra";
  extra.item.tools[0].fingerprint = "bad";
  q.items = [q.items[4], extra, q.items[5]];
  q.items[2].ref.id = q.items[0].ref.id;
  const review = interactiveReview(q, { selected: [] });
  review.check(1, true);
  review.check(0, true);
  const failed = await trySave(q, review.selected());
  const field = failed.result.problems[0].field;
  assert.equal(field, "items[0].tools[2].fingerprint");
  assert.ok(review.announcement.textContent.includes(field));
});
