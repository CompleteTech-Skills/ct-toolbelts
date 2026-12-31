import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { inventoryPublicListPinChanges } from "../packages/core/src/public-list-pin-inventory.ts";
import { reviewPublicListVersionReuse } from "../packages/core/src/public-list-version-reuse.ts";
import { locatePublicListVersionReusePins } from "../packages/core/src/public-list-version-reuse-pins.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const COMMIT_D = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

function skillEntry({
  name,
  repo = "github.com/example-org/sample-skills",
  folder,
  commit,
}) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${repo}`,
    `    path: ${folder}`,
    `    commit: "${commit}"`,
  ];
}

function beltYaml({
  name,
  version = "1.0.0",
  description = `Synthetic ${name} belt.`,
  items,
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check items",
    "category: testing-and-quality",
    "items:",
    ...items.flat(),
    "",
  ].join("\n");
}

function mustBuild(files) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true, JSON.stringify(built));
  return built;
}

test("current lists report ok with no version-reuse findings", () => {
  const built = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        items: [
          skillEntry({ name: "one", folder: "skills/one", commit: COMMIT_A }),
        ],
      }),
    },
  ]);

  const report = locatePublicListVersionReusePins(built.text, built);
  assert.deepEqual(report, {
    status: "ok",
    isCurrent: true,
    reusedVersions: [],
    sourceOnlyChanges: [],
  });
});

test("names changed skill folder and both commits, keeping additions and removals distinct from replacements", () => {
  const previous = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        items: [
          skillEntry({
            name: "kept",
            folder: "skills/kept",
            commit: COMMIT_A,
          }),
          skillEntry({
            name: "removed",
            folder: "skills/removed",
            commit: COMMIT_C,
          }),
        ],
      }),
    },
  ]);
  const current = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        items: [
          skillEntry({
            name: "kept",
            folder: "skills/kept",
            commit: COMMIT_B,
          }),
          skillEntry({
            name: "added",
            folder: "skills/added",
            commit: COMMIT_D,
          }),
        ],
      }),
    },
  ]);

  const previousSnapshot = previous.text;
  const currentSnapshot = current.text;
  const report = locatePublicListVersionReusePins(previous.text, current);

  assert.equal(report.status, "ok");
  assert.equal(report.isCurrent, false);
  assert.equal(report.reusedVersions.length, 1);
  assert.deepEqual(report.sourceOnlyChanges, []);

  const [{ finding, pinEvidence }] = report.reusedVersions;
  assert.equal(finding.file, "belts/alpha.yaml");
  assert.equal(finding.previousFile, "belts/alpha.yaml");
  assert.equal(finding.name, "alpha");
  assert.equal(finding.version, "1.0.0");
  assert.deepEqual(finding.changedGroups, ["member_pins"]);

  assert.deepEqual(pinEvidence, {
    file: "belts/alpha.yaml",
    skills: {
      added: [
        {
          repo: "github.com/example-org/sample-skills",
          path: "skills/added",
          commit: COMMIT_D,
          name: "added",
        },
      ],
      removed: [
        {
          repo: "github.com/example-org/sample-skills",
          path: "skills/removed",
          commit: COMMIT_C,
          name: "removed",
        },
      ],
      replaced: [
        {
          repo: "github.com/example-org/sample-skills",
          folder: "skills/kept",
          previousCommit: COMMIT_A,
          currentCommit: COMMIT_B,
          previousName: "kept",
          currentName: "kept",
        },
      ],
    },
    tools: {
      added: [],
      removed: [],
      fingerprintChanged: [],
      originChanged: [],
    },
    fileOnlyDriftReasons: [],
  });

  // Serialized inputs remain unchanged.
  assert.equal(previous.text, previousSnapshot);
  assert.equal(current.text, currentSnapshot);
});

test("two belts sharing a pin keep pin evidence restricted to the affected belt file", () => {
  const sharedBefore = skillEntry({
    name: "shared",
    folder: "skills/shared",
    commit: COMMIT_A,
  });
  const sharedAfter = skillEntry({
    name: "shared",
    folder: "skills/shared",
    commit: COMMIT_B,
  });

  const previous = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({ name: "alpha", items: [sharedBefore] }),
    },
    {
      name: "bravo.yaml",
      text: beltYaml({ name: "bravo", items: [sharedBefore] }),
    },
  ]);
  const current = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({ name: "alpha", items: [sharedAfter] }),
    },
    {
      name: "bravo.yaml",
      text: beltYaml({ name: "bravo", items: [sharedBefore] }),
    },
  ]);

  const report = locatePublicListVersionReusePins(previous.text, current);
  assert.equal(report.status, "ok");
  assert.equal(report.isCurrent, false);
  assert.equal(report.reusedVersions.length, 1);

  const [{ finding, pinEvidence }] = report.reusedVersions;
  assert.equal(finding.file, "belts/alpha.yaml");
  assert.equal(pinEvidence.file, "belts/alpha.yaml");
  assert.deepEqual(pinEvidence.skills.replaced, [
    {
      repo: "github.com/example-org/sample-skills",
      folder: "skills/shared",
      previousCommit: COMMIT_A,
      currentCommit: COMMIT_B,
      previousName: "shared",
      currentName: "shared",
    },
  ]);
  assert.deepEqual(pinEvidence.skills.added, []);
  assert.deepEqual(pinEvidence.skills.removed, []);
});

test("skill name rename supported by the existing comparison is reported as metadata drift without pin replacement", () => {
  const previous = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        items: [
          skillEntry({
            name: "old-skill-name",
            folder: "skills/shared",
            commit: COMMIT_A,
          }),
        ],
      }),
    },
  ]);
  const current = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        items: [
          skillEntry({
            name: "new-skill-name",
            folder: "skills/shared",
            commit: COMMIT_A,
          }),
        ],
      }),
    },
  ]);

  const report = locatePublicListVersionReusePins(previous.text, current);
  assert.equal(report.status, "ok");
  assert.equal(report.isCurrent, false);
  assert.equal(report.reusedVersions.length, 1);

  const [{ finding, pinEvidence }] = report.reusedVersions;
  assert.deepEqual(finding.changedGroups, ["member_pins"]);
  assert.deepEqual(pinEvidence.skills.added, []);
  assert.deepEqual(pinEvidence.skills.removed, []);
  assert.deepEqual(pinEvidence.skills.replaced, []);
  assert.deepEqual(pinEvidence.fileOnlyDriftReasons, ["sha256", "metadata"]);
});

test("belt file rename rejected by parsePublicBeltList returns invalid instead of bypassing validation", () => {
  const previous = mustBuild([
    {
      name: "old-belt.yaml",
      text: beltYaml({
        name: "old-belt",
        items: [
          skillEntry({
            name: "one",
            folder: "skills/one",
            commit: COMMIT_A,
          }),
        ],
      }),
    },
  ]);

  // Rewrite only the entry file path while keeping belt.name === "old-belt".
  const renamedList = structuredClone(previous.list);
  renamedList.belts[0].file = "belts/new-belt.yaml";
  const renamedBuilt = {
    ok: true,
    list: renamedList,
    text: `${JSON.stringify(renamedList, null, 2)}\n`,
  };

  // `reviewPublicListVersionReuse` accepts the file rename directly,
  const reuseOnly = reviewPublicListVersionReuse(previous.list, renamedList);
  assert.equal(reuseOnly.reusedVersions.length, 0);
  assert.equal(reuseOnly.sourceOnlyChanges.length, 0);

  // while `inventoryPublicListPinChanges` rejects mismatched belt.name and file stem.
  const inventory = inventoryPublicListPinChanges(previous.text, renamedBuilt);
  assert.equal(inventory.status, "invalid");

  const report = locatePublicListVersionReusePins(previous.text, renamedBuilt);
  assert.deepEqual(report, {
    status: "invalid",
    source: inventory.source,
    message: inventory.message,
  });
});

test("metadata-only edit under same version reports fileOnlyDriftReasons with empty pin lists", () => {
  const items = [
    skillEntry({ name: "one", folder: "skills/one", commit: COMMIT_A }),
  ];
  const previous = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        description: "Original description.",
        items,
      }),
    },
  ]);
  const current = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        description: "Updated description.",
        items,
      }),
    },
  ]);

  const report = locatePublicListVersionReusePins(previous.text, current);
  assert.equal(report.status, "ok");
  assert.equal(report.isCurrent, false);
  assert.equal(report.reusedVersions.length, 1);

  const [{ finding, pinEvidence }] = report.reusedVersions;
  assert.deepEqual(finding.changedGroups, ["discovery_metadata"]);
  assert.deepEqual(pinEvidence.skills.added, []);
  assert.deepEqual(pinEvidence.skills.removed, []);
  assert.deepEqual(pinEvidence.skills.replaced, []);
  assert.deepEqual(pinEvidence.fileOnlyDriftReasons, ["sha256", "metadata"]);
});

test("normal version bump is not reported as version reuse while keeping isCurrent false", () => {
  const previous = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        version: "1.0.0",
        items: [
          skillEntry({ name: "one", folder: "skills/one", commit: COMMIT_A }),
        ],
      }),
    },
  ]);
  const current = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        version: "1.1.0",
        items: [
          skillEntry({ name: "one", folder: "skills/one", commit: COMMIT_B }),
        ],
      }),
    },
  ]);

  const report = locatePublicListVersionReusePins(previous.text, current);
  assert.deepEqual(report, {
    status: "ok",
    isCurrent: false,
    reusedVersions: [],
    sourceOnlyChanges: [],
  });
});

test("different input file orders yield identical findings and unchanged serialized output", () => {
  const prevFiles = [
    {
      name: "charlie.yaml",
      text: beltYaml({
        name: "charlie",
        items: [
          skillEntry({ name: "c", folder: "skills/c", commit: COMMIT_A }),
        ],
      }),
    },
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        items: [
          skillEntry({ name: "a", folder: "skills/a", commit: COMMIT_A }),
        ],
      }),
    },
    {
      name: "bravo.yaml",
      text: beltYaml({
        name: "bravo",
        items: [
          skillEntry({ name: "b", folder: "skills/b", commit: COMMIT_A }),
        ],
      }),
    },
  ];
  const currFiles = [
    {
      name: "charlie.yaml",
      text: beltYaml({
        name: "charlie",
        items: [
          skillEntry({ name: "c", folder: "skills/c", commit: COMMIT_B }),
        ],
      }),
    },
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        description: "Metadata edit.",
        items: [
          skillEntry({ name: "a", folder: "skills/a", commit: COMMIT_A }),
        ],
      }),
    },
    {
      name: "bravo.yaml",
      text: beltYaml({
        name: "bravo",
        version: "1.1.0",
        items: [
          skillEntry({ name: "b", folder: "skills/b", commit: COMMIT_C }),
        ],
      }),
    },
  ];

  const prevForward = mustBuild(prevFiles);
  const currForward = mustBuild(currFiles);
  const prevReversed = mustBuild([...prevFiles].reverse());
  const currReversed = mustBuild([...currFiles].reverse());

  assert.equal(prevForward.text, prevReversed.text);
  assert.equal(currForward.text, currReversed.text);

  const forwardReport = locatePublicListVersionReusePins(
    prevForward.text,
    currForward,
  );
  const reversedReport = locatePublicListVersionReusePins(
    prevReversed.text,
    currReversed,
  );
  assert.deepEqual(reversedReport, forwardReport);
  assert.equal(forwardReport.status, "ok");
  assert.deepEqual(
    forwardReport.reusedVersions.map((entry) => entry.finding.file),
    ["belts/alpha.yaml", "belts/charlie.yaml"],
  );
});

test("invalid built result returns status invalid without throwing", () => {
  const previous = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        items: [
          skillEntry({ name: "one", folder: "skills/one", commit: COMMIT_A }),
        ],
      }),
    },
  ]);

  const report = locatePublicListVersionReusePins(previous.text, {
    ok: false,
    problems: [{ file: "belts/alpha.yaml", message: "bad yaml" }],
  });
  assert.equal(report.status, "invalid");
  assert.equal(report.source, "built");
});
