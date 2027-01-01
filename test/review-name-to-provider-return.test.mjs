import assert from "node:assert/strict";
import test from "node:test";
import {
  beltApprovalView,
  readBeltApproval,
} from "../packages/picker/src/belt-approval.ts";
import {
  BELT_REVIEW_NAME_FOCUS_ACTION,
  BELT_REVIEW_NAME_NEXT_ACTION,
} from "../packages/picker/src/belt-review-name-directory.ts";
import {
  BELT_REVIEW_PROVIDER_FOCUS_ACTION,
  BELT_REVIEW_PROVIDER_NEXT_ACTION,
  BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
} from "../packages/picker/src/belt-review-provider-navigation.ts";
import { el, renderNodes } from "../packages/picker/src/picker-view.ts";
import { createReviewNameToProviderReturn } from "../packages/picker/src/review-name-to-provider-return.ts";

function skill(id, provider, outcome = "approval-required") {
  return {
    id,
    kind: "skill",
    name: "lookup",
    provider,
    origin: {
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/" + id,
    },
    version: "a".repeat(40),
    trust: "Trust for " + id,
    flags: ["Flag for " + id],
    decision: {
      outcome,
      reason: "Reason for " + id,
      requiresHumanApproval: outcome !== "allowed",
    },
  };
}

