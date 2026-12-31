import test from "node:test";
import assert from "node:assert/strict";
import {
  decideForOwnOrganization,
  markOrganization,
  noOrganizations,
  unmarkOrganization,
} from "../packages/core/src/own-organization.ts";
import { chooseAuthor } from "../packages/core/src/star-author.ts";

const OWN_ORG_INPUT = "CompleteTech-Skills";
const OWN_ORG_LOWER = "completetech-skills";
const UNRELATED_ORG = "unrelated-org";

const OWN_REPO_A = `github.com/${OWN_ORG_LOWER}/alpha-skills`;
const OWN_REPO_B = `github.com/${OWN_ORG_LOWER}/beta-skills`;
const UNRELATED_REPO = `github.com/${UNRELATED_ORG}/helpful-skills`;

function orgGrant(scopeId, overrides = {}) {
  return {
    valid: true,
    scope: "organization",
    scopeId,
    setting: "never-ask",
    operations: ["download", "load"],
    ...overrides,
  };
}

function makeInventory() {
  return Object.freeze([
    Object.freeze({
      repo: OWN_REPO_A,
      path: "skills/alpha",
      loads: 10,
      visibility: "public",
      openFlag: false,
      overridden: false,
    }),
    Object.freeze({
      repo: OWN_REPO_B,
      path: "skills/beta",
      loads: 6,
      visibility: "public",
      openFlag: false,
      overridden: false,
    }),
    Object.freeze({
      repo: UNRELATED_REPO,
      path: "skills/helpful",
      loads: 3,
      visibility: "public",
      openFlag: false,
      overridden: false,
    }),
  ]);
}

function previewApproval(
  organizations,
  repository,
  {
    operation = "load",
    scan = "passed",
    evidence = orgGrant(OWN_ORG_LOWER),
    setting = "never-ask",
    isNewItem = true,
    version = "1.0.0",
    itemId = `skill:${repository}`,
  } = {},
) {
  return decideForOwnOrganization(organizations, {
    repository,
    itemId,
    version,
    operation,
    isNewItem,
    scan,
    setting,
    evidence,
  });
}

function pickAuthor(
  inventory,
  organizations,
  { starred = [], notNow = [] } = {},
) {
  return chooseAuthor({
    skills: inventory,
    starred,
    notNow,
    ownOrganizations: organizations,
  });
}

test("starts with noOrganizations treating synthetic CompleteTech-Skills as a normal provider", () => {
  const inventory = makeInventory();

  assert.deepEqual(noOrganizations, []);
  assert.equal(Object.isFrozen(noOrganizations), true);

  assert.equal(previewApproval(noOrganizations, OWN_REPO_A), null);
  assert.equal(previewApproval(noOrganizations, OWN_REPO_B), null);
  assert.equal(
    previewApproval(noOrganizations, UNRELATED_REPO, {
      evidence: orgGrant(UNRELATED_ORG),
    }),
    null,
  );

  assert.deepEqual(pickAuthor(inventory, noOrganizations), {
    repo: `${OWN_ORG_LOWER}/alpha-skills`,
    loads: 10,
  });
  assert.deepEqual(
    pickAuthor(inventory, noOrganizations, { starred: [OWN_REPO_A] }),
    {
      repo: `${OWN_ORG_LOWER}/beta-skills`,
      loads: 6,
    },
  );
});

