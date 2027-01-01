import test from "node:test";
import assert from "node:assert/strict";
import { organizationMembershipBeltDisclosure } from "../packages/picker/src/organization-membership-belt-disclosure.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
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

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join(" ");
}

test("agreeing membership observations produce no disagreement warnings or affected belts", () => {
  const result = organizationMembershipBeltDisclosure({
    organizations: [{ login: "Acme", membership: "confirmed" }],
    membershipFacts: [
      { login: "ACME", membership: "member" },
      { login: "acme", membership: "member" },
    ],
    libraryEntries: [
      libraryEntry({
        id: "saved-agree",
        name: "acme-site",
        origin: "saved",
        text: beltText({
          name: "acme-site",
          items: [
            {
              kind: "skill",
              name: "check",
              repo: "github.com/acme/skills",
              path: "skills/check",
            },
          ],
        }),
      }),
    ],
    ownerFacts: [{ repository: "github.com/acme/skills", owner: "Acme" }],
  });

  assert.deepEqual(result.membershipDisagreements, []);
  assert.deepEqual(result.affectedBelts, []);
  assert.deepEqual(result.unresolvedOwners, []);
  assert.equal(result.organizations.length, 1);
  assert.equal(result.organizations[0].storedStatus, "confirmed");
  assert.equal(result.organizations[0].latestMembership, "member");
  assert.equal(result.organizations[0].hasDisagreement, false);

  const viewText = textOf(result.view.body);
  assert.match(viewText, /observations agree: member/);
  assert.doesNotMatch(viewText, /observations disagree/i);
  assert.match(
    viewText,
    /No saved or imported belts are affected by membership disagreements/,
  );
  assert.match(result.notice, /offline/i);
  assert.match(result.notice, /does not contact GitHub/i);
});

test("contradictory member and unavailable observations disclose affected saved and imported belts", () => {
  const result = organizationMembershipBeltDisclosure({
    organizations: [
      { login: "Acme", membership: "confirmed" },
      { login: "Beta", membership: "unchecked" },
    ],
    membershipFacts: [
      { login: "acme", membership: "member" },
      { login: "ACME", membership: "unavailable" },
      { login: "beta", membership: "member" },
      { login: "beta", membership: "member" },
    ],
    libraryEntries: [
      libraryEntry({
        id: "saved-1",
        name: "mixed-belt",
        origin: "saved",
        text: beltText({
          name: "mixed-belt",
          items: [
            {
              kind: "skill",
              name: "acme-check",
              repo: "github.com/acme/skills",
              path: "skills/check",
              commit: COMMIT_A,
            },
            {
              kind: "skill",
              name: "beta-check",
              repo: "github.com/beta/skills",
              path: "skills/check",
              commit: COMMIT_B,
            },
          ],
        }),
      }),
      libraryEntry({
        id: "imported-1",
        name: "acme-imported",
        origin: "imported",
        text: beltText({
          name: "acme-imported",
          items: [
            {
              kind: "skill",
              name: "acme-audit",
              repo: "github.com/acme/skills",
              path: "skills/audit",
              commit: COMMIT_B,
            },
          ],
        }),
      }),
    ],
    ownerFacts: [
      { repository: "github.com/acme/skills", owner: "acme" },
      { repository: "github.com/beta/skills", owner: "beta" },
    ],
  });

  assert.deepEqual(
    result.membershipDisagreements.map((entry) => ({
      login: entry.normalizedLogin,
      storedStatus: entry.storedStatus,
      latestMembership: entry.latestMembership,
      observations: entry.observations,
    })),
    [
      {
        login: "acme",
        storedStatus: "confirmed",
        latestMembership: "unavailable",
        observations: ["member", "unavailable"],
      },
    ],
  );

  assert.deepEqual(
    result.affectedBelts.map((belt) => ({
      id: belt.id,
      name: belt.name,
      origin: belt.origin,
      folders: belt.folders.map((folder) => ({
        repository: folder.repository,
        folder: folder.folder,
        owner: folder.owner,
        commits: folder.commits,
        latestMembership: folder.latestMembership,
      })),
    })),
    [
      {
        id: "imported-1",
        name: "acme-imported",
        origin: "imported",
        folders: [
          {
            repository: "github.com/acme/skills",
            folder: "skills/audit",
            owner: "acme",
            commits: [COMMIT_B],
            latestMembership: "unavailable",
          },
        ],
      },
      {
        id: "saved-1",
        name: "mixed-belt",
        origin: "saved",
        folders: [
          {
            repository: "github.com/acme/skills",
            folder: "skills/check",
            owner: "acme",
            commits: [COMMIT_A],
            latestMembership: "unavailable",
          },
        ],
      },
    ],
  );

  const viewText = textOf(result.view.body);
  assert.match(viewText, /observations disagree/);
  assert.match(viewText, /saved-1/);
  assert.match(viewText, /imported-1/);
  assert.match(viewText, /skills\/check/);
  assert.match(viewText, /skills\/audit/);
  assert.doesNotMatch(viewText, /beta-check/);
});

