import test from "node:test";
import assert from "node:assert/strict";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const API = "https://api.github.com";
const SHARED_REPO = "example-org/shared-skills";
const OTHER_REPO = "other-org/alt-skills";
const MISSING_REPO = "example-org/missing-facts";

const SHARED_COMMIT = "1".repeat(40);
const FORK_ONLY_COMMIT = "2".repeat(40);
const MISSING_FACT_COMMIT = "3".repeat(40);
const SHARED_TIP = "a".repeat(40);
const OTHER_TIP = "b".repeat(40);
const MERGE_BASE = "c".repeat(40);

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeBeltFile({ name, version, description, items }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "items:",
  ];

  for (const item of items) {
    if (item.kind === "tool") {
      lines.push(
        "  - kind: tool",
        `    server: ${item.server}`,
        `    package: ${item.package}`,
        "    tools:",
        ...item.tools.flatMap((tool) => [
          `      - name: ${tool.name}`,
          `        fingerprint: ${tool.fingerprint}`,
        ]),
      );
      continue;
    }
    lines.push(
      "  - kind: skill",
      `    name: ${item.name}`,
      `    repo: ${item.repo}`,
      `    path: ${item.path}`,
      `    commit: "${item.commit}"`,
    );
  }

  return {
    name: `${name}.yaml`,
    text: `${lines.join("\n")}\n`,
  };
}

function createSyntheticFacts() {
  return new Map([
    [
      SHARED_REPO,
      {
        branch: "main",
        tip: SHARED_TIP,
        compares: new Map([
          [
            SHARED_COMMIT,
            {
              status: "ahead",
              ahead_by: 3,
              behind_by: 0,
              merge_base_commit: { sha: SHARED_COMMIT },
            },
          ],
          [
            FORK_ONLY_COMMIT,
            {
              status: "diverged",
              ahead_by: 2,
              behind_by: 1,
              merge_base_commit: { sha: MERGE_BASE },
            },
          ],
        ]),
      },
    ],
    [
      OTHER_REPO,
      {
        branch: "trunk",
        tip: OTHER_TIP,
        compares: new Map([
          [
            SHARED_COMMIT,
            {
              status: "behind",
              ahead_by: 0,
              behind_by: 1,
              merge_base_commit: { sha: OTHER_TIP },
            },
          ],
        ]),
      },
    ],
  ]);
}

function createOfflineCheck(facts, callLog = []) {
  return createMembershipCheck({
    now: () => 1_000,
    fetch: async (url) => {
      const href = String(url);
      callLog.push(href);

      for (const [repository, entry] of facts) {
        if (href === `${API}/repos/${repository}`) {
          return jsonResponse({
            full_name: repository,
            default_branch: entry.branch,
          });
        }
        if (href === `${API}/repos/${repository}/branches/${entry.branch}`) {
          return jsonResponse({ commit: { sha: entry.tip } });
        }
        const comparePrefix = `${API}/repos/${repository}/compare/`;
        if (href.startsWith(comparePrefix)) {
          const rest = href.slice(comparePrefix.length);
          const match = /^([a-f\d]{40})\.\.\.([a-f\d]{40})\?per_page=1$/.exec(
            rest,
          );
          if (match && match[2] === entry.tip) {
            const response = entry.compares.get(match[1]);
            if (response !== undefined) {
              return jsonResponse(response);
            }
            return jsonResponse({ message: "missing compare fact" }, 404);
          }
        }
      }

      if (href.startsWith(`${API}/repos/${MISSING_REPO}`)) {
        throw new TypeError("synthetic offline missing repository");
      }

      throw new Error(`Unexpected synthetic request: ${href}`);
    },
  });
}

function buildValidList(files) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true, JSON.stringify(built));
  return built;
}

function flattenItems(list) {
  return list.belts.flatMap((entry) => entry.belt.items);
}

async function assertMatchesSharedCheck(evidence, facts) {
  const seen = new Set();
  for (const group of evidence.groups) {
    const key = `${group.repository}@${group.commit}`;
    assert.equal(seen.has(key), false, `duplicate group for ${key}`);
    seen.add(key);

    const directCheck = createOfflineCheck(facts);
    const directVerdict = await directCheck(group.repository, group.commit);
    assert.deepEqual(
      group.membership,
      directVerdict,
      `group verdict mismatch for ${key}`,
    );
    assert.equal(
      isTrustedCommit(group.membership),
      directVerdict.status === "member",
      `trust decision mismatch for ${key}`,
    );
  }

  for (const skill of evidence.skills) {
    const group = evidence.groups.find(
      (entry) =>
        entry.repository === skill.repository &&
        entry.commit === skill.fullCommit,
    );
    assert.ok(group, `missing group for ${skill.name}`);
    assert.deepEqual(skill.membership, group.membership);
    assert.equal(
      isTrustedCommit(skill.membership),
      skill.membership.status === "member",
    );
  }
}

