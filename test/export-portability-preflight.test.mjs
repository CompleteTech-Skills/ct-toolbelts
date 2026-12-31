import assert from "node:assert/strict";
import test from "node:test";
import {
  cancelExportPortabilityReview,
  computeExportEntryRevision,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

function makeEntry(overrides = {}) {
  const baseBelt = {
    format_version: 1,
    name: "sample-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "public-check",
        repo: "github.com/example-org/public-skills",
        path: "skills/public-check",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "public-tools",
        package: "npm:@example-org/public-tools@1.0.0",
        tools: [{ name: "check_site", fingerprint: FP_1 }],
      },
    ],
  };

  return {
    id: "a".repeat(64),
    origin: "saved",
    name: baseBelt.name,
    version: baseBelt.version,
    storedAt: "2026-12-30T10:00:00.000Z",
    belt: baseBelt,
    ...overrides,
  };
}

test("clear review distinguishes no warnings from successful export and returns no serialized content", () => {
  const entry = makeEntry();
  const snapshot = structuredClone(entry);

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });

  assert.equal(review.status, "clear");
  assert.equal(review.exported, false);
  assert.equal(review.hasWarnings, false);
  assert.equal(review.warnings.length, 0);
  assert.equal(review.privateSkills.length, 0);
  assert.equal(review.unknownVisibilitySkills.length, 0);
  assert.equal(review.nonPortableServers.length, 0);
  assert.match(review.summary, /not been exported/i);
  assert.equal("serialized" in review, false);
  assert.equal("yaml" in review, false);
  assert.equal("json" in review, false);
  assert.equal("text" in review, false);
  assert.equal("content" in review, false);
  assert.equal("belt" in review, false);
  assert.deepEqual(entry, snapshot);
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.warnings), true);
});

test("private skills are named with their folder and warning is distinct from export", () => {
  const entry = makeEntry({
    belt: {
      format_version: 1,
      name: "private-belt",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "internal-audit",
          repo: "github.com/example-org/private-skills",
          path: "skills/internal-audit",
          commit: COMMIT_A,
        },
      ],
    },
    name: "private-belt",
  });

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/private-skills": "private",
    },
  });

  assert.equal(review.status, "warnings");
  assert.equal(review.exported, false);
  assert.equal(review.hasWarnings, true);
  assert.equal(review.privateSkills.length, 1);
  assert.deepEqual(review.privateSkills[0], {
    name: "internal-audit",
    repo: "github.com/example-org/private-skills",
    path: "skills/internal-audit",
    commit: COMMIT_A,
    visibility: "private",
  });
  assert.equal(review.warnings.length, 1);
  assert.equal(review.warnings[0].code, "private_repository_skill");
  assert.equal(review.warnings[0].skillName, "internal-audit");
  assert.equal(review.warnings[0].path, "skills/internal-audit");
  assert.match(review.warnings[0].message, /internal-audit/);
  assert.match(review.warnings[0].message, /skills\/internal-audit/);
  assert.match(review.warnings[0].message, /private/i);
  assert.match(review.summary, /warning/i);
  assert.match(review.summary, /not been exported/i);
});

test("same-name skills in different folders are each reviewed and named separately", () => {
  const entry = makeEntry({
    belt: {
      format_version: 1,
      name: "dup-skills",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "review",
          repo: "github.com/example-org/private-one",
          path: "skills/alpha/review",
          commit: COMMIT_A,
        },
        {
          kind: "skill",
          name: "review",
          repo: "github.com/example-org/private-two",
          path: "skills/beta/review",
          commit: COMMIT_B,
        },
        {
          kind: "skill",
          name: "review",
          repo: "github.com/example-org/public-one",
          path: "skills/public/review",
          commit: COMMIT_A,
        },
      ],
    },
    name: "dup-skills",
  });

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: new Map([
      ["github.com/example-org/private-one", "private"],
      ["github.com/example-org/private-two", "private"],
      ["github.com/example-org/public-one", "public"],
    ]),
  });

  assert.equal(review.status, "warnings");
  assert.equal(review.exported, false);
  assert.equal(review.skills.length, 3);
  assert.deepEqual(
    review.privateSkills.map((s) => ({
      name: s.name,
      path: s.path,
      repo: s.repo,
    })),
    [
      {
        name: "review",
        path: "skills/alpha/review",
        repo: "github.com/example-org/private-one",
      },
      {
        name: "review",
        path: "skills/beta/review",
        repo: "github.com/example-org/private-two",
      },
    ],
  );
  assert.equal(review.warnings.length, 2);
  assert.match(review.warnings[0].message, /skills\/alpha\/review/);
  assert.match(review.warnings[1].message, /skills\/beta\/review/);
});