test("contradictory not-member observations are flagged regardless of order", () => {
  const organizations = [{ login: "Acme", membership: "confirmed" }];
  const libraryEntries = [
    libraryEntry({
      id: "saved-nm",
      name: "nm-belt",
      origin: "saved",
      text: beltText({
        name: "nm-belt",
        items: [
          {
            kind: "skill",
            name: "audit",
            repo: "github.com/acme/skills",
            path: "skills/audit",
          },
        ],
      }),
    }),
  ];
  const ownerFacts = [{ repository: "github.com/acme/skills", owner: "acme" }];
  const facts = [
    { login: "acme", membership: "member" },
    { login: "ACME", membership: "not-member" },
  ];

  const forward = organizationMembershipBeltDisclosure({
    organizations,
    membershipFacts: facts,
    libraryEntries,
    ownerFacts,
  });
  const reversed = organizationMembershipBeltDisclosure({
    organizations,
    membershipFacts: [...facts].reverse(),
    libraryEntries,
    ownerFacts,
  });

  for (const result of [forward, reversed]) {
    assert.equal(result.membershipDisagreements.length, 1);
    assert.equal(
      result.membershipDisagreements[0].latestMembership,
      "not-member",
    );
    assert.equal(result.affectedBelts.length, 1);
    assert.deepEqual(
      [...result.membershipDisagreements[0].observations].sort(),
      ["member", "not-member"],
    );
  }
});

test("two copies of a belt with different pins remain listed under their actual library copies", () => {
  const repo = "github.com/acme/shared-skills";
  const path = "skills/site-check";
  const result = organizationMembershipBeltDisclosure({
    organizations: [{ login: "acme", membership: "unchecked" }],
    membershipFacts: [
      { login: "acme", membership: "member" },
      { login: "acme", membership: "unavailable" },
    ],
    libraryEntries: [
      libraryEntry({
        id: "saved-copy",
        name: "shared-belt",
        origin: "saved",
        version: "1.0.0",
        text: beltText({
          name: "shared-belt",
          version: "1.0.0",
          items: [
            {
              kind: "skill",
              name: "site-check",
              repo,
              path,
              commit: COMMIT_A,
            },
          ],
        }),
      }),
      libraryEntry({
        id: "imported-copy",
        name: "shared-belt",
        origin: "imported",
        version: "2.0.0",
        text: beltText({
          name: "shared-belt",
          version: "2.0.0",
          items: [
            {
              kind: "skill",
              name: "site-check",
              repo,
              path,
              commit: COMMIT_B,
            },
          ],
        }),
      }),
    ],
    ownerFacts: [{ repository: repo, owner: "acme" }],
  });

  assert.equal(result.affectedBelts.length, 2);
  assert.deepEqual(
    result.affectedBelts.map((belt) => ({
      id: belt.id,
      origin: belt.origin,
      version: belt.version,
      commits: belt.folders[0].commits,
      folder: belt.folders[0].folder,
    })),
    [
      {
        id: "imported-copy",
        origin: "imported",
        version: "2.0.0",
        commits: [COMMIT_B],
        folder: path,
      },
      {
        id: "saved-copy",
        origin: "saved",
        version: "1.0.0",
        commits: [COMMIT_A],
        folder: path,
      },
    ],
  );

  const viewText = textOf(result.view.body);
  assert.match(viewText, new RegExp(COMMIT_A));
  assert.match(viewText, new RegExp(COMMIT_B));
});