test("self repository remains excluded from author reminders even before marking", () => {
  const inventory = [
    {
      repo: `github.com/${OWN_ORG_INPUT}/ct-toolbelts`,
      path: "skills/self",
      loads: 50,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    ...makeInventory(),
  ];

  assert.deepEqual(pickAuthor(inventory, noOrganizations), {
    repo: `${OWN_ORG_LOWER}/alpha-skills`,
    loads: 10,
  });
});

test("warning path requires confirmation and produces consistent effects only once accepted", async () => {
  const inventory = makeInventory();
  const seenLogins = [];
  const checkUnavailable = async (login) => {
    seenLogins.push(login);
    return "unavailable";
  };

  const pending = await markOrganization(
    noOrganizations,
    OWN_ORG_INPUT,
    checkUnavailable,
    false,
  );
  assert.equal(pending.status, "needs-confirmation");
  assert.match(pending.warning, /membership could not be checked/i);
  assert.deepEqual(seenLogins, [OWN_ORG_LOWER]);
  assert.deepEqual(noOrganizations, []);
  assert.equal(previewApproval(noOrganizations, OWN_REPO_A), null);
  assert.deepEqual(pickAuthor(inventory, noOrganizations), {
    repo: `${OWN_ORG_LOWER}/alpha-skills`,
    loads: 10,
  });

  const accepted = await markOrganization(
    noOrganizations,
    OWN_ORG_INPUT,
    checkUnavailable,
    true,
  );
  assert.equal(accepted.status, "marked");
  if (accepted.status !== "marked") return;
  assert.match(accepted.warning ?? "", /without confirmed membership/i);
  assert.deepEqual(accepted.organizations, [
    { login: OWN_ORG_LOWER, membership: "unchecked" },
  ]);

  assert.equal(
    previewApproval(accepted.organizations, OWN_REPO_A)?.outcome,
    "allowed",
  );
  assert.equal(
    previewApproval(accepted.organizations, OWN_REPO_B)?.outcome,
    "allowed",
  );
  assert.equal(
    previewApproval(accepted.organizations, UNRELATED_REPO, {
      evidence: orgGrant(UNRELATED_ORG),
    }),
    null,
  );
  assert.deepEqual(pickAuthor(inventory, accepted.organizations), {
    repo: `${UNRELATED_ORG}/helpful-skills`,
    loads: 3,
  });

  const failedDownload = previewApproval(accepted.organizations, OWN_REPO_A, {
    operation: "download",
    scan: "failed",
  });
  assert.equal(failedDownload?.outcome, "paused");
  assert.equal(failedDownload?.requiresHumanApproval, true);
});

test("not-member answer refuses marking with no side effects", async () => {
  const inventory = makeInventory();
  const refused = await markOrganization(
    noOrganizations,
    OWN_ORG_INPUT,
    async (login) => {
      assert.equal(login, OWN_ORG_LOWER);
      return "not-member";
    },
    true,
  );

  assert.equal(refused.status, "refused");
  assert.match(refused.reason, /not a member/i);
  assert.deepEqual(noOrganizations, []);
  assert.equal(previewApproval(noOrganizations, OWN_REPO_A), null);
  assert.deepEqual(pickAuthor(inventory, noOrganizations), {
    repo: `${OWN_ORG_LOWER}/alpha-skills`,
    loads: 10,
  });
});

test("confirmed path aligns approval previews and author eligibility across mark and unmark", async () => {
  const inventory = makeInventory();

  // Before marking
  assert.equal(previewApproval(noOrganizations, OWN_REPO_A), null);
  assert.equal(previewApproval(noOrganizations, OWN_REPO_B), null);
  assert.equal(
    previewApproval(noOrganizations, UNRELATED_REPO, {
      evidence: orgGrant(UNRELATED_ORG),
    }),
    null,
  );
  assert.deepEqual(pickAuthor(inventory, noOrganizations), {
    repo: `${OWN_ORG_LOWER}/alpha-skills`,
    loads: 10,
  });

  // Confirmed mark
  const marked = await markOrganization(
    noOrganizations,
    OWN_ORG_INPUT,
    async (login) => {
      assert.equal(login, OWN_ORG_LOWER);
      return "member";
    },
    false,
  );
  assert.equal(marked.status, "marked");
  if (marked.status !== "marked") return;
  assert.equal(marked.warning, null);
  assert.deepEqual(marked.organizations, [
    { login: OWN_ORG_LOWER, membership: "confirmed" },
  ]);

  // While marked: both own repos use org approval and are excluded from reminders
  for (const repo of [OWN_REPO_A, OWN_REPO_B]) {
    assert.equal(
      previewApproval(marked.organizations, repo, { operation: "download" })
        ?.outcome,
      "allowed",
    );
    assert.equal(
      previewApproval(marked.organizations, repo, { operation: "load" })
        ?.outcome,
      "allowed",
    );
    assert.equal(
      previewApproval(marked.organizations, repo, {
        evidence: orgGrant(UNRELATED_ORG),
      })?.outcome,
      "approval-required",
    );
    const paused = previewApproval(marked.organizations, repo, {
      scan: "failed",
    });
    assert.equal(paused?.outcome, "paused");
    assert.equal(paused?.requiresHumanApproval, true);
  }

  // Unrelated owner remains unaffected and eligible
  assert.equal(
    previewApproval(marked.organizations, UNRELATED_REPO, {
      evidence: orgGrant(UNRELATED_ORG),
    }),
    null,
  );
  assert.deepEqual(pickAuthor(inventory, marked.organizations), {
    repo: `${UNRELATED_ORG}/helpful-skills`,
    loads: 3,
  });

  // Unavailable re-check preserves confirmed membership with warning
  const rechecked = await markOrganization(
    marked.organizations,
    OWN_ORG_INPUT,
    async () => "unavailable",
    true,
  );
  assert.equal(rechecked.status, "marked");
  if (rechecked.status !== "marked") return;
  assert.deepEqual(rechecked.organizations, [
    { login: OWN_ORG_LOWER, membership: "confirmed" },
  ]);
  assert.match(rechecked.warning ?? "", /previously confirmed/i);

  // After unmarking with different casing: both own repos return to normal behavior
  const unmarked = unmarkOrganization(
    rechecked.organizations,
    OWN_ORG_INPUT.toUpperCase(),
  );
  assert.deepEqual(unmarked, []);
  assert.equal(previewApproval(unmarked, OWN_REPO_A), null);
  assert.equal(previewApproval(unmarked, OWN_REPO_B), null);
  assert.deepEqual(pickAuthor(inventory, unmarked), {
    repo: `${OWN_ORG_LOWER}/alpha-skills`,
    loads: 10,
  });
  assert.deepEqual(pickAuthor(inventory, unmarked, { notNow: [OWN_REPO_A] }), {
    repo: `${OWN_ORG_LOWER}/beta-skills`,
    loads: 6,
  });
  assert.deepEqual(noOrganizations, []);
});

test("case normalization covers stored logins, mark/unmark inputs, and mixed-case repositories", async () => {
  const mixedRepoA = `github.com/${OWN_ORG_INPUT}/Alpha-Skills`;
  const mixedRepoB = `github.com/${OWN_ORG_INPUT.toUpperCase()}/Beta-Skills`;
  const mixedInventory = [
    {
      repo: mixedRepoA,
      path: "skills/alpha",
      loads: 10,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: mixedRepoB,
      path: "skills/beta",
      loads: 6,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
    {
      repo: `github.com/${UNRELATED_ORG}/Helpful-Skills`,
      path: "skills/helpful",
      loads: 3,
      visibility: "public",
      openFlag: false,
      overridden: false,
    },
  ];

  // Raw mixed-case stored login still matches in both modules
  const rawOrganizations = Object.freeze([
    Object.freeze({ login: OWN_ORG_INPUT, membership: "confirmed" }),
  ]);
  assert.equal(
    previewApproval(rawOrganizations, OWN_REPO_A)?.outcome,
    "allowed",
  );
  assert.equal(
    previewApproval(rawOrganizations, OWN_REPO_B)?.outcome,
    "allowed",
  );
  assert.deepEqual(pickAuthor(mixedInventory, rawOrganizations), {
    repo: `${UNRELATED_ORG}/helpful-skills`,
    loads: 3,
  });

  // decideForOwnOrganization requires lowercase repository strings
  assert.equal(previewApproval(rawOrganizations, mixedRepoA), null);
  assert.equal(previewApproval(rawOrganizations, mixedRepoB), null);

  // markOrganization normalizes login case before checking and storing
  const marked = await markOrganization(
    noOrganizations,
    "CoMpLeTeTeCh-SkIlLs",
    async (login) => {
      assert.equal(login, OWN_ORG_LOWER);
      return "member";
    },
    false,
  );
  assert.equal(marked.status, "marked");
  if (marked.status !== "marked") return;
  assert.deepEqual(marked.organizations, [
    { login: OWN_ORG_LOWER, membership: "confirmed" },
  ]);

  // Removing with uppercase login clears the entry for both consumers
  const unmarked = unmarkOrganization(
    marked.organizations,
    OWN_ORG_INPUT.toUpperCase(),
  );
  assert.deepEqual(unmarked, []);
  assert.equal(previewApproval(unmarked, OWN_REPO_A), null);
  assert.deepEqual(pickAuthor(mixedInventory, unmarked), {
    repo: `${OWN_ORG_LOWER}/alpha-skills`,
    loads: 10,
  });
});

test("upgrading an unchecked organization to confirmed clears the warning while keeping both repos governed", async () => {
  const inventory = makeInventory();
  const unchecked = await markOrganization(
    noOrganizations,
    OWN_ORG_INPUT,
    async () => "unavailable",
    true,
  );
  assert.equal(unchecked.status, "marked");
  if (unchecked.status !== "marked") return;
  assert.equal(unchecked.organizations[0].membership, "unchecked");

  const confirmed = await markOrganization(
    unchecked.organizations,
    OWN_ORG_INPUT.toLowerCase(),
    async () => "member",
    false,
  );
  assert.equal(confirmed.status, "marked");
  if (confirmed.status !== "marked") return;
  assert.equal(confirmed.warning, null);
  assert.deepEqual(confirmed.organizations, [
    { login: OWN_ORG_LOWER, membership: "confirmed" },
  ]);

  assert.equal(
    previewApproval(confirmed.organizations, OWN_REPO_A)?.outcome,
    "allowed",
  );
  assert.equal(
    previewApproval(confirmed.organizations, OWN_REPO_B)?.outcome,
    "allowed",
  );
  assert.deepEqual(pickAuthor(inventory, confirmed.organizations), {
    repo: `${UNRELATED_ORG}/helpful-skills`,
    loads: 3,
  });
});
