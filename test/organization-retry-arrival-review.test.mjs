import test from "node:test";
import assert from "node:assert/strict";
import { noOrganizations } from "../packages/core/src/own-organization.ts";
import { reviewOrganizationRetryArrivals } from "../packages/picker/src/organization-retry-arrival-review.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function assertReadOnlyHtml(html) {
  assert.doesNotMatch(html, /<form|<button|<input|<select|name="action"/i);
  assert.match(html, /read-only/i);
  assert.match(
    html,
    /does not call GitHub, sign in, change settings, or grant any trust or permission/i,
  );
}

test("initially empty installation reports no marked organizations or repositories", () => {
  const emptySnapshot = {
    inventory: [],
    ownerFacts: [],
    organizations: noOrganizations,
  };
  const review = reviewOrganizationRetryArrivals({
    previous: emptySnapshot,
    current: emptySnapshot,
    outcomes: [{ login: "CompleteTech-Skills", membership: "member" }],
  });

  assert.equal(review.granted, false);
  assert.deepEqual(review.owners, []);
  assert.deepEqual(review.transfers, []);
  assert.deepEqual(review.unresolvedOwners, []);
  assert.deepEqual(review.retryReview.entries, []);

  const rendered = renderUpdate(review.view);
  assertReadOnlyHtml(rendered.main);
  assert.match(rendered.main, /no organizations are marked as yours/i);
  assert.match(
    rendered.main,
    /no provider is automatically considered your own/i,
  );
  assert.doesNotMatch(rendered.main, /CompleteTech-Skills/i);
});

test("fresh empty configuration leaves CompleteTech-Skills unmarked", () => {
  const catalogRepo = "github.com/CompleteTech-Skills/catalog";
  const review = reviewOrganizationRetryArrivals({
    previous: {
      inventory: [],
      ownerFacts: [],
      organizations: noOrganizations,
    },
    current: {
      inventory: [
        { name: "Helper", repository: catalogRepo, folder: "skills/helper" },
      ],
      ownerFacts: [{ repository: catalogRepo, owner: "CompleteTech-Skills" }],
      organizations: noOrganizations,
    },
  });

  assert.equal(review.granted, false);
  assert.equal(review.owners.length, 1);
  const owner = review.owners[0];
  assert.equal(owner.owner, "completetech-skills");
  assert.equal(owner.recorded, "unmarked");
  assert.equal(owner.retryStatus, "unmarked");
  assert.equal(owner.stillNeedsCheck, false);
  assert.deepEqual(owner.alreadyReviewed, []);
  assert.deepEqual(owner.affectedNewRepositories, [catalogRepo]);
  assert.match(owner.outstandingEvidence ?? "", /not marked/i);

  const rendered = renderUpdate(review.view);
  assertReadOnlyHtml(rendered.main);
  assert.match(rendered.main, /completetech-skills/i);
  assert.match(rendered.main, /not marked as yours/i);
});

test("retry with unchanged facts keeps repositories in alreadyReviewed with no new arrivals", () => {
  const repoA = "github.com/acme/alpha";
  const repoB = "github.com/acme/beta";
  const snapshot = {
    inventory: [
      { name: "Alpha", repository: repoA, folder: "skills/alpha" },
      { name: "Beta", repository: repoB, folder: "skills/beta" },
    ],
    ownerFacts: [
      { repository: repoA, owner: "Acme" },
      { repository: repoB, owner: "Acme" },
    ],
    organizations: [{ login: "Acme", membership: "unchecked" }],
  };

  const review = reviewOrganizationRetryArrivals({
    previous: snapshot,
    current: snapshot,
    outcomes: [{ login: "acme", membership: "unavailable" }],
  });

  assert.equal(review.granted, false);
  assert.equal(review.owners.length, 1);
  const acme = review.owners[0];
  assert.equal(acme.owner, "acme");
  assert.equal(acme.recorded, "unchecked");
  assert.equal(acme.retryStatus, "unavailable");
  assert.equal(acme.stillNeedsCheck, true);
  assert.match(acme.outstandingEvidence ?? "", /unchecked/i);
  assert.deepEqual(
    acme.alreadyReviewed.map((item) => item.repository),
    [repoA, repoB],
  );
  assert.deepEqual(acme.newArrivals, []);
  assert.deepEqual(acme.affectedNewRepositories, []);
  assert.deepEqual(acme.departed, []);
  assert.deepEqual(acme.transferredIn, []);
  assert.deepEqual(acme.transferredOut, []);

  const rendered = renderUpdate(review.view);
  assertReadOnlyHtml(rendered.main);
  assert.match(rendered.main, /Already reviewed/);
  assert.match(
    rendered.main,
    /No newly listed repositories would be affected by marking acme/i,
  );
  assert.doesNotMatch(rendered.main, /Added since previous review/);
});

