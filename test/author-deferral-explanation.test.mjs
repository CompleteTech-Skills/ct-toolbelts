import test from "node:test";
import assert from "node:assert/strict";
import {
  compareAuthorDeferralFromHistory,
  explainAuthorDeferralFromHistory,
} from "../packages/core/src/author-deferral-explanation.ts";
import { explainAuthorFromHistory } from "../packages/core/src/author-credit-history-explanation.ts";
import { sayNotNow } from "../packages/core/src/star-author.ts";

const TIME = "2026-12-30T12:00:00.000Z";

function historyFor(repoFolders) {
  const history = [];
  const metadata = [];

  for (const [repo, folders] of Object.entries(repoFolders)) {
    for (const [path, spec] of Object.entries(folders)) {
      const loads = typeof spec === "number" ? spec : spec.loads;
      const meta = typeof spec === "number" ? {} : spec;
      const id = `skill:${repo.toLowerCase()}:${path}`;
      const events = Array.from({ length: loads }, (_, index) => ({
        type: "load",
        item: { kind: "skill", id },
        cause: "user",
        time: TIME,
        round: index + 1,
      }));
      history.push({
        events,
        origins: { [id]: { repo, path } },
      });
      metadata.push({
        repo,
        path,
        visibility: meta.visibility ?? "public",
        openFlag: meta.openFlag ?? false,
        overridden: meta.overridden ?? false,
      });
    }
  }

  return { history, metadata };
}

function makeInput(
  repoFolders,
  { starred = [], notNow = [], ownOrganizations = [] } = {},
) {
  const { history, metadata } = historyFor(repoFolders);
  return { history, metadata, starred, notNow, ownOrganizations };
}

test("explains why a lower-use repository is selected after Not now", () => {
  const input = makeInput(
    {
      "alice/skills": { "skills/a": 5 },
      "bob/tools": { "skills/b": 2 },
      "carol/labs": { "skills/c": 1 },
    },
    { notNow: ["alice/skills"] },
  );

  const comparison = compareAuthorDeferralFromHistory(input);
  assert.deepEqual(comparison, {
    selected: { repo: "bob/tools", loads: 2 },
    withoutDeferrals: { repo: "alice/skills", loads: 5 },
    changedWinner: true,
    allEligibleDeferred: false,
    next: { repo: "carol/labs", loads: 1 },
  });

  const text = explainAuthorDeferralFromHistory(input);
  assert.equal(
    text,
    "Next author: bob/tools (2 loads). Deferral changed the winner from alice/skills (5 loads). Not every eligible repository was deferred. Next eligible repository after Not now: carol/labs (1 load).",
  );

  // The existing history explanation still accounts only for the winner's load total.
  assert.equal(
    explainAuthorFromHistory(input),
    "Next author: bob/tools — 2 loads across 1 skill folder: skills/b (2).",
  );
});

test("handles tied totals across deferrals and explains the tie", () => {
  const base = makeInput({
    "alice/skills": { "skills/a": 3 },
    "bob/tools": { "skills/b": 3 },
    "carol/labs": { "skills/c": 1 },
  });

  const withoutDeferral = compareAuthorDeferralFromHistory(base);
  assert.deepEqual(withoutDeferral, {
    selected: { repo: "alice/skills", loads: 3 },
    withoutDeferrals: { repo: "alice/skills", loads: 3 },
    changedWinner: false,
    allEligibleDeferred: false,
    next: { repo: "bob/tools", loads: 3 },
  });

  const deferredLeader = {
    ...base,
    notNow: ["alice/skills"],
  };
  assert.deepEqual(compareAuthorDeferralFromHistory(deferredLeader), {
    selected: { repo: "bob/tools", loads: 3 },
    withoutDeferrals: { repo: "alice/skills", loads: 3 },
    changedWinner: true,
    allEligibleDeferred: false,
    next: { repo: "carol/labs", loads: 1 },
  });
  assert.equal(
    explainAuthorDeferralFromHistory(deferredLeader),
    "Next author: bob/tools (3 loads). Deferral changed the winner from alice/skills (3 loads, tied). Not every eligible repository was deferred. Next eligible repository after Not now: carol/labs (1 load).",
  );
});

test("handles repeated deferrals and full rotation back to the oldest deferral", () => {
  const base = makeInput({
    "alice/skills": { "skills/a": 5 },
    "bob/tools": { "skills/b": 4 },
    "carol/labs": { "skills/c": 2 },
  });

  // Defer alice, bob, carol, then repeat bob so queue order is alice, carol, bob.
  let notNow = [];
  notNow = sayNotNow(notNow, "alice/skills");
  notNow = sayNotNow(notNow, "bob/tools");
  notNow = sayNotNow(notNow, "carol/labs");
  notNow = sayNotNow(notNow, "bob/tools");
  assert.deepEqual(notNow, ["alice/skills", "carol/labs", "bob/tools"]);

  // Head of full rotation matches the leader without deferrals.
  const wrappedLeader = { ...base, notNow };
  assert.deepEqual(compareAuthorDeferralFromHistory(wrappedLeader), {
    selected: { repo: "alice/skills", loads: 5 },
    withoutDeferrals: { repo: "alice/skills", loads: 5 },
    changedWinner: false,
    allEligibleDeferred: true,
    next: { repo: "carol/labs", loads: 2 },
  });
  assert.equal(
    explainAuthorDeferralFromHistory(wrappedLeader),
    "Next author: alice/skills (5 loads). Deferral did not change the winner. Every eligible repository was deferred. Next eligible repository after Not now: carol/labs (2 loads).",
  );

  // Repeat deferral of alice with mixed case and prefix moves her to the back.
  const afterRepeat = {
    ...base,
    notNow: [...notNow, "github.com/Alice/Skills"],
  };
  assert.deepEqual(compareAuthorDeferralFromHistory(afterRepeat), {
    selected: { repo: "carol/labs", loads: 2 },
    withoutDeferrals: { repo: "alice/skills", loads: 5 },
    changedWinner: true,
    allEligibleDeferred: true,
    next: { repo: "bob/tools", loads: 4 },
  });
  assert.equal(
    explainAuthorDeferralFromHistory(afterRepeat),
    "Next author: carol/labs (2 loads). Deferral changed the winner from alice/skills (5 loads). Every eligible repository was deferred. Next eligible repository after Not now: bob/tools (4 loads).",
  );
});