test("shared repository across belts lists affected folders under each library copy", () => {
  const sharedRepo = "github.com/acme/shared-repo";
  const result = organizationMembershipBeltDisclosure({
    organizations: [{ login: "acme", membership: "unchecked" }],
    membershipFacts: [
      { login: "acme", membership: "member" },
      { login: "acme", membership: "unavailable" },
    ],
    libraryEntries: [
      libraryEntry({
        id: "belt-a",
        name: "alpha",
        origin: "saved",
        text: beltText({
          name: "alpha",
          items: [
            {
              kind: "skill",
              name: "one",
              repo: sharedRepo,
              path: "skills/one",
              commit: COMMIT_A,
            },
          ],
        }),
      }),
      libraryEntry({
        id: "belt-b",
        name: "beta",
        origin: "imported",
        text: beltText({
          name: "beta",
          items: [
            {
              kind: "skill",
              name: "one",
              repo: sharedRepo,
              path: "skills/one",
              commit: COMMIT_A,
            },
            {
              kind: "skill",
              name: "two",
              repo: sharedRepo,
              path: "skills/two",
              commit: COMMIT_B,
            },
          ],
        }),
      }),
    ],
    ownerFacts: [{ repository: sharedRepo, owner: "acme" }],
  });

  assert.equal(result.affectedBelts.length, 2);
  assert.deepEqual(
    result.affectedBelts.map((belt) => ({
      name: belt.name,
      origin: belt.origin,
      folders: belt.folders.map((folder) => folder.folder),
    })),
    [
      { name: "alpha", origin: "saved", folders: ["skills/one"] },
      {
        name: "beta",
        origin: "imported",
        folders: ["skills/one", "skills/two"],
      },
    ],
  );
});