test("mixed arrivals, departures, newly resolved owners, and unresolved owners stay separated", () => {
  const stayedRepo = "github.com/acme/stayed";
  const departedRepo = "github.com/acme/departed";
  const addedRepo = "github.com/acme/added";
  const resolvedLaterRepo = "github.com/acme/resolved-later";
  const conflictRepo = "github.com/acme/conflict";

  const review = reviewOrganizationRetryArrivals({
    previous: {
      inventory: [
        { name: "Stayed", repository: stayedRepo, folder: "skills/stayed" },
        {
          name: "Departed",
          repository: departedRepo,
          folder: "skills/departed",
        },
        {
          name: "Unknown Before",
          repository: resolvedLaterRepo,
          folder: "skills/later",
        },
      ],
      ownerFacts: [
        { repository: stayedRepo, owner: "acme" },
        { repository: departedRepo, owner: "acme" },
        { repository: resolvedLaterRepo, owner: null },
      ],
      organizations: [{ login: "acme", membership: "unchecked" }],
    },
    current: {
      inventory: [
        { name: "Stayed", repository: stayedRepo, folder: "skills/stayed" },
        { name: "Added One", repository: addedRepo, folder: "skills/one" },
        { name: "Added Two", repository: addedRepo, folder: "skills/two" },
        {
          name: "Unknown Before",
          repository: resolvedLaterRepo,
          folder: "skills/later",
        },
        {
          name: "Conflict",
          repository: conflictRepo,
          folder: "skills/conflict",
        },
      ],
      ownerFacts: [
        { repository: stayedRepo, owner: "acme" },
        { repository: addedRepo, owner: "acme" },
        { repository: resolvedLaterRepo, owner: "acme" },
        { repository: conflictRepo, owner: "acme" },
        { repository: conflictRepo, owner: "other-org" },
      ],
      organizations: [{ login: "acme", membership: "unchecked" }],
    },
    outcomes: [{ login: "acme", membership: "unavailable" }],
  });

  assert.equal(review.granted, false);
  const acme = review.owners.find((entry) => entry.owner === "acme");
  assert.ok(acme);
  assert.deepEqual(
    acme.alreadyReviewed.map((item) => item.folder),
    ["skills/stayed"],
  );
  assert.deepEqual(
    acme.newArrivals.map((item) => item.folder),
    ["skills/one", "skills/two"],
  );
  assert.deepEqual(acme.affectedNewRepositories, [addedRepo]);
  assert.deepEqual(
    acme.newlyResolved.map((item) => item.repository),
    [resolvedLaterRepo],
  );
  assert.deepEqual(
    acme.departed.map((item) => item.repository),
    [departedRepo],
  );
  assert.deepEqual(
    review.unresolvedOwners.map((item) => item.repository),
    [conflictRepo],
  );

  const rendered = renderUpdate(review.view);
  assertReadOnlyHtml(rendered.main);
  assert.match(rendered.main, /Already reviewed/);
  assert.match(rendered.main, /Added since previous review/);
  assert.match(rendered.main, /Newly resolved owner/);
  assert.match(rendered.main, /Removed since previous review/);
  assert.match(rendered.main, /Unresolved owners/);
  assert.match(
    rendered.main,
    /Newly listed repositories affected by marking acme: github\.com\/acme\/added/i,
  );
});

