import assert from "node:assert/strict";
import test from "node:test";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  readServerOfferChoices,
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferDetailsView,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { createServerOfferUnansweredNavigation } from "../packages/picker/src/server-offer-unanswered-navigation.ts";

function inventory() {
  const url = "https://tools.example.test/lookup";
  const tools = [{ name: "find" }];
  return planServerOffers(
    [
      { server: "atlas", url, tools },
      { server: "local", tools },
      { server: "books", package: "npm:@example/books@2.1.0", tools },
      { server: "catalog", url, tools },
      { server: "offline", tools },
      { server: "directory", url, tools },
      { server: "events", package: "npm:events@1.0.0", tools },
    ],
    [{ server: "local" }],
  );
}

function draft(plan) {
  const result = readServerOfferChoices(
    {
      action: [SERVER_OFFER_REVIEW_ACTION],
      "offer-0": ["refuse"],
      "offer-2": ["add"],
    },
    plan,
  );
  assert.equal(result.status, "proposed");
  return result.choices;
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

// Submit the actual hidden fields, selected radio and activated native button.
function submit(state, label, decision) {
  const forms = elements(state.view.body, "form");
  assert.equal(forms.length, 1);
  const [form] = forms;
  const buttons = elements(form.children, "button").filter((button) =>
    label.test(button.children.join("")),
  );
  assert.equal(buttons.length, 1, String(label));
  const button = buttons[0].attrs;
  assert.equal(button.type, "submit");
  assert.equal(button.disabled, undefined);
  const values = {};
  for (const { attrs } of elements(form.children, "input")) {
    if (
      attrs.type === "hidden" ||
      (decision ? attrs.value === decision : attrs.checked)
    ) {
      values[attrs.name] = [attrs.value];
    }
  }
  if (decision)
    assert.deepEqual(values[serverOfferFieldName(state.focusedIndex)], [
      decision,
    ]);
  if (button.name) values[button.name] = [button.value];
  return values;
}

function checkFocus(state, plan, index) {
  assert.equal(state.status, "review");
  assert.equal(state.proposedOnly, true);
  assert.equal(state.focusedIndex, index);
  const original = serverOfferDetailsView(plan, { choices: state.choices });
  assert.deepEqual(elements(state.view.body, "fieldset"), [
    elements(original.body, "fieldset")[index],
  ]);
  assert.ok(state.view.announcement.includes(plan.offers[index].server));
  assert.doesNotMatch(renderUpdate(state.view).main, /<a |type="password"/);
}

function decisions(state) {
  return state.choices.map(({ decision }) => decision);
}

test("resume at the first gap and skip interleaved proposals in both directions", () => {
  const plan = inventory();
  const initial = draft(plan);
  const nav = createServerOfferUnansweredNavigation(plan, initial);
  let state = nav.current();
  assert.equal(state.unansweredCount, 3);
  assert.match(state.view.announcement, /3 .*unanswered/i);
  assert.deepEqual(state.choices, initial);
  checkFocus(state, plan, 1);
  assert.match(
    renderUpdate(state.view).main,
    /npx.*--yes.*@example\/books@2\.1\.0/,
  );
  for (const [button, index] of [
    [/Next unanswered/, 3],
    [/Previous unanswered/, 1],
    [/Previous unanswered/, 4],
    [/Next unanswered/, 1],
  ]) {
    state = nav.handle(submit(state, button));
    checkFocus(state, plan, index);
    assert.deepEqual(state.choices, initial);
    if (index === 3)
      assert.match(
        renderUpdate(state.view).main,
        /https:\/\/tools\.example\.test\/lookup/,
      );
  }
});

test("keep edits on moves, finish, then revisit and correct a refusal at a shared address", () => {
  const plan = inventory();
  const nav = createServerOfferUnansweredNavigation(plan, draft(plan));
  let state = nav.handle(submit(nav.current(), /Next unanswered/, "add"));
  checkFocus(state, plan, 3);
  state = nav.handle(submit(state, /Previous unanswered/, "refuse"));
  checkFocus(state, plan, 4);
  assert.equal(state.unansweredCount, 1);
  state = nav.handle(submit(state, /Next unanswered/));
  checkFocus(state, plan, 4);
  assert.deepEqual(decisions(state), [
    "refuse",
    "add",
    "add",
    "refuse",
    "unanswered",
  ]);
  state = nav.handle(submit(state, /Next unanswered/, "add"));
  checkFocus(state, plan, 4);
  assert.equal(state.unansweredCount, 0);
  assert.match(state.view.announcement, /all .*proposed answer/i);
  assert.match(renderUpdate(state.view).main, /all .*proposed answer/i);
  state = nav.handle(submit(state, /Revisit .*atlas/i));
  checkFocus(state, plan, 0);
  assert.match(renderUpdate(state.view).main, /value="refuse" checked/);
  state = nav.handle(submit(state, /Save proposed choices/, "add"));
  assert.deepEqual(decisions(state), ["add", "add", "add", "refuse", "add"]);
  assert.equal(state.unansweredCount, 0);
  assert.equal(state.proposedOnly, true);
  const resumed = createServerOfferUnansweredNavigation(
    plan,
    state.choices,
  ).current();
  assert.match(resumed.view.announcement, /all .*proposed answer/i);
  checkFocus(resumed, plan, 0);
});

test("a replacement invalidates the focus and old actions even at the same index", () => {
  const plan = inventory();
  const nav = createServerOfferUnansweredNavigation(plan, draft(plan));
  const old = nav.handle(submit(nav.current(), /Next unanswered/));
  const stale = submit(old, /Next unanswered/, "add");
  const cancel = submit(old, /Cancel/);
  const next = inventory();
  next.offers[3].url = "https://tools.example.test/new";
  const state = nav.replacePlan(next);
  checkFocus(state, next, 0);
  assert.match(state.view.announcement, /changed|replaced/i);
  assert.deepEqual(decisions(state), Array(5).fill("unanswered"));
  for (const values of [stale, cancel]) {
    assert.equal(nav.handle(values).status, "invalid");
    assert.deepEqual(nav.current(), state);
  }
  const moved = nav.handle(submit(state, /Next unanswered/));
  checkFocus(moved, next, 1);
});

test("reject ambiguous, foreign or replayed form values without editing or moving", () => {
  const plan = inventory();
  const nav = createServerOfferUnansweredNavigation(plan, draft(plan));
  const state = nav.current();
  const values = submit(state, /Next unanswered/, "add");
  for (const invalid of [
    null,
    {},
    { ...values, action: ["other"] },
    { ...values, previewId: [] },
    { ...values, move: ["next", "previous"] },
    { ...values, move: ["offer-99"] },
    { ...values, "offer-1": ["add", "refuse"] },
    { ...values, "offer-1": ["yes"] },
    { ...values, "offer-0": ["add"] },
    submit(
      createServerOfferUnansweredNavigation(plan).current(),
      /Next unanswered/,
    ),
  ]) {
    assert.equal(nav.handle(invalid).status, "invalid");
    assert.deepEqual(nav.current(), state);
  }
  const moved = nav.handle(values);
  checkFocus(moved, plan, 3);
  assert.equal(nav.handle(values).status, "invalid");
  assert.deepEqual(nav.current(), moved);
});

test("cancel discards the draft and late actions cannot restart the review", () => {
  const plan = inventory();
  const nav = createServerOfferUnansweredNavigation(plan, draft(plan));
  const state = nav.current();
  const late = submit(state, /Next unanswered/, "add");
  const cancelled = nav.handle(submit(state, /Cancel/, "refuse"));
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.proposedOnly, true);
  assert.equal(cancelled.focusedIndex, null);
  assert.deepEqual(cancelled.choices, []);
  assert.doesNotMatch(
    renderUpdate(cancelled.view).main,
    /<form|<button|<input/,
  );
  assert.deepEqual(nav.handle(late), cancelled);
  assert.deepEqual(nav.replacePlan(inventory()), cancelled);
});

