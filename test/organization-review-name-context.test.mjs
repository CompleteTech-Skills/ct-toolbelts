import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import {
  ORGANIZATION_LOGIN_REVIEW_SELECT_ACTION,
  createOrganizationLoginReview,
  handleOrganizationLoginReviewAction,
  refreshOrganizationLoginReview,
} from "../packages/picker/src/organization-login-review.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

test("empty initial list has no default organization including CompleteTech-Skills", () => {
  const review = createOrganizationLoginReview({
    organizations: noOrganizations,
    labelsByLogin: { "CompleteTech-Skills": "Default org" },
  });
  assert.equal(review.entries.length, 0);
  assert.equal(review.selectedLogin, null);
  assert.equal(review.readOnly, true);
  assert.equal(review.signsIn, false);
  assert.equal(review.savesSettings, false);
  assert.equal(review.changesPermissions, false);

  const html = renderUpdate(review.view).main;
  assert.match(html, /no organizations are marked as yours/i);
  assert.doesNotMatch(html, /CompleteTech-Skills/i);
  assert.doesNotMatch(html, /<form|<button/i);
});

test("case variants group into one canonical login and fail closed on unchecked membership", () => {
  const review = createOrganizationLoginReview({
    organizations: [
      { login: "Acme-Labs", membership: "confirmed" },
      { login: "acme-labs", membership: "unchecked" },
      { login: "ACME-LABS", membership: "confirmed" },
    ],
    labelsByLogin: {
      "Acme-Labs": "Acme Platform",
    },
  });

  assert.equal(review.entries.length, 1);
  const [entry] = review.entries;
  assert.equal(entry.login, "acme-labs");
  assert.deepEqual(entry.suppliedLogins, [
    "Acme-Labs",
    "acme-labs",
    "ACME-LABS",
  ]);
  assert.equal(entry.membership, "unchecked");
  assert.equal(entry.hasUncheckedMembership, true);
  assert.equal(entry.displayLabel, "Acme Platform");
  assert.equal(entry.labelKind, "unique");
  assert.deepEqual(entry.sharedWith, []);
  assert.match(entry.warning ?? "", /acme-labs.*could not be checked/i);

  const html = renderUpdate(review.view).main;
  assert.match(html, /Grouped login variants: Acme-Labs, acme-labs, ACME-LABS/);
  assert.doesNotMatch(html, /Shared label warning/i);
});

test("two distinct logins with the same display label are flagged as shared and keep separate outcomes", () => {
  const review = createOrganizationLoginReview({
    organizations: [
      { login: "alpha-org", membership: "confirmed" },
      { login: "beta-org", membership: "unchecked" },
    ],
    labelsByLogin: {
      "alpha-org": "Shared Team",
      "beta-org": "  shared   team  ",
    },
  });

  assert.equal(review.entries.length, 2);
  assert.equal(review.sharedLabelCount, 2);
  assert.equal(review.uncheckedCount, 1);
  assert.equal(review.confirmedCount, 1);

  const [alpha, beta] = review.entries;
  assert.equal(alpha.login, "alpha-org");
  assert.equal(alpha.labelKind, "shared");
  assert.deepEqual(alpha.sharedWith, ["beta-org"]);
  assert.equal(alpha.membership, "confirmed");
  assert.equal(alpha.warning, null);

  assert.equal(beta.login, "beta-org");
  assert.equal(beta.labelKind, "shared");
  assert.deepEqual(beta.sharedWith, ["alpha-org"]);
  assert.equal(beta.membership, "unchecked");
  assert.match(beta.warning ?? "", /beta-org.*could not be checked/i);

  const html = renderUpdate(review.view).main;
  assert.match(html, /Shared label warning.*alpha-org/);
  assert.match(html, /Shared label warning.*beta-org/);
  assert.match(html, /GitHub membership for alpha-org was confirmed/i);
  assert.match(
    html,
    /Warning: GitHub membership for beta-org could not be checked/i,
  );
});

test("missing and blank display labels are distinguished from unique and shared labels", () => {
  const review = createOrganizationLoginReview({
    organizations: [
      { login: "no-label", membership: "unchecked" },
      { login: "blank-label", membership: "confirmed" },
      { login: "invisible-label", membership: "confirmed" },
      { login: "combining-label", membership: "confirmed" },
      { login: "variation-label", membership: "confirmed" },
      { login: "soft-hyphen-label", membership: "confirmed" },
      { login: "hangul-filler-label", membership: "confirmed" },
      { login: "hangul-leading-filler-label", membership: "confirmed" },
      { login: "hangul-vowel-filler-label", membership: "confirmed" },
      { login: "halfwidth-filler-label", membership: "confirmed" },
      { login: "named-org", membership: "confirmed" },
    ],
    labelsByLogin: {
      "blank-label": "   \u200b  ",
      "invisible-label": "\u2060",
      "combining-label": "\u034f",
      "variation-label": "\ufe0f",
      "soft-hyphen-label": "\u00ad",
      "hangul-filler-label": "\u3164",
      "hangul-leading-filler-label": "\u115f",
      "hangul-vowel-filler-label": "\u1160",
      "halfwidth-filler-label": "\uffa0",
      "named-org": "Named Org",
    },
  });

  assert.equal(review.missingLabelCount, 10);
  const [
    noLabel,
    blankLabel,
    invisibleLabel,
    combiningLabel,
    variationLabel,
    softHyphenLabel,
    hangulFillerLabel,
    hangulLeadingFillerLabel,
    hangulVowelFillerLabel,
    halfwidthFillerLabel,
    named,
  ] = review.entries;
  assert.equal(noLabel.labelKind, "missing");
  assert.equal(noLabel.displayLabel, null);
  assert.equal(noLabel.membership, "unchecked");
  assert.equal(blankLabel.labelKind, "missing");
  assert.equal(blankLabel.displayLabel, null);
  assert.equal(blankLabel.membership, "confirmed");
  assert.equal(invisibleLabel.labelKind, "missing");
  assert.equal(invisibleLabel.displayLabel, null);
  assert.equal(invisibleLabel.membership, "confirmed");
  for (const entry of [
    combiningLabel,
    variationLabel,
    softHyphenLabel,
    hangulFillerLabel,
    hangulLeadingFillerLabel,
    hangulVowelFillerLabel,
    halfwidthFillerLabel,
  ]) {
    assert.equal(entry.labelKind, "missing");
    assert.equal(entry.displayLabel, null);
    assert.equal(entry.membership, "confirmed");
  }
  assert.equal(named.labelKind, "unique");
  assert.equal(named.displayLabel, "Named Org");

  const html = renderUpdate(review.view).main;
  assert.match(
    html,
    /Missing label: no caller-supplied display label is present for no-label/,
  );
  assert.match(
    html,
    /Missing label: no caller-supplied display label is present for blank-label/,
  );
});

