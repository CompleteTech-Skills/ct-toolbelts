import test from "node:test";
import assert from "node:assert/strict";
import {
  BELT_REVIEW_FIND_MEMBER_ACTION,
  BELT_REVIEW_OPEN_MEMBER_ACTION,
  BELT_REVIEW_RETURN_ACTION,
  BELT_REVIEW_SAVE_ANSWERS_ACTION,
  answerFieldName,
  createBeltReviewQuestionPage,
} from "../packages/picker/src/belt-review-question-page.ts";
import { findProviderMembersByName } from "../packages/picker/src/provider-member-lookup.ts";
import { beltReviewIdentityKey } from "../packages/picker/src/belt-review-rows.ts";
import { sortForApproval } from "../packages/picker/src/belt-approval.ts";

const commit = (letter) => letter.repeat(40);
const fingerprint = (letter) => `sha256:${letter.repeat(64)}`;
const identities = [
  { kind: "skill", repo: "github.com/one/skills", path: "skills/guide" },
  { kind: "skill", repo: "github.com/two/skills", path: "skills/guide" },
  { kind: "tool", server: "server-three", name: "guide" },
  { kind: "tool", server: "server-four", name: "paused-guide" },
];
const belt = {
  format_version: 1,
  name: "find-member-belt",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "guide",
      repo: identities[0].repo,
      path: identities[0].path,
      commit: commit("a"),
    },
    {
      kind: "skill",
      name: "guide",
      repo: identities[1].repo,
      path: identities[1].path,
      commit: commit("b"),
    },
    {
      kind: "tool",
      server: "server-three",
      package: "npm:@example/three@1.0.0",
      tools: [{ name: "guide", fingerprint: fingerprint("c") }],
    },
    {
      kind: "tool",
      server: "server-four",
      package: "npm:@example/four@1.0.0",
      tools: [{ name: "paused-guide", fingerprint: fingerprint("d") }],
    },
  ],
};
const decision = (outcome) => ({
  outcome,
  reason: outcome === "paused" ? "Paused for inspection" : "Needs a person",
  requiresHumanApproval:
    outcome === "approval-required" || outcome === "paused",
});
let facts = identities.map((identity, index) => ({
  identity,
  version:
    index < 2
      ? commit(index === 0 ? "a" : "b")
      : fingerprint(index === 2 ? "c" : "d"),
  trust: "Synthetic trust",
  flags: [],
  provider: index === 0 || index === 2 ? "Alpha" : "Beta",
  decision: decision(
    index === 3 ? "paused" : index === 2 ? "allowed" : "approval-required",
  ),
}));

function openMember(page, id) {
  const item = page.state().request.items.find((row) => row.id === id);
  assert.ok(item);
  return page.handle({
    action: [BELT_REVIEW_OPEN_MEMBER_ACTION],
    request: [page.state().requestId],
    member: [id],
    version: [item.version],
  });
}

test("finds identical labels by complete origin and opens each provider row directly", () => {
  const page = createBeltReviewQuestionPage({
    belt,
    requestId: "find-1",
    readFacts: () => facts,
  });
  const lookup = findProviderMembersByName(page.state().request, "guide");
  assert.equal(lookup.matches.length, 4);
  assert.deepEqual(
    lookup.matches.map((row) => row.identityLabel),
    [
      "github.com/one/skills · skills/guide",
      "server-three · guide",
      "github.com/two/skills · skills/guide",
      "server-four · paused-guide",
    ],
  );
  page.handle({
    action: [BELT_REVIEW_FIND_MEMBER_ACTION],
    request: ["find-1"],
    "member-name": ["guide"],
  });
  assert.match(page.renderHtml(), /github\.com\/one\/skills/);
  assert.match(page.renderHtml(), /github\.com\/two\/skills/);
  assert.match(page.renderHtml(), /server-three/);

  const betaSkillId = beltReviewIdentityKey(identities[1]);
  const view = openMember(page, betaSkillId);
  assert.equal(page.state().mode, "evidence");
  assert.equal(page.state().inspectedGroupKey, "p:Beta");
  assert.match(JSON.stringify(view), /aria-current/);
  assert.match(page.renderHtml(), /github\.com\/two\/skills/);
  assert.equal(page.state().applied, false);
  assert.equal(page.state().persisted, false);
});

test("keeps unchanged drafts through evidence and provider moves; covered and paused members stay informational", () => {
  const page = createBeltReviewQuestionPage({
    belt,
    requestId: "find-2",
    readFacts: () => facts,
  });
  const firstId = beltReviewIdentityKey(identities[0]);
  const ask = sortForApproval(page.state().request.items).ask;
  page.handle({
    action: [BELT_REVIEW_SAVE_ANSWERS_ACTION],
    request: ["find-2"],
    item: ask.map((item) => JSON.stringify([item.id, item.version])),
    [answerFieldName(firstId)]: ["defer"],
  });
  page.handle({
    action: [BELT_REVIEW_FIND_MEMBER_ACTION],
    request: ["find-2"],
    "member-name": ["guide"],
  });
  openMember(page, beltReviewIdentityKey(identities[1]));
  page.handle({
    action: [BELT_REVIEW_RETURN_ACTION],
    request: ["find-2"],
    group: [""],
  });
  assert.deepEqual(
    page.state().draftAnswers.map((draft) => draft.answer),
    ["defer"],
  );
  assert.match(page.renderHtml(), /Already covered \(informational\)/);
  assert.match(page.renderHtml(), /Blocked \(not asked\)/);
  openMember(page, beltReviewIdentityKey(identities[3]));
  assert.match(page.renderHtml(), /Outcome: paused/);
  assert.match(page.renderHtml(), /aria-current="true"/);
  page.handle({
    action: [BELT_REVIEW_RETURN_ACTION],
    request: ["find-2"],
    group: [""],
  });
  openMember(page, beltReviewIdentityKey(identities[2]));
  assert.equal(page.state().inspectedGroupKey, "p:Alpha");
});

test("refresh follows a renamed identity and explains when that identity disappears", () => {
  const page = createBeltReviewQuestionPage({
    belt,
    requestId: "find-3",
    readFacts: () => facts,
  });
  const id = beltReviewIdentityKey(identities[0]);
  page.handle({
    action: [BELT_REVIEW_FIND_MEMBER_ACTION],
    request: ["find-3"],
    "member-name": ["guide"],
  });
  openMember(page, id);
  belt.items[0].name = "renamed-guide";
  page.handle({
    action: [BELT_REVIEW_RETURN_ACTION],
    request: ["find-3"],
    group: [""],
  });
  assert.equal(page.state().focusedMemberId, id);
  assert.equal(page.state().notice, null);
  assert.match(page.renderHtml(), /renamed-guide/);

  openMember(page, id);
  belt.items.splice(0, 1);
  page.handle({
    action: [BELT_REVIEW_RETURN_ACTION],
    request: ["find-3"],
    group: [""],
  });
  assert.match(page.state().notice, /disappeared/);
  belt.items.unshift({
    kind: "skill",
    name: "guide",
    repo: identities[0].repo,
    path: identities[0].path,
    commit: commit("a"),
  });
});
