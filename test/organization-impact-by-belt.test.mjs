import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { organizationImpactByBelt } from "../packages/picker/src/organization-impact-by-belt.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT_A =
  "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function skillYaml(item) {
  return [
    "  - kind: skill",
    `    name: ${item.name}`,
    `    repo: ${item.repo}`,
    `    path: ${item.path}`,
    `    commit: ${item.commit ?? COMMIT_A}`,
  ].join("\n");
}

function toolYaml(item) {
  return [
    "  - kind: tool",
    `    server: ${item.server}`,
    `    package: ${item.package ?? "npm:@example-org/tools@1.0.0"}`,
    "    tools:",
    `      - name: ${item.toolName ?? "run_check"}`,
    `        fingerprint: ${item.fingerprint ?? FINGERPRINT_A}`,
  ].join("\n");
}

function beltText({ name, version = "1.0.0", items }) {
  const rendered = items.map((item) =>
    item.kind === "tool" ? toolYaml(item) : skillYaml(item),
  );
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "items:",
    ...rendered,
    "",
  ].join("\n");
}

function libraryEntry({
  id,
  name,
  origin,
  version = "1.0.0",
  storedAt = "2026-12-30T10:00:00.000Z",
  text,
}) {
  return { id, name, origin, version, storedAt, text };
}

test("saved and imported namesakes remain distinct and count a shared skill once per affected belt", () => {
  const sharedSkill = {
    kind: "skill",
    name: "site-check",
    repo: "github.com/acme/shared-skills",
    path: "skills/site-check",
  };
  const libraryEntries = [
    libraryEntry({
      id: "saved-1",
      name: "shared-belt",
      origin: "saved",
      text: beltText({
        name: "shared-belt",
        items: [sharedSkill],
      }),
    }),
    libraryEntry({
      id: "imported-1",
      name: "shared-belt",
      origin: "imported",
      text: beltText({
        name: "shared-belt",
        items: [sharedSkill],
      }),
    }),
  ];
  const ownerFacts = [
    { repository: "github.com/acme/shared-skills", owner: "Acme" },
  ];
  const organizations = [{ login: "acme", membership: "unchecked" }];

  const result = organizationImpactByBelt({
    libraryEntries,
    ownerFacts,
    organizations,
  });

  assert.equal(result.summary.totalBelts, 2);
  assert.equal(result.summary.affectedBelts, 2);
  assert.equal(result.summary.totalUncheckedSkillOccurrences, 2);
  assert.equal(result.summary.uniqueUncheckedSkills, 1);
  assert.equal(result.summary.uniqueUnresolvedOwners, 0);

  assert.deepEqual(
    result.affectedBelts.map((belt) => ({
      id: belt.id,
      name: belt.name,
      origin: belt.origin,
      affectedSkillCount: belt.affectedSkillCount,
      unchecked: belt.unchecked.map(({ repository, folder, owner }) => ({
        repository,
        folder,
        owner,
      })),
    })),
    [
      {
        id: "imported-1",
        name: "shared-belt",
        origin: "imported",
        affectedSkillCount: 1,
        unchecked: [
          {
            repository: "github.com/acme/shared-skills",
            folder: "skills/site-check",
            owner: "acme",
          },
        ],
      },
      {
        id: "saved-1",
        name: "shared-belt",
        origin: "saved",
        affectedSkillCount: 1,
        unchecked: [
          {
            repository: "github.com/acme/shared-skills",
            folder: "skills/site-check",
            owner: "acme",
          },
        ],
      },
    ],
  );
  assert.match(result.notice, /informational and offline/i);
  assert.match(result.notice, /does not query GitHub membership/i);
});

