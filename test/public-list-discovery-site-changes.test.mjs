import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import {
  comparePublicListDiscoverySiteChanges,
  formatPublicListDiscoverySiteChanges,
} from "../packages/core/src/public-list-discovery-site-changes.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";

function skillYaml({ name, repo, path: skillPath, commit, foundOn }) {
  const lines = [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${repo}`,
    `    path: ${skillPath}`,
    `    commit: ${commit}`,
  ];
  if (foundOn !== undefined) {
    if (foundOn.length === 0) {
      lines.push("    found_on: []");
    } else {
      lines.push("    found_on:", ...foundOn.map((site) => `      - ${site}`));
    }
  }
  return lines;
}

function beltYaml({ name, version = "1.0.0", skills }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: Synthetic ${name} belt for discovery site change checks.`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - audit dependencies",
    "category: testing-and-quality",
    "items:",
  ];
  for (const skill of skills) {
    lines.push(...skillYaml(skill));
  }
  return `${lines.join("\n")}\n`;
}

async function buildFromFixture(t, belts) {
  const temporary = await mkdtemp(
    path.join(os.tmpdir(), "public-list-discovery-site-changes-"),
  );
  const root = await realpath(temporary);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  t.after(() => rm(root, { recursive: true, force: true }));

  for (const [fileName, text] of Object.entries(belts)) {
    await writeFile(path.join(beltsFolder, fileName), text, "utf8");
  }
  const files = await readBeltFolder(beltsFolder);
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  return built;
}

test("reports added and removed found_on sites even when pin is unchanged, separating removed skills from cleared attribution", async (t) => {
  const before = await buildFromFixture(t, {
    "alpha.yaml": beltYaml({
      name: "alpha",
      skills: [
        {
          name: "keep-changed",
          repo: "github.com/owner-one/repo-a",
          path: "skills/keep-changed",
          commit: COMMIT_A,
          foundOn: ["catalog.example", "skills.example"],
        },
        {
          name: "survives-cleared",
          repo: "github.com/owner-one/repo-a",
          path: "skills/survives-cleared",
          commit: COMMIT_A,
          foundOn: ["directory.example"],
        },
        {
          name: "deleted-skill",
          repo: "github.com/owner-two/repo-b",
          path: "skills/deleted-skill",
          commit: COMMIT_A,
          foundOn: ["archive.example"],
        },
      ],
    }),
  });

  const after = await buildFromFixture(t, {
    "alpha.yaml": beltYaml({
      name: "alpha",
      skills: [
        {
          name: "keep-changed",
          repo: "github.com/owner-one/repo-a",
          path: "skills/keep-changed",
          commit: COMMIT_A,
          foundOn: ["skills.example", "registry.example"],
        },
        {
          name: "survives-cleared",
          repo: "github.com/owner-one/repo-a",
          path: "skills/survives-cleared",
          commit: COMMIT_A,
        },
      ],
    }),
  });

  assert.equal(isListCurrent(before.text, after.text), false);

  const report = comparePublicListDiscoverySiteChanges(before.text, after.text);
  assert.equal(report.addedSkills.length, 0);
  assert.equal(report.reorderedOnly.length, 0);
  assert.equal(report.unchangedCount, 0);

  assert.equal(report.changedAttribution.length, 1);
  const changed = report.changedAttribution[0];
  assert.equal(changed.beltName, "alpha");
  assert.equal(changed.repo, "github.com/owner-one/repo-a");
  assert.equal(changed.repoOwner, "owner-one");
  assert.equal(changed.path, "skills/keep-changed");
  assert.equal(changed.pinChanged, false);
  assert.deepEqual(changed.addedSites, ["registry.example"]);
  assert.deepEqual(changed.removedSites, ["catalog.example"]);

  assert.equal(report.clearedAttribution.length, 1);
  const cleared = report.clearedAttribution[0];
  assert.equal(cleared.kind, "attribution-cleared");
  assert.equal(cleared.path, "skills/survives-cleared");
  assert.equal(cleared.repoOwner, "owner-one");
  assert.equal(cleared.pinChanged, false);
  assert.deepEqual(cleared.removedSites, ["directory.example"]);
  assert.deepEqual(cleared.nextFoundOn, []);
  assert.equal(cleared.previousFoundOnPresent, true);
  assert.equal(cleared.nextFoundOnPresent, false);

  assert.equal(report.removedSkills.length, 1);
  const removed = report.removedSkills[0];
  assert.equal(removed.kind, "skill-removed");
  assert.equal(removed.path, "skills/deleted-skill");
  assert.equal(removed.repoOwner, "owner-two");
  assert.deepEqual(removed.removedSites, ["archive.example"]);

  const formatted = formatPublicListDiscoverySiteChanges(report);
  assert.match(formatted, /Removed skills \(1\):/);
  assert.match(
    formatted,
    /Surviving skills losing all found_on attribution \(1\):/,
  );
  assert.match(formatted, /Changed found_on attribution \(1\):/);
  assert.match(formatted, /pin unchanged/);
  assert.match(formatted, /repo owner: owner-one/);
  assert.match(formatted, /distinct from repository owner/);
});

