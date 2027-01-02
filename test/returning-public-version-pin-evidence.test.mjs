import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { reviewReturningPublicVersionPinEvidence } from "../packages/core/src/returning-public-version-pin-evidence.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function skillEntry({
  name = "site-check",
  repo = "github.com/example-org/sample-skills",
  folder = "skills/site-check",
  commit = COMMIT_A,
} = {}) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${repo}`,
    `    path: ${folder}`,
    `    commit: "${commit}"`,
  ];
}

function toolEntry({
  server = "site-tools",
  pkg = "npm:@example-org/site-tools@1.0.0",
  url,
  toolName = "check_links",
  fingerprintChar = "a",
} = {}) {
  const originLine =
    url !== undefined ? `    url: ${url}` : `    package: ${pkg}`;
  return [
    "  - kind: tool",
    `    server: ${server}`,
    originLine,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: sha256:${fingerprintChar.repeat(64)}`,
  ];
}

function beltFile(
  name,
  {
    version = "1.0.0",
    description = "Check links.",
    items = [skillEntry(), toolEntry()],
    comment = "",
  } = {},
) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      `version: ${version}`,
      `description: ${description}`,
      "license: CC-BY-4.0",
      "tasks:",
      "  - check links",
      "category: testing-and-quality",
      "items:",
      ...items.flat(),
      ...(comment ? [comment] : []),
      "",
    ].join("\n"),
  };
}

function mustBuild(...files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return result;
}

test("separates text-only edits from skill commit, tool fingerprint and server origin changes", () => {
  const before = mustBuild(
    beltFile("alpha"),
    beltFile("bravo"),
    beltFile("charlie"),
    beltFile("delta"),
    beltFile("echo"),
    beltFile("foxtrot"),
  );
  const after = mustBuild(
    beltFile("alpha", {
      items: [skillEntry({ commit: COMMIT_B }), toolEntry()],
    }),
    beltFile("bravo", {
      items: [skillEntry(), toolEntry({ fingerprintChar: "b" })],
    }),
    beltFile("charlie", {
      items: [
        skillEntry(),
        toolEntry({ pkg: "npm:@example-org/site-tools@1.2.0" }),
      ],
    }),
    beltFile("delta", { description: "Review links before launch." }),
    beltFile("echo", { comment: "# Reviewer note" }),
    beltFile("foxtrot"),
  );

  const builds = [before, mustBuild(), after];
  const snapshot = structuredClone(builds);
  const report = reviewReturningPublicVersionPinEvidence(builds);

  assert.deepEqual(
    report.pinChanges.map((entry) => ({
      name: entry.name,
      previousBuildIndex: entry.previousBuildIndex,
      nextBuildIndex: entry.nextBuildIndex,
      skillReplaced: entry.pinEvidence.skills.replaced,
      fingerprintChanged: entry.pinEvidence.tools.fingerprintChanged,
      originChanged: entry.pinEvidence.tools.originChanged,
      changedGroups: entry.changedGroups,
    })),
    [
      {
        name: "alpha",
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        skillReplaced: [
          {
            repo: "github.com/example-org/sample-skills",
            folder: "skills/site-check",
            previousCommit: COMMIT_A,
            currentCommit: COMMIT_B,
            previousName: "site-check",
            currentName: "site-check",
          },
        ],
        fingerprintChanged: [],
        originChanged: [],
        changedGroups: ["member_pins"],
      },
      {
        name: "bravo",
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        skillReplaced: [],
        fingerprintChanged: [
          {
            server: "site-tools",
            name: "check_links",
            previousFingerprint: `sha256:${"a".repeat(64)}`,
            currentFingerprint: `sha256:${"b".repeat(64)}`,
          },
        ],
        originChanged: [],
        changedGroups: ["tool_definitions"],
      },
      {
        name: "charlie",
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        skillReplaced: [],
        fingerprintChanged: [],
        originChanged: [
          {
            server: "site-tools",
            name: "check_links",
            previousOrigin: { package: "npm:@example-org/site-tools@1.0.0" },
            currentOrigin: { package: "npm:@example-org/site-tools@1.2.0" },
          },
        ],
        changedGroups: ["member_pins"],
      },
    ],
  );

  assert.deepEqual(
    report.textOnlyEdits.map((entry) => ({
      kind: entry.kind,
      name: entry.name,
      previousBuildIndex: entry.previousBuildIndex,
      nextBuildIndex: entry.nextBuildIndex,
      changedGroups: entry.changedGroups,
      fileOnlyDriftReasons: entry.fileOnlyDriftReasons,
    })),
    [
      {
        kind: "metadata_only",
        name: "delta",
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        changedGroups: ["discovery_metadata"],
        fileOnlyDriftReasons: ["sha256", "metadata"],
      },
      {
        kind: "source_only",
        name: "echo",
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        changedGroups: [],
        fileOnlyDriftReasons: ["sha256"],
      },
    ],
  );

  assert.deepEqual(builds, snapshot);
});