test("unresolved or unknown repository visibility is labeled unknown explicitly", () => {
  const entry = makeEntry({
    belt: {
      format_version: 1,
      name: "unknown-vis",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "missing-fact",
          repo: "github.com/example-org/unlisted",
          path: "skills/missing",
          commit: COMMIT_A,
        },
        {
          kind: "skill",
          name: "explicit-unknown",
          repo: "github.com/example-org/unknown-repo",
          path: "skills/unknown",
          commit: COMMIT_B,
        },
      ],
    },
    name: "unknown-vis",
  });

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/unknown-repo": "unknown",
    },
  });

  assert.equal(review.status, "warnings");
  assert.equal(review.exported, false);
  assert.equal(review.unknownVisibilitySkills.length, 2);
  for (const skill of review.unknownVisibilitySkills) {
    assert.equal(skill.visibility, "unknown");
  }
  assert.equal(review.warnings.length, 2);
  for (const warning of review.warnings) {
    assert.equal(warning.code, "unknown_repository_visibility");
    assert.equal(warning.visibility, "unknown");
    assert.match(warning.message, /unknown/i);
  }
  assert.match(review.warnings[0].message, /skills\/missing/);
  assert.match(review.warnings[1].message, /skills\/unknown/);
});

test("server with no portable origin lists every affected tool without echoing raw secrets", () => {
  const entry = makeEntry({
    belt: {
      format_version: 1,
      name: "local-tools",
      version: "1.0.0",
      items: [
        {
          kind: "tool",
          server: "local-helper",
          tools: [
            { name: "read_local", fingerprint: FP_1 },
            { name: "write_local", fingerprint: FP_2 },
            { name: "summarize_local", fingerprint: FP_3 },
          ],
        },
        {
          kind: "tool",
          server: "conflicting-helper",
          package: "npm:@example-org/helper@1.0.0",
          url: "https://mcp.example.org/helper?api_key=SECRET-TOKEN-123",
          tools: [{ name: "dual_origin_tool", fingerprint: FP_1 }],
        },
        {
          kind: "tool",
          server: "portable-https",
          url: "https://mcp.example.org/safe?token=DO-NOT-ECHO-456",
          tools: [{ name: "remote_tool", fingerprint: FP_2 }],
        },
      ],
    },
    name: "local-tools",
  });

  const review = reviewExportPortability({ entry });
  const serialized = JSON.stringify(review);

  assert.equal(review.status, "warnings");
  assert.equal(review.exported, false);
  assert.equal(review.nonPortableServers.length, 2);
  assert.deepEqual(review.nonPortableServers[0], {
    server: "local-helper",
    originKind: "missing",
    portableOrigin: false,
    affectedTools: ["read_local", "write_local", "summarize_local"],
  });
  assert.deepEqual(review.nonPortableServers[1], {
    server: "conflicting-helper",
    originKind: "conflicting",
    portableOrigin: false,
    affectedTools: ["dual_origin_tool"],
  });
  assert.match(review.warnings[0].message, /read_local/);
  assert.match(review.warnings[0].message, /write_local/);
  assert.match(review.warnings[0].message, /summarize_local/);
  assert.doesNotMatch(serialized, /SECRET-TOKEN-123/);
  assert.doesNotMatch(serialized, /DO-NOT-ECHO-456/);
});

test("changed server origins change the entry revision and require re-review", () => {
  const before = makeEntry({
    belt: {
      format_version: 1,
      name: "origin-change",
      version: "1.0.0",
      items: [
        {
          kind: "tool",
          server: "tools-a",
          package: "npm:@example-org/tools@1.0.0",
          tools: [{ name: "run_task", fingerprint: FP_1 }],
        },
      ],
    },
    name: "origin-change",
  });

  const after = makeEntry({
    belt: {
      format_version: 1,
      name: "origin-change",
      version: "1.0.0",
      items: [
        {
          kind: "tool",
          server: "tools-a",
          url: "https://mcp.example.org/tools-a",
          tools: [{ name: "run_task", fingerprint: FP_1 }],
        },
      ],
    },
    name: "origin-change",
  });

  const reviewBefore = reviewExportPortability({ entry: before });
  assert.equal(reviewBefore.status, "clear");
  assert.equal(verifyExportPreflightRevision(reviewBefore, before).ok, true);

  const checkAfter = verifyExportPreflightRevision(reviewBefore, after);
  assert.equal(checkAfter.ok, false);
  assert.equal(checkAfter.reason, "entry_replaced");
  assert.notEqual(
    computeExportEntryRevision(before),
    computeExportEntryRevision(after),
  );
});

