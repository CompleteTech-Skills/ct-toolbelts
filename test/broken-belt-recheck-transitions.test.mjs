import assert from "node:assert/strict";
import test from "node:test";
import { checkBeltHealth } from "../packages/core/src/broken-belts.ts";
import { compareBeltHealthRecheck } from "../packages/core/src/broken-belt-recheck-transitions.ts";

const sha1 = "1".repeat(40);
const sha2 = "2".repeat(40);
const sha3 = "3".repeat(40);
const sha4 = "4".repeat(40);

function makeSkill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function makeBelt(name, skills) {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    items: skills,
  };
}

function makeEvidence(skill, membership) {
  return {
    repo: skill.repo,
    path: skill.path,
    commit: skill.commit,
    membership,
  };
}

test("rejects mismatched belt names, invalid unchecked counts, and bad belt metadata", () => {
  const prev = { belt: "alpha", broken: [], unchecked: 0 };
  const curr = { belt: "beta", broken: [], unchecked: 0 };

  assert.throws(
    () => compareBeltHealthRecheck({ previous: prev, current: curr }),
    /different belts/i,
  );

  assert.throws(
    () =>
      compareBeltHealthRecheck({
        previous: { belt: "alpha", broken: [], unchecked: -1 },
        current: { belt: "alpha", broken: [], unchecked: 0 },
      }),
    /unchecked/i,
  );

  assert.throws(
    () =>
      compareBeltHealthRecheck({
        previous: { belt: "alpha", broken: [], unchecked: 0 },
        current: { belt: "alpha", broken: [], unchecked: 1.5 },
      }),
    /unchecked/i,
  );

  assert.throws(
    () =>
      compareBeltHealthRecheck({
        previous: { belt: "", broken: [], unchecked: 0 },
        current: { belt: "", broken: [], unchecked: 0 },
      }),
    /belt/i,
  );

  assert.throws(
    () =>
      compareBeltHealthRecheck({
        previous: { belt: "alpha", broken: [], unchecked: 0 },
        current: { belt: "alpha", broken: [], unchecked: 0 },
        currentBelt: makeBelt("other", []),
      }),
    /mismatch/i,
  );
});

test("tracks repeated failures and changed reasons on successive checkBeltHealth results", async () => {
  const repeated = makeSkill(
    "repeat-skill",
    "github.com/org/one",
    "skills/repeat",
    sha1,
  );
  const changed = makeSkill(
    "changed-skill",
    "github.com/org/two",
    "skills/changed",
    sha2,
  );
  const fresh = makeSkill(
    "fresh-skill",
    "github.com/org/three",
    "skills/fresh",
    sha3,
  );
  const belt = makeBelt("docs-belt", [repeated, changed, fresh]);

  const previous = await checkBeltHealth(belt, async (repo) => {
    if (repo === repeated.repo)
      return { status: "unknown", reason: "not-found" };
    if (repo === changed.repo)
      return { status: "not-member", branch: "main", tip: sha4 };
    return { status: "member", branch: "main", tip: sha3 };
  });

  const current = await checkBeltHealth(belt, async (repo) => {
    if (repo === repeated.repo)
      return { status: "unknown", reason: "not-found" };
    if (repo === changed.repo) return { status: "unknown", reason: "moved" };
    return { status: "unknown", reason: "not-found" };
  });

  const summary = compareBeltHealthRecheck({
    previous,
    current,
    currentBelt: belt,
  });

  assert.equal(summary.belt, "docs-belt");
  assert.equal(summary.needsAttention, true);
  assert.equal(summary.previousBrokenCount, 2);
  assert.equal(summary.currentBrokenCount, 3);
  assert.deepEqual(summary.counts, {
    stillBroken: 1,
    reasonChanged: 1,
    newlyBroken: 1,
    confirmedRepair: 0,
    removed: 0,
    pinChanged: 0,
    inconclusive: 0,
  });
  assert.deepEqual(summary.uncertainties, []);

  const byRepo = new Map(summary.transitions.map((t) => [t.repo, t]));
  assert.deepEqual(byRepo.get(repeated.repo), {
    status: "still-broken",
    repo: repeated.repo,
    path: repeated.path,
    commit: repeated.commit,
    previousName: repeated.name,
    currentName: repeated.name,
    renamed: false,
    previousReason: "not-found",
    currentReason: "not-found",
    needsAttention: true,
  });
  assert.deepEqual(byRepo.get(changed.repo), {
    status: "reason-changed",
    repo: changed.repo,
    path: changed.path,
    commit: changed.commit,
    previousName: changed.name,
    currentName: changed.name,
    renamed: false,
    previousReason: "not-member",
    currentReason: "moved",
    needsAttention: true,
  });
  assert.deepEqual(byRepo.get(fresh.repo), {
    status: "newly-broken",
    repo: fresh.repo,
    path: fresh.path,
    commit: fresh.commit,
    currentName: fresh.name,
    currentReason: "not-found",
    needsAttention: true,
  });

  assert.equal(summary.currentReasons.length, 3);
  assert.deepEqual(
    summary.currentReasons.map((r) => ({
      repo: r.repo,
      path: r.path,
      commit: r.commit,
      reason: r.reason,
      transition: r.transition,
    })),
    [
      {
        repo: repeated.repo,
        path: repeated.path,
        commit: repeated.commit,
        reason: "not-found",
        transition: "still-broken",
      },
      {
        repo: fresh.repo,
        path: fresh.path,
        commit: fresh.commit,
        reason: "not-found",
        transition: "newly-broken",
      },
      {
        repo: changed.repo,
        path: changed.path,
        commit: changed.commit,
        reason: "moved",
        transition: "reason-changed",
      },
    ],
  );
});