test("distinguishes reordered sites, shared folders across belts, changed commits, duplicate display names, and no sites", async (t) => {
  const before = await buildFromFixture(t, {
    "alpha.yaml": beltYaml({
      name: "alpha",
      skills: [
        {
          name: "shared-tool",
          repo: "github.com/acme/toolkit",
          path: "skills/shared",
          commit: COMMIT_A,
          foundOn: ["one.example", "two.example"],
        },
        {
          name: "helper",
          repo: "github.com/acme/toolkit",
          path: "skills/helper-a",
          commit: COMMIT_A,
          foundOn: ["alpha.example"],
        },
        {
          name: "helper",
          repo: "github.com/acme/toolkit",
          path: "skills/helper-b",
          commit: COMMIT_A,
          foundOn: ["beta.example"],
        },
        {
          name: "no-sites-ever",
          repo: "github.com/source-owner/plain",
          path: "skills/plain",
          commit: COMMIT_A,
        },
      ],
    }),
    "bravo.yaml": beltYaml({
      name: "bravo",
      skills: [
        {
          name: "shared-tool",
          repo: "github.com/acme/toolkit",
          path: "skills/shared",
          commit: COMMIT_A,
          foundOn: ["bravo-only.example"],
        },
      ],
    }),
  });

  const after = await buildFromFixture(t, {
    "alpha.yaml": beltYaml({
      name: "alpha",
      skills: [
        {
          name: "shared-tool",
          repo: "github.com/acme/toolkit",
          path: "skills/shared",
          commit: COMMIT_A,
          foundOn: ["two.example", "one.example"],
        },
        {
          name: "helper",
          repo: "github.com/acme/toolkit",
          path: "skills/helper-a",
          commit: COMMIT_B,
          foundOn: ["alpha.example", "alpha-new.example"],
        },
        {
          name: "helper",
          repo: "github.com/acme/toolkit",
          path: "skills/helper-b",
          commit: COMMIT_A,
          foundOn: ["beta.example"],
        },
        {
          name: "no-sites-ever",
          repo: "github.com/source-owner/plain",
          path: "skills/plain",
          commit: COMMIT_A,
        },
      ],
    }),
    "bravo.yaml": beltYaml({
      name: "bravo",
      skills: [
        {
          name: "shared-tool",
          repo: "github.com/acme/toolkit",
          path: "skills/shared",
          commit: COMMIT_A,
          foundOn: ["bravo-only.example"],
        },
      ],
    }),
  });

  // Existing freshness check uses the complete generated text, so even a
  // found_on reorder alone makes it report stale.
  assert.equal(isListCurrent(before.text, after.text), false);
  assert.equal(isListCurrent(before.text, before.text), true);
  assert.equal(
    isListCurrent(before.text, before.text.replace(/\n/g, "\r\n")),
    true,
  );

  const report = comparePublicListDiscoverySiteChanges(before.text, after.text);

  // alpha's shared folder was reordered only; bravo's shared folder stayed unchanged.
  assert.equal(report.reorderedOnly.length, 1);
  assert.equal(report.reorderedOnly[0].beltName, "alpha");
  assert.equal(report.reorderedOnly[0].path, "skills/shared");
  assert.deepEqual(report.reorderedOnly[0].addedSites, []);
  assert.deepEqual(report.reorderedOnly[0].removedSites, []);
  assert.equal(report.reorderedOnly[0].orderChanged, true);
  assert.deepEqual(report.reorderedOnly[0].previousFoundOn, [
    "one.example",
    "two.example",
  ]);
  assert.deepEqual(report.reorderedOnly[0].nextFoundOn, [
    "two.example",
    "one.example",
  ]);

  // Duplicate display name "helper" is resolved by (beltName, repo, path).
  assert.equal(report.changedAttribution.length, 1);
  assert.equal(report.changedAttribution[0].path, "skills/helper-a");
  assert.equal(report.changedAttribution[0].pinChanged, true);
  assert.equal(report.changedAttribution[0].previousCommit, COMMIT_A);
  assert.equal(report.changedAttribution[0].nextCommit, COMMIT_B);
  assert.deepEqual(report.changedAttribution[0].addedSites, [
    "alpha-new.example",
  ]);
  assert.deepEqual(report.changedAttribution[0].removedSites, []);

  // Unchanged: alpha helper-b, alpha no-sites-ever, bravo shared.
  assert.equal(report.unchangedCount, 3);
  assert.equal(report.addedSkills.length, 0);
  assert.equal(report.removedSkills.length, 0);
  assert.equal(report.clearedAttribution.length, 0);

  const formatted = formatPublicListDiscoverySiteChanges(report);
  assert.match(formatted, /Reordered found_on sites only \(1\):/);
  assert.match(formatted, /pin changed/);
  assert.doesNotMatch(formatted, /source-owner/);
});