test("reconciles built belt pins across shared folders, same SHA in another repo, pin swap, and reversed order", async () => {
  const facts = createSyntheticFacts();

  const beltAlpha = makeBeltFile({
    name: "alpha",
    version: "1.0.0",
    description: "First belt sharing a commit on main.",
    items: [
      {
        kind: "skill",
        name: "alpha-skill",
        repo: `github.com/${SHARED_REPO}`,
        path: "skills/alpha-folder",
        commit: SHARED_COMMIT,
      },
      {
        kind: "tool",
        server: "alpha-tools",
        package: "npm:@example-org/alpha-tools@1.0.0",
        tools: [{ name: "ping", fingerprint: `sha256:${"0".repeat(64)}` }],
      },
    ],
  });

  const beltBeta = makeBeltFile({
    name: "beta",
    version: "1.0.0",
    description: "Second belt sharing the same commit in another folder.",
    items: [
      {
        kind: "skill",
        name: "beta-skill",
        repo: `github.com/${SHARED_REPO}`,
        path: "skills/beta-folder",
        commit: SHARED_COMMIT,
      },
    ],
  });

  const beltGamma = makeBeltFile({
    name: "gamma",
    version: "1.0.0",
    description: "Third belt reusing the same commit id in another repo.",
    items: [
      {
        kind: "skill",
        name: "gamma-skill",
        repo: `github.com/${OTHER_REPO}`,
        path: "skills/gamma-folder",
        commit: SHARED_COMMIT,
      },
    ],
  });

  const initialBuilt = buildValidList([beltAlpha, beltBeta, beltGamma]);
  assert.deepEqual(
    initialBuilt.list.belts.map((entry) => entry.file),
    ["belts/alpha.yaml", "belts/beta.yaml", "belts/gamma.yaml"],
  );

  const initialCalls = [];
  const initialEvidence = await collectBeltCommitEvidence(
    flattenItems(initialBuilt.list),
    createOfflineCheck(facts, initialCalls),
  );

  assert.equal(initialEvidence.checkedGroups, 2);
  assert.equal(initialEvidence.status, "has-not-member");
  assert.equal(initialEvidence.memberCount, 2);
  assert.equal(initialEvidence.notMemberCount, 1);
  assert.equal(initialEvidence.unknownCount, 0);

  assert.deepEqual(
    initialEvidence.groups.map(({ repository, commit, skillCount }) => ({
      repository,
      commit,
      skillCount,
    })),
    [
      { repository: SHARED_REPO, commit: SHARED_COMMIT, skillCount: 2 },
      { repository: OTHER_REPO, commit: SHARED_COMMIT, skillCount: 1 },
    ],
  );
  assert.deepEqual(
    initialEvidence.skills.map(
      ({ index, name, repository, path, commit, membership }) => ({
        index,
        name,
        repository,
        path,
        commit,
        status: membership.status,
      }),
    ),
    [
      {
        index: 0,
        name: "alpha-skill",
        repository: SHARED_REPO,
        path: "skills/alpha-folder",
        commit: SHARED_COMMIT,
        status: "member",
      },
      {
        index: 2,
        name: "beta-skill",
        repository: SHARED_REPO,
        path: "skills/beta-folder",
        commit: SHARED_COMMIT,
        status: "member",
      },
      {
        index: 3,
        name: "gamma-skill",
        repository: OTHER_REPO,
        path: "skills/gamma-folder",
        commit: SHARED_COMMIT,
        status: "not-member",
      },
    ],
  );

  assert.equal(
    initialCalls.filter(
      (url) =>
        url ===
        `${API}/repos/${SHARED_REPO}/compare/${SHARED_COMMIT}...${SHARED_TIP}?per_page=1`,
    ).length,
    1,
    "shared repo+commit must be compared once",
  );
  assert.equal(
    initialCalls.filter(
      (url) =>
        url ===
        `${API}/repos/${OTHER_REPO}/compare/${SHARED_COMMIT}...${OTHER_TIP}?per_page=1`,
    ).length,
    2,
    "same commit id in another repo is compared separately (including one tip-refresh recheck on not-member)",
  );

  await assertMatchesSharedCheck(initialEvidence, facts);

  const beltBetaSwapped = makeBeltFile({
    name: "beta",
    version: "1.0.1",
    description: "Second belt updated to a fork-only commit.",
    items: [
      {
        kind: "skill",
        name: "beta-skill",
        repo: `github.com/${SHARED_REPO}`,
        path: "skills/beta-folder",
        commit: FORK_ONLY_COMMIT,
      },
    ],
  });

  const rebuilt = buildValidList([beltGamma, beltBetaSwapped, beltAlpha]);
  assert.deepEqual(
    rebuilt.list.belts.map((entry) => entry.file),
    ["belts/alpha.yaml", "belts/beta.yaml", "belts/gamma.yaml"],
  );
  assert.equal(rebuilt.list.belts[0].sha256, initialBuilt.list.belts[0].sha256);
  assert.notEqual(
    rebuilt.list.belts[1].sha256,
    initialBuilt.list.belts[1].sha256,
  );
  assert.equal(rebuilt.list.belts[2].sha256, initialBuilt.list.belts[2].sha256);

  const rebuiltEvidence = await collectBeltCommitEvidence(
    flattenItems(rebuilt.list),
    createOfflineCheck(facts),
  );

  assert.equal(rebuiltEvidence.checkedGroups, 3);
  assert.equal(rebuiltEvidence.status, "has-not-member");
  assert.equal(rebuiltEvidence.memberCount, 1);
  assert.equal(rebuiltEvidence.notMemberCount, 2);
  assert.equal(rebuiltEvidence.unknownCount, 0);

  assert.deepEqual(
    rebuiltEvidence.groups.map(({ repository, commit, skillCount }) => ({
      repository,
      commit,
      skillCount,
    })),
    [
      { repository: SHARED_REPO, commit: SHARED_COMMIT, skillCount: 1 },
      { repository: SHARED_REPO, commit: FORK_ONLY_COMMIT, skillCount: 1 },
      { repository: OTHER_REPO, commit: SHARED_COMMIT, skillCount: 1 },
    ],
  );
  assert.deepEqual(
    rebuiltEvidence.skills.map(
      ({ index, name, repository, path, commit, membership }) => ({
        index,
        name,
        repository,
        path,
        commit,
        status: membership.status,
      }),
    ),
    [
      {
        index: 0,
        name: "alpha-skill",
        repository: SHARED_REPO,
        path: "skills/alpha-folder",
        commit: SHARED_COMMIT,
        status: "member",
      },
      {
        index: 2,
        name: "beta-skill",
        repository: SHARED_REPO,
        path: "skills/beta-folder",
        commit: FORK_ONLY_COMMIT,
        status: "not-member",
      },
      {
        index: 3,
        name: "gamma-skill",
        repository: OTHER_REPO,
        path: "skills/gamma-folder",
        commit: SHARED_COMMIT,
        status: "not-member",
      },
    ],
  );

  await assertMatchesSharedCheck(rebuiltEvidence, facts);
});

