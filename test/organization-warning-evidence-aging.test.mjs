import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { reviewOrganizationWarningEvidenceAging } from "../packages/picker/src/organization-warning-evidence-aging.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

test("completely empty initial selection gives no organization implicit membership", () => {
  const result = reviewOrganizationWarningEvidenceAging({
    organizations: noOrganizations,
    initialFacts: [{ login: "CompleteTech-Skills", membership: "member" }],
    retryOutcomes: [{ login: "CompleteTech-Skills", membership: "member" }],
    retriedBatchLogins: ["CompleteTech-Skills"],
  });

  assert.equal(result.granted, false);
  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.checkedAgain, []);
  assert.deepEqual(result.carriedForward, []);
  assert.deepEqual(result.neverChecked, []);
  assert.deepEqual(result.dependsOnEarlierCheck, []);

  const rendered = renderUpdate(result.view);
  assert.match(rendered.main, /no organizations are marked as yours/i);
  assert.match(
    rendered.main,
    /no provider is automatically considered your own/i,
  );
  assert.doesNotMatch(rendered.main, /CompleteTech-Skills/i);
  assert.doesNotMatch(rendered.announcement ?? "", /CompleteTech-Skills/i);
  assert.doesNotMatch(rendered.main, /<form|<button|name="action"/i);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.entries), true);
});

test("identical consecutive results mark only explicit batch members as checked again", () => {
  const organizations = [
    { login: "Alpha-Org", membership: "unchecked" },
    { login: "Beta-Org", membership: "unchecked" },
    { login: "Gamma-Org", membership: "confirmed" },
  ];
  const initialFacts = [
    { login: "alpha-org", membership: "unavailable" },
    { login: "beta-org", membership: "unavailable" },
    { login: "gamma-org", membership: "member" },
  ];
  const retryOutcomes = [
    { login: "ALPHA-ORG", membership: "unavailable" },
    { login: "gamma-org", membership: "member" },
  ];

  const result = reviewOrganizationWarningEvidenceAging({
    organizations,
    initialFacts,
    retryOutcomes,
    retriedBatchLogins: ["alpha-org", "gamma-org"],
  });

  assert.equal(result.granted, false);
  assert.deepEqual(
    result.checkedAgain.map((entry) => entry.login),
    ["alpha-org", "gamma-org"],
  );
  assert.deepEqual(
    result.carriedForward.map((entry) => entry.login),
    ["beta-org"],
  );
  assert.deepEqual(result.neverChecked, []);
  assert.deepEqual(
    result.dependsOnEarlierCheck.map((entry) => entry.login),
    ["beta-org"],
  );

  const byLogin = new Map(result.entries.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get("alpha-org").overviewMembership, "unavailable");
  assert.equal(byLogin.get("alpha-org").retryStatus, "unavailable");
  assert.equal(byLogin.get("alpha-org").aging, "checked-again");
  assert.equal(byLogin.get("alpha-org").stillDependsOnEarlierCheck, false);
  assert.match(byLogin.get("alpha-org").warning ?? "", /could not be checked/i);

  assert.equal(byLogin.get("beta-org").overviewMembership, "unavailable");
  assert.equal(byLogin.get("beta-org").retryStatus, "not-retried");
  assert.equal(byLogin.get("beta-org").aging, "carried-forward");
  assert.equal(byLogin.get("beta-org").stillDependsOnEarlierCheck, true);
  assert.match(byLogin.get("beta-org").warning ?? "", /could not be checked/i);

  assert.equal(byLogin.get("gamma-org").overviewMembership, "member");
  assert.equal(byLogin.get("gamma-org").retryStatus, "confirmed");
  assert.equal(byLogin.get("gamma-org").aging, "checked-again");
  assert.equal(byLogin.get("gamma-org").stillDependsOnEarlierCheck, false);

  const rendered = renderUpdate(result.view);
  assert.match(rendered.main, /checked again/i);
  assert.match(rendered.main, /carried forward/i);
  assert.match(rendered.main, /never checked/i);
  assert.match(rendered.main, /review batch coverage/i);
  assert.match(rendered.main, /alpha-org/i);
  assert.match(rendered.main, /beta-org/i);
  assert.match(rendered.main, /gamma-org/i);
  assert.match(rendered.main, /could not be checked/i);
  assert.match(rendered.main, /does not sign in, save settings/i);
  assert.match(
    rendered.main,
    /not inferred from elapsed time or from an organization name/i,
  );
  assert.doesNotMatch(rendered.main, /<form|<button|name="action"/i);
});