test("keeps private, excluded, own-org, self, flagged, overridden, and starred names out of the explanation", () => {
  const input = makeInput(
    {
      "private-owner/secret-repo": {
        "skills/p": { loads: 50, visibility: "private" },
      },
      "unknown-owner/unknown-repo": {
        "skills/u": { loads: 40, visibility: "unknown" },
      },
      "my-org/internal-repo": { "skills/o": 30 },
      "completetech-skills/ct-toolbelts": { "skills/s": 25 },
      "flagged-owner/flagged-repo": {
        "skills/f": { loads: 20, openFlag: true },
      },
      "override-owner/override-repo": {
        "skills/ov": { loads: 15, overridden: true },
      },
      "starred-owner/starred-repo": { "skills/st": 12 },
      "alice/eligible": { "skills/a": 4 },
      "bob/runner-up": { "skills/b": 2 },
    },
    {
      starred: ["starred-owner/starred-repo"],
      notNow: [
        "private-owner/secret-repo",
        "starred-owner/starred-repo",
        "invalid repo name",
      ],
      ownOrganizations: [{ login: "my-org", membership: "confirmed" }],
    },
  );

  // Deferring only ineligible repos does not change the eligible winner.
  const comparison = compareAuthorDeferralFromHistory(input);
  assert.deepEqual(comparison, {
    selected: { repo: "alice/eligible", loads: 4 },
    withoutDeferrals: { repo: "alice/eligible", loads: 4 },
    changedWinner: false,
    allEligibleDeferred: false,
    next: { repo: "bob/runner-up", loads: 2 },
  });

  const text = explainAuthorDeferralFromHistory(input);
  for (const hidden of [
    "private-owner",
    "secret-repo",
    "unknown-owner",
    "unknown-repo",
    "my-org",
    "internal-repo",
    "completetech-skills",
    "ct-toolbelts",
    "flagged-owner",
    "flagged-repo",
    "override-owner",
    "override-repo",
    "starred-owner",
    "starred-repo",
    "invalid repo name",
  ]) {
    assert.equal(text.includes(hidden), false, `should omit ${hidden}`);
    assert.equal(
      JSON.stringify(comparison).includes(hidden),
      false,
      `comparison should omit ${hidden}`,
    );
  }
});

test("handles a single eligible author before and after deferral", () => {
  const base = makeInput({
    "alice/only": { "skills/a": 2 },
  });

  assert.deepEqual(compareAuthorDeferralFromHistory(base), {
    selected: { repo: "alice/only", loads: 2 },
    withoutDeferrals: { repo: "alice/only", loads: 2 },
    changedWinner: false,
    allEligibleDeferred: false,
    next: null,
  });
  assert.equal(
    explainAuthorDeferralFromHistory(base),
    "Next author: alice/only (2 loads). Deferral did not change the winner. Not every eligible repository was deferred. No other eligible repository is next.",
  );

  const deferred = { ...base, notNow: ["github.com/ALICE/ONLY"] };
  assert.deepEqual(compareAuthorDeferralFromHistory(deferred), {
    selected: { repo: "alice/only", loads: 2 },
    withoutDeferrals: { repo: "alice/only", loads: 2 },
    changedWinner: false,
    allEligibleDeferred: true,
    next: null,
  });
  assert.equal(
    explainAuthorDeferralFromHistory(deferred),
    "Next author: alice/only (2 loads). Deferral did not change the winner. Every eligible repository was deferred. No other eligible repository is next.",
  );
});

test("returns null and empty string when no eligible authors exist", () => {
  const empty = makeInput({});
  assert.equal(compareAuthorDeferralFromHistory(empty), null);
  assert.equal(explainAuthorDeferralFromHistory(empty), "");

  const allIneligible = makeInput(
    {
      "private/skills": { "skills/p": { loads: 5, visibility: "private" } },
      "flagged/skills": { "skills/f": { loads: 4, openFlag: true } },
      "override/skills": { "skills/ov": { loads: 3, overridden: true } },
      "my-org/skills": { "skills/o": 2 },
      "starred/skills": { "skills/s": 1 },
    },
    {
      starred: ["starred/skills"],
      notNow: ["private/skills", "starred/skills"],
      ownOrganizations: [{ login: "my-org", membership: "confirmed" }],
    },
  );
  assert.equal(compareAuthorDeferralFromHistory(allIneligible), null);
  assert.equal(explainAuthorDeferralFromHistory(allIneligible), "");
});

test("does not mutate frozen inputs", () => {
  const input = makeInput(
    {
      "alice/skills": { "skills/a": 4 },
      "bob/tools": { "skills/b": 1 },
    },
    {
      starred: [],
      notNow: ["alice/skills"],
      ownOrganizations: [],
    },
  );
  Object.freeze(input.history);
  Object.freeze(input.metadata);
  Object.freeze(input.starred);
  Object.freeze(input.notNow);
  Object.freeze(input.ownOrganizations);
  Object.freeze(input);

  const comparison = compareAuthorDeferralFromHistory(input);
  assert.equal(comparison?.selected.repo, "bob/tools");
  assert.deepEqual(input.notNow, ["alice/skills"]);
});