test("unresolved shared folders retain each belt's skill name in either input order", () => {
  const repository = "github.com/example-org/skills";
  const path = "skills/example-skill";
  function entry(origin, name, commit) {
    return libraryEntry({
      id: origin,
      name: "shared-belt",
      origin,
      text: beltText({
        name: "shared-belt",
        items: [{ kind: "skill", name, repo: repository, path, commit }],
      }),
    });
  }
  const saved = entry("saved", "example-skill", COMMIT_A);
  const imported = entry("imported", "renamed-skill", "b".repeat(40));
  const conflicts = [
    { repository, owner: "example-org" },
    { repository, owner: "other-org" },
  ];

  for (const [ownerFacts, reason] of [
    [[], "unknown-owner"],
    [conflicts, "conflicting-owner"],
  ]) {
    for (const libraryEntries of [
      [saved, imported],
      [imported, saved],
    ]) {
      const result = organizationImpactByBelt({
        libraryEntries,
        ownerFacts,
        organizations: [],
      });

      assert.equal(result.summary.uniqueUnresolvedOwners, 1);
      assert.deepEqual(
        result.belts.flatMap(({ origin, unresolvedOwners }) =>
          unresolvedOwners.map(({ name, reason }) => ({
            origin,
            name,
            reason,
          })),
        ),
        [
          { origin: "imported", name: "renamed-skill", reason },
          { origin: "saved", name: "example-skill", reason },
        ],
      );
    }
  }
});

test("two folders under one repository are both shown with their exact folder paths", () => {
  const libraryEntries = [
    libraryEntry({
      id: "saved-two",
      name: "two-folders",
      origin: "saved",
      text: beltText({
        name: "two-folders",
        items: [
          {
            kind: "skill",
            name: "alpha",
            repo: "github.com/acme/monorepo",
            path: "skills/alpha",
          },
          {
            kind: "skill",
            name: "beta",
            repo: "github.com/acme/monorepo",
            path: "skills/nested/beta",
          },
        ],
      }),
    }),
  ];
  const result = organizationImpactByBelt({
    libraryEntries,
    ownerFacts: [{ repository: "github.com/acme/monorepo", owner: "acme" }],
    organizations: [{ login: "ACME", membership: "unchecked" }],
  });

  assert.equal(result.summary.affectedBelts, 1);
  assert.equal(result.summary.uniqueUncheckedSkills, 2);
  assert.deepEqual(
    result.affectedBelts[0].unchecked.map(({ repository, folder, name }) => ({
      repository,
      folder,
      name,
    })),
    [
      {
        repository: "github.com/acme/monorepo",
        folder: "skills/alpha",
        name: "alpha",
      },
      {
        repository: "github.com/acme/monorepo",
        folder: "skills/nested/beta",
        name: "beta",
      },
    ],
  );
});

