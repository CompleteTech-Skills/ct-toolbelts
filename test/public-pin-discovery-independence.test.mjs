import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import {
  comparePublicListDiscoverySiteChanges,
  formatPublicListDiscoverySiteChanges,
} from "../packages/core/src/public-list-discovery-site-changes.ts";
import {
  comparePublicListFolderVersionSplits,
  formatPublicListFolderVersionSplits,
} from "../packages/core/src/public-list-folder-version-split.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "11223344556677889900aabbccddeeff00112233";

const SHARED_REPO = "github.com/example-org/shared-skills";
const SHARED_OWNER = "example-org";
const SHARED_PATH = "skills/site-check";
const DISPLAY_NAME = "site-check";

const SECOND_REPO = "github.com/other-org/alt-skills";
const SECOND_OWNER = "other-org";
const SECOND_PATH = "skills/site-check";

function makeBeltYaml({ name, version = "1.0.0", skills }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: Synthetic ${name} belt for pin and discovery independence.`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check a website",
    "category: testing-and-quality",
    "items:",
  ];
  for (const skill of skills) {
    lines.push(
      "  - kind: skill",
      `    name: ${skill.name}`,
      `    repo: ${skill.repo}`,
      `    path: ${skill.path}`,
      `    commit: ${skill.commit}`,
    );
    if (skill.foundOn !== undefined) {
      if (skill.foundOn.length === 0) {
        lines.push("    found_on: []");
      } else {
        lines.push(
          "    found_on:",
          ...skill.foundOn.map((site) => `      - ${site}`),
        );
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

function buildInMemory(files) {
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    built.ok
      ? ""
      : built.problems.map((p) => `${p.file}: ${p.message}`).join("\n"),
  );
  return built;
}

function builtSkill(built, file, repo, skillPath) {
  const entry = built.list.belts.find((candidate) => candidate.file === file);
  assert.ok(entry, `expected belt entry ${file}`);
  const item = entry.belt.items.find(
    (candidate) =>
      candidate.kind === "skill" &&
      candidate.repo === repo &&
      candidate.path === skillPath,
  );
  assert.ok(item, `expected skill ${repo}:${skillPath} in ${file}`);
  return { entry, item };
}

function makeThreeStepFiles({ reverseOrder = false, includeSecond = false }) {
  const maybeSecond = (foundOn) =>
    includeSecond
      ? [
          {
            name: DISPLAY_NAME,
            repo: SECOND_REPO,
            path: SECOND_PATH,
            commit: COMMIT_C,
            foundOn,
          },
        ]
      : [];

  const order = (alpha, beta) => (reverseOrder ? [beta, alpha] : [alpha, beta]);

  const step1Files = order(
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [
          {
            name: DISPLAY_NAME,
            repo: SHARED_REPO,
            path: SHARED_PATH,
            commit: COMMIT_A,
            foundOn: ["catalog.example", "skills.example"],
          },
          ...maybeSecond(["mirror.example"]),
        ],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [
          {
            name: DISPLAY_NAME,
            repo: SHARED_REPO,
            path: SHARED_PATH,
            commit: COMMIT_A,
            foundOn: ["catalog.example", "skills.example"],
          },
          ...maybeSecond(["mirror.example"]),
        ],
      }),
    },
  );

  // Step 2: alpha changes only its commit; beta changes only its discovery sites.
  const step2Files = order(
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [
          {
            name: DISPLAY_NAME,
            repo: SHARED_REPO,
            path: SHARED_PATH,
            commit: COMMIT_B,
            foundOn: ["catalog.example", "skills.example"],
          },
          ...maybeSecond(["mirror.example"]),
        ],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [
          {
            name: DISPLAY_NAME,
            repo: SHARED_REPO,
            path: SHARED_PATH,
            commit: COMMIT_A,
            foundOn: ["catalog.example", "directory.example"],
          },
          ...maybeSecond(["mirror.example"]),
        ],
      }),
    },
  );

  // Step 3: beta reunites its pin to COMMIT_B and both belts reverse found_on order.
  const step3Files = order(
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        skills: [
          {
            name: DISPLAY_NAME,
            repo: SHARED_REPO,
            path: SHARED_PATH,
            commit: COMMIT_B,
            foundOn: ["skills.example", "catalog.example"],
          },
          ...maybeSecond(["mirror.example"]),
        ],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        skills: [
          {
            name: DISPLAY_NAME,
            repo: SHARED_REPO,
            path: SHARED_PATH,
            commit: COMMIT_B,
            foundOn: ["directory.example", "catalog.example"],
          },
          ...maybeSecond(["mirror.example"]),
        ],
      }),
    },
  );

  return { step1Files, step2Files, step3Files };
}

test("tracks commit split, independent discovery site change, and pin reunion with reversed site order across three in-memory lists", () => {
  const { step1Files, step2Files, step3Files } = makeThreeStepFiles({
    reverseOrder: false,
    includeSecond: false,
  });

  const list1 = buildInMemory(step1Files);
  const list2 = buildInMemory(step2Files);
  const list3 = buildInMemory(step3Files);

  assert.equal(isListCurrent(list1.text, list1.text), true);
  assert.equal(isListCurrent(list1.text, list2.text), false);
  assert.equal(isListCurrent(list2.text, list3.text), false);
  assert.equal(isListCurrent(list1.text, list3.text), false);

  const a1 = builtSkill(list1, "belts/alpha.yaml", SHARED_REPO, SHARED_PATH);
  const b1 = builtSkill(list1, "belts/beta.yaml", SHARED_REPO, SHARED_PATH);
  const a2 = builtSkill(list2, "belts/alpha.yaml", SHARED_REPO, SHARED_PATH);
  const b2 = builtSkill(list2, "belts/beta.yaml", SHARED_REPO, SHARED_PATH);
  const a3 = builtSkill(list3, "belts/alpha.yaml", SHARED_REPO, SHARED_PATH);
  const b3 = builtSkill(list3, "belts/beta.yaml", SHARED_REPO, SHARED_PATH);

  // Step 1 -> Step 2: alpha introduced the split; beta changed only discovery sites.
  const split12 = comparePublicListFolderVersionSplits(list1.text, list2.text);
  assert.deepEqual(split12, {
    newlySplit: [
      {
        repo: SHARED_REPO,
        path: SHARED_PATH,
        beforeCommits: [a1.item.commit],
        afterCommits: [a2.item.commit, b2.item.commit].sort(),
        before: [
          { file: a1.entry.file, commit: a1.item.commit },
          { file: b1.entry.file, commit: b1.item.commit },
        ],
        after: [
          { file: a2.entry.file, commit: a2.item.commit },
          { file: b2.entry.file, commit: b2.item.commit },
        ],
      },
    ],
    stillSplit: [],
    reunited: [],
  });
  const introducer = split12.newlySplit[0].after.filter((ref) => {
    const prev = split12.newlySplit[0].before.find((b) => b.file === ref.file);
    return prev && prev.commit !== ref.commit;
  });
  assert.deepEqual(introducer, [
    { file: "belts/alpha.yaml", commit: COMMIT_B },
  ]);

  const sites12 = comparePublicListDiscoverySiteChanges(list1.text, list2.text);
  assert.deepEqual(sites12, {
    addedSkills: [],
    removedSkills: [],
    clearedAttribution: [],
    changedAttribution: [
      {
        beltName: b2.entry.belt.name,
        repo: SHARED_REPO,
        repoOwner: SHARED_OWNER,
        path: SHARED_PATH,
        kind: "attribution-changed",
        previousFile: b1.entry.file,
        nextFile: b2.entry.file,
        previousDisplayName: b1.item.name,
        nextDisplayName: b2.item.name,
        previousCommit: b1.item.commit,
        nextCommit: b2.item.commit,
        pinChanged: false,
        previousFoundOn: b1.item.found_on,
        nextFoundOn: b2.item.found_on,
        previousFoundOnPresent: true,
        nextFoundOnPresent: true,
        addedSites: ["directory.example"],
        removedSites: ["skills.example"],
        orderChanged: false,
      },
    ],
    reorderedOnly: [],
    unchangedCount: 1,
  });

  // Step 2 -> Step 3: pins reunite at COMMIT_B; both belts only reverse found_on order.
  const split23 = comparePublicListFolderVersionSplits(list2.text, list3.text);
  assert.deepEqual(split23, {
    newlySplit: [],
    stillSplit: [],
    reunited: [
      {
        repo: SHARED_REPO,
        path: SHARED_PATH,
        beforeCommits: [a2.item.commit, b2.item.commit].sort(),
        afterCommits: [a3.item.commit],
        before: [
          { file: a2.entry.file, commit: a2.item.commit },
          { file: b2.entry.file, commit: b2.item.commit },
        ],
        after: [
          { file: a3.entry.file, commit: a3.item.commit },
          { file: b3.entry.file, commit: b3.item.commit },
        ],
      },
    ],
  });

  const sites23 = comparePublicListDiscoverySiteChanges(list2.text, list3.text);
  assert.deepEqual(sites23, {
    addedSkills: [],
    removedSkills: [],
    clearedAttribution: [],
    changedAttribution: [],
    reorderedOnly: [
      {
        beltName: a3.entry.belt.name,
        repo: SHARED_REPO,
        repoOwner: SHARED_OWNER,
        path: SHARED_PATH,
        kind: "order-changed",
        previousFile: a2.entry.file,
        nextFile: a3.entry.file,
        previousDisplayName: a2.item.name,
        nextDisplayName: a3.item.name,
        previousCommit: a2.item.commit,
        nextCommit: a3.item.commit,
        pinChanged: false,
        previousFoundOn: a2.item.found_on,
        nextFoundOn: a3.item.found_on,
        previousFoundOnPresent: true,
        nextFoundOnPresent: true,
        addedSites: [],
        removedSites: [],
        orderChanged: true,
      },
      {
        beltName: b3.entry.belt.name,
        repo: SHARED_REPO,
        repoOwner: SHARED_OWNER,
        path: SHARED_PATH,
        kind: "order-changed",
        previousFile: b2.entry.file,
        nextFile: b3.entry.file,
        previousDisplayName: b2.item.name,
        nextDisplayName: b3.item.name,
        previousCommit: b2.item.commit,
        nextCommit: b3.item.commit,
        pinChanged: true,
        previousFoundOn: b2.item.found_on,
        nextFoundOn: b3.item.found_on,
        previousFoundOnPresent: true,
        nextFoundOnPresent: true,
        addedSites: [],
        removedSites: [],
        orderChanged: true,
      },
    ],
    unchangedCount: 0,
  });

  // Step 1 -> Step 3: no net folder split; both belts moved commits and changed site order/values.
  const split13 = comparePublicListFolderVersionSplits(list1.text, list3.text);
  assert.deepEqual(split13, {
    newlySplit: [],
    stillSplit: [],
    reunited: [],
  });

  const sites13 = comparePublicListDiscoverySiteChanges(list1.text, list3.text);
  assert.equal(sites13.changedAttribution.length, 1);
  assert.equal(sites13.changedAttribution[0].beltName, "beta");
  assert.equal(sites13.changedAttribution[0].pinChanged, true);
  assert.equal(sites13.reorderedOnly.length, 1);
  assert.equal(sites13.reorderedOnly[0].beltName, "alpha");
  assert.equal(sites13.reorderedOnly[0].pinChanged, true);
  assert.equal(sites13.unchangedCount, 0);

  // Formatters preserve informational, non-endorsing wording.
  assert.match(
    formatPublicListFolderVersionSplits(split12),
    /Newly split \(1\)/,
  );
  assert.match(
    formatPublicListDiscoverySiteChanges(sites12),
    /distinct from repository owner/,
  );
});

test("remains invariant under reversed file enumeration and isolates a second folder sharing the display name", () => {
  const forward = makeThreeStepFiles({
    reverseOrder: false,
    includeSecond: true,
  });
  const reversed = makeThreeStepFiles({
    reverseOrder: true,
    includeSecond: true,
  });

  const f1 = buildInMemory(forward.step1Files);
  const f2 = buildInMemory(forward.step2Files);
  const f3 = buildInMemory(forward.step3Files);

  const r1 = buildInMemory(reversed.step1Files);
  const r2 = buildInMemory(reversed.step2Files);
  const r3 = buildInMemory(reversed.step3Files);

  // Enumeration order does not affect the built list or currency checks.
  assert.equal(isListCurrent(f1.text, r1.text), true);
  assert.equal(isListCurrent(f2.text, r2.text), true);
  assert.equal(isListCurrent(f3.text, r3.text), true);
  assert.equal(isListCurrent(r1.text, r2.text), false);
  assert.equal(isListCurrent(r2.text, r3.text), false);

  // Reports are identical whether files were enumerated forward or reversed.
  assert.deepEqual(
    comparePublicListFolderVersionSplits(r1.text, r2.text),
    comparePublicListFolderVersionSplits(f1.text, f2.text),
  );
  assert.deepEqual(
    comparePublicListFolderVersionSplits(r2.text, r3.text),
    comparePublicListFolderVersionSplits(f2.text, f3.text),
  );
  assert.deepEqual(
    comparePublicListDiscoverySiteChanges(r1.text, r2.text),
    comparePublicListDiscoverySiteChanges(f1.text, f2.text),
  );
  assert.deepEqual(
    comparePublicListDiscoverySiteChanges(r2.text, r3.text),
    comparePublicListDiscoverySiteChanges(f2.text, f3.text),
  );

  // The second folder sharing display name "site-check" stays isolated.
  const split12 = comparePublicListFolderVersionSplits(r1.text, r2.text);
  assert.equal(split12.newlySplit.length, 1);
  assert.equal(split12.newlySplit[0].repo, SHARED_REPO);
  assert.equal(split12.newlySplit[0].path, SHARED_PATH);

  const split23 = comparePublicListFolderVersionSplits(r2.text, r3.text);
  assert.equal(split23.reunited.length, 1);
  assert.equal(split23.reunited[0].repo, SHARED_REPO);
  assert.equal(split23.reunited[0].path, SHARED_PATH);

  const sites12 = comparePublicListDiscoverySiteChanges(r1.text, r2.text);
  assert.equal(sites12.changedAttribution.length, 1);
  assert.equal(sites12.changedAttribution[0].beltName, "beta");
  assert.equal(sites12.changedAttribution[0].repo, SHARED_REPO);
  assert.equal(sites12.changedAttribution[0].repoOwner, SHARED_OWNER);
  assert.equal(sites12.changedAttribution[0].pinChanged, false);
  // 1 unchanged shared-folder skill (alpha) + 2 unchanged second-folder skills (alpha, beta).
  assert.equal(sites12.unchangedCount, 3);

  const sites23 = comparePublicListDiscoverySiteChanges(r2.text, r3.text);
  assert.equal(sites23.reorderedOnly.length, 2);
  assert.ok(
    sites23.reorderedOnly.every(
      (change) =>
        change.repo === SHARED_REPO && change.repoOwner === SHARED_OWNER,
    ),
  );
  // Both second-folder skills remain unchanged.
  assert.equal(sites23.unchangedCount, 2);

  // Verify built second-folder entries are actually present and distinct.
  const alphaSecond = builtSkill(
    r2,
    "belts/alpha.yaml",
    SECOND_REPO,
    SECOND_PATH,
  );
  const betaSecond = builtSkill(
    r2,
    "belts/beta.yaml",
    SECOND_REPO,
    SECOND_PATH,
  );
  assert.equal(alphaSecond.item.name, DISPLAY_NAME);
  assert.equal(betaSecond.item.name, DISPLAY_NAME);
  assert.equal(alphaSecond.item.commit, COMMIT_C);
  assert.equal(betaSecond.item.commit, COMMIT_C);
  assert.notEqual(SECOND_OWNER, SHARED_OWNER);
});