function request() {
  return {
    requestId: "review-1",
    belt: "example",
    items: [
      {
        ...skill("tool", "Beta"),
        kind: "tool",
        version: "sha256:" + "b".repeat(64),
        origin: { kind: "tool", server: "example-tools" },
        flags: [],
      },
      skill("second", "Beta"),
      skill("first", "Alpha"),
      skill("covered", "Beta", "allowed"),
      skill("paused", "Gamma", "paused"),
    ],
  };
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

// Submit exactly the values rendered by a navigation form.
function forms(view) {
  return elements(view.body, "form").map((form) => {
    assert.equal(elements(form.children, "form").length, 0);
    const values = {};
    for (const { attrs } of elements(form.children, "input")) {
      (values[attrs.name] ??= []).push(attrs.value);
    }
    return { values, button: elements(form.children, "button")[0], form };
  });
}

function control(review, action, id) {
  const key = review
    .state()
    .directory.occurrences.find((row) => row.id === id)?.key;
  const matches = forms(review.view()).filter(
    ({ values }) =>
      values.action[0] === action &&
      (id === undefined || values.occurrence?.[0] === key),
  );
  assert.equal(matches.length, 1, action + " " + (id ?? ""));
  return matches[0];
}

function checkQuestions(review, input) {
  const choices = [el("p", {}, "Existing approval choices")];
  const original = forms(beltApprovalView(input, choices));
  const combined = review.reviewView(choices);
  const all = forms(combined);
  const isDecision = ({ values }) =>
    ["approve-belt", "refuse-belt"].includes(values.action[0]);
  assert.deepEqual(all.filter(isDecision), original);
  const navigation = forms(review.view());
  assert.deepEqual(
    all.filter((form) => !isDecision(form)),
    navigation,
  );
  for (const { values } of navigation) {
    assert.equal(readBeltApproval(values, input).ok, false);
    assert.equal(Object.hasOwn(values, "item"), false);
  }
  const html = renderNodes(combined.body);
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  const { focusedTargetId } = review.state();
  if (focusedTargetId !== null) assert.ok(ids.includes(focusedTargetId));
}

test("moves between namesakes, inspects outstanding rows and returns to the exact skill or tool", () => {
  const input = request();
  const original = structuredClone(input);
  const review = createReviewNameToProviderReturn(input);
  assert.equal(review.state().readOnly, true);
  assert.equal(review.state().mode, "directory");
  assert.deepEqual(review.state().directory.questionIds, [
    "first",
    "second",
    "tool",
  ]);
  assert.equal(review.state().directory.groups[0].count, 5);
  assert.equal(review.state().directory.focusedOccurrence.id, "first");
  checkQuestions(review, input);
  review.handle(control(review, BELT_REVIEW_NAME_NEXT_ACTION).values);
  assert.equal(review.state().directory.focusedOccurrence.id, "covered");

  for (const id of ["second", "tool"]) {
    const focus = control(review, BELT_REVIEW_NAME_FOCUS_ACTION, id);
    review.handle(focus.values);
    const selected = review.state().directory.focusedOccurrence;
    assert.equal(selected.id, id);
    const provider = review.handle(
      control(review, BELT_REVIEW_PROVIDER_FOCUS_ACTION, id).values,
    );
    const { mode, providers, returnOccurrence, focusedTargetId } =
      review.state();
    assert.equal(mode, "provider");
    assert.equal(returnOccurrence.key, selected.key);
    const group = providers.groups[providers.focusedIndex];
    assert.equal(group.provider, "Beta");
    assert.equal(focusedTargetId, group.targetId);
    assert.deepEqual(
      group.items.map((item) => item.id),
      ["second", "tool"],
    );
    const html = renderNodes(provider.body);
    for (const item of group.items) {
      assert.ok(html.includes(item.version));
      assert.ok(html.includes(item.trust));
      assert.ok(html.includes(item.flags[0] ?? "No flags"));
    }
    assert.match(html, /Needs approval/);
    assert.match(html, /skills\/second/);
    assert.match(html, /example-tools/);
    assert.doesNotMatch(html, /Trust for (covered|paused|first)/);
    checkQuestions(review, input);

    review.handle(control(review, BELT_REVIEW_PROVIDER_PREVIOUS_ACTION).values);
    assert.equal(review.state().providers.focusedIndex, 0);
    const back = control(review, BELT_REVIEW_NAME_FOCUS_ACTION, id);
    assert.match(renderNodes([back.button]), /Return/);
    // The picker restores focus by button ID and form identity.
    assert.equal(back.button.attrs.id, focus.button.attrs.id);
    assert.deepEqual(back.values, focus.values);
    review.handle(back.values);
    assert.equal(review.state().mode, "directory");
    assert.equal(review.state().returnOccurrence, null);
    assert.equal(review.state().focusedTargetId, selected.targetId);
    assert.equal(review.state().directory.focusedOccurrence.key, selected.key);
    checkQuestions(review, input);
  }
  assert.deepEqual(input, original);
});

test("covered and paused rows remain informational, including a provider with no questions", () => {
  const input = request();
  const review = createReviewNameToProviderReturn(input);
  const html = renderNodes(review.view().body);
  assert.match(html, /Already covered/);
  assert.match(html, /Blocked \(not asked\)/);
  assert.match(html, /Gamma.*no outstanding/i);
  assert.match(html, /Trust for paused/);
  assert.match(html, /Flag for covered/);
  const covered = review.handle(
    control(review, BELT_REVIEW_PROVIDER_FOCUS_ACTION, "covered").values,
  );
  assert.match(renderNodes(covered.body), /Already covered/);
  assert.equal(review.state().returnOccurrence.questionStatus, "covered");
  assert.equal(review.state().providers.totalOutstanding, 3);
  checkQuestions(review, input);
  const remaining = { ...input, items: input.items.slice(3) };
  const update = review.refresh(remaining);
  assert.equal(review.state().mode, "directory");
  assert.equal(review.state().directory.focusedOccurrence.id, "covered");
  assert.match(update.announcement, /no outstanding/i);
  assert.deepEqual(review.state().directory.questionIds, []);
  checkQuestions(review, remaining);
  assert.ok(
    !forms(update).some(
      ({ values }) => values.action[0] === BELT_REVIEW_PROVIDER_FOCUS_ACTION,
    ),
  );
});

test("regrouping rebinds the same occurrence to current targets and facts, including unknown publishers", () => {
  const input = request();
  const review = createReviewNameToProviderReturn(input);
  review.handle(
    control(review, BELT_REVIEW_PROVIDER_FOCUS_ACTION, "second").values,
  );
  const oldBack = control(review, BELT_REVIEW_NAME_FOCUS_ACTION, "second");
  const changed = {
    ...input,
    requestId: "review-2",
    items: [
      skill("literal", "Provider not known"),
      ...input.items.toReversed().map((item) =>
        item.id === "second"
          ? {
              ...item,
              provider: null,
              trust: "Updated trust",
              flags: ["New flag"],
            }
          : item,
      ),
    ],
  };
  const update = review.refresh(changed);
  const { providers, returnOccurrence } = review.state();
  const group = providers.groups[providers.focusedIndex];
  assert.equal(group.provider, null);
  assert.match(group.label, /unknown publisher/);
  assert.equal(returnOccurrence.providerKey, group.key);
  const html = renderNodes(update.body);
  assert.match(html, /Updated trust/);
  assert.match(html, /New flag/);
  assert.doesNotMatch(html, /Trust for (literal|tool|second)/);
  review.handle(oldBack.values);
  assert.equal(review.state().mode, "provider");
  review.handle(
    control(review, BELT_REVIEW_NAME_FOCUS_ACTION, "second").values,
  );
  assert.equal(review.state().focusedTargetId, returnOccurrence.targetId);
  assert.equal(review.state().directory.focusedOccurrence.id, "second");
  checkQuestions(review, changed);
});

test("a missing or replaced return target is explained without claiming a namesake", () => {
  for (const replacement of [
    null,
    { version: "c".repeat(40) },
    {
      origin: {
        kind: "skill",
        repo: "github.com/example/other",
        path: "other",
      },
    },
  ]) {
    const input = request();
    const review = createReviewNameToProviderReturn(input);
    review.handle(
      control(review, BELT_REVIEW_PROVIDER_FOCUS_ACTION, "second").values,
    );
    const next = {
      ...input,
      items: input.items.flatMap((item) =>
        item.id !== "second"
          ? [item]
          : replacement
            ? [{ ...item, ...replacement }]
            : [],
      ),
    };
    const update = review.refresh(next);
    assert.equal(review.state().mode, "directory");
    assert.equal(review.state().returnOccurrence, null);
    assert.match(update.announcement, /lookup/);
    assert.match(update.announcement, /removed|changed|no longer/i);
    assert.match(renderNodes(update.body), /removed|changed|no longer/i);
    checkQuestions(review, next);
  }
  const input = request();
  const review = createReviewNameToProviderReturn(input);
  review.handle(
    control(review, BELT_REVIEW_PROVIDER_FOCUS_ACTION, "tool").values,
  );
  const empty = { ...input, items: [] };
  assert.match(review.refresh(empty).announcement, /no longer|removed/i);
  assert.equal(review.state().focusedTargetId, null);
  checkQuestions(review, empty);
});

test("rejects stale, mismatched, mixed and answer posts without moving either focus", () => {
  const input = request();
  const review = createReviewNameToProviderReturn(input);
  const go = control(
    review,
    BELT_REVIEW_PROVIDER_FOCUS_ACTION,
    "second",
  ).values;
  const other = control(
    review,
    BELT_REVIEW_PROVIDER_FOCUS_ACTION,
    "first",
  ).values;
  const wrongBack = control(
    review,
    BELT_REVIEW_NAME_FOCUS_ACTION,
    "tool",
  ).values;
  const answer = forms(beltApprovalView(input, []))[0].values;
  function unchanged(attempts) {
    const before = review.state();
    for (const values of attempts) {
      review.handle(values);
      assert.deepEqual(review.state(), before);
    }
  }
  unchanged([
    answer,
    { ...go, request: ["outdated"] },
    { ...go, action: [...go.action, "approve-belt"] },
    { ...go, group: other.group },
    { ...go, occurrence: ["gone"] },
    { ...go, occurrence: [...go.occurrence, ...go.occurrence] },
    { ...go, item: answer.item },
  ]);
  review.handle(go);
  const back = control(review, BELT_REVIEW_NAME_FOCUS_ACTION, "second").values;
  unchanged([
    answer,
    wrongBack,
    { ...back, request: [] },
    { ...back, item: answer.item },
    { ...back, action: ["refuse-belt"] },
    other,
  ]);
  checkQuestions(review, input);
});

test("independent reviews isolate caller changes and reject ambiguous refreshes atomically", () => {
  const input = request();
  const snapshot = structuredClone(input);
  const review = createReviewNameToProviderReturn(input);
  const other = createReviewNameToProviderReturn(input);
  review.handle(
    control(review, BELT_REVIEW_PROVIDER_FOCUS_ACTION, "first").values,
  );
  review.handle(control(review, BELT_REVIEW_PROVIDER_NEXT_ACTION).values);
  assert.equal(review.state().providers.focusedIndex, 1);
  assert.equal(other.state().mode, "directory");
  assert.equal(other.state().providers.focusedIndex, 0);
  input.items[1].flags.push("Later flag");
  input.items[1].origin.path = "later";
  input.items[1].decision.outcome = "allowed";
  const before = review.state();
  const invalid = {
    ...input,
    requestId: "duplicate",
    items: [...input.items, input.items[0]],
  };
  assert.throws(() => review.refresh(invalid), TypeError);
  assert.deepEqual(review.state(), before);
  assert.doesNotMatch(renderNodes(review.view().body), /Later flag|later/);
  checkQuestions(review, snapshot);
});

test("a refresh preserves a separately selected provider while the original row moves and pauses", () => {
  const input = request();
  const review = createReviewNameToProviderReturn(input);
  review.handle(
    control(review, BELT_REVIEW_PROVIDER_FOCUS_ACTION, "second").values,
  );
  review.handle(control(review, BELT_REVIEW_PROVIDER_PREVIOUS_ACTION).values);
  const changed = {
    ...input,
    items: [
      skill("new", "Gamma"),
      ...input.items.map((item) =>
        item.id === "second" ? skill("second", "Gamma", "paused") : item,
      ),
    ],
  };
  const update = review.refresh(changed);
  const { providers, returnOccurrence } = review.state();
  assert.equal(providers.groups[providers.focusedIndex].provider, "Alpha");
  assert.equal(returnOccurrence.provider, "Gamma");
  assert.equal(returnOccurrence.questionStatus, "blocked");
  assert.match(renderNodes(update.body), /Blocked \(not asked\)/);
  assert.match(renderNodes(update.body), /Trust for first/);
  const returned = review.handle(
    control(review, BELT_REVIEW_NAME_FOCUS_ACTION, "second").values,
  );
  assert.equal(review.state().mode, "directory");
  assert.equal(review.state().directory.focusedOccurrence.id, "second");
  assert.match(returned.announcement, /Gamma.*Blocked/);
  checkQuestions(review, changed);
});

test("switching belts discards the return target even when all row IDs match", () => {
  const input = request();
  const review = createReviewNameToProviderReturn(input);
  review.handle(
    control(review, BELT_REVIEW_PROVIDER_FOCUS_ACTION, "tool").values,
  );
  const oldReturn = control(review, BELT_REVIEW_NAME_FOCUS_ACTION, "tool");
  const other = { ...input, requestId: "review-2", belt: "other" };
  const update = review.refresh(other);
  assert.match(update.announcement, /belt changed/i);
  assert.equal(review.state().mode, "directory");
  assert.equal(review.state().returnOccurrence, null);
  review.handle(oldReturn.values);
  assert.equal(review.state().directory.focusedOccurrence.id, "first");
  checkQuestions(review, other);
});