test("origin removal or replacement after review invalidates the prior review", () => {
  const original = makeEntry({
    belt: {
      format_version: 1,
      name: "replaced-entry",
      version: "1.0.0",
      items: [
        {
          kind: "tool",
          server: "svc",
          package: "npm:@example-org/svc@1.0.0",
          tools: [{ name: "do_work", fingerprint: FP_1 }],
        },
      ],
    },
    name: "replaced-entry",
  });

  const replaced = makeEntry({
    storedAt: "2026-12-30T11:00:00.000Z",
    belt: {
      format_version: 1,
      name: "replaced-entry",
      version: "1.0.0",
      items: [
        {
          kind: "tool",
          server: "svc",
          tools: [{ name: "do_work", fingerprint: FP_1 }],
        },
      ],
    },
    name: "replaced-entry",
  });

  const firstReview = reviewExportPortability({ entry: original });
  assert.equal(firstReview.status, "clear");

  const staleCheck = verifyExportPreflightRevision(firstReview, replaced);
  assert.equal(staleCheck.ok, false);
  assert.equal(staleCheck.reason, "entry_replaced");
  assert.equal(staleCheck.expectedRevision, firstReview.entryRevision);

  const reReview = reviewExportPortability({ entry: replaced });
  assert.equal(reReview.status, "warnings");
  assert.equal(reReview.exported, false);
  assert.equal(reReview.nonPortableServers.length, 1);
  assert.deepEqual(reReview.nonPortableServers[0].affectedTools, ["do_work"]);

  const freshCheck = verifyExportPreflightRevision(reReview, replaced);
  assert.equal(freshCheck.ok, true);
  assert.equal(freshCheck.reason, "matched");
  assert.equal(freshCheck.hasWarnings, true);
  assert.equal(freshCheck.exported, false);
});

test("abort signal or manual cancel produces a cancelled result that cannot pass verification", () => {
  const entry = makeEntry();
  const controller = new AbortController();
  controller.abort();

  const abortedReview = reviewExportPortability({
    entry,
    signal: controller.signal,
  });
  assert.equal(abortedReview.status, "cancelled");
  assert.equal(abortedReview.exported, false);
  assert.equal(abortedReview.warnings.length, 0);
  assert.match(abortedReview.summary, /cancel/i);
  assert.match(abortedReview.summary, /not exported|nothing was exported/i);

  const abortedCheck = verifyExportPreflightRevision(abortedReview, entry);
  assert.equal(abortedCheck.ok, false);
  assert.equal(abortedCheck.reason, "cancelled");

  const activeReview = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });
  const cancelledReview = cancelExportPortabilityReview(activeReview);
  assert.equal(activeReview.status, "clear");
  assert.equal(cancelledReview.status, "cancelled");
  assert.equal(cancelledReview.exported, false);
  assert.equal(cancelledReview.entryRevision, activeReview.entryRevision);

  const manualCancelCheck = verifyExportPreflightRevision(
    cancelledReview,
    entry,
  );
  assert.equal(manualCancelCheck.ok, false);
  assert.equal(manualCancelCheck.reason, "cancelled");
});

test("entry revision ignores unknown extra properties and binds to exact allowed fields", () => {
  const base = makeEntry();
  const withExtra = {
    ...base,
    text: "api_key=should-never-appear-or-export",
    belt: {
      ...base.belt,
      api_key: "planted-secret-key",
    },
  };

  assert.equal(
    computeExportEntryRevision(base),
    computeExportEntryRevision(withExtra),
  );

  const review = reviewExportPortability({
    entry: withExtra,
    repositoryVisibility: {
      "github.com/example-org/public-skills": "public",
    },
  });
  const raw = JSON.stringify(review);
  assert.doesNotMatch(raw, /should-never-appear-or-export/);
  assert.doesNotMatch(raw, /planted-secret-key/);
});

test("repository visibility lookup is case-insensitive and treats unrecognized values as unknown", () => {
  const entry = makeEntry({
    belt: {
      format_version: 1,
      name: "case-vis",
      version: "1.0.0",
      items: [
        {
          kind: "skill",
          name: "upper-key",
          repo: "github.com/example-org/skills-a",
          path: "skills/a",
          commit: COMMIT_A,
        },
        {
          kind: "skill",
          name: "bad-value",
          repo: "github.com/example-org/skills-b",
          path: "skills/b",
          commit: COMMIT_B,
        },
      ],
    },
    name: "case-vis",
  });

  const review = reviewExportPortability({
    entry,
    repositoryVisibility: {
      "GITHUB.COM/EXAMPLE-ORG/SKILLS-A": "public",
      "github.com/example-org/skills-b": "internal",
    },
  });

  assert.equal(review.skills[0].visibility, "public");
  assert.equal(review.skills[1].visibility, "unknown");
  assert.equal(review.unknownVisibilitySkills.length, 1);
  assert.equal(review.unknownVisibilitySkills[0].name, "bad-value");
});