test("tracks two separate gaps for one version and preserves both build indexes", () => {
  const builds = [
    mustBuild(
      beltFile("alpha", {
        items: [skillEntry({ commit: COMMIT_A }), toolEntry()],
      }),
    ),
    mustBuild(),
    mustBuild(
      beltFile("alpha", {
        items: [skillEntry({ commit: COMMIT_B }), toolEntry()],
      }),
    ),
    mustBuild(),
    mustBuild(
      beltFile("alpha", {
        items: [
          skillEntry({ commit: COMMIT_B }),
          toolEntry({ fingerprintChar: "c" }),
        ],
      }),
    ),
    mustBuild(),
    mustBuild(
      beltFile("alpha", {
        items: [
          skillEntry({ commit: COMMIT_B }),
          toolEntry({ fingerprintChar: "c" }),
        ],
        comment: "# Comment after second return",
      }),
    ),
  ];

  const report = reviewReturningPublicVersionPinEvidence(builds);

  assert.deepEqual(
    report.pinChanges.map((entry) => ({
      previousBuildIndex: entry.previousBuildIndex,
      nextBuildIndex: entry.nextBuildIndex,
      replaced: entry.pinEvidence.skills.replaced.map((item) => [
        item.previousCommit,
        item.currentCommit,
      ]),
      fingerprintChanged: entry.pinEvidence.tools.fingerprintChanged.map(
        (item) => [item.previousFingerprint, item.currentFingerprint],
      ),
    })),
    [
      {
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        replaced: [[COMMIT_A, COMMIT_B]],
        fingerprintChanged: [],
      },
      {
        previousBuildIndex: 2,
        nextBuildIndex: 4,
        replaced: [],
        fingerprintChanged: [
          [`sha256:${"a".repeat(64)}`, `sha256:${"c".repeat(64)}`],
        ],
      },
    ],
  );
  assert.deepEqual(
    report.textOnlyEdits.map((entry) => ({
      kind: entry.kind,
      previousBuildIndex: entry.previousBuildIndex,
      nextBuildIndex: entry.nextBuildIndex,
    })),
    [{ kind: "source_only", previousBuildIndex: 4, nextBuildIndex: 6 }],
  );
});

test("keeps interleaved versions sharing a name isolated to their own prior build index", () => {
  const v1Before = beltFile("alpha", {
    version: "1.0.0",
    items: [skillEntry({ commit: COMMIT_A }), toolEntry()],
  });
  const v2Before = beltFile("alpha", {
    version: "2.0.0",
    items: [
      skillEntry({ commit: COMMIT_B }),
      toolEntry({ pkg: "npm:@example-org/site-tools@2.0.0" }),
    ],
  });
  const v1After = beltFile("alpha", {
    version: "1.0.0",
    items: [skillEntry({ commit: COMMIT_C }), toolEntry()],
  });
  const v2After = beltFile("alpha", {
    version: "2.0.0",
    items: [
      skillEntry({ commit: COMMIT_B }),
      toolEntry({ url: "https://example.com/site-tools-mcp" }),
    ],
  });

  const report = reviewReturningPublicVersionPinEvidence([
    mustBuild(v1Before),
    mustBuild(v2Before),
    mustBuild(v1After),
    mustBuild(v2After),
  ]);

  assert.deepEqual(
    report.pinChanges.map((entry) => ({
      name: entry.name,
      version: entry.version,
      previousBuildIndex: entry.previousBuildIndex,
      nextBuildIndex: entry.nextBuildIndex,
      skillCommits: entry.pinEvidence.skills.replaced.map((item) => [
        item.previousCommit,
        item.currentCommit,
      ]),
      originChanges: entry.pinEvidence.tools.originChanged,
    })),
    [
      {
        name: "alpha",
        version: "1.0.0",
        previousBuildIndex: 0,
        nextBuildIndex: 2,
        skillCommits: [[COMMIT_A, COMMIT_C]],
        originChanges: [],
      },
      {
        name: "alpha",
        version: "2.0.0",
        previousBuildIndex: 1,
        nextBuildIndex: 3,
        skillCommits: [],
        originChanges: [
          {
            server: "site-tools",
            name: "check_links",
            previousOrigin: { package: "npm:@example-org/site-tools@2.0.0" },
            currentOrigin: { url: "https://example.com/site-tools-mcp" },
          },
        ],
      },
    ],
  );
  assert.deepEqual(report.textOnlyEdits, []);
});