test("mixed failures in the repeated batch preserve fail-closed resolution and uncertainty wording", () => {
  const organizations = [
    { login: "Conflict-Org", membership: "unchecked" },
    { login: "Rejected-Org", membership: "unchecked" },
    { login: "Confirmed-Then-Down", membership: "confirmed" },
    { login: "Outside-Batch", membership: "unchecked" },
  ];
  const initialFacts = [
    { login: "conflict-org", membership: "member" },
    { login: "rejected-org", membership: "member" },
    { login: "confirmed-then-down", membership: "member" },
    { login: "outside-batch", membership: "unavailable" },
  ];
  const retryOutcomes = [
    { login: "conflict-org", membership: "member" },
    { login: "CONFLICT-ORG", membership: "unavailable" },
    { login: "rejected-org", membership: "member" },
    { login: "REJECTED-ORG", membership: "not-member" },
    { login: "confirmed-then-down", membership: "unavailable" },
    { login: "outside-batch", membership: "member" },
  ];

  const result = reviewOrganizationWarningEvidenceAging({
    organizations,
    initialFacts,
    retryOutcomes,
    retriedBatchLogins: ["conflict-org", "rejected-org", "confirmed-then-down"],
  });

  const byLogin = new Map(result.entries.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get("conflict-org").aging, "checked-again");
  assert.equal(byLogin.get("conflict-org").retryStatus, "unavailable");
  assert.equal(byLogin.get("conflict-org").stillNeedsCheck, true);
  assert.match(
    byLogin.get("conflict-org").warning ?? "",
    /could not be checked/i,
  );

  assert.equal(byLogin.get("rejected-org").aging, "checked-again");
  assert.equal(byLogin.get("rejected-org").retryStatus, "not-member");
  assert.match(byLogin.get("rejected-org").warning ?? "", /not a member/i);

  assert.equal(byLogin.get("confirmed-then-down").aging, "checked-again");
  assert.equal(byLogin.get("confirmed-then-down").retryStatus, "unavailable");
  assert.equal(byLogin.get("confirmed-then-down").stillNeedsCheck, true);
  assert.match(
    byLogin.get("confirmed-then-down").warning ?? "",
    /previously confirmed/i,
  );

  // Explicit batch membership excludes outside-batch even though retryOutcomes contains it.
  assert.equal(byLogin.get("outside-batch").aging, "carried-forward");
  assert.equal(byLogin.get("outside-batch").retryStatus, "not-retried");
  assert.equal(byLogin.get("outside-batch").stillDependsOnEarlierCheck, true);
  assert.equal(byLogin.get("outside-batch").stillNeedsCheck, true);
  assert.match(
    byLogin.get("outside-batch").warning ?? "",
    /could not be checked/i,
  );
});

test("explicit batch login with no returned outcome does not become checked again", () => {
  const result = reviewOrganizationWarningEvidenceAging({
    organizations: [
      { login: "Earlier-Org", membership: "unchecked" },
      { login: "Fresh-No-Outcome", membership: "unchecked" },
    ],
    initialFacts: [{ login: "earlier-org", membership: "unavailable" }],
    retryOutcomes: [],
    retriedBatchLogins: ["earlier-org", "fresh-no-outcome"],
  });

  const byLogin = new Map(result.entries.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get("earlier-org").aging, "carried-forward");
  assert.equal(byLogin.get("earlier-org").retryStatus, "not-retried");
  assert.equal(byLogin.get("fresh-no-outcome").aging, "never-checked");
  assert.equal(byLogin.get("fresh-no-outcome").retryStatus, "not-retried");
});

