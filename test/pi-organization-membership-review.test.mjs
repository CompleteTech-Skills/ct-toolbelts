import assert from "node:assert/strict";
import test from "node:test";
import { createPiOrganizationMembershipReview } from "../packages/adapters/pi/src/pi-organization-membership-review.ts";

function openFirstOrganization(screen) {
  screen.handleInput("\t");
  screen.handleInput("\t");
  screen.handleInput("\r");
}

function returnFromDetails(screen) {
  screen.handleInput("\t");
  screen.handleInput("\t");
  screen.handleInput("\r");
}

test("empty initial state treats CompleteTech-Skills as an ordinary provider", () => {
  const screen = createPiOrganizationMembershipReview(
    [],
    [{ login: "CompleteTech-Skills", membership: "member" }],
    () => assert.fail("empty view must not emit an organization action"),
  );
  const output = screen.render(120).join("\n");
  assert.match(output, /No organizations are marked as yours/);
  assert.match(output, /No provider is automatically considered your own/);
  assert.doesNotMatch(output, /CompleteTech-Skills/);
  assert.match(output, /Inspect selected organization \(not available\)/);
});

test("overview distinguishes confirmed, unavailable, and negative supplied checks", () => {
  const screen = createPiOrganizationMembershipReview(
    [
      { login: "confirmed-lab", membership: "confirmed" },
      { login: "unchecked-team", membership: "unchecked" },
      { login: "lost-check", membership: "confirmed" },
    ],
    [
      { login: "CONFIRMED-LAB", membership: "member" },
      { login: "unchecked-team", membership: "not-member" },
    ],
    () => {},
  );
  const output = screen.render(120).join("\n");
  assert.match(
    output,
    /confirmed-lab - recorded confirmed; latest check member/,
  );
  assert.match(
    output,
    /unchecked-team - recorded unchecked; latest check not-member/,
  );
  assert.match(
    output,
    /lost-check - recorded confirmed; latest check unavailable/,
  );
});

test("details show unavailable warning and download/update scope, then return by login", () => {
  const emitted = [];
  const organizations = [{ login: "acme", membership: "confirmed" }];
  const screen = createPiOrganizationMembershipReview(
    organizations,
    [],
    (intent) => emitted.push(intent),
  );
  openFirstOrganization(screen);
  const detail = screen.render(120).join("\n");
  assert.match(detail, /latest check: unavailable/i);
  assert.match(
    detail,
    /Previously confirmed; the saved status remains recorded/,
  );
  assert.match(
    detail,
    /new downloads and updates.*organization approval choice/i,
  );
  assert.match(detail, /Read-only information/);
  assert.match(detail, /Return to acme/);
  returnFromDetails(screen);
  assert.deepEqual(emitted, [
    { type: "return-to-organization", login: "acme" },
  ]);
});

test("negative evidence is named without inferring membership from organization names", () => {
  const screen = createPiOrganizationMembershipReview(
    [{ login: "CompleteTech-Skills", membership: "unchecked" }],
    [{ login: "CompleteTech-Skills", membership: "not-member" }],
    () => {},
  );
  openFirstOrganization(screen);
  const detail = screen.render(120).join("\n");
  assert.match(detail, /latest check: not-member/i);
  assert.match(detail, /supplied check reports that the user is not a member/);
  assert.doesNotMatch(detail, /confirmed membership/);
});

test("return intent stays bound to the selected login when the list is reordered", () => {
  const emitted = [];
  const organizations = [
    { login: "first-team", membership: "unchecked" },
    { login: "second-team", membership: "confirmed" },
  ];
  const screen = createPiOrganizationMembershipReview(
    organizations,
    [],
    (intent) => emitted.push(intent),
  );
  screen.handleInput("\t");
  screen.handleInput("\x1b[B");
  screen.handleInput("\t");
  screen.handleInput("\r");
  assert.match(
    screen.render(120).join("\n"),
    /Organization membership: second-team/,
  );
  organizations.reverse();
  returnFromDetails(screen);
  assert.deepEqual(emitted, [
    { type: "return-to-organization", login: "second-team" },
  ]);
});

test("Escape from details restores the list and the list remains keyboard usable", () => {
  const emitted = [];
  const screen = createPiOrganizationMembershipReview(
    [{ login: "acme", membership: "unchecked" }],
    [],
    (intent) => emitted.push(intent),
  );
  openFirstOrganization(screen);
  screen.handleInput("\x1b");
  assert.match(
    screen.render(120).join("\n"),
    /Organization membership overview/,
  );
  openFirstOrganization(screen);
  assert.match(screen.render(120).join("\n"), /Organization membership: acme/);
  assert.deepEqual(emitted, []);
});