test("preserves distinction between repository owner and source site when a site shares the owner name or is absent", async (t) => {
  const before = await buildFromFixture(t, {
    "alpha.yaml": beltYaml({
      name: "alpha",
      skills: [
        {
          name: "owner-vs-site",
          repo: "github.com/example-org/tool-repo",
          path: "skills/one",
          commit: COMMIT_A,
          foundOn: ["mirror.example"],
        },
        {
          name: "no-site-added",
          repo: "github.com/example-org/tool-repo",
          path: "skills/two",
          commit: COMMIT_A,
        },
      ],
    }),
  });

  const after = await buildFromFixture(t, {
    "alpha.yaml": beltYaml({
      name: "alpha",
      skills: [
        {
          name: "owner-vs-site",
          repo: "github.com/example-org/tool-repo",
          path: "skills/one",
          commit: COMMIT_A,
          foundOn: ["example-org"],
        },
        {
          name: "no-site-added",
          repo: "github.com/example-org/tool-repo",
          path: "skills/two",
          commit: COMMIT_A,
          foundOn: ["registry.example"],
        },
      ],
    }),
  });

  const report = comparePublicListDiscoverySiteChanges(before.text, after.text);
  assert.equal(report.changedAttribution.length, 2);

  const first = report.changedAttribution.find((c) => c.path === "skills/one");
  assert.ok(first);
  assert.equal(first.repoOwner, "example-org");
  assert.deepEqual(first.removedSites, ["mirror.example"]);
  assert.deepEqual(first.addedSites, ["example-org"]);

  const second = report.changedAttribution.find((c) => c.path === "skills/two");
  assert.ok(second);
  assert.equal(second.repoOwner, "example-org");
  assert.equal(second.previousFoundOnPresent, false);
  assert.deepEqual(second.previousFoundOn, []);
  assert.deepEqual(second.addedSites, ["registry.example"]);
});