test("invisible-only labels do not create false shared-label warnings", () => {
  const review = createOrganizationLoginReview({
    organizations: [
      { login: "first-org", membership: "confirmed" },
      { login: "second-org", membership: "confirmed" },
    ],
    labelsByLogin: {
      "first-org": "\u034f",
      "second-org": "\u034f",
    },
  });

  assert.equal(review.missingLabelCount, 2);
  assert.equal(review.sharedLabelCount, 0);
  assert.deepEqual(
    review.entries.map((entry) => entry.labelKind),
    ["missing", "missing"],
  );
});

test("refresh changing labels alone preserves warning binding and distinguishes renamed labels", () => {
  const initial = createOrganizationLoginReview(
    {
      organizations: [
        { login: "safe-org", membership: "confirmed" },
        { login: "warn-org", membership: "unchecked" },
      ],
      labelsByLogin: {
        "safe-org": "Platform A",
        "warn-org": "Platform B",
      },
    },
    { selectedLogin: "warn-org" },
  );

  // Swap the display labels between the two organizations.
  const refreshed = refreshOrganizationLoginReview(initial, {
    organizations: [
      { login: "safe-org", membership: "confirmed" },
      { login: "warn-org", membership: "unchecked" },
    ],
    labelsByLogin: {
      "safe-org": "Platform B",
      "warn-org": "Platform A",
    },
  });

  assert.equal(refreshed.labelsOnlyChanged, true);
  assert.equal(refreshed.membershipChanged, false);
  assert.equal(refreshed.organizationSetChanged, false);
  assert.equal(refreshed.warningBindingPreserved, true);
  assert.deepEqual(refreshed.renamedLogins, ["safe-org", "warn-org"]);
  assert.equal(refreshed.state.selectedLogin, "warn-org");
  assert.equal(refreshed.state.renamedLabelCount, 2);

  const safeAfter = refreshed.state.entries.find((e) => e.login === "safe-org");
  const warnAfter = refreshed.state.entries.find((e) => e.login === "warn-org");
  assert.ok(safeAfter);
  assert.ok(warnAfter);

  assert.equal(safeAfter.membership, "confirmed");
  assert.equal(safeAfter.warning, null);
  assert.equal(safeAfter.displayLabel, "Platform B");
  assert.equal(safeAfter.renamedFrom, "Platform A");

  assert.equal(warnAfter.membership, "unchecked");
  assert.match(warnAfter.warning ?? "", /warn-org.*could not be checked/i);
  assert.equal(warnAfter.displayLabel, "Platform A");
  assert.equal(warnAfter.renamedFrom, "Platform B");

  const html = renderUpdate(refreshed.state.view).main;
  assert.match(
    html,
    /Renamed display label: &quot;Platform B&quot; changed to &quot;Platform A&quot; for warn-org\. The warning and membership outcome remain bound to warn-org\./,
  );
  assert.match(
    html,
    /Renamed display label: &quot;Platform A&quot; changed to &quot;Platform B&quot; for safe-org\. The membership outcome remains bound to safe-org\./,
  );
});

test("selection action updates selected canonical login without side effects and ignores unknown logins", () => {
  const initial = createOrganizationLoginReview({
    organizations: [
      { login: "first-org", membership: "confirmed" },
      { login: "second-org", membership: "unchecked" },
    ],
  });
  assert.equal(initial.selectedLogin, "first-org");

  const selected = handleOrganizationLoginReviewAction(
    {
      action: [ORGANIZATION_LOGIN_REVIEW_SELECT_ACTION],
      organization: ["SECOND-ORG"],
    },
    initial,
  );
  assert.equal(selected.selectedLogin, "second-org");
  assert.equal(initial.selectedLogin, "first-org");

  const ignored = handleOrganizationLoginReviewAction(
    {
      action: [ORGANIZATION_LOGIN_REVIEW_SELECT_ACTION],
      organization: ["unknown-org"],
    },
    selected,
  );
  assert.equal(ignored, selected);
});

test("invalid logins are ignored and counted without crashing", () => {
  const review = createOrganizationLoginReview({
    organizations: [
      { login: "-invalid-", membership: "unchecked" },
      { login: "valid-org", membership: "unchecked" },
    ],
  });
  assert.equal(review.ignoredInvalidCount, 1);
  assert.equal(review.entries.length, 1);
  assert.equal(review.entries[0].login, "valid-org");
});
