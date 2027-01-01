import assert from "node:assert/strict";
import test from "node:test";
import { providerGroupKey } from "../packages/picker/src/belt-approval.ts";
import {
  answerFieldName,
  BELT_REVIEW_RETURN_ACTION,
  BELT_REVIEW_SAVE_ANSWERS_ACTION,
  createBeltReviewQuestionPage,
} from "../packages/picker/src/belt-review-question-page.ts";
import { beltReviewProviderVersionMixSection } from "../packages/picker/src/belt-review-provider-version-mix.ts";
import { beltReviewIdentityKey } from "../packages/picker/src/belt-review-rows.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createProviderVersionQuestionLocator } from "../packages/picker/src/provider-version-question-locator.ts";

const first = "a".repeat(39) + "1";
const second = "a".repeat(39) + "2";
const long = "b".repeat(64);
const repo = "github.com/example/checks";
const identity = (path) => ({ kind: "skill", repo, path });
const id = (path) => beltReviewIdentityKey(identity(path));
const decision = (outcome) => ({
  outcome,
  reason: "Synthetic review",
  requiresHumanApproval: !["allowed", "soft-warning"].includes(outcome),
});

function skill(
  path,
  commit,
  provider = "Example",
  outcome = "approval-required",
) {
  return {
    item: { ...identity(path), name: "check", commit },
    fact: {
      identity: identity(path),
      version: commit,
      provider,
      trust: "Review needed",
      flags: ["large", "one & two"],
      decision: decision(outcome),
    },
  };
}

function tool() {
  const fingerprint = "sha256:" + long;
  return {
    item: {
      kind: "tool",
      server: "tools",
      tools: [{ name: "audit", fingerprint }],
    },
    fact: {
      identity: { kind: "tool", server: "tools", name: "audit" },
      version: fingerprint,
      provider: "Example",
      trust: "Local",
      flags: [],
      decision: decision("approval-required"),
    },
  };
}

// The real question page owns all drafts. Observe every call from the locator.
function review(rows, pageSize = 2, requestId = "review") {
  const belt = {
    format_version: 1,
    name: "checks",
    version: "1.0.0",
    items: rows.map((r) => r.item),
  };
  const page = createBeltReviewQuestionPage({
    belt,
    requestId,
    readFacts: () => rows.map((r) => r.fact).reverse(),
  });
  const posts = [];
  const reader = {
    state: page.state,
    handle(values) {
      posts.push(values);
      return page.handle(values);
    },
  };
  function draft(...paths) {
    page.handle({
      action: [BELT_REVIEW_SAVE_ANSWERS_ACTION],
      request: [requestId],
      item: page
        .state()
        .groups.flatMap((g) =>
          g.items.map((i) => JSON.stringify([i.id, i.version])),
        ),
      ...Object.fromEntries(
        paths.map((path) => [answerFieldName(id(path)), ["defer"]]),
      ),
    });
    assert.equal(page.state().draftAnswers.length, paths.length);
  }
  return {
    page,
    posts,
    draft,
    belt,
    reader,
    locator: createProviderVersionQuestionLocator(reader, pageSize),
  };
}

function controls(nodes) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    if (node.tag !== "form") return controls(node.children);
    const button = node.children.find((child) => child.tag === "button");
    const values = Object.fromEntries(
      node.children
        .filter((child) => child.tag === "input")
        .map(({ attrs }) => [attrs.name, [attrs.value]]),
    );
    assert.deepEqual(Object.keys(values).sort(), [
      "action",
      "request",
      "revision",
      "target",
    ]);
    assert.equal(button.attrs.type, "submit");
    return [{ label: renderNodes(button.children), values }];
  });
}

function action(locator, pattern) {
  const matches = controls(locator.view().body).filter(({ label }) =>
    pattern.test(label),
  );
  assert.equal(matches.length, 1, String(pattern));
  return matches[0].values;
}
function click(locator, pattern) {
  return locator.handle(action(locator, pattern));
}
function html(locator) {
  return renderNodes(locator.view().body);
}

