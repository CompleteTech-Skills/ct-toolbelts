import test from "node:test";
import assert from "node:assert/strict";
import {
  organizationWarningView,
  readOrganizationWarning,
} from "../packages/picker/src/organization-warning-view.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

const needsConfirmation = {
  status: "needs-confirmation",
  warning:
    "GitHub membership could not be checked. Confirm to mark this organization without confirmed membership.",
};

function findNode(nodes, predicate) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) return node;
    const nested = findNode(node.children, predicate);
    if (nested) return nested;
  }
  return null;
}

test("unchecked membership explains the organization and new downloads and updates", () => {
  const review = organizationWarningView("Acme", needsConfirmation);
  const rendered = renderUpdate(review.view).main;
  assert.match(rendered, /acme/i);
  assert.match(rendered, /could not be checked/);
  assert.match(rendered, /new downloads/);
  assert.match(rendered, /updates/);
  assert.match(rendered, /does not confirm that you are a member/i);
  assert.equal(review.organization, "acme");

  const choice = findNode(
    review.view.body,
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );
  assert.ok(choice);
  assert.equal(choice.attrs.checked, undefined);
});

test("confirmed and unchecked outcomes are described distinctly", () => {
  const confirmed = organizationWarningView("acme", {
    status: "marked",
    organizations: [{ login: "acme", membership: "confirmed" }],
    warning: null,
  });
  assert.match(renderUpdate(confirmed.view).main, /was confirmed/i);

  const unchecked = organizationWarningView("acme", {
    status: "marked",
    organizations: [{ login: "acme", membership: "unchecked" }],
    warning:
      "GitHub membership could not be checked. This organization is marked without confirmed membership.",
  });
  assert.match(
    renderUpdate(unchecked.view).main,
    /without confirmed membership/i,
  );
});

test("refused and invalid organizations cannot produce review intent", () => {
  for (const [login, outcome] of [
    ["acme", { status: "refused", reason: "GitHub reports not a member." }],
    [
      "bad/login",
      { status: "refused", reason: "The organization login is invalid." },
    ],
  ]) {
    const review = organizationWarningView(login, outcome);
    assert.equal(review.organization, login === "acme" ? "acme" : null);
    assert.equal(readOrganizationWarning({}, review, login).status, "refused");
  }
});

test("only an explicit choice for the displayed organization returns review intent", () => {
  const review = organizationWarningView("acme", needsConfirmation);
  assert.deepEqual(
    readOrganizationWarning(
      {
        action: ["organization-warning"],
        organization: ["acme"],
        confirm: ["yes"],
      },
      review,
      "acme",
    ),
    { status: "review-intent", organization: "acme" },
  );
  assert.equal(
    readOrganizationWarning(
      { action: ["organization-warning"], organization: ["acme"] },
      review,
      "acme",
    ).status,
    "needs-choice",
  );
  assert.equal(
    readOrganizationWarning(
      {
        action: ["organization-warning"],
        organization: ["acme"],
        confirm: ["yes"],
      },
      review,
      "other-org",
    ).status,
    "refreshed",
  );
});
