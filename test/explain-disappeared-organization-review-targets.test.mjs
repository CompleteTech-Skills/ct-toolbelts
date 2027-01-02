import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import {
  organizationCheckPage,
  readOrganizationCheckPage,
} from "../packages/picker/src/organization-check-page.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function freezeDeep(value) {
  if (value === null || typeof value !== "object") return value;
  for (const nested of Object.values(value)) freezeDeep(nested);
  return Object.freeze(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function extractRenderedForms(renderedMain, login) {
  const formPattern = /<form[\s\S]*?<\/form>/gi;
  const forms = renderedMain.match(formPattern) ?? [];
  const matches = [];
  for (const form of forms) {
    const pairs = {};
    const inputPattern =
      /<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/gi;
    let match;
    while ((match = inputPattern.exec(form)) !== null) {
      pairs[match[1]] ??= [];
      pairs[match[1]].push(match[2]);
    }
    if (
      pairs.organization &&
      pairs.organization.some(
        (value) => value.toLowerCase() === login.toLowerCase(),
      )
    ) {
      matches.push(pairs);
    }
  }
  return matches;
}

test("rendered review action preserves a disappeared target and announces its absence", () => {
  const previous = freezeDeep({
    organizations: [{ login: "Removed-Org", membership: "unchecked" }],
    facts: [],
  });
  const current = freezeDeep({
    organizations: [{ login: "Unrelated-Arrival", membership: "unchecked" }],
    facts: [],
  });
  const previousBefore = clone(previous);
  const currentBefore = clone(current);

  const initial = organizationCheckPage({ previous });
  const renderedInitial = renderUpdate(initial.view);
  const renderedForms = extractRenderedForms(
    renderedInitial.main,
    "Removed-Org",
  );
  assert.ok(
    renderedForms.length >= 1,
    "expected rendered review forms for Removed-Org",
  );
  assert.ok(
    renderedForms.some(
      (form) => form.action?.[0] === "organization-check-page-review",
    ),
    "expected unchecked section review form",
  );
  assert.ok(
    renderedForms.some(
      (form) => form.action?.[0] === "organization-membership-review",
    ),
    "expected overview section review form",
  );

  for (const action of [
    "organization-check-page-review",
    "organization-membership-review",
    "organization-warning",
  ]) {
    const values =
      action === "organization-warning"
        ? { action: [action], organization: ["rEmOvEd-oRg"], confirm: ["yes"] }
        : { action: [action], organization: ["rEmOvEd-oRg"] };

    const result = readOrganizationCheckPage(values, { previous, current });
    const rendered = renderUpdate(result.view);

    assert.equal(result.reviewedOrganization, "removed-org");
    assert.equal(result.refresh, null);
    assert.match(rendered.main, /Reviewing Removed-Org/i);
    assert.match(
      rendered.main,
      /removed-org is no longer present in the fresh marked organization list\./i,
    );
    assert.doesNotMatch(rendered.main, /removed-org is still present/i);
    assert.doesNotMatch(rendered.main, /No earlier snapshot contains/i);
    assert.match(
      rendered.announcement ?? "",
      /removed-org is no longer present/i,
    );
    assert.match(rendered.main, /Newly arriving marked entries/i);
    assert.match(rendered.main, /Unrelated-Arrival/i);
    assert.doesNotMatch(rendered.main, /Unrelated-Arrival is still present/i);
    assert.doesNotMatch(rendered.main, /name="confirm" value="yes"/i);
  }

  assert.deepEqual(previous, previousBefore);
  assert.deepEqual(current, currentBefore);
});

test("case-only spelling change on a present row keeps the normal review refresh", () => {
  const previous = freezeDeep({
    organizations: [{ login: "Acme-Team", membership: "unchecked" }],
    facts: [],
  });
  const current = freezeDeep({
    organizations: [{ login: "ACME-TEAM", membership: "unchecked" }],
    facts: [{ login: "acme-team", membership: "member" }],
  });

  const initial = organizationCheckPage({ previous });
  const formValues = extractRenderedForms(
    renderUpdate(initial.view).main,
    "Acme-Team",
  ).find((form) => form.action?.[0] === "organization-check-page-review");
  assert.ok(formValues);

  const result = readOrganizationCheckPage(formValues, { previous, current });
  const rendered = renderUpdate(result.view);

  assert.equal(result.reviewedOrganization, "acme-team");
  assert.equal(result.refresh?.status, "now-confirmed");
  assert.match(rendered.main, /Reviewing ACME-TEAM/i);
  assert.match(rendered.main, /acme-team is still present/i);
  assert.match(
    rendered.announcement ?? "",
    /Refreshed review for acme-team\./i,
  );
  assert.doesNotMatch(rendered.announcement ?? "", /no longer present/i);
});

test("removal with leftover facts does not treat older or leftover membership as current", () => {
  const previous = freezeDeep({
    organizations: [{ login: "Gone-Team", membership: "confirmed" }],
    facts: [{ login: "Gone-Team", membership: "member" }],
  });
  const current = freezeDeep({
    organizations: [{ login: "Gone-Team-Extra", membership: "unchecked" }],
    facts: [
      { login: "gone-team", membership: "member" },
      { login: "Gone-Team-Extra", membership: "member" },
    ],
  });
  const previousBefore = clone(previous);
  const currentBefore = clone(current);

  const result = readOrganizationCheckPage(
    { action: ["organization-check-page-review"], organization: ["GONE-TEAM"] },
    { previous, current },
  );
  const rendered = renderUpdate(result.view);

  assert.equal(result.reviewedOrganization, "gone-team");
  assert.equal(result.refresh, null);
  assert.match(rendered.main, /Reviewing Gone-Team/i);
  assert.match(rendered.main, /gone-team is no longer present/i);
  assert.doesNotMatch(rendered.main, /Gone-Team-Extra is still present/i);
  assert.doesNotMatch(rendered.main, /membership.*confirmed/i);
  assert.match(rendered.main, /Newly arriving marked entries/i);
  assert.match(rendered.main, /Gone-Team-Extra/i);
  assert.match(rendered.announcement ?? "", /gone-team is no longer present/i);
  assert.deepEqual(previous, previousBefore);
  assert.deepEqual(current, currentBefore);
});

test("removal with missing evidence reports the evidence change without a confirmation result", () => {
  const previous = freezeDeep({
    organizations: [{ login: "Quiet-Org", membership: "confirmed" }],
    facts: [{ login: "quiet-org", membership: "member" }],
  });
  const current = freezeDeep({
    organizations: [],
    facts: [],
  });

  const result = readOrganizationCheckPage(
    { action: ["organization-check-page-review"], organization: ["quiet-org"] },
    { previous, current },
  );
  const rendered = renderUpdate(result.view);

  assert.equal(result.reviewedOrganization, "quiet-org");
  assert.equal(result.refresh, null);
  assert.match(rendered.main, /quiet-org is no longer present/i);
  assert.match(
    rendered.main,
    /supplied membership evidence for quiet-org changed/i,
  );
  assert.match(rendered.announcement ?? "", /quiet-org is no longer present/i);
});

test("later reappearance opens the row again with a refresh result", () => {
  const first = freezeDeep({
    organizations: [{ login: "Bounce-Org", membership: "unchecked" }],
    facts: [],
  });
  const removed = freezeDeep({
    organizations: [],
    facts: [{ login: "bounce-org", membership: "member" }],
  });
  const reappeared = freezeDeep({
    organizations: [{ login: "BOUNCE-ORG", membership: "unchecked" }],
    facts: [{ login: "bounce-org", membership: "member" }],
  });

  const whileGone = readOrganizationCheckPage(
    {
      action: ["organization-check-page-review"],
      organization: ["Bounce-Org"],
    },
    { previous: first, current: removed },
  );
  assert.equal(whileGone.reviewedOrganization, "bounce-org");
  assert.equal(whileGone.refresh, null);
  assert.match(
    renderUpdate(whileGone.view).announcement ?? "",
    /bounce-org is no longer present/i,
  );

  const afterReturn = readOrganizationCheckPage(
    {
      action: ["organization-check-page-review"],
      organization: ["Bounce-Org"],
    },
    { previous: removed, current: reappeared },
  );
  const renderedReturn = renderUpdate(afterReturn.view);
  assert.equal(afterReturn.reviewedOrganization, "bounce-org");
  assert.equal(afterReturn.refresh?.status, "now-confirmed");
  assert.match(renderedReturn.main, /Reviewing BOUNCE-ORG/i);
  assert.match(renderedReturn.main, /bounce-org is still present/i);
  assert.match(
    renderedReturn.announcement ?? "",
    /Refreshed review for bounce-org\./i,
  );
});

test("unknown never-listed targets stay on the overview", () => {
  const previous = freezeDeep({
    organizations: [{ login: "Known-Org", membership: "unchecked" }],
    facts: [],
  });
  const current = freezeDeep({
    organizations: [{ login: "Known-Org-Other", membership: "unchecked" }],
    facts: [{ login: "never-listed", membership: "member" }],
  });

  for (const action of [
    "organization-check-page-review",
    "organization-membership-review",
    "organization-warning",
  ]) {
    const values =
      action === "organization-warning"
        ? { action: [action], organization: ["never-listed"], confirm: ["yes"] }
        : { action: [action], organization: ["never-listed"] };
    const result = readOrganizationCheckPage(values, { previous, current });
    const rendered = renderUpdate(result.view);

    assert.equal(result.reviewedOrganization, null);
    assert.equal(result.refresh, null);
    assert.doesNotMatch(rendered.main, /Reviewing never-listed/i);
    assert.match(
      rendered.announcement ?? "",
      /Showing 1 supplied marked organizations; 1 still need membership evidence\./i,
    );
  }
});

test("unconfirmed warning action and invalid actions stay on the overview", () => {
  const previous = freezeDeep({
    organizations: [{ login: "Removed-Org", membership: "unchecked" }],
    facts: [],
  });
  const current = freezeDeep({
    organizations: [],
    facts: [],
  });

  for (const values of [
    { action: ["organization-warning"], organization: ["Removed-Org"] },
    {
      action: ["organization-warning"],
      organization: ["Removed-Org"],
      confirm: ["no"],
    },
    { action: ["unknown-action"], organization: ["Removed-Org"] },
    {
      action: ["organization-check-page-review", "extra"],
      organization: ["Removed-Org"],
    },
  ]) {
    const result = readOrganizationCheckPage(values, { previous, current });
    assert.equal(result.reviewedOrganization, null);
    assert.equal(result.refresh, null);
  }
});

test("empty installation remains unmarked even when targeted by a navigation action", () => {
  const empty = freezeDeep({
    organizations: noOrganizations,
    facts: [],
  });
  const current = freezeDeep({
    organizations: noOrganizations,
    facts: [{ login: "CompleteTech-Skills", membership: "member" }],
  });
  const emptyBefore = clone(empty);
  const currentBefore = clone(current);

  const result = readOrganizationCheckPage(
    {
      action: ["organization-check-page-review"],
      organization: ["CompleteTech-Skills"],
    },
    { previous: empty, current },
  );
  const rendered = renderUpdate(result.view);

  assert.equal(result.reviewedOrganization, null);
  assert.equal(result.refresh, null);
  assert.match(rendered.main, /no organizations are marked as yours/i);
  assert.doesNotMatch(rendered.main, /CompleteTech-Skills/i);
  assert.doesNotMatch(rendered.announcement ?? "", /CompleteTech-Skills/i);
  assert.deepEqual(empty, emptyBefore);
  assert.deepEqual(current, currentBefore);
});
