import test from "node:test";
import assert from "node:assert/strict";
import { countMembershipRequests } from "../packages/core/src/membership-request-cost.ts";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { createMembershipCheck } from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const REPO = "example/skills";
const TIP = "1".repeat(40);
const FORK = "2".repeat(40);
const MISSING = "3".repeat(40);

function skill(name, path, commit) {
  return { kind: "skill", name, repo: REPO, path, commit };
}

function json(status, value) {
  return new Response(JSON.stringify(value), { status });
}

function fixtureTransport() {
  return async (input) => {
    const url = String(input);
    if (url === `${API}/repos/${REPO}`) {
      return json(200, { full_name: REPO, default_branch: "main" });
    }
    if (url.includes("/branches/")) {
      return json(200, { commit: { sha: TIP } });
    }
    if (url.includes("/compare/")) {
      if (url.includes(`/${MISSING}...`))
        throw new Error("fixture unavailable");
      if (url.includes(`/${FORK}...`)) {
        return json(200, {
          status: "behind",
          behind_by: 1,
          ahead_by: 0,
          merge_base_commit: { sha: TIP },
        });
      }
    }
    throw new Error(`Unexpected fixture request: ${url}`);
  };
}

const belts = [
  [
    skill("tip-a", "skills/a", TIP),
    skill("tip-b", "skills/b", TIP),
    skill("fork", "skills/fork", FORK),
    skill("unavailable", "skills/unavailable", MISSING),
  ],
  [
    skill("repeat-tip", "skills/repeat", TIP),
    skill("repeat-same-pin", "skills/another-folder", TIP),
    skill("unavailable-again", "skills/unavailable-again", MISSING),
  ],
  [skill("after-expiry", "skills/after-expiry", TIP)],
];

async function run(mode) {
  let time = 0;
  const transport = countMembershipRequests(fixtureTransport());
  const shared = createMembershipCheck({
    fetch: transport.fetch,
    now: () => time,
    tipMaxAgeMs: 10,
  });
  const evidence = [];
  for (let index = 0; index < belts.length; index++) {
    if (index === 2) time = 11;
    const check =
      mode === "shared"
        ? shared
        : createMembershipCheck({
            fetch: transport.fetch,
            now: () => time,
            tipMaxAgeMs: 10,
          });
    evidence.push(await collectBeltCommitEvidence(belts[index], check));
  }
  return { evidence, counts: transport.counts };
}

test("shared membership checker saves lookups while preserving evidence and respecting tip expiry", async () => {
  const fresh = await run("fresh");
  const reused = await run("shared");

  const perSkill = (evidence) =>
    evidence.map((belt) =>
      belt.skills.map((entry) => ({
        name: entry.name,
        path: entry.path,
        repository: entry.repository,
        commit: entry.fullCommit,
        membership: entry.membership,
      })),
    );
  assert.deepEqual(perSkill(reused.evidence), perSkill(fresh.evidence));
  assert.equal(
    reused.evidence[0].skills.filter(
      (entry) => entry.membership.status === "not-member",
    ).length,
    1,
  );
  assert.equal(
    reused.evidence[0].skills.filter(
      (entry) => entry.membership.status === "unknown",
    ).length,
    1,
  );
  assert.equal(reused.evidence[1].skills[0].membership.status, "member");
  assert.equal(reused.evidence[2].skills[0].membership.status, "member");

  assert.deepEqual(fresh.counts, {
    repository: 4,
    branch: 4,
    comparison: 4,
    total: 12,
  });
  assert.deepEqual(reused.counts, {
    repository: 3,
    branch: 3,
    comparison: 4,
    total: 10,
  });
});