test("a draft cannot transfer answers to a renamed server or changed tools", () => {
  const plan = inventory();
  const choices = draft(plan);
  plan.offers[0].server = "another";
  plan.offers[2].tools.push("list");
  const nav = createServerOfferUnansweredNavigation(plan, choices);
  assert.deepEqual(decisions(nav.current()), Array(5).fill("unanswered"));
  checkFocus(nav.current(), plan, 0);
});

test("present and blocked servers are never navigation targets", () => {
  const plan = inventory();
  plan.offers = [];
  const state = createServerOfferUnansweredNavigation(plan).current();
  assert.equal(state.focusedIndex, null);
  assert.equal(state.unansweredCount, 0);
  assert.match(state.view.announcement, /no missing servers/i);
  const { main } = renderUpdate(state.view);
  assert.match(main, /offline/);
  assert.match(main, /local/);
  assert.doesNotMatch(
    main,
    /<fieldset|Next unanswered|Previous unanswered|Revisit|Continue with remainder/,
  );
});

test("direction buttons keep stable focus targets for repeated keyboard use", () => {
  const nav = createServerOfferUnansweredNavigation(inventory());
  const ids = (state) =>
    elements(state.view.body, "button")
      .filter((button) =>
        /^(Next|Previous) unanswered/.test(button.children.join("")),
      )
      .map((button) => button.attrs.id);
  const start = nav.current();
  const targets = ids(start);
  assert.equal(targets.length, 2);
  assert.ok(targets.every(Boolean));
  assert.notEqual(targets[0], targets[1]);
  const moved = nav.handle(submit(start, /Next unanswered/));
  assert.deepEqual(ids(moved), targets);
});

test("malformed edits cannot erase a refusal or navigate after completion", () => {
  const plan = inventory();
  plan.offers = plan.offers.slice(0, 1);
  const nav = createServerOfferUnansweredNavigation(plan);
  const only = nav.current();
  const state = nav.handle(submit(only, /Save proposed choices/, "refuse"));
  assert.deepEqual(decisions(state), ["refuse"]);
  assert.equal(state.unansweredCount, 0);
  assert.doesNotMatch(
    renderUpdate(state.view).main,
    /Next unanswered|Previous unanswered/,
  );
  const save = submit(state, /Save proposed choices/);
  for (const invalid of [
    { ...save, "offer-0": [] },
    { ...save, move: ["next"], "offer-0": ["add"] },
    { ...save, move: ["offer-0"], "offer-0": ["add"] },
  ]) {
    assert.equal(nav.handle(invalid).status, "invalid");
    assert.deepEqual(nav.current(), state);
  }
});
