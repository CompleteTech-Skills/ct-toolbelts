import test from "node:test";
import assert from "node:assert/strict";
import { organizationRenameWarningReturn } from "../packages/picker/src/organization-rename-warning-return.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const repository = "github.com/acme/tools";

function snapshot(
  owner,
  membership = "unchecked",
  inventory = [{ name: "Old label", repository, folder: "skills/one" }],
) {
  return {
    inventory,
    ownerFacts: owner === null ? [] : [{ repository, owner }],
    organizations: owner === null ? [] : [{ login: owner, membership }],
  };
}

test("empty defaults have no implicit organization, including CompleteTech-Skills", () => {
  const result = organizationRenameWarningReturn({
    previous: snapshot(null),
    current: snapshot(null),
    selectedLogin: "CompleteTech-Skills",
  });
  assert.equal(result.status, "returned-to-list");
  assert.equal(result.previousLogin, null);
  assert.equal(result.currentLogin, null);
  assert.equal(result.warning, null);
  assert.equal(result.navigation.selectedLogin, null);
  assert.doesNotMatch(
    result.navigation.view.announcement,
    /CompleteTech-Skills/i,
  );
});

test("swapped inventory labels do not transfer an unchecked warning between owners", () => {
  const previous = {
    inventory: [
      { name: "Alpha", repository, folder: "skills/one" },
      { name: "Beta", repository, folder: "skills/two" },
    ],
    ownerFacts: [{ repository, owner: "acme" }],
    organizations: [
      { login: "acme", membership: "unchecked" },
      { login: "beta", membership: "confirmed" },
    ],
  };
  const current = {
    ...previous,
    inventory: [
      { name: "Beta", repository, folder: "skills/one" },
      { name: "Alpha", repository, folder: "skills/two" },
    ],
  };
  const result = organizationRenameWarningReturn({
    previous,
    current,
    selectedLogin: "acme",
  });
  assert.equal(result.status, "returned-to-organization");
  assert.equal(result.previousLogin, "acme");
  assert.equal(result.currentLogin, "acme");
  assert.match(result.warning, /acme/);
  assert.equal(result.navigation.selectedLogin, "acme");
});

test("a warning clears when the current snapshot confirms the reviewed login", () => {
  const result = organizationRenameWarningReturn({
    previous: snapshot("acme", "unchecked"),
    current: snapshot("acme", "confirmed"),
    selectedLogin: "acme",
  });
  assert.equal(result.status, "returned-to-organization");
  assert.equal(result.currentLogin, "acme");
  assert.equal(result.warning, null);
  assert.match(result.view.announcement, /0 unchecked organizations/);
  assert.doesNotMatch(result.view.announcement, /unchecked warning remains/i);
});

test("an owner rename is shown only when the same repository folder connects both snapshots", () => {
  const result = organizationRenameWarningReturn({
    previous: snapshot("old-org"),
    current: snapshot("new-org", "unchecked", [
      { name: "New label", repository, folder: "skills/one" },
    ]),
    selectedLogin: "old-org",
  });
  assert.equal(result.status, "returned-to-organization");
  assert.equal(result.previousLogin, "old-org");
  assert.equal(result.currentLogin, "new-org");
  assert.match(result.warning, /new-org/);
  assert.match(result.view.announcement, /old-org.*new-org/);
});

test("a same-label login follows the connected folder when its owner moved", () => {
  const result = organizationRenameWarningReturn({
    previous: snapshot("old-org"),
    current: {
      inventory: [{ name: "New label", repository, folder: "skills/one" }],
      ownerFacts: [{ repository, owner: "new-org" }],
      organizations: [
        { login: "old-org", membership: "unchecked" },
        { login: "new-org", membership: "unchecked" },
      ],
    },
    selectedLogin: "old-org",
  });
  assert.equal(result.status, "returned-to-organization");
  assert.equal(result.previousLogin, "old-org");
  assert.equal(result.currentLogin, "new-org");
  assert.equal(result.navigation.selectedLogin, "new-org");
  assert.match(result.warning, /new-org/);
});

test("unresolved current ownership after refresh returns to the list without a warning", () => {
  const current = {
    ...snapshot(null, "unchecked", [
      { name: "New label", repository, folder: "skills/one" },
    ]),
    organizations: [
      { login: "other-org", membership: "unchecked" },
      { login: "old-org", membership: "unchecked" },
    ],
  };
  const result = organizationRenameWarningReturn({
    previous: snapshot("old-org"),
    current,
    selectedLogin: "old-org",
  });
  assert.equal(result.status, "returned-to-list");
  assert.equal(result.previousLogin, null);
  assert.equal(result.currentLogin, null);
  assert.equal(result.warning, null);
  assert.equal(result.navigation.selectedLogin, null);
  assert.match(result.view.announcement, /ambiguous|unresolved/i);
  assert.doesNotMatch(renderUpdate(result.view).main, /Current:/);
});

test("multiple supplied owner transitions are ambiguous and return to the list", () => {
  const previous = {
    inventory: [
      { name: "One", repository: "github.com/acme/one", folder: "skills/one" },
      { name: "Two", repository: "github.com/acme/two", folder: "skills/two" },
    ],
    ownerFacts: [
      { repository: "github.com/acme/one", owner: "old-org" },
      { repository: "github.com/acme/two", owner: "old-org" },
    ],
    organizations: [{ login: "old-org", membership: "unchecked" }],
  };
  const current = {
    inventory: previous.inventory,
    ownerFacts: [
      { repository: "github.com/acme/one", owner: "new-one" },
      { repository: "github.com/acme/two", owner: "new-two" },
    ],
    organizations: [
      { login: "new-one", membership: "unchecked" },
      { login: "new-two", membership: "unchecked" },
    ],
  };
  const result = organizationRenameWarningReturn({
    previous,
    current,
    selectedLogin: "old-org",
  });
  assert.equal(result.status, "returned-to-list");
  assert.equal(result.previousLogin, null);
  assert.equal(result.currentLogin, null);
  assert.equal(result.warning, null);
  assert.equal(result.navigation.selectedLogin, null);
  assert.doesNotMatch(renderUpdate(result.view).main, /Current:/);
});
