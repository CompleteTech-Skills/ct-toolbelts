import assert from "node:assert/strict";
import test from "node:test";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { organizationRenameImpactReview } from "../packages/picker/src/organization-rename-impact.ts";
import { organizationReviewConflictingFacts } from "../packages/picker/src/organization-review-conflicting-facts.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const repository = "github.com/willow/tools";
const otherRepository = "github.com/birch/tools";
const ownerFacts = [
  { repository, owner: "willow" },
  { repository: otherRepository, owner: "birch" },
];
const organizations = [
  { login: "willow", membership: "unchecked" },
  { login: "birch", membership: "confirmed" },
];
const members = [
  { login: "WILLOW", membership: "member" },
  { login: "birch", membership: "member" },
];
const conflicting = [
  ...members,
  { login: "willow", membership: "unavailable" },
];

const sibling = { repository, folder: "skills/links", name: "link-check" };
const previousInventory = [
  { repository, folder: "skills/site", name: "site-check" },
  sibling,
];
const currentInventory = [
  // A different repository reuses both the old label and the relative folder.
  { repository: otherRepository, folder: "skills/site", name: "site-check" },
  sibling,
  { repository, folder: "skills/site", name: "page-audit" },
];
const rename = {
  repository,
  folder: "skills/site",
  previousName: "site-check",
  name: "page-audit",
};

function review(organizations, facts, inventory = currentInventory) {
  const previous = { inventory: previousInventory, ownerFacts, organizations };
  const current = { inventory, ownerFacts, organizations };
  const before = structuredClone({ previous, current, facts });
  const detail = organizationReviewConflictingFacts(
    current.organizations,
    facts,
  );
  const impact = organizationRenameImpactReview({ previous, current });
  assert.deepEqual({ previous, current, facts }, before);

  assert.deepEqual(impact.renamedSkills, [rename]);
  assert.equal(impact.groups.length, 1);
  const [group] = impact.groups;
  assert.equal(group.login, "willow");
  assert.deepEqual(group.skills, [rename]);

  const sections = detail.body.filter((node) => node.tag === "section");
  assert.equal(sections.length, organizations.length);
  const byLogin = new Map();
  for (const section of sections) {
    const heading = section.children.find((node) => node.tag === "h2");
    assert.ok(heading, "The membership detail must name its owner");
    byLogin.set(renderNodes(heading.children), renderNodes(section.children));
  }
  return { group, byLogin, detail };
}

function assertMember(section) {
  assert.match(section, /Latest resolved membership: member\./);
  assert.match(section, /Supplied observations: member\./);
  assert.match(section, /observations agree: member/);
  assert.doesNotMatch(section, /could not be checked|disagree|unavailable/);
}

for (const order of [organizations, organizations.toReversed()]) {
  test(`only the renamed skill's owner gets the conflict warning with ${order[0].login} displayed first`, () => {
    for (const facts of [conflicting, conflicting.toReversed()]) {
      const { group, byLogin } = review(order, facts);
      assert.equal(group.status, "unchecked");
      assert.match(group.warning, /unchecked/);
      const owner = byLogin.get(group.login);
      assert.match(owner, /Stored status: unchecked\./);
      assert.match(owner, /Latest resolved membership: unavailable\./);
      assert.match(
        owner,
        /Supplied observations: (member, unavailable|unavailable, member)\./,
      );
      assert.match(owner, /GitHub membership could not be checked/);
      assert.match(owner, /Supplied observations disagree/);

      const other = byLogin.get("birch");
      assert.match(other, /Stored status: confirmed\./);
      assertMember(other);
    }
  });
}

test("agreeing facts clear the conflict while the saved status and rename stay unchanged", () => {
  const inventory = currentInventory.toReversed();
  const initial = review(organizations, conflicting, inventory);
  assert.match(
    initial.byLogin.get(initial.group.login),
    /observations disagree/,
  );

  const refreshed = review(organizations.toReversed(), members, inventory);
  assert.deepEqual(refreshed.group, initial.group);
  assert.equal(refreshed.group.status, "unchecked");
  assert.match(refreshed.group.warning, /unchecked/);
  const owner = refreshed.byLogin.get(refreshed.group.login);
  assert.match(owner, /Stored status: unchecked\./);
  assertMember(owner);
  assertMember(refreshed.byLogin.get("birch"));
  assert.equal(refreshed.byLogin.get("birch"), initial.byLogin.get("birch"));
  assert.doesNotMatch(
    renderNodes(refreshed.detail.body),
    /could not be checked|disagree/,
  );
});

test("an empty initial list keeps the rename unmarked despite supplied observations", () => {
  for (const facts of [conflicting, members]) {
    const { group, detail } = review(noOrganizations, facts);
    assert.equal(group.status, "unmarked");
    assert.equal(group.warning, null);
    const body = renderNodes(detail.body);
    assert.match(body, /No organizations are marked as yours/);
    assert.match(
      body,
      /No provider, including CompleteTech-Skills, receives special treatment/,
    );
    assert.doesNotMatch(body, /willow|birch|could not be checked|disagree/i);
  }
});