test("retry resolving only one of two owners preserves unresolved state for the other", () => {
  const alphaRepo = "github.com/alpha-org/tools";
  const betaRepo = "github.com/beta-org/tools";
  const betaNewRepo = "github.com/beta-org/new-tools";

  const review = reviewOrganizationRetryArrivals({
    previous: {
      inventory: [
        { name: "Alpha Tool", repository: alphaRepo, folder: "skills/alpha" },
        { name: "Beta Tool", repository: betaRepo, folder: "skills/beta" },
      ],
      ownerFacts: [
        { repository: alphaRepo, owner: "alpha-org" },
        { repository: betaRepo, owner: "beta-org" },
      ],
      organizations: [
        { login: "alpha-org", membership: "unchecked" },
        { login: "beta-org", membership: "unchecked" },
      ],
    },
    current: {
      inventory: [
        { name: "Alpha Tool", repository: alphaRepo, folder: "skills/alpha" },
        { name: "Beta Tool", repository: betaRepo, folder: "skills/beta" },
        { name: "Beta New", repository: betaNewRepo, folder: "skills/new" },
      ],
      ownerFacts: [
        { repository: alphaRepo, owner: "alpha-org" },
        { repository: betaRepo, owner: "beta-org" },
        { repository: betaNewRepo, owner: "beta-org" },
      ],
      organizations: [
        { login: "alpha-org", membership: "unchecked" },
        { login: "beta-org", membership: "unchecked" },
      ],
    },
    outcomes: [
      { login: "alpha-org", membership: "member" },
      { login: "beta-org", membership: "unavailable" },
    ],
  });

  assert.equal(review.granted, false);
  const byOwner = new Map(review.owners.map((entry) => [entry.owner, entry]));
  const alpha = byOwner.get("alpha-org");
  const beta = byOwner.get("beta-org");

  assert.equal(alpha.recorded, "unchecked");
  assert.equal(alpha.retryStatus, "confirmed");
  assert.equal(alpha.stillNeedsCheck, false);
  assert.match(alpha.outstandingEvidence ?? "", /still unchecked/i);
  assert.deepEqual(alpha.affectedNewRepositories, []);

  assert.equal(beta.recorded, "unchecked");
  assert.equal(beta.retryStatus, "unavailable");
  assert.equal(beta.stillNeedsCheck, true);
  assert.match(beta.outstandingEvidence ?? "", /unchecked/i);
  assert.deepEqual(beta.affectedNewRepositories, [betaNewRepo]);

  assert.deepEqual(
    review.retryReview.stillNeedsCheck.map((entry) => entry.login),
    ["beta-org"],
  );

  const rendered = renderUpdate(review.view);
  assertReadOnlyHtml(rendered.main);
  assert.match(
    rendered.announcement ?? "",
    /1 still needs a membership check/i,
  );
  assert.match(rendered.announcement ?? "", /1 newly added entry listed/i);
});