test("matches a renamed skill at an unchanged pin as the same reference", async () => {
  const oldSkill = makeSkill(
    "legacy-name",
    "github.com/org/repo",
    "skills/shared",
    sha1,
  );
  const renamedBroken = makeSkill(
    "renamed-skill",
    "github.com/org/repo",
    "skills/shared",
    sha1,
  );
  const oldRepaired = makeSkill(
    "old-repaired",
    "github.com/org/other",
    "skills/fixed",
    sha2,
  );
  const renamedRepaired = makeSkill(
    "new-repaired",
    "github.com/org/other",
    "skills/fixed",
    sha2,
  );

  const prevBelt = makeBelt("rename-belt", [oldSkill, oldRepaired]);
  const currBelt = makeBelt("rename-belt", [renamedBroken, renamedRepaired]);

  const previous = await checkBeltHealth(prevBelt, async (repo) => {
    if (repo === oldSkill.repo)
      return { status: "not-member", branch: "main", tip: sha3 };
    return { status: "unknown", reason: "not-found" };
  });

  const current = await checkBeltHealth(currBelt, async (repo) => {
    if (repo === renamedBroken.repo)
      return { status: "not-member", branch: "main", tip: sha3 };
    return { status: "member", branch: "main", tip: sha2 };
  });

  const summary = compareBeltHealthRecheck({
    previous,
    current,
    previousBelt: prevBelt,
    currentBelt: currBelt,
  });

  assert.equal(summary.counts.stillBroken, 1);
  assert.equal(summary.counts.confirmedRepair, 1);
  assert.equal(summary.counts.removed, 0);
  assert.equal(summary.counts.newlyBroken, 0);
  assert.equal(summary.counts.pinChanged, 0);

  const still = summary.transitions.find((t) => t.status === "still-broken");
  assert.equal(still.previousName, "legacy-name");
  assert.equal(still.currentName, "renamed-skill");
  assert.equal(still.renamed, true);
  assert.equal(still.repo, oldSkill.repo);
  assert.equal(still.path, oldSkill.path);
  assert.equal(still.commit, oldSkill.commit);

  const fixed = summary.transitions.find(
    (t) => t.status === "confirmed-repair",
  );
  assert.equal(fixed.previousName, "old-repaired");
  assert.equal(fixed.currentName, "new-repaired");
  assert.equal(fixed.renamed, true);
  assert.equal(fixed.evidenceSource, "aggregate-complete");
  assert.equal(fixed.needsAttention, false);
});