test("membership uncertainty stays separate from unknown and conflicting repository owners", () => {
  const result = organizationMembershipBeltDisclosure({
    organizations: [{ login: "acme", membership: "unchecked" }],
    membershipFacts: [
      { login: "acme", membership: "member" },
      { login: "acme", membership: "unavailable" },
    ],
    libraryEntries: [
      libraryEntry({
        id: "mixed-uncertainty",
        name: "acme-labeled-belt",
        origin: "saved",
        text: beltText({
          name: "acme-labeled-belt",
          items: [
            {
              kind: "skill",
              name: "known-skill",
              repo: "github.com/acme/known",
              path: "skills/known",
            },
            {
              kind: "skill",
              name: "acme-unknown",
              repo: "github.com/unknown-source/helper",
              path: "skills/unknown",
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
      { repository: "github.com/acme/known", owner: "acme" },
      { repository: "github.com/unknown-source/helper", owner: null },
      { repository: "github.com/acme/disputed", owner: "acme" },
      { repository: "github.com/acme/disputed", owner: "other-org" },
    ],
  });

  assert.equal(result.affectedBelts.length, 1);
  assert.deepEqual(
    result.affectedBelts[0].folders.map((folder) => folder.folder),
    ["skills/known"],
  );

  assert.equal(result.unresolvedOwners.length, 1);
  assert.deepEqual(
    result.unresolvedOwners[0].folders.map((folder) => ({
      folder: folder.folder,
      owner: folder.owner,
      reason: folder.reason,
    })),
    [
      {
        folder: "skills/disputed",
        owner: null,
        reason: "conflicting-owner",
      },
      {
        folder: "skills/unknown",
        owner: null,
        reason: "unknown-owner",
      },
    ],
  );

  const viewText = textOf(result.view.body);
  assert.match(
    viewText,
    /Repository ownership uncertainty is separate from organization membership uncertainty/i,
  );
  assert.match(viewText, /unattributed/i);
  assert.match(viewText, /conflicting-owner/);
  assert.match(viewText, /unknown-owner/);
});

test("fresh empty organization list gives CompleteTech-Skills no special treatment", () => {
  const result = organizationMembershipBeltDisclosure({
    membershipFacts: [
      { login: "CompleteTech-Skills", membership: "member" },
      { login: "completetech-skills", membership: "unavailable" },
    ],
    libraryEntries: [
      libraryEntry({
        id: "ct-belt",
        name: "ct-sample",
        origin: "saved",
        text: beltText({
          name: "ct-sample",
          items: [
            {
              kind: "skill",
              name: "sample",
              repo: "github.com/completetech-skills/example-skills",
              path: "skills/sample",
            },
          ],
        }),
      }),
    ],
    ownerFacts: [
      {
        repository: "github.com/completetech-skills/example-skills",
        owner: "CompleteTech-Skills",
      },
    ],
  });

  assert.deepEqual(result.organizations, []);
  assert.deepEqual(result.membershipDisagreements, []);
  assert.deepEqual(result.affectedBelts, []);
  assert.deepEqual(result.unreadableBelts, []);

  const viewText = textOf(result.view.body);
  assert.match(viewText, /No organizations are marked as yours/);
  assert.match(
    viewText,
    /including CompleteTech-Skills, receives special treatment/,
  );
  assert.doesNotMatch(viewText, /observations disagree/i);
  assert.doesNotMatch(
    viewText,
    /CompleteTech-Skills.*\b(member|confirmed|unchecked)\b/i,
  );
});

test("refreshing the view with agreeing facts clears obsolete warnings without mutating prior data", () => {
  const organizations = Object.freeze([
    Object.freeze({ login: "Acme", membership: "unchecked" }),
  ]);
  const libraryEntries = Object.freeze([
    Object.freeze(
      libraryEntry({
        id: "saved-refresh",
        name: "refresh-belt",
        origin: "saved",
        text: beltText({
          name: "refresh-belt",
          items: [
            {
              kind: "skill",
              name: "audit",
              repo: "github.com/acme/skills",
              path: "skills/audit",
            },
          ],
        }),
      }),
    ),
  ]);
  const ownerFacts = Object.freeze([
    Object.freeze({ repository: "github.com/acme/skills", owner: "acme" }),
  ]);

  const conflict = organizationMembershipBeltDisclosure({
    organizations,
    membershipFacts: [
      { login: "acme", membership: "member" },
      { login: "ACME", membership: "unavailable" },
    ],
    libraryEntries,
    ownerFacts,
  });

  assert.equal(conflict.membershipDisagreements.length, 1);
  assert.equal(conflict.affectedBelts.length, 1);
  assert.match(textOf(conflict.view.body), /observations disagree/);

  const refreshed = organizationMembershipBeltDisclosure({
    organizations,
    membershipFacts: [
      { login: "acme", membership: "member" },
      { login: "ACME", membership: "member" },
    ],
    libraryEntries,
    ownerFacts,
  });

  assert.deepEqual(refreshed.membershipDisagreements, []);
  assert.deepEqual(refreshed.affectedBelts, []);
  assert.doesNotMatch(textOf(refreshed.view.body), /observations disagree/);
  assert.match(
    textOf(refreshed.view.body),
    /No saved or imported belts are affected by membership disagreements/,
  );

  // Prior snapshot remains intact and unmutated.
  assert.equal(conflict.membershipDisagreements.length, 1);
  assert.equal(conflict.affectedBelts.length, 1);
});

test("tool-only and unreadable belts are handled cleanly and HTML renders safely", () => {
  const result = organizationMembershipBeltDisclosure({
    organizations: [{ login: "acme", membership: "unchecked" }],
    membershipFacts: [
      { login: "acme", membership: "member" },
      { login: "acme", membership: "unavailable" },
    ],
    libraryEntries: [
      libraryEntry({
        id: "tool-only",
        name: "acme-tools",
        origin: "saved",
        text: beltText({
          name: "acme-tools",
          items: [
            {
              kind: "tool",
              server: "acme-server",
              package: "npm:@acme/tools@1.0.0",
            },
          ],
        }),
      }),
      libraryEntry({
        id: "bad-entry",
        name: "acme-broken",
        origin: "imported",
        text: "not: [valid: yaml",
      }),
    ],
    ownerFacts: [],
  });

  assert.deepEqual(result.affectedBelts, []);
  assert.deepEqual(result.unresolvedOwners, []);
  assert.deepEqual(result.unreadableBelts, [
    {
      id: "bad-entry",
      name: "acme-broken",
      version: "1.0.0",
      origin: "imported",
    },
  ]);

  const html = renderPage(result.view);
  assert.match(html, /<!doctype html>/);
  assert.match(html, /acme-broken/);
  assert.match(html, /unreadable/i);
});