test("locates every pin across pages in question order and returns to the same summary and starting page", () => {
  const rows = [
    skill("z", second),
    skill("a", first),
    tool(),
    skill("b", first),
  ];
  const { locator, page, draft, posts } = review(rows);
  draft("a", "z");
  const before = page.state().draftAnswers;
  assert.match(html(locator), /Page 1 of 2.*audit.*check/s);
  assert.doesNotMatch(html(locator), new RegExp(second));
  click(locator, /Next page/);
  click(locator, /Version mix for Example/);
  assert.equal(locator.state().providerKey, providerGroupKey("Example"));
  const summary = html(locator);
  // Removing navigation leaves the existing version mix in original belt order.
  const original = beltReviewProviderVersionMixSection(page.state().request);
  assert.deepEqual(
    summary.replaceAll(/<form\b[^]*?<\/form>/g, ""),
    renderNodes([original]),
  );
  assert.match(summary, /Review needed.*large, one &amp; two/);
  assert.doesNotMatch(summary, /audit|sha256:/);
  for (const [path, number, pageNumber, version] of [
    ["a", 2, 1, first],
    ["b", 3, 2, first],
    ["z", 4, 2, second],
  ]) {
    const view = click(
      locator,
      new RegExp(`question ${number} on page ${pageNumber}\\b`, "i"),
    );
    assert.equal(locator.state().pageNumber, pageNumber);
    assert.equal(locator.state().focusedQuestionId, id(path));
    assert.match(view.announcement, new RegExp(`Question ${number} of 4`));
    const selected = view.body.filter(
      (node) => node.attrs?.["aria-current"] === "true",
    );
    assert.equal(selected.length, 1);
    const row = renderNodes(selected);
    assert.ok(row.includes(`${repo} · ${path}`));
    assert.ok(row.includes(version));
    assert.match(
      row,
      path === "b" ? /No unsent answer/ : /Unsent answer.*defer/,
    );
    click(locator, /Return to Example summary/);
    assert.equal(locator.state().focusedQuestionId, null);
    assert.equal(locator.state().providerKey, providerGroupKey("Example"));
    assert.deepEqual(page.state().draftAnswers, before);
    assert.equal(page.state().lastSummary, null);
  }
  click(locator, /Back to review/);
  assert.equal(locator.state().pageNumber, 2);
  click(locator, /Previous page/);
  assert.equal(locator.state().pageNumber, 1);
  assert.equal(page.state().applied, false);
  assert.equal(page.state().persisted, false);
  for (const post of posts)
    assert.deepEqual(post, {
      action: [BELT_REVIEW_RETURN_ACTION],
      request: ["review"],
    });
  assert.doesNotMatch(
    html(locator),
    /approve-belt|refuse-belt|name="item"|<select/,
  );
});

test("unknown providers have a separate return path even if a provider takes the fallback name", () => {
  const named = "Provider not known";
  const { locator } = review(
    [
      skill("named-a", first, named),
      skill("other-a", first, null),
      skill("other-b", long, null),
      skill("named-b", second, named),
    ],
    1,
  );
  click(locator, /Version mix for Provider not known \(unknown publisher\)/);
  assert.match(html(locator), /other-a.*other-b/);
  assert.doesNotMatch(html(locator), /named-[ab]/);
  click(locator, /question 4 on page 4/i);
  assert.equal(locator.state().focusedQuestionId, id("other-b"));
  click(locator, /Return to Provider not known \(unknown publisher\) summary/);
  assert.equal(locator.state().providerKey, providerGroupKey(null));
  click(locator, /Back to review/);
  click(locator, /Version mix for Provider not known \(named provider\)/);
  assert.match(html(locator), /named-a.*named-b/);
  assert.doesNotMatch(html(locator), /other-[ab]/);
});

test("covered, paused and unverified pins explain the missing question without a jump", () => {
  const rows = [
    skill("old", first, "Example", "allowed"),
    skill("warn", second, "Example", "soft-warning"),
    skill("paused", long, "Example", "paused"),
  ];
  const { locator } = review(rows);
  assert.match(html(locator), /No outstanding questions/i);
  click(locator, /Version mix for Example/);
  const summary = html(locator);
  assert.match(summary, /old.*Covered.*No outstanding question/i);
  assert.match(summary, /warn.*Covered.*No outstanding question/i);
  assert.match(summary, /paused.*Paused.*No outstanding question/i);
  assert.equal(controls(locator.view().body).length, 1);
  rows[0].fact.decision = decision("unverified");
  locator.refresh();
  assert.match(html(locator), /Unverified.*No outstanding question/i);
  assert.equal(controls(locator.view().body).length, 1);
});