test("keeps a transferred repository separate from a new arrival under the old owner", () => {
  const transferredRepo = "github.com/old-org/shared";
  const oldOrgNewRepo = "github.com/old-org/brand-new";
  const newOrgNewRepo = "github.com/new-org/fresh";

  const review = reviewOrganizationRetryArrivals({
    previous: {
      inventory: [
        {
          name: "Shared",
          repository: transferredRepo,
          folder: "skills/shared",
        },
      ],
      ownerFacts: [{ repository: transferredRepo, owner: "old-org" }],
      organizations: [
        { login: "old-org", membership: "unchecked" },
        { login: "new-org", membership: "unchecked" },
      ],
    },
    current: {
      inventory: [
        {
          name: "Shared",
          repository: transferredRepo,
          folder: "skills/shared",
        },
        { name: "Brand New", repository: oldOrgNewRepo, folder: "skills/new" },
        { name: "Fresh", repository: newOrgNewRepo, folder: "skills/fresh" },
      ],
      ownerFacts: [
        { repository: transferredRepo, owner: "new-org" },
        { repository: oldOrgNewRepo, owner: "old-org" },
        { repository: newOrgNewRepo, owner: "new-org" },
      ],
      organizations: [
        { login: "old-org", membership: "unchecked" },
        { login: "new-org", membership: "unchecked" },
      ],
    },
    outcomes: [
      { login: "old-org", membership: "unavailable" },
      { login: "new-org", membership: "unavailable" },
    ],
  });

  assert.equal(review.granted, false);
  assert.deepEqual(review.transfers, [
    {
      name: "Shared",
      repository: transferredRepo,
      folder: "skills/shared",
      fromOwner: "old-org",
      toOwner: "new-org",
    },
  ]);

  const byOwner = new Map(review.owners.map((entry) => [entry.owner, entry]));
  const oldOrg = byOwner.get("old-org");
  const newOrg = byOwner.get("new-org");

  assert.deepEqual(oldOrg.alreadyReviewed, []);
  assert.deepEqual(oldOrg.departed, []);
  assert.deepEqual(
    oldOrg.newArrivals.map((item) => item.repository),
    [oldOrgNewRepo],
  );
  assert.deepEqual(oldOrg.affectedNewRepositories, [oldOrgNewRepo]);
  assert.deepEqual(
    oldOrg.transferredOut.map((item) => item.repository),
    [transferredRepo],
  );
  assert.deepEqual(oldOrg.transferredIn, []);

  assert.deepEqual(newOrg.alreadyReviewed, []);
  assert.deepEqual(
    newOrg.newArrivals.map((item) => item.repository),
    [newOrgNewRepo],
  );
  assert.deepEqual(newOrg.affectedNewRepositories, [newOrgNewRepo]);
  assert.deepEqual(
    newOrg.transferredIn.map((item) => item.repository),
    [transferredRepo],
  );
  assert.deepEqual(newOrg.transferredOut, []);

  const rendered = renderUpdate(review.view);
  assertReadOnlyHtml(rendered.main);
  assert.match(rendered.main, /Transferred out/);
  assert.match(rendered.main, /Transferred in/);
  assert.match(rendered.main, /transferred from old-org to new-org/i);
  assert.match(
    rendered.main,
    /Newly listed repositories affected by marking old-org: github\.com\/old-org\/brand-new/i,
  );
  assert.match(
    rendered.main,
    /Newly listed repositories affected by marking new-org: github\.com\/new-org\/fresh/i,
  );
});

test("reordered inputs produce identical frozen output without mutating inputs", () => {
  const repoA = "github.com/alpha/a";
  const repoB = "github.com/beta/b";
  const prevA = Object.freeze({
    inventory: Object.freeze([
      Object.freeze({ name: "B", repository: repoB, folder: "skills/b" }),
      Object.freeze({ name: "A", repository: repoA, folder: "skills/a" }),
    ]),
    ownerFacts: Object.freeze([
      Object.freeze({ repository: repoB, owner: "beta" }),
      Object.freeze({ repository: repoA, owner: "alpha" }),
    ]),
    organizations: Object.freeze([
      Object.freeze({ login: "beta", membership: "unchecked" }),
      Object.freeze({ login: "alpha", membership: "unchecked" }),
    ]),
  });
  const prevB = Object.freeze({
    inventory: Object.freeze([prevA.inventory[1], prevA.inventory[0]]),
    ownerFacts: Object.freeze([prevA.ownerFacts[1], prevA.ownerFacts[0]]),
    organizations: Object.freeze([
      prevA.organizations[1],
      prevA.organizations[0],
    ]),
  });

  const first = reviewOrganizationRetryArrivals({
    previous: prevA,
    current: prevA,
    outcomes: [
      { login: "beta", membership: "unavailable" },
      { login: "alpha", membership: "member" },
    ],
  });
  const second = reviewOrganizationRetryArrivals({
    previous: prevB,
    current: prevB,
    outcomes: [
      { login: "alpha", membership: "member" },
      { login: "beta", membership: "unavailable" },
    ],
  });

  assert.deepEqual(first, second);
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.owners), true);
  assert.equal(Object.isFrozen(first.owners[0]), true);
  assert.equal(Object.isFrozen(first.transfers), true);
  assert.equal(Object.isFrozen(first.unresolvedOwners), true);
  assert.equal(Object.isFrozen(first.section), true);
  assert.equal(Object.isFrozen(first.view), true);
});