test("keeps sibling paths strictly distinct even on identical repo and commit", () => {
  const doc = makeSkill("doc", "github.com/org/mono", "skills/doc", sha1);
  const docV2 = makeSkill(
    "doc-v2",
    "github.com/org/mono",
    "skills/doc-v2",
    sha1,
  );
  const docNested = makeSkill(
    "doc-nested",
    "github.com/org/mono",
    "skills/doc/nested",
    sha1,
  );
  const belt = makeBelt("siblings-belt", [doc, docV2, docNested]);

  const previous = {
    belt: "siblings-belt",
    unchecked: 0,
    broken: [
      { ...doc, reason: "not-member" },
      { ...docV2, reason: "not-member" },
      { ...docNested, reason: "not-member" },
    ].map(({ kind: _k, ...rest }) => rest),
  };

  const current = {
    belt: "siblings-belt",
    unchecked: 1,
    broken: [
      {
        name: docNested.name,
        repo: docNested.repo,
        path: docNested.path,
        commit: docNested.commit,
        reason: "moved",
      },
    ],
  };

  const summary = compareBeltHealthRecheck({
    previous,
    current,
    currentBelt: belt,
    currentEvidence: [
      makeEvidence(doc, { status: "member", branch: "main", tip: sha1 }),
      makeEvidence(docV2, { status: "unknown", reason: "offline" }),
    ],
  });

  assert.equal(summary.needsAttention, true);
  assert.deepEqual(summary.counts, {
    stillBroken: 0,
    reasonChanged: 1,
    newlyBroken: 0,
    confirmedRepair: 1,
    removed: 0,
    pinChanged: 0,
    inconclusive: 1,
  });

  const byPath = new Map(summary.transitions.map((t) => [t.path, t]));
  assert.equal(byPath.get("skills/doc").status, "confirmed-repair");
  assert.equal(byPath.get("skills/doc").evidenceSource, "per-item");
  assert.equal(byPath.get("skills/doc-v2").status, "inconclusive");
  assert.equal(byPath.get("skills/doc-v2").uncertainty, "item-offline");
  assert.equal(byPath.get("skills/doc/nested").status, "reason-changed");
  assert.equal(byPath.get("skills/doc/nested").currentReason, "moved");
});

