import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { inventoryPublicListPinChanges } from "../packages/core/src/public-list-pin-inventory.ts";

function skillYaml(name, repo, skillPath, commit, foundOn) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${repo}`,
    `    path: ${skillPath}`,
    `    commit: "${commit}"`,
    ...(foundOn ? [`    found_on: [${foundOn.join(", ")}]`] : []),
  ];
}

function toolServerYaml(server, originLine, tools) {
  return [
    "  - kind: tool",
    `    server: ${server}`,
    `    ${originLine}`,
    "    tools:",
    ...tools.flatMap(({ name, fingerprint }) => [
      `      - name: ${name}`,
      `        fingerprint: sha256:${fingerprint}`,
    ]),
  ];
}

function beltYaml(
  name,
  items,
  { version = "1.0.0", description = "Test belt." } = {},
) {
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
    ...items,
    "",
  ].join("\n");
}

function mustBuild(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const FP_1 = "1".repeat(64);
const FP_2 = "2".repeat(64);
const FP_3 = "3".repeat(64);

test("returns current when committed matches fresh build and normalizes CRLF", () => {
  const files = [
    {
      name: "alpha.yaml",
      text: beltYaml(
        "alpha",
        skillYaml("one", "github.com/org/skills", "skills/one", COMMIT_A),
      ),
    },
  ];
  const built = mustBuild(files);
  assert.deepEqual(inventoryPublicListPinChanges(built.text, built), {
    status: "current",
    isCurrent: true,
    files: [],
    fileOnlyDrift: [],
    formattingDrift: false,
  });
  const crlf = built.text.replaceAll("\n", "\r\n");
  assert.equal(inventoryPublicListPinChanges(crlf, built).status, "current");
});

test("separates skill additions, removals, and commit changes by repo and path", () => {
  const committed = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml("alpha", [
        ...skillYaml("keep", "github.com/org/repo", "skills/keep", COMMIT_A),
        ...skillYaml("move", "github.com/org/repo", "skills/move", COMMIT_A),
        ...skillYaml("drop", "github.com/org/repo", "skills/drop", COMMIT_A),
      ]),
    },
  ]);
  const built = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml("alpha", [
        ...skillYaml("keep", "github.com/org/repo", "skills/keep", COMMIT_A),
        ...skillYaml("move", "github.com/org/repo", "skills/move", COMMIT_B),
        ...skillYaml("new", "github.com/org/repo", "skills/new", COMMIT_C),
      ]),
    },
  ]);

  const result = inventoryPublicListPinChanges(committed.text, built);
  assert.equal(result.status, "changed");
  assert.equal(result.isCurrent, false);
  assert.deepEqual(result.fileOnlyDrift, []);
  assert.equal(result.formattingDrift, false);
  assert.deepEqual(result.files, [
    {
      file: "belts/alpha.yaml",
      fileStatus: "modified",
      skills: {
        added: [
          {
            repo: "github.com/org/repo",
            path: "skills/new",
            commit: COMMIT_C,
            name: "new",
          },
        ],
        removed: [
          {
            repo: "github.com/org/repo",
            path: "skills/drop",
            commit: COMMIT_A,
            name: "drop",
          },
        ],
        commitChanged: [
          {
            repo: "github.com/org/repo",
            path: "skills/move",
            previousCommit: COMMIT_A,
            currentCommit: COMMIT_B,
            previousName: "move",
            currentName: "move",
          },
        ],
      },
      tools: {
        added: [],
        removed: [],
        fingerprintChanged: [],
        originChanged: [],
      },
    },
  ]);
});

test("distinguishes skills with the same name in separate folders", () => {
  const committed = mustBuild([
    {
      name: "dupes.yaml",
      text: beltYaml("dupes", [
        ...skillYaml("check", "github.com/org/repo", "skills/a", COMMIT_A),
        ...skillYaml("check", "github.com/org/repo", "skills/b", COMMIT_B),
      ]),
    },
  ]);
  const built = mustBuild([
    {
      name: "dupes.yaml",
      text: beltYaml("dupes", [
        ...skillYaml("check", "github.com/org/repo", "skills/a", COMMIT_A),
        ...skillYaml("check", "github.com/org/repo", "skills/b", COMMIT_C),
        ...skillYaml("check", "github.com/org/repo", "skills/c", COMMIT_A),
      ]),
    },
  ]);

  const result = inventoryPublicListPinChanges(committed.text, built);
  assert.equal(result.status, "changed");
  assert.deepEqual(result.files[0]?.skills, {
    added: [
      {
        repo: "github.com/org/repo",
        path: "skills/c",
        commit: COMMIT_A,
        name: "check",
      },
    ],
    removed: [],
    commitChanged: [
      {
        repo: "github.com/org/repo",
        path: "skills/b",
        previousCommit: COMMIT_B,
        currentCommit: COMMIT_C,
        previousName: "check",
        currentName: "check",
      },
    ],
  });
});

test("pairs tools by server and name across a shared server with several tools", () => {
  const committed = mustBuild([
    {
      name: "tools.yaml",
      text: beltYaml(
        "tools",
        toolServerYaml("shared", "package: npm:@org/shared@1.0.0", [
          { name: "alpha", fingerprint: FP_1 },
          { name: "beta", fingerprint: FP_2 },
          { name: "gamma", fingerprint: FP_3 },
        ]),
      ),
    },
  ]);
  const built = mustBuild([
    {
      name: "tools.yaml",
      text: beltYaml(
        "tools",
        toolServerYaml("shared", "package: npm:@org/shared@2.0.0", [
          { name: "alpha", fingerprint: FP_1 },
          { name: "beta", fingerprint: FP_3 },
          { name: "delta", fingerprint: FP_2 },
        ]),
      ),
    },
  ]);

  const result = inventoryPublicListPinChanges(committed.text, built);
  assert.equal(result.status, "changed");
  assert.deepEqual(result.files[0]?.tools, {
    added: [
      {
        server: "shared",
        name: "delta",
        fingerprint: `sha256:${FP_2}`,
        origin: { package: "npm:@org/shared@2.0.0" },
      },
    ],
    removed: [
      {
        server: "shared",
        name: "gamma",
        fingerprint: `sha256:${FP_3}`,
        origin: { package: "npm:@org/shared@1.0.0" },
      },
    ],
    fingerprintChanged: [
      {
        server: "shared",
        name: "beta",
        previousFingerprint: `sha256:${FP_2}`,
        currentFingerprint: `sha256:${FP_3}`,
      },
    ],
    originChanged: [
      {
        server: "shared",
        name: "alpha",
        previousOrigin: { package: "npm:@org/shared@1.0.0" },
        currentOrigin: { package: "npm:@org/shared@2.0.0" },
      },
      {
        server: "shared",
        name: "beta",
        previousOrigin: { package: "npm:@org/shared@1.0.0" },
        currentOrigin: { package: "npm:@org/shared@2.0.0" },
      },
    ],
  });
});

test("reports package-to-url origin change without spurious fingerprint change", () => {
  const committed = mustBuild([
    {
      name: "origin.yaml",
      text: beltYaml(
        "origin",
        toolServerYaml("srv", "package: npm:@org/srv@1.0.0", [
          { name: "run", fingerprint: FP_1 },
        ]),
      ),
    },
  ]);
  const built = mustBuild([
    {
      name: "origin.yaml",
      text: beltYaml(
        "origin",
        toolServerYaml("srv", "url: https://example.com/mcp", [
          { name: "run", fingerprint: FP_1 },
        ]),
      ),
    },
  ]);

  const result = inventoryPublicListPinChanges(committed.text, built);
  assert.equal(result.status, "changed");
  assert.deepEqual(result.files[0]?.tools.fingerprintChanged, []);
  assert.deepEqual(result.files[0]?.tools.originChanged, [
    {
      server: "srv",
      name: "run",
      previousOrigin: { package: "npm:@org/srv@1.0.0" },
      currentOrigin: { url: "https://example.com/mcp" },
    },
  ]);
});

test("reports a removed belt with all of its skill and tool pins removed", () => {
  const committed = mustBuild([
    {
      name: "gone.yaml",
      text: beltYaml("gone", [
        ...skillYaml("s1", "github.com/org/repo", "skills/s1", COMMIT_A),
        ...toolServerYaml("srv", "package: npm:@org/srv@1.0.0", [
          { name: "t1", fingerprint: FP_1 },
        ]),
      ]),
    },
    {
      name: "kept.yaml",
      text: beltYaml(
        "kept",
        skillYaml("k1", "github.com/org/repo", "skills/k1", COMMIT_A),
      ),
    },
  ]);
  const built = mustBuild([
    {
      name: "kept.yaml",
      text: beltYaml(
        "kept",
        skillYaml("k1", "github.com/org/repo", "skills/k1", COMMIT_A),
      ),
    },
  ]);

  const result = inventoryPublicListPinChanges(committed.text, built);
  assert.equal(result.status, "changed");
  assert.deepEqual(result.files, [
    {
      file: "belts/gone.yaml",
      fileStatus: "removed",
      skills: {
        added: [],
        removed: [
          {
            repo: "github.com/org/repo",
            path: "skills/s1",
            commit: COMMIT_A,
            name: "s1",
          },
        ],
        commitChanged: [],
      },
      tools: {
        added: [],
        removed: [
          {
            server: "srv",
            name: "t1",
            fingerprint: `sha256:${FP_1}`,
            origin: { package: "npm:@org/srv@1.0.0" },
          },
        ],
        fingerprintChanged: [],
        originChanged: [],
      },
    },
  ]);
});

test("reports reordered items, tools, metadata, and comments as file-only drift", () => {
  const skillA = skillYaml("a", "github.com/org/repo", "skills/a", COMMIT_A);
  const skillB = skillYaml("b", "github.com/org/repo", "skills/b", COMMIT_B);
  const tools = toolServerYaml("srv", "package: npm:@org/srv@1.0.0", [
    { name: "one", fingerprint: FP_1 },
    { name: "two", fingerprint: FP_2 },
  ]);
  const toolsReversed = toolServerYaml("srv", "package: npm:@org/srv@1.0.0", [
    { name: "two", fingerprint: FP_2 },
    { name: "one", fingerprint: FP_1 },
  ]);

  const committed = mustBuild([
    {
      name: "reorder.yaml",
      text: beltYaml("reorder", [...skillA, ...skillB, ...tools]),
    },
    {
      name: "comment.yaml",
      text: beltYaml("comment", skillA),
    },
    {
      name: "meta.yaml",
      text: beltYaml("meta", skillA, { description: "Old description." }),
    },
  ]);
  const built = mustBuild([
    {
      name: "reorder.yaml",
      text: beltYaml("reorder", [...toolsReversed, ...skillB, ...skillA]),
    },
    {
      name: "comment.yaml",
      text: `# note\n${beltYaml("comment", skillA)}`,
    },
    {
      name: "meta.yaml",
      text: beltYaml("meta", skillA, { description: "New description." }),
    },
  ]);

  const result = inventoryPublicListPinChanges(committed.text, built);
  assert.equal(result.status, "changed");
  assert.deepEqual(result.files, []);
  assert.deepEqual(result.fileOnlyDrift, [
    { file: "belts/comment.yaml", reasons: ["sha256"] },
    { file: "belts/meta.yaml", reasons: ["sha256", "metadata"] },
    { file: "belts/reorder.yaml", reasons: ["sha256", "order"] },
  ]);
});