test("missing branch or compare facts never pass after building belts", async () => {
  const facts = createSyntheticFacts();

  const beltKnownMember = makeBeltFile({
    name: "alpha",
    version: "1.0.0",
    description: "Belt with a known member commit.",
    items: [
      {
        kind: "skill",
        name: "known-member",
        repo: `github.com/${SHARED_REPO}`,
        path: "skills/member",
        commit: SHARED_COMMIT,
      },
    ],
  });

  const beltMissingCompare = makeBeltFile({
    name: "beta",
    version: "1.0.0",
    description: "Belt with a commit missing compare facts.",
    items: [
      {
        kind: "skill",
        name: "missing-compare",
        repo: `github.com/${SHARED_REPO}`,
        path: "skills/missing-compare",
        commit: MISSING_FACT_COMMIT,
      },
    ],
  });

  const beltMissingRepo = makeBeltFile({
    name: "gamma",
    version: "1.0.0",
    description: "Belt whose repository facts are unavailable offline.",
    items: [
      {
        kind: "skill",
        name: "missing-repo",
        repo: `github.com/${MISSING_REPO}`,
        path: "skills/missing-repo",
        commit: SHARED_COMMIT,
      },
    ],
  });

  const built = buildValidList([
    beltMissingRepo,
    beltMissingCompare,
    beltKnownMember,
  ]);
  const evidence = await collectBeltCommitEvidence(
    flattenItems(built.list),
    createOfflineCheck(facts),
  );

  assert.equal(evidence.status, "unknown");
  assert.notEqual(evidence.status, "all-members");
  assert.equal(evidence.checkedGroups, 3);
  assert.equal(evidence.memberCount, 1);
  assert.equal(evidence.notMemberCount, 0);
  assert.equal(evidence.unknownCount, 2);

  assert.deepEqual(
    evidence.skills.map(({ name, repository, commit, membership }) => ({
      name,
      repository,
      commit,
      membership,
    })),
    [
      {
        name: "known-member",
        repository: SHARED_REPO,
        commit: SHARED_COMMIT,
        membership: { status: "member", branch: "main", tip: SHARED_TIP },
      },
      {
        name: "missing-compare",
        repository: SHARED_REPO,
        commit: MISSING_FACT_COMMIT,
        membership: { status: "unknown", reason: "not-found" },
      },
      {
        name: "missing-repo",
        repository: MISSING_REPO,
        commit: SHARED_COMMIT,
        membership: { status: "unknown", reason: "offline" },
      },
    ],
  );

  for (const skill of evidence.skills) {
    if (skill.name !== "known-member") {
      assert.equal(isTrustedCommit(skill.membership), false);
    }
  }

  await assertMatchesSharedCheck(evidence, facts);
});
