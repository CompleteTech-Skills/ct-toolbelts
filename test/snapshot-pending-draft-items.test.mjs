import assert from "node:assert/strict";
import test from "node:test";
import { createBeltDraft } from "../packages/core/src/belt-draft.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const makeSkill = (overrides = {}) => ({
  kind: "skill",
  name: "check-site",
  repo: "github.com/example-org/sample-skills",
  path: "skills/check-site",
  commit: "1".repeat(40),
  found_on: ["skills.sh"],
  ...overrides,
});

const makeTool = (overrides = {}) => ({
  kind: "tool",
  server: "site-tools",
  package: "npm:@example-org/site-tools@1.0.0",
  tools: [
    {
      name: "check_links",
      fingerprint: `sha256:${"a".repeat(64)}`,
    },
  ],
  ...overrides,
});

const makeBelt = (items = []) => ({
  format_version: 1,
  name: "starter",
  version: "1.0.0",
  items,
});

test("pending skill draft item preserves ref, commit, source list, and need across caller mutations", async () => {
  const draft = createBeltDraft({ needs: ["lint", "test"] });
  const gate = deferred();
  const candidate = {
    ref: { kind: "skill", id: "skill-original" },
    item: makeSkill(),
    foundOn: "skills.sh",
    need: "lint",
  };

  const addPromise = draft.add(candidate, async () => {
    candidate.ref.kind = "tool";
    candidate.ref.id = "skill-mutated";
    candidate.item.name = "renamed";
    candidate.item.repo = "github.com/other/repo";
    candidate.item.path = "skills/other";
    candidate.item.commit = "9".repeat(40);
    candidate.item.found_on.push("skillsmp");
    candidate.item.found_on[0] = "tampered";
    candidate.need = "test";
    return gate.promise;
  });

  gate.resolve({ status: "loaded" });
  assert.deepEqual(await addPromise, { status: "added" });

  const added = draft.added();
  assert.deepEqual(added, [
    {
      ref: { kind: "skill", id: "skill-original" },
      item: makeSkill(),
    },
  ]);

  assert.deepEqual(draft.missing(), ["test"]);
  assert.equal(draft.remove({ kind: "skill", id: "skill-mutated" }), false);
  assert.equal(draft.remove({ kind: "tool", id: "skill-mutated" }), false);
  assert.equal(draft.remove({ kind: "skill", id: "skill-original" }), true);
  assert.deepEqual(draft.added(), []);
  assert.deepEqual(draft.missing(), ["lint", "test"]);
});

test("pending tool draft item preserves ref, fingerprint, and single-tool array across caller mutations", async () => {
  const draft = createBeltDraft({ needs: ["links", "audit"] });
  const gate = deferred();
  const originalFingerprint = `sha256:${"a".repeat(64)}`;
  const candidate = {
    ref: { kind: "tool", id: "tool-original" },
    item: makeTool({
      tools: [{ name: "check_links", fingerprint: originalFingerprint }],
    }),
    foundOn: "mcp-registry",
    need: "links",
  };

  const addPromise = draft.add(candidate, async () => {
    candidate.ref.id = "tool-mutated";
    candidate.item.server = "other-server";
    candidate.item.package = "npm:@example-org/site-tools@9.9.9";
    candidate.item.tools[0].name = "other_tool";
    candidate.item.tools[0].fingerprint = `sha256:${"f".repeat(64)}`;
    candidate.item.tools.push({
      name: "extra_tool",
      fingerprint: `sha256:${"e".repeat(64)}`,
    });
    candidate.need = "audit";
    return gate.promise;
  });

  gate.resolve({ status: "loaded" });
  assert.deepEqual(await addPromise, { status: "added" });

  const added = draft.added();
  assert.deepEqual(added, [
    {
      ref: { kind: "tool", id: "tool-original" },
      item: makeTool({
        tools: [{ name: "check_links", fingerprint: originalFingerprint }],
      }),
    },
  ]);

  assert.deepEqual(draft.missing(), ["audit"]);
  assert.equal(draft.remove({ kind: "tool", id: "tool-mutated" }), false);
  assert.equal(draft.remove({ kind: "tool", id: "tool-original" }), true);
  assert.deepEqual(draft.added(), []);
  assert.deepEqual(draft.missing(), ["links", "audit"]);
});

test("concurrent additions for one identity keep the first snapshot and record every need", async () => {
  const draft = createBeltDraft({ needs: ["lint", "test"] });
  const gate = deferred();
  let calls = 0;

  const first = {
    ref: { kind: "skill", id: "first-ref" },
    item: makeSkill({ commit: "1".repeat(40), found_on: ["skills.sh"] }),
    foundOn: "skills.sh",
    need: "lint",
  };
  const second = {
    ref: { kind: "skill", id: "second-ref" },
    item: makeSkill({ commit: "2".repeat(40), found_on: ["clawhub"] }),
    foundOn: "clawhub",
    need: "test",
  };

  const firstPromise = draft.add(first, async () => {
    calls++;
    return gate.promise;
  });
  const secondPromise = draft.add(second, async () => {
    calls++;
    return { status: "loaded" };
  });

  first.ref.id = "first-mutated";
  first.item.commit = "8".repeat(40);
  first.item.found_on.push("mutated-first");
  first.need = "test";

  second.ref.id = "second-mutated";
  second.item.commit = "9".repeat(40);
  second.item.found_on.push("mutated-second");
  second.need = "lint";

  gate.resolve({ status: "loaded" });
  assert.deepEqual(await Promise.all([firstPromise, secondPromise]), [
    { status: "added" },
    { status: "added" },
  ]);
  assert.equal(calls, 1);

  assert.deepEqual(draft.added(), [
    {
      ref: { kind: "skill", id: "first-ref" },
      item: makeSkill({ commit: "1".repeat(40), found_on: ["skills.sh"] }),
    },
  ]);
  assert.deepEqual(draft.missing(), []);

  assert.equal(draft.remove({ kind: "skill", id: "second-ref" }), false);
  assert.equal(draft.remove({ kind: "skill", id: "first-mutated" }), false);
  assert.equal(draft.remove({ kind: "skill", id: "first-ref" }), true);
  assert.deepEqual(draft.missing(), ["lint", "test"]);
});