test("return rereads facts without replaying drafts when the focused question is removed and its slot reused", () => {
  const rows = [skill("a", first), skill("b", second), skill("c", long)];
  const { page, draft, locator, posts, belt } = review(rows, 1);
  draft("a", "b");
  click(locator, /Version mix for Example/);
  const jump = action(locator, /question 2 on page 2/i);
  locator.handle(jump);
  const back = action(locator, /Return to Example summary/);
  rows.splice(1, 1);
  belt.items.splice(1, 1);
  const returned = locator.handle(back);
  assert.match(returned.announcement, /no longer has an outstanding question/i);
  assert.equal(locator.state().focusedQuestionId, null);
  assert.equal(locator.state().providerKey, providerGroupKey("Example"));
  assert.doesNotMatch(html(locator), new RegExp(second));
  assert.deepEqual(
    page.state().draftAnswers.map((d) => d.itemId),
    [id("a")],
  );
  assert.deepEqual(posts.at(-1), {
    action: [BELT_REVIEW_RETURN_ACTION],
    request: ["review"],
  });
  const count = posts.length;
  locator.handle(back);
  locator.handle(jump);
  assert.equal(posts.length, count);
  assert.equal(locator.state().focusedQuestionId, null);
  click(locator, /question 2 on page 2/i);
  assert.equal(locator.state().focusedQuestionId, id("c"));
  assert.doesNotMatch(html(locator), /defer/);
});

test("a settled selection, then a reopened question, cannot recover a draft or reuse a stale jump", () => {
  const rows = [skill("a", first), skill("b", second)];
  const { locator, draft, page } = review(rows);
  draft("b");
  click(locator, /Version mix for Example/);
  const jump = action(locator, /question 2 on page 1/i);
  locator.handle(jump);
  const back = action(locator, /Return to Example summary/);
  rows[1].fact.decision = decision("allowed");
  locator.refresh();
  assert.equal(locator.state().focusedQuestionId, null);
  assert.match(html(locator), /Covered.*No outstanding question/i);
  assert.equal(controls(locator.view().body).length, 2);
  rows[1].fact.decision = decision("approval-required");
  locator.refresh();
  locator.handle(back);
  locator.handle(jump);
  assert.equal(locator.state().focusedQuestionId, null);
  assert.deepEqual(page.state().draftAnswers, []);
});

test("refresh follows an unchanged question across page boundaries and lets the review discard changed drafts", () => {
  const rows = ["a", "b", "c", "d", "e"].map((path, index) =>
    skill(path, index ? second : first),
  );
  const { locator, draft, page } = review(rows, 2);
  draft("a", "b", "c", "d", "e");
  click(locator, /Version mix for Example/);
  click(locator, /question 5 on page 3/i);
  rows[0].fact.provider = "Zulu";
  rows[1].item.commit = rows[1].fact.version = long;
  rows[2].fact.trust = "Changed trust";
  rows[3].fact.flags.push("changed");
  rows[4].fact.flags.reverse();
  locator.refresh();
  assert.equal(locator.state().focusedQuestionId, id("e"));
  assert.equal(locator.state().pageNumber, 2);
  assert.deepEqual(
    page.state().draftAnswers.map((d) => d.itemId),
    [id("e")],
  );
  rows[4].item.commit = rows[4].fact.version = first;
  locator.refresh();
  assert.equal(locator.state().focusedQuestionId, null);
  assert.deepEqual(page.state().draftAnswers, []);
});

test("stale, unknown, mixed and repeated form values have no effects, including across requests", () => {
  const { locator, draft, page, posts } = review([
    skill("a", first),
    skill("b", second),
  ]);
  draft("a");
  const open = action(locator, /Version mix for Example/);
  const before = locator.state();
  for (const values of [
    { ...open, request: ["other"] },
    { ...open, target: ["missing"] },
    { ...open, action: ["approve-belt"] },
    { ...open, action: [...open.action, ...open.action] },
    { ...open, target: [] },
    { ...open, revision: ["stale"] },
    { ...open, [answerFieldName(id("a"))]: ["refuse"] },
  ]) {
    locator.handle(values);
    assert.deepEqual(locator.state(), before);
  }
  assert.deepEqual(posts, []);
  locator.handle(open);
  click(locator, /question 1 on page 1/i);
  const back = action(locator, /Return to Example summary/);
  locator.handle({ ...back, [answerFieldName(id("a"))]: ["refuse"] });
  assert.equal(locator.state().focusedQuestionId, id("a"));
  assert.equal(page.state().draftAnswers[0].answer, "defer");
  const next = review([skill("a", first), skill("b", second)], 2, "other");
  locator.refresh(next.reader);
  locator.handle(back);
  assert.equal(locator.state().providerKey, null);
  assert.equal(locator.state().focusedQuestionId, null);
  assert.doesNotMatch(html(locator), /defer/);
  assert.deepEqual(next.posts, []);
});