test("separates confirmed repair, removed reference, changed pin, and inconclusive recheck", () => {
  const repaired = makeSkill(
    "repaired",
    "github.com/org/repaired",
    "skills/a",
    sha1,
  );
  const removed = makeSkill(
    "removed",
    "github.com/org/removed",
    "skills/b",
    sha1,
  );
  const oldPin = makeSkill("pinned", "github.com/org/pinned", "skills/c", sha1);
  const newPin = makeSkill("pinned", "github.com/org/pinned", "skills/c", sha2);
  const ambiguous = makeSkill(
    "ambiguous",
    "github.com/org/ambiguous",
    "skills/d",
    sha1,
  );

  const prevBelt = makeBelt("mixed-transitions", [
    repaired,
    removed,
    oldPin,
    ambiguous,
  ]);
  const currBelt = makeBelt("mixed-transitions", [repaired, newPin, ambiguous]);

  const previous = {
    belt: "mixed-transitions",
    unchecked: 0,
    broken: [repaired, removed, oldPin, ambiguous].map(
      ({ kind: _k, ...rest }) => ({ ...rest, reason: "not-found" }),
    ),
  };

  // Second pass has unchecked=1, so per-item evidence is required to confirm repair.
  const current = {
    belt: "mixed-transitions",
    unchecked: 1,
    broken: [
      {
        name: newPin.name,
        repo: newPin.repo,
        path: newPin.path,
        commit: newPin.commit,
        reason: "not-member",
      },
    ],
  };

  const summary = compareBeltHealthRecheck({
    previous,
    current,
    previousBelt: prevBelt,
    currentBelt: currBelt,
    currentEvidence: [
      makeEvidence(repaired, { status: "member", branch: "main", tip: sha3 }),
      makeEvidence(ambiguous, { status: "unknown", reason: "rate-limited" }),
    ],
  });

  assert.equal(summary.needsAttention, true);
  assert.deepEqual(summary.counts, {
    stillBroken: 0,
    reasonChanged: 0,
    newlyBroken: 1,
    confirmedRepair: 1,
    removed: 1,
    pinChanged: 1,
    inconclusive: 1,
  });

  const byKey = new Map(
    summary.transitions.map((t) => [`${t.repo}#${t.path}@${t.commit}`, t]),
  );

  assert.equal(
    byKey.get(`${repaired.repo}#${repaired.path}@${repaired.commit}`).status,
    "confirmed-repair",
  );
  assert.equal(
    byKey.get(`${removed.repo}#${removed.path}@${removed.commit}`).status,
    "removed",
  );
  assert.equal(
    byKey.get(`${removed.repo}#${removed.path}@${removed.commit}`)
      .needsAttention,
    false,
  );

  const pinEntry = byKey.get(`${oldPin.repo}#${oldPin.path}@${oldPin.commit}`);
  assert.equal(pinEntry.status, "pin-changed");
  assert.deepEqual(pinEntry.replacementCommits, [sha2]);
  assert.equal(pinEntry.replacementStatus, "broken");
  assert.equal(pinEntry.needsAttention, false);

  const newPinEntry = byKey.get(
    `${newPin.repo}#${newPin.path}@${newPin.commit}`,
  );
  assert.equal(newPinEntry.status, "newly-broken");
  assert.equal(newPinEntry.needsAttention, true);

  const incEntry = byKey.get(
    `${ambiguous.repo}#${ambiguous.path}@${ambiguous.commit}`,
  );
  assert.equal(incEntry.status, "inconclusive");
  assert.equal(incEntry.uncertainty, "item-rate-limited");
  assert.equal(incEntry.needsAttention, true);

  assert.equal(summary.uncertainties.length, 1);
  assert.equal(summary.uncertainties[0].code, "item-rate-limited");
});

test("partially offline second pass refuses to resolve without matching per-item evidence", async () => {
  const first = makeSkill(
    "first",
    "github.com/org/first",
    "skills/first",
    sha1,
  );
  const second = makeSkill(
    "second",
    "github.com/org/second",
    "skills/second",
    sha2,
  );
  const belt = makeBelt("partial-belt", [first, second]);

  const previous = await checkBeltHealth(belt, async () => ({
    status: "not-member",
    branch: "main",
    tip: sha3,
  }));

  const current = await checkBeltHealth(belt, async (repo) => {
    if (repo === first.repo)
      return { status: "member", branch: "main", tip: sha1 };
    return { status: "unknown", reason: "offline" };
  });

  assert.equal(current.unchecked, 1);
  assert.equal(current.broken.length, 0);

  // Without per-item evidence, aggregate unchecked=1 makes BOTH inconclusive.
  const withoutEvidence = compareBeltHealthRecheck({
    previous,
    current,
    currentBelt: belt,
  });

  assert.equal(withoutEvidence.needsAttention, true);
  assert.equal(withoutEvidence.counts.confirmedRepair, 0);
  assert.equal(withoutEvidence.counts.inconclusive, 2);
  assert.equal(withoutEvidence.uncertainties.length, 2);
  for (const u of withoutEvidence.uncertainties) {
    assert.equal(u.code, "aggregate-unchecked");
  }

  // With per-item evidence for `first` only, `first` is confirmed repaired and `second` stays inconclusive.
  const withPartialEvidence = compareBeltHealthRecheck({
    previous,
    current,
    currentBelt: belt,
    currentEvidence: [
      makeEvidence(first, { status: "member", branch: "main", tip: sha1 }),
    ],
  });

  assert.equal(withPartialEvidence.needsAttention, true);
  assert.equal(withPartialEvidence.counts.confirmedRepair, 1);
  assert.equal(withPartialEvidence.counts.inconclusive, 1);
  const firstT = withPartialEvidence.transitions.find(
    (t) => t.repo === first.repo,
  );
  const secondT = withPartialEvidence.transitions.find(
    (t) => t.repo === second.repo,
  );
  assert.equal(firstT.status, "confirmed-repair");
  assert.equal(firstT.evidenceSource, "per-item");
  assert.equal(secondT.status, "inconclusive");
  assert.equal(secondT.uncertainty, "aggregate-unchecked");
});