test("refusal leaves no side effects and retry snapshots the retried candidate", async () => {
  const draft = createBeltDraft({ needs: ["lint", "test"] });
  const firstGate = deferred();
  const retryGate = deferred();

  const refusedCandidate = {
    ref: { kind: "skill", id: "refused-ref" },
    item: makeSkill({ commit: "1".repeat(40), found_on: ["skills.sh"] }),
    foundOn: "skills.sh",
    need: "lint",
  };

  const refusedPromise = draft.add(refusedCandidate, async () => {
    refusedCandidate.item.commit = "7".repeat(40);
    refusedCandidate.item.found_on.push("mutated-refused");
    return firstGate.promise;
  });

  firstGate.resolve({ status: "refused", message: "blocked by policy" });
  assert.deepEqual(await refusedPromise, {
    status: "refused",
    message: "blocked by policy",
  });
  assert.deepEqual(draft.added(), []);
  assert.deepEqual(draft.missing(), ["lint", "test"]);

  const retryCandidate = {
    ref: { kind: "skill", id: "retry-ref" },
    item: makeSkill({ commit: "2".repeat(40), found_on: ["skillsmp"] }),
    foundOn: "skillsmp",
    need: "lint",
  };

  const retryPromise = draft.add(retryCandidate, async () => {
    retryCandidate.ref.id = "retry-mutated";
    retryCandidate.item.commit = "3".repeat(40);
    retryCandidate.item.found_on.push("mutated-retry");
    retryCandidate.need = "test";
    return retryGate.promise;
  });

  retryGate.resolve({ status: "loaded" });
  assert.deepEqual(await retryPromise, { status: "added" });

  assert.deepEqual(draft.added(), [
    {
      ref: { kind: "skill", id: "retry-ref" },
      item: makeSkill({ commit: "2".repeat(40), found_on: ["skillsmp"] }),
    },
  ]);
  assert.deepEqual(draft.missing(), ["test"]);
  assert.equal(draft.remove({ kind: "skill", id: "retry-mutated" }), false);
  assert.equal(draft.remove({ kind: "skill", id: "retry-ref" }), true);
  assert.deepEqual(draft.missing(), ["lint", "test"]);
});

test("starting belt and deduplication rules are preserved alongside pending snapshots", async () => {
  const starterSkill = makeSkill({
    name: "base-skill",
    path: "skills/base-skill",
    commit: "0".repeat(40),
  });
  const start = {
    id: "partial-1",
    belt: makeBelt([starterSkill]),
    matched: ["base"],
    missing: ["lint", "test"],
  };
  const startBefore = structuredClone(start);
  const draft = createBeltDraft({ needs: ["base", "lint", "test"], start });

  let calls = 0;
  const duplicateStart = {
    ref: { kind: "skill", id: "dup-start" },
    item: makeSkill({
      name: "base-skill",
      path: "skills/base-skill",
      commit: "f".repeat(40),
    }),
    foundOn: "skills.sh",
    need: "lint",
  };
  assert.deepEqual(
    await draft.add(duplicateStart, async () => {
      calls++;
      return { status: "loaded" };
    }),
    { status: "already-there" },
  );
  assert.equal(calls, 0);

  const gate = deferred();
  const fresh = {
    ref: { kind: "skill", id: "fresh-ref" },
    item: makeSkill({ commit: "4".repeat(40), found_on: ["skills.sh"] }),
    foundOn: "skills.sh",
    need: "lint",
  };
  const freshPromise = draft.add(fresh, async () => {
    calls++;
    fresh.item.commit = "5".repeat(40);
    return gate.promise;
  });
  gate.resolve({ status: "loaded" });
  assert.deepEqual(await freshPromise, { status: "added" });

  const duplicateAdded = {
    ref: { kind: "skill", id: "dup-added" },
    item: makeSkill({ commit: "6".repeat(40), found_on: ["clawhub"] }),
    foundOn: "clawhub",
    need: "test",
  };
  assert.deepEqual(
    await draft.add(duplicateAdded, async () => {
      calls++;
      return { status: "loaded" };
    }),
    { status: "already-there" },
  );
  assert.equal(calls, 1);
  assert.deepEqual(draft.missing(), []);
  assert.deepEqual(draft.added(), [
    {
      ref: { kind: "skill", id: "fresh-ref" },
      item: makeSkill({ commit: "4".repeat(40), found_on: ["skills.sh"] }),
    },
  ]);
  assert.deepEqual(start, startBefore);
});