test("reports skill name and found_on edits as metadata, not order", () => {
  const cases = [
    {
      previous: skillYaml("one", "github.com/org/repo", "skills/one", COMMIT_A),
      current: skillYaml(
        "renamed",
        "github.com/org/repo",
        "skills/one",
        COMMIT_A,
      ),
    },
    {
      previous: skillYaml(
        "one",
        "github.com/org/repo",
        "skills/one",
        COMMIT_A,
        ["skills.sh"],
      ),
      current: skillYaml("one", "github.com/org/repo", "skills/one", COMMIT_A, [
        "skillsmp",
      ]),
    },
  ];

  for (const { previous, current } of cases) {
    const committed = mustBuild([
      { name: "alpha.yaml", text: beltYaml("alpha", previous) },
    ]);
    const built = mustBuild([
      { name: "alpha.yaml", text: beltYaml("alpha", current) },
    ]);
    const result = inventoryPublicListPinChanges(committed.text, built);
    assert.equal(result.status, "changed");
    assert.deepEqual(result.fileOnlyDrift, [
      { file: "belts/alpha.yaml", reasons: ["sha256", "metadata"] },
    ]);
  }
});

test("reordered belt rows and JSON formatting drift stay non-current without pin changes", () => {
  const files = [
    {
      name: "a.yaml",
      text: beltYaml(
        "a",
        skillYaml("a", "github.com/org/repo", "skills/a", COMMIT_A),
      ),
    },
    {
      name: "b.yaml",
      text: beltYaml(
        "b",
        skillYaml("b", "github.com/org/repo", "skills/b", COMMIT_B),
      ),
    },
  ];
  const built = mustBuild(files);
  const parsed = JSON.parse(built.text);
  const reordered = JSON.stringify({
    list_version: 1,
    belts: [...parsed.belts].reverse(),
  });

  const result = inventoryPublicListPinChanges(reordered, built);
  assert.deepEqual(result, {
    status: "changed",
    isCurrent: false,
    files: [],
    fileOnlyDrift: [],
    formattingDrift: true,
  });

  const compact = JSON.stringify(parsed);
  assert.deepEqual(inventoryPublicListPinChanges(compact, built), {
    status: "changed",
    isCurrent: false,
    files: [],
    fileOnlyDrift: [],
    formattingDrift: true,
  });
});