test("conflicting per-item evidence never marks a broken reference as repaired", () => {
  const skill = makeSkill("s", "github.com/org/s", "skills/s", sha1);
  const belt = makeBelt("conflict-belt", [skill]);
  const previous = {
    belt: "conflict-belt",
    unchecked: 0,
    broken: [
      {
        name: skill.name,
        repo: skill.repo,
        path: skill.path,
        commit: skill.commit,
        reason: "not-found",
      },
    ],
  };
  const current = {
    belt: "conflict-belt",
    unchecked: 0,
    broken: [],
  };

  const summary = compareBeltHealthRecheck({
    previous,
    current,
    currentBelt: belt,
    currentEvidence: [
      makeEvidence(skill, { status: "member", branch: "main", tip: sha1 }),
      makeEvidence(skill, { status: "not-member", branch: "main", tip: sha2 }),
    ],
  });

  assert.equal(summary.needsAttention, true);
  assert.equal(summary.counts.confirmedRepair, 0);
  assert.equal(summary.counts.inconclusive, 1);
  assert.equal(summary.transitions[0].uncertainty, "conflicting-evidence");
  assert.equal(summary.uncertainties[0].code, "conflicting-evidence");
});

test("missing belt snapshot keeps disappeared reference inconclusive without per-item evidence", () => {
  const skill = makeSkill("s", "github.com/org/s", "skills/s", sha1);
  const previous = {
    belt: "no-manifest",
    unchecked: 0,
    broken: [
      {
        name: skill.name,
        repo: skill.repo,
        path: skill.path,
        commit: skill.commit,
        reason: "moved",
      },
    ],
  };
  const current = {
    belt: "no-manifest",
    unchecked: 0,
    broken: [],
  };

  const summary = compareBeltHealthRecheck({ previous, current });
  assert.equal(summary.needsAttention, true);
  assert.equal(summary.counts.confirmedRepair, 0);
  assert.equal(summary.counts.inconclusive, 1);
  assert.equal(summary.transitions[0].uncertainty, "missing-context");
});

test("does not mutate input objects and reports clean belt when all references stay healthy", () => {
  const previous = Object.freeze({
    belt: "clean-belt",
    unchecked: 0,
    broken: Object.freeze([]),
  });
  const current = Object.freeze({
    belt: "clean-belt",
    unchecked: 0,
    broken: Object.freeze([]),
  });

  const summary = compareBeltHealthRecheck({ previous, current });
  assert.equal(summary.belt, "clean-belt");
  assert.equal(summary.needsAttention, false);
  assert.deepEqual(summary.transitions, []);
  assert.deepEqual(summary.currentReasons, []);
  assert.deepEqual(summary.uncertainties, []);
});

test("changed pin with unchecked replacement records an outstanding uncertainty", () => {
  const oldPin = makeSkill("p", "github.com/org/p", "skills/p", sha1);
  const newPin = makeSkill("p", "github.com/org/p", "skills/p", sha2);
  const currBelt = makeBelt("pin-unchecked", [newPin]);

  const previous = {
    belt: "pin-unchecked",
    unchecked: 0,
    broken: [
      {
        name: oldPin.name,
        repo: oldPin.repo,
        path: oldPin.path,
        commit: oldPin.commit,
        reason: "not-member",
      },
    ],
  };
  const current = {
    belt: "pin-unchecked",
    unchecked: 1,
    broken: [],
  };

  const summary = compareBeltHealthRecheck({
    previous,
    current,
    currentBelt: currBelt,
  });

  assert.equal(summary.counts.pinChanged, 1);
  assert.equal(summary.transitions[0].replacementStatus, "unchecked");
  assert.equal(summary.needsAttention, true);
  assert.equal(summary.uncertainties.length, 1);
  assert.equal(summary.uncertainties[0].commit, sha2);
  assert.equal(summary.uncertainties[0].code, "aggregate-unchecked");
});