test("excludes unrelated belt edits from scoped pin evidence", () => {
  const builds = [
    mustBuild(
      beltFile("alpha", {
        items: [skillEntry({ commit: COMMIT_A }), toolEntry()],
      }),
      beltFile("unrelated", {
        items: [skillEntry({ commit: COMMIT_A }), toolEntry()],
      }),
    ),
    mustBuild(
      beltFile("unrelated", {
        items: [
          skillEntry({ commit: COMMIT_B }),
          toolEntry({ fingerprintChar: "b" }),
        ],
      }),
    ),
    mustBuild(
      beltFile("alpha", {
        items: [skillEntry({ commit: COMMIT_C }), toolEntry()],
      }),
      beltFile("unrelated", {
        items: [
          skillEntry({ commit: COMMIT_B }),
          toolEntry({ fingerprintChar: "b" }),
        ],
      }),
    ),
  ];

  const report = reviewReturningPublicVersionPinEvidence(builds);

  assert.equal(report.pinChanges.length, 1);
  assert.equal(report.pinChanges[0].name, "alpha");
  assert.equal(report.pinChanges[0].file, "belts/alpha.yaml");
  assert.equal(report.pinChanges[0].pinEvidence.file, "belts/alpha.yaml");
  assert.deepEqual(report.pinChanges[0].pinEvidence.skills.replaced, [
    {
      repo: "github.com/example-org/sample-skills",
      folder: "skills/site-check",
      previousCommit: COMMIT_A,
      currentCommit: COMMIT_C,
      previousName: "site-check",
      currentName: "site-check",
    },
  ]);
  assert.deepEqual(
    report.pinChanges[0].pinEvidence.tools.fingerprintChanged,
    [],
  );
  assert.deepEqual(report.pinChanges[0].pinEvidence.tools.originChanged, []);
  assert.deepEqual(report.textOnlyEdits, []);
});

test("failed builds cannot establish absence and tampered list text is rejected", () => {
  const first = mustBuild(beltFile("alpha"));
  const failed = buildBeltList([beltFile("alpha"), beltFile("alpha")]);
  assert.equal(failed.ok, false);

  assert.throws(
    () =>
      reviewReturningPublicVersionPinEvidence([
        first,
        failed,
        mustBuild(
          beltFile("alpha", { items: [skillEntry({ commit: COMMIT_B })] }),
        ),
      ]),
    /builds\[1\]/,
  );

  const tampered = structuredClone(first);
  tampered.text = "{not-json";
  assert.throws(
    () =>
      reviewReturningPublicVersionPinEvidence([
        tampered,
        mustBuild(),
        mustBuild(
          beltFile("alpha", { items: [skillEntry({ commit: COMMIT_B })] }),
        ),
      ]),
    /builds\[0\]/,
  );
});

test("no findings for empty history or consecutive edits without a gap", () => {
  const first = mustBuild(beltFile("alpha"));
  const edited = mustBuild(
    beltFile("alpha", {
      items: [skillEntry({ commit: COMMIT_B }), toolEntry()],
    }),
  );

  assert.deepEqual(reviewReturningPublicVersionPinEvidence([]), {
    pinChanges: [],
    textOnlyEdits: [],
  });
  assert.deepEqual(reviewReturningPublicVersionPinEvidence([first, edited]), {
    pinChanges: [],
    textOnlyEdits: [],
  });
});