test("file additions and removals do not count as file order formatting drift", () => {
  const empty = mustBuild([]);
  const withAlpha = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml(
        "alpha",
        skillYaml("one", "github.com/org/repo", "skills/one", COMMIT_A),
      ),
    },
  ]);

  assert.equal(
    inventoryPublicListPinChanges(empty.text, withAlpha).formattingDrift,
    false,
  );
  assert.equal(
    inventoryPublicListPinChanges(withAlpha.text, empty).formattingDrift,
    false,
  );
});

test("detects committed JSON formatting alongside pin changes", () => {
  const committed = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml(
        "alpha",
        skillYaml("one", "github.com/org/repo", "skills/one", COMMIT_A),
      ),
    },
  ]);
  const built = mustBuild([
    {
      name: "alpha.yaml",
      text: beltYaml(
        "alpha",
        skillYaml("one", "github.com/org/repo", "skills/one", COMMIT_B),
      ),
    },
  ]);

  const compactCommitted = JSON.stringify(JSON.parse(committed.text));
  const result = inventoryPublicListPinChanges(compactCommitted, built);
  assert.equal(result.status, "changed");
  assert.equal(result.files[0]?.skills.commitChanged.length, 1);
  assert.equal(result.formattingDrift, true);
});

test("keeps stable ordering regardless of file input order", () => {
  const alpha = {
    name: "alpha.yaml",
    text: beltYaml(
      "alpha",
      skillYaml("a", "github.com/org/repo", "skills/a", COMMIT_A),
    ),
  };
  const zeta = {
    name: "zeta.yaml",
    text: beltYaml(
      "zeta",
      skillYaml("z", "github.com/org/repo", "skills/z", COMMIT_B),
    ),
  };
  const committed = mustBuild([]);
  const forward = mustBuild([alpha, zeta]);
  const reverse = mustBuild([zeta, alpha]);

  assert.deepEqual(
    inventoryPublicListPinChanges(committed.text, forward),
    inventoryPublicListPinChanges(committed.text, reverse),
  );
  const result = inventoryPublicListPinChanges(committed.text, reverse);
  assert.equal(result.status, "changed");
  assert.deepEqual(
    result.files.map((entry) => entry.file),
    ["belts/alpha.yaml", "belts/zeta.yaml"],
  );
});

test("rejects unreadable or invalid inputs instead of treating them as empty", () => {
  const empty = mustBuild([]);
  for (const bad of [
    "",
    "{not json",
    JSON.stringify({ list_version: 2, belts: [] }),
    JSON.stringify({ list_version: 1, belts: "nope" }),
    undefined,
  ]) {
    const result = inventoryPublicListPinChanges(bad, empty);
    assert.equal(result.status, "invalid");
    assert.equal(result.source, "committed");
  }

  const failedBuild = buildBeltList([
    { name: "broken.yaml", text: "format_version: 2\n" },
  ]);
  assert.equal(failedBuild.ok, false);
  const badBuildResult = inventoryPublicListPinChanges(empty.text, failedBuild);
  assert.equal(badBuildResult.status, "invalid");
  assert.equal(badBuildResult.source, "built");

  const forgedBuild = { ok: true, list: empty.list, text: "{invalid" };
  const forgedResult = inventoryPublicListPinChanges(empty.text, forgedBuild);
  assert.equal(forgedResult.status, "invalid");
  assert.equal(forgedResult.source, "built");
});