test("the README mixed belt counts both tools on one server for each origin", async () => {
  const readme = await readFile(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  const text = readme
    .split("### A Belt File")[1]
    .match(/```yaml\r?\n([\s\S]*?)\r?\n```/)[1]
    .replace("<full commit id>", COMMIT_A)
    .replace("<hash of the tool's definition>", "b".repeat(64))
    .replace("<hash of the tool's definition>", "c".repeat(64));

  const result = organizationImpactByBelt({
    libraryEntries: ["saved", "imported"].map((origin) =>
      libraryEntry({ id: origin, name: "launch-website", origin, text }),
    ),
    ownerFacts: [],
    organizations: [],
  });

  assert.deepEqual(
    result.belts.map(({ origin, skillCount, toolCount }) => ({
      origin,
      skillCount,
      toolCount,
    })),
    [
      { origin: "imported", skillCount: 1, toolCount: 2 },
      { origin: "saved", skillCount: 1, toolCount: 2 },
    ],
  );
});

test("a tool-only belt is retained with zero affected skills and no false warnings", () => {
  const result = organizationImpactByBelt({
    libraryEntries: [
      libraryEntry({
        id: "tool-only-1",
        name: "acme-tools-only",
        origin: "saved",
        text: beltText({
          name: "acme-tools-only",
          items: [
            {
              kind: "tool",
              server: "acme-server",
              package: "npm:@acme/tools@1.2.3",
              toolName: "lint_site",
            },
          ],
        }),
      }),
    ],
    ownerFacts: [],
    organizations: [{ login: "acme", membership: "unchecked" }],
  });

  assert.equal(result.summary.totalBelts, 1);
  assert.equal(result.summary.affectedBelts, 0);
  assert.equal(result.summary.beltsWithUnresolvedOwners, 0);
  assert.deepEqual(result.affectedBelts, []);
  assert.equal(result.belts[0].skillCount, 0);
  assert.equal(result.belts[0].toolCount, 1);
  assert.equal(result.belts[0].hasUncheckedImpact, false);
  assert.equal(result.belts[0].hasUnresolvedOwners, false);
});

test("conflicting and unknown owner facts stay unresolved and listing labels never assign ownership", () => {
  const result = organizationImpactByBelt({
    libraryEntries: [
      libraryEntry({
        id: "conflict-belt",
        name: "acme-labeled-belt",
        origin: "saved",
        text: beltText({
          name: "acme-labeled-belt",
          items: [
            {
              kind: "skill",
              name: "acme-helper",
              repo: "github.com/unknown-source/helper",
              path: "skills/helper",
            },
            {
              kind: "skill",
              name: "conflicted-skill",
              repo: "github.com/acme/disputed",
              path: "skills/disputed",
            },
          ],
        }),
      }),
    ],
    ownerFacts: [
      { repository: "github.com/unknown-source/helper", owner: null },
      { repository: "github.com/acme/disputed", owner: "acme" },
      { repository: "github.com/acme/disputed", owner: "other-org" },
    ],
    organizations: [{ login: "acme", membership: "unchecked" }],
  });

  assert.equal(result.summary.affectedBelts, 0);
  assert.equal(result.summary.beltsWithUnresolvedOwners, 1);
  assert.equal(result.summary.uniqueUncheckedSkills, 0);
  assert.equal(result.summary.uniqueUnresolvedOwners, 2);
  assert.deepEqual(
    result.belts[0].unresolvedOwners.map(
      ({ repository, folder, owner, reason }) => ({
        repository,
        folder,
        owner,
        reason,
      }),
    ),
    [
      {
        repository: "github.com/acme/disputed",
        folder: "skills/disputed",
        owner: null,
        reason: "conflicting-owner",
      },
      {
        repository: "github.com/unknown-source/helper",
        folder: "skills/helper",
        owner: null,
        reason: "unknown-owner",
      },
    ],
  );
});

test("a refreshed snapshot after a repository transfer updates affected belts without mutating prior inputs", () => {
  const libraryEntries = [
    libraryEntry({
      id: "transfer-belt",
      name: "transfer-check",
      origin: "saved",
      text: beltText({
        name: "transfer-check",
        items: [
          {
            kind: "skill",
            name: "audit",
            repo: "github.com/old-org/audit-skills",
            path: "skills/audit",
          },
        ],
      }),
    }),
  ];
  const organizations = [
    { login: "old-org", membership: "unchecked" },
    { login: "new-org", membership: "confirmed" },
  ];
  const beforeFacts = Object.freeze([
    Object.freeze({
      repository: "github.com/old-org/audit-skills",
      owner: "old-org",
    }),
  ]);
  const afterFacts = Object.freeze([
    Object.freeze({
      repository: "github.com/old-org/audit-skills",
      owner: "new-org",
    }),
  ]);

  const before = organizationImpactByBelt({
    libraryEntries,
    ownerFacts: beforeFacts,
    organizations,
  });
  const after = organizationImpactByBelt({
    libraryEntries,
    ownerFacts: afterFacts,
    organizations,
  });

  assert.equal(before.summary.affectedBelts, 1);
  assert.equal(before.belts[0].unchecked.length, 1);
  assert.equal(before.belts[0].unchecked[0].owner, "old-org");
  assert.equal(before.belts[0].confirmed.length, 0);

  assert.equal(after.summary.affectedBelts, 0);
  assert.equal(after.belts[0].unchecked.length, 0);
  assert.equal(after.belts[0].confirmed.length, 1);
  assert.equal(after.belts[0].confirmed[0].owner, "new-org");
  assert.equal(after.belts[0].confirmed[0].organization.status, "confirmed");
});

test("unreadable belt entries are reported separately without inferring ownership from their label", () => {
  const result = organizationImpactByBelt({
    libraryEntries: [
      libraryEntry({
        id: "bad-1",
        name: "acme-broken-belt",
        origin: "saved",
        text: "not: [valid: yaml",
      }),
    ],
    ownerFacts: [],
    organizations: [{ login: "acme", membership: "unchecked" }],
  });

  assert.equal(result.summary.totalBelts, 0);
  assert.equal(result.summary.affectedBelts, 0);
  assert.deepEqual(result.unreadableBelts, [
    {
      id: "bad-1",
      name: "acme-broken-belt",
      version: "1.0.0",
      origin: "saved",
    },
  ]);
});
