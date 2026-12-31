import test from "node:test";
import assert from "node:assert/strict";
import { organizationReviewConflictingFacts } from "../packages/picker/src/organization-review-conflicting-facts.ts";

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join(" ");
}

test("normalizes logins and accepts repeated agreeing membership observations", () => {
  const view = organizationReviewConflictingFacts(
    [{ login: "Acme", membership: "confirmed" }],
    [
      { login: "ACME", membership: "member" },
      { login: "acme", membership: "member" },
    ],
  );
  const text = textOf(view.body);
  assert.match(text, /Stored status: confirmed/);
  assert.match(text, /Latest resolved membership: member/);
  assert.match(text, /observations agree: member/);
  assert.match(text, /member, member/);
});

test("distinguishes absent, unavailable, and contradictory observations", () => {
  const view = organizationReviewConflictingFacts(
    [
      { login: "absent", membership: "unchecked" },
      { login: "offline", membership: "confirmed" },
      { login: "mixed", membership: "unchecked" },
    ],
    [
      { login: "OFFLINE", membership: "unavailable" },
      { login: "Mixed", membership: "member" },
      { login: "mixed", membership: "unavailable" },
    ],
  );
  const text = textOf(view.body);
  assert.match(text, /No membership observations were supplied for this login/);
  assert.match(text, /GitHub membership could not be checked\./);
  assert.match(
    text,
    /Supplied observations disagree: some report member and others report unavailable/,
  );
  assert.match(text, /Stored status: unchecked/);
  assert.match(text, /Stored status: confirmed/);
});

test("a refresh can clear a disagreement because only the latest facts are described", () => {
  const organizations = [{ login: "Acme", membership: "unchecked" }];
  const conflict = organizationReviewConflictingFacts(organizations, [
    { login: "acme", membership: "member" },
    { login: "ACME", membership: "unavailable" },
  ]);
  const refreshed = organizationReviewConflictingFacts(organizations, [
    { login: "ACME", membership: "member" },
    { login: "acme", membership: "member" },
  ]);
  assert.match(textOf(conflict.body), /observations disagree/);
  assert.doesNotMatch(textOf(refreshed.body), /observations disagree/);
  assert.match(textOf(refreshed.body), /Stored status: unchecked/);
  assert.match(textOf(refreshed.body), /Latest resolved membership: member/);
});

test("a definite nonmember remains distinct from unavailable and conflicting facts", () => {
  const view = organizationReviewConflictingFacts(
    [{ login: "Acme", membership: "confirmed" }],
    [
      { login: "acme", membership: "member" },
      { login: "ACME", membership: "not-member" },
      { login: "Acme", membership: "unavailable" },
    ],
  );
  const text = textOf(view.body);
  assert.match(text, /Latest resolved membership: not-member/);
  assert.match(
    text,
    /GitHub reports that the user is not a member of this organization\./,
  );
});

test("lists every matching observation regardless of not-member order", () => {
  const organizations = [{ login: "Acme", membership: "confirmed" }];
  const facts = [
    { login: "acme", membership: "not-member" },
    { login: "ACME", membership: "member" },
  ];
  const forward = textOf(
    organizationReviewConflictingFacts(organizations, facts).body,
  );
  const reversed = textOf(
    organizationReviewConflictingFacts(organizations, [...facts].reverse())
      .body,
  );
  const supplied = (text) =>
    text
      .match(/Supplied observations: ([^.]+)\./)?.[1]
      .split(", ")
      .sort();

  assert.match(forward, /Latest resolved membership: not-member/);
  assert.match(reversed, /Latest resolved membership: not-member/);
  assert.deepEqual(supplied(forward), ["member", "not-member"]);
  assert.deepEqual(supplied(reversed), ["member", "not-member"]);
});

test("the default empty list has no provider-specific membership status", () => {
  const view = organizationReviewConflictingFacts();
  const text = textOf(view.body);
  assert.match(text, /No organizations are marked as yours/);
  assert.match(
    text,
    /including CompleteTech-Skills, receives special treatment/,
  );
  assert.doesNotMatch(
    text,
    /CompleteTech-Skills.*(member|confirmed|unchecked)/i,
  );
});
