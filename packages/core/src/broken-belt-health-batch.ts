import type { CommitMembershipCheck } from "./belt-commit-evidence.ts";
import type { Belt } from "./belt-reader.ts";
import { checkBeltHealth, type BeltHealth } from "./broken-belts.ts";
import type { CommitMembership } from "./commit-membership.ts";

function snapshotMembership(result: CommitMembership): CommitMembership {
  if (result.status === "unknown") {
    return result.retryAt === undefined
      ? { status: "unknown", reason: result.reason }
      : { status: "unknown", reason: result.reason, retryAt: result.retryAt };
  }
  return { status: result.status, branch: result.branch, tip: result.tip };
}

export async function checkBeltHealthBatch(
  belts: readonly Belt[],
  check: CommitMembershipCheck,
): Promise<BeltHealth[]> {
  // The first check can change even the belts we haven't reached yet.
  const snapshot = belts.map(({ format_version, name, version, items }) => ({
    format_version,
    name,
    version,
    items: items
      .filter((item) => item.kind === "skill")
      .map(({ kind, name, repo, path, commit }) => ({
        kind,
        name,
        repo,
        path,
        commit,
      })),
  }));

  const observations = new Map<string, Promise<CommitMembership>>();

  const checkOnce: CommitMembershipCheck = (repo, commit) => {
    const key = JSON.stringify([repo, commit]);
    let observation = observations.get(key);
    if (!observation) {
      // Share failures too, including a throw before the checker returns a promise.
      observation = Promise.resolve()
        .then(() => check(repo, commit))
        .then(snapshotMembership);
      observations.set(key, observation);
    }
    return observation;
  };

  const health: BeltHealth[] = [];
  for (const belt of snapshot) {
    health.push(await checkBeltHealth(belt, checkOnce));
  }
  return health;
}