test("rejects invalid public lists and duplicate (belt, repo, path) skill identities", async (t) => {
  const valid = await buildFromFixture(t, {
    "alpha.yaml": beltYaml({
      name: "alpha",
      skills: [
        {
          name: "one",
          repo: "github.com/acme/repo",
          path: "skills/one",
          commit: COMMIT_A,
          foundOn: ["catalog.example"],
        },
      ],
    }),
  });

  assert.throws(
    () => comparePublicListDiscoverySiteChanges(123, valid.text),
    TypeError,
  );
  assert.throws(
    () => comparePublicListDiscoverySiteChanges(valid.text, null),
    TypeError,
  );
  assert.throws(
    () => comparePublicListDiscoverySiteChanges("not json", valid.text),
    TypeError,
  );
  assert.throws(
    () =>
      comparePublicListDiscoverySiteChanges(
        JSON.stringify({ list_version: 2, belts: [] }),
        valid.text,
      ),
    TypeError,
  );

  const duplicateInOneBelt = buildBeltList([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        skills: [
          {
            name: "first-name",
            repo: "github.com/acme/repo",
            path: "skills/same",
            commit: COMMIT_A,
            foundOn: ["one.example"],
          },
          {
            name: "second-name",
            repo: "github.com/acme/repo",
            path: "skills/same",
            commit: COMMIT_B,
            foundOn: ["two.example"],
          },
        ],
      }),
    },
  ]);
  assert.equal(duplicateInOneBelt.ok, false);
  assert.match(
    duplicateInOneBelt.problems[0].message,
    /Skill repository and path are repeated/,
  );

  // Distinct belts sharing the same skill (repo, path) are tracked separately.
  const validList = JSON.parse(valid.text);
  const sharedAcrossBelts = JSON.stringify({
    list_version: 1,
    belts: [
      validList.belts[0],
      {
        ...validList.belts[0],
        file: "belts/alpha-copy.yaml",
        belt: { ...validList.belts[0].belt, name: "alpha-copy" },
      },
    ],
  });
  const sharedReport = comparePublicListDiscoverySiteChanges(
    valid.text,
    sharedAcrossBelts,
  );
  assert.equal(sharedReport.addedSkills.length, 1);
  assert.equal(sharedReport.addedSkills[0].beltName, "alpha-copy");
});

test("freshness check detects commit-only and attribution-only differences against complete generated text", async (t) => {
  const base = await buildFromFixture(t, {
    "alpha.yaml": beltYaml({
      name: "alpha",
      skills: [
        {
          name: "one",
          repo: "github.com/acme/repo",
          path: "skills/one",
          commit: COMMIT_A,
          foundOn: ["one.example"],
        },
      ],
    }),
  });

  const commitOnly = await buildFromFixture(t, {
    "alpha.yaml": beltYaml({
      name: "alpha",
      skills: [
        {
          name: "one",
          repo: "github.com/acme/repo",
          path: "skills/one",
          commit: COMMIT_B,
          foundOn: ["one.example"],
        },
      ],
    }),
  });

  const attributionClearedWithEmptyArray = await buildFromFixture(t, {
    "alpha.yaml": beltYaml({
      name: "alpha",
      skills: [
        {
          name: "one",
          repo: "github.com/acme/repo",
          path: "skills/one",
          commit: COMMIT_A,
          foundOn: [],
        },
      ],
    }),
  });

  assert.equal(isListCurrent(base.text, commitOnly.text), false);
  const commitOnlyReport = comparePublicListDiscoverySiteChanges(
    base.text,
    commitOnly.text,
  );
  assert.equal(commitOnlyReport.unchangedCount, 1);
  assert.equal(commitOnlyReport.changedAttribution.length, 0);

  assert.equal(
    isListCurrent(base.text, attributionClearedWithEmptyArray.text),
    false,
  );
  const clearedReport = comparePublicListDiscoverySiteChanges(
    base.text,
    attributionClearedWithEmptyArray.text,
  );
  assert.equal(clearedReport.clearedAttribution.length, 1);
  assert.equal(clearedReport.clearedAttribution[0].nextFoundOnPresent, true);
  assert.deepEqual(clearedReport.clearedAttribution[0].nextFoundOn, []);
  assert.deepEqual(clearedReport.clearedAttribution[0].removedSites, [
    "one.example",
  ]);
});