test("only multiple full skill commits in one repository and provider create a mix", () => {
  const other = skill("elsewhere", second);
  other.item.repo = other.fact.identity.repo = "github.com/example/other";
  const rows = [
    skill("a", first),
    skill("b", first),
    skill("short", "abc"),
    other,
    skill("z", second, null),
    tool(),
  ];
  const { locator } = review(rows);
  assert.doesNotMatch(html(locator), /Version mix/);
  assert.throws(() => review(rows, 0), RangeError);
  assert.throws(() => review(rows, 1.5), RangeError);
  assert.throws(() => review([rows[0], rows[0]]), /duplicate|unique/i);
});

test("a disappearing mix returns to a valid review page without switching providers or restoring focus", () => {
  const rows = [
    skill("a", first),
    skill("b", second),
    skill("x", first, null),
    skill("y", second, null),
  ];
  const { locator, belt } = review(rows, 1);
  for (let i = 0; i < 3; i++) click(locator, /Next page/);
  click(locator, /Version mix for Example/);
  click(locator, /question 2 on page 2/i);
  rows.splice(1, 1);
  belt.items.splice(1, 1);
  const view = click(locator, /Return to Example summary/);
  assert.match(view.announcement, /no longer has an outstanding question/);
  assert.equal(locator.state().mode, "review");
  assert.equal(locator.state().pageNumber, 3);
  assert.equal(locator.state().focusedQuestionId, null);
  assert.doesNotMatch(html(locator), /Version mix for Example/);
  click(locator, /Version mix for Provider not known/);
  assert.equal(locator.state().providerKey, providerGroupKey(null));
});

test("a pin settled while the summary is open cannot be followed back to an obsolete question", () => {
  const rows = [skill("a", first), skill("b", second)];
  const { locator, draft, page } = review(rows, 1);
  draft("a");
  click(locator, /Version mix for Example/);
  const jump = action(locator, /question 1 on page 1/i);
  rows[0].fact.decision = decision("paused");
  locator.handle(jump);
  assert.equal(locator.state().focusedQuestionId, null);
  assert.match(html(locator), /Paused.*No outstanding question/);
  assert.deepEqual(page.state().draftAnswers, []);
  rows[1].fact.decision = decision("allowed");
  click(locator, /Back to review/);
  assert.match(html(locator), /No outstanding questions/);
  assert.equal(locator.state().pageNumber, 0);
});

test("a changed belt with the same request id and row identities needs a fresh review", () => {
  const rows = [skill("a", first), skill("b", second)];
  const { locator, draft, belt } = review(rows);
  draft("b");
  click(locator, /Version mix for Example/);
  click(locator, /question 2 on page 1/i);
  belt.name = "other-belt";
  const result = click(locator, /Return to Example summary/);
  assert.match(result.announcement, /request changed/i);
  assert.equal(locator.state().focusedQuestionId, null);
  assert.doesNotMatch(html(locator), /defer/);
  assert.deepEqual(controls(locator.view().body), []);
  locator.refresh(review(rows).reader);
  assert.match(html(locator), /Version mix for Example/);
  assert.doesNotMatch(html(locator), /defer/);
});

test("provider summaries follow review order and an old return cannot replace a newer selection", () => {
  const rows = [
    skill("x", first, null),
    skill("y", second, null),
    skill("a", first),
    skill("b", second),
  ];
  const { locator, posts } = review(rows);
  const summaries = controls(locator.view().body).filter(({ label }) =>
    label.includes("Version mix"),
  );
  assert.deepEqual(
    summaries.map((control) => control.label),
    ["Version mix for Example", "Version mix for Provider not known"],
  );
  locator.handle(summaries[0].values);
  click(locator, /question 1 on page 1/i);
  const oldReturn = action(locator, /Return to Example summary/);
  locator.handle(oldReturn);
  click(locator, /question 2 on page 1/i);
  const newer = locator.state();
  const count = posts.length;
  locator.handle(oldReturn);
  assert.deepEqual(locator.state(), newer);
  assert.equal(posts.length, count);
});

test("opening a summary checks fresh facts and a failed read leaves navigation and drafts untouched", () => {
  const rows = [skill("a", first), skill("b", second)];
  const { locator, draft, page } = review(rows);
  draft("a", "b");
  const open = action(locator, /Version mix for Example/);
  const before = locator.state();
  const drafts = page.state().draftAnswers;
  const original = rows[0];
  rows[0] = {
    get fact() {
      throw new Error("Review unavailable");
    },
  };
  assert.throws(() => locator.handle(open), /Review unavailable/);
  assert.deepEqual(locator.state(), before);
  assert.deepEqual(page.state().draftAnswers, drafts);
  rows[0] = original;
  original.fact.decision = decision("allowed");
  locator.handle(open);
  assert.match(html(locator), /Covered.*No outstanding question/);
  assert.deepEqual(
    page.state().draftAnswers.map((d) => d.itemId),
    [id("b")],
  );
});