test("newly listed organization is never checked unless explicitly in a batch", () => {
  const pass1 = reviewOrganizationWarningEvidenceAging({
    organizations: [{ login: "Existing-Org", membership: "unchecked" }],
    initialFacts: [{ login: "existing-org", membership: "unavailable" }],
    retryOutcomes: [],
  });

  const pass2 = reviewOrganizationWarningEvidenceAging({
    organizations: [
      { login: "Existing-Org", membership: "unchecked" },
      { login: "Newly-Listed", membership: "unchecked" },
      { login: "New-And-Checked", membership: "unchecked" },
    ],
    initialFacts: [],
    retryOutcomes: [{ login: "new-and-checked", membership: "unavailable" }],
    retriedBatchLogins: ["new-and-checked"],
    previous: pass1,
  });

  assert.deepEqual(
    pass2.checkedAgain.map((entry) => entry.login),
    ["new-and-checked"],
  );
  assert.deepEqual(
    pass2.carriedForward.map((entry) => entry.login),
    ["existing-org"],
  );
  assert.deepEqual(
    pass2.neverChecked.map((entry) => entry.login),
    ["newly-listed"],
  );

  const byLogin = new Map(pass2.entries.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get("newly-listed").overviewMembership, "none");
  assert.equal(byLogin.get("newly-listed").stillDependsOnEarlierCheck, false);
  assert.equal(byLogin.get("newly-listed").stillNeedsCheck, true);
  assert.match(
    byLogin.get("newly-listed").warning ?? "",
    /could not be checked/i,
  );
});

test("removed and reintroduced organization loses earlier evidence and returns as never checked", () => {
  const pass1 = reviewOrganizationWarningEvidenceAging({
    organizations: [
      { login: "Keep-Org", membership: "unchecked" },
      { login: "Temp-Org", membership: "confirmed" },
    ],
    initialFacts: [
      { login: "keep-org", membership: "unavailable" },
      { login: "temp-org", membership: "member" },
    ],
    retryOutcomes: [{ login: "temp-org", membership: "member" }],
    retriedBatchLogins: ["temp-org"],
  });

  assert.equal(
    pass1.entries.find((entry) => entry.login === "temp-org")?.aging,
    "checked-again",
  );

  const pass2AfterRemoval = reviewOrganizationWarningEvidenceAging({
    organizations: [{ login: "Keep-Org", membership: "unchecked" }],
    initialFacts: [],
    retryOutcomes: [],
    previous: pass1,
  });
  assert.deepEqual(
    pass2AfterRemoval.entries.map((entry) => entry.login),
    ["keep-org"],
  );
  assert.equal(pass2AfterRemoval.entries[0].aging, "carried-forward");

  const pass3Reintroduced = reviewOrganizationWarningEvidenceAging({
    organizations: [
      { login: "Keep-Org", membership: "unchecked" },
      { login: "Temp-Org", membership: "unchecked" },
    ],
    initialFacts: [],
    retryOutcomes: [],
    previous: pass2AfterRemoval,
  });

  const byLogin = new Map(
    pass3Reintroduced.entries.map((entry) => [entry.login, entry]),
  );
  assert.equal(byLogin.get("keep-org").aging, "carried-forward");
  assert.equal(byLogin.get("temp-org").aging, "never-checked");
  assert.equal(byLogin.get("temp-org").overviewMembership, "none");
  assert.equal(byLogin.get("temp-org").stillDependsOnEarlierCheck, false);
  assert.equal(byLogin.get("temp-org").stillNeedsCheck, true);
});

test("does not mutate inputs or rely on organization name or elapsed time", () => {
  const organizations = Object.freeze([
    Object.freeze({ login: "CompleteTech-Skills", membership: "unchecked" }),
    Object.freeze({ login: "Other-Org", membership: "unchecked" }),
  ]);
  const initialFacts = Object.freeze([
    Object.freeze({ login: "other-org", membership: "unavailable" }),
  ]);
  const retryOutcomes = Object.freeze([]);

  const result = reviewOrganizationWarningEvidenceAging({
    organizations,
    initialFacts,
    retryOutcomes,
  });

  const byLogin = new Map(result.entries.map((entry) => [entry.login, entry]));
  assert.equal(byLogin.get("completetech-skills").aging, "never-checked");
  assert.equal(byLogin.get("completetech-skills").overviewMembership, "none");
  assert.equal(byLogin.get("completetech-skills").stillNeedsCheck, true);
  assert.equal(byLogin.get("other-org").aging, "carried-forward");

  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.entries), true);
  assert.equal(Object.isFrozen(result.entries[0]), true);
  assert.equal(Object.isFrozen(result.section), true);
  assert.equal(Object.isFrozen(result.view), true);
});
