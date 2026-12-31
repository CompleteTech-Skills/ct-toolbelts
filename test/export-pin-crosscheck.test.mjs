import assert from "node:assert/strict";
import test from "node:test";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";

const SHA1_A = "a".repeat(40);
const SHA1_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

function deepFreeze(value) {
  if (value !== null && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function emptyResult(overrides = {}) {
  return {
    matches: true,
    missingSkills: [],
    addedSkills: [],
    changedCommits: [],
    missingTools: [],
    addedTools: [],
    changedFingerprints: [],
    changedServerOrigins: [],
    localServers: [],
    ...overrides,
  };
}

test("matching belts with reordered items, tools, and keys produce no changes", () => {
  const selected = deepFreeze({
    format_version: 1,
    name: "selected-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "lint-site",
        repo: "github.com/example-org/skills",
        path: "skills/lint",
        commit: SHA1_A,
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [
          { name: "alpha", fingerprint: FP_1 },
          { name: "beta", fingerprint: FP_2 },
        ],
      },
      {
        kind: "skill",
        name: "build-site",
        repo: "github.com/example-org/skills",
        path: "skills/build",
        commit: SHA1_B,
      },
    ],
  });

  const proposed = deepFreeze({
    items: [
      {
        tools: [
          { fingerprint: FP_2, name: "beta" },
          { fingerprint: FP_1, name: "alpha" },
        ],
        package: "npm:@example-org/site-tools@1.2.3",
        server: "site-tools",
        kind: "tool",
      },
      {
        commit: SHA1_B,
        path: "skills/build",
        repo: "github.com/example-org/skills",
        kind: "skill",
      },
      {
        commit: SHA1_A,
        path: "skills/lint",
        repo: "github.com/example-org/skills",
        kind: "skill",
      },
    ],
  });

  assert.deepEqual(crosscheckExportPins(selected, proposed), emptyResult());
});

test("reordered inputs produce canonically ordered differences", () => {
  const selected = {
    items: [
      {
        kind: "tool",
        server: "zeta",
        package: "npm:@example-org/zeta@1.0.0",
        tools: [
          { name: "t2", fingerprint: FP_1 },
          { name: "t1", fingerprint: FP_1 },
        ],
      },
      {
        kind: "skill",
        repo: "github.com/example-org/b",
        path: "p2",
        commit: SHA1_A,
      },
      {
        kind: "skill",
        repo: "github.com/example-org/a",
        path: "p1",
        commit: SHA1_A,
      },
    ],
  };

  const proposedA = { items: [] };
  const resultA = crosscheckExportPins(selected, proposedA);
  const resultB = crosscheckExportPins(
    { items: [...selected.items].reverse() },
    proposedA,
  );

  assert.deepEqual(resultA, resultB);
  assert.deepEqual(resultA.missingSkills, [
    { repo: "github.com/example-org/a", path: "p1" },
    { repo: "github.com/example-org/b", path: "p2" },
  ]);
  assert.deepEqual(resultA.missingTools, [
    { server: "zeta", tool: "t1" },
    { server: "zeta", tool: "t2" },
  ]);
});

test("shared skill and tool names are keyed by repo+path and server+tool", () => {
  const selected = {
    items: [
      {
        kind: "skill",
        name: "shared-skill",
        repo: "github.com/example-org/one",
        path: "skills/shared",
        commit: SHA1_A,
      },
      {
        kind: "skill",
        name: "shared-skill",
        repo: "github.com/example-org/two",
        path: "skills/shared",
        commit: SHA1_A,
      },
      {
        kind: "skill",
        name: "shared-skill",
        repo: "github.com/example-org/one",
        path: "skills/other",
        commit: SHA1_A,
      },
      {
        kind: "tool",
        server: "srv-a",
        package: "npm:@example-org/srv-a@1.0.0",
        tools: [{ name: "search", fingerprint: FP_1 }],
      },
      {
        kind: "tool",
        server: "srv-b",
        package: "npm:@example-org/srv-b@1.0.0",
        tools: [{ name: "search", fingerprint: FP_1 }],
      },
    ],
  };

  const proposed = {
    items: [
      {
        kind: "skill",
        name: "renamed-in-export",
        repo: "github.com/example-org/one",
        path: "skills/shared",
        commit: SHA1_A,
      },
      {
        kind: "skill",
        name: "shared-skill",
        repo: "github.com/example-org/two",
        path: "skills/shared",
        commit: SHA1_B,
      },
      {
        kind: "skill",
        name: "shared-skill",
        repo: "github.com/example-org/one",
        path: "skills/other",
        commit: SHA1_A,
      },
      {
        kind: "tool",
        server: "srv-a",
        package: "npm:@example-org/srv-a@1.0.0",
        tools: [{ name: "search", fingerprint: FP_1 }],
      },
      {
        kind: "tool",
        server: "srv-b",
        package: "npm:@example-org/srv-b@1.0.0",
        tools: [{ name: "search", fingerprint: FP_2 }],
      },
    ],
  };

  assert.deepEqual(
    crosscheckExportPins(selected, proposed),
    emptyResult({
      matches: false,
      changedCommits: [
        { repo: "github.com/example-org/two", path: "skills/shared" },
      ],
      changedFingerprints: [{ server: "srv-b", tool: "search" }],
    }),
  );
});

test("a package-only change is reported separately without copying package strings", () => {
  const selected = {
    items: [
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [{ name: "check", fingerprint: FP_1 }],
      },
    ],
  };
  const proposed = {
    items: [
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.4",
        tools: [{ name: "check", fingerprint: FP_1 }],
      },
    ],
  };

  const result = crosscheckExportPins(selected, proposed);
  assert.deepEqual(
    result,
    emptyResult({
      matches: false,
      changedServerOrigins: [
        {
          server: "site-tools",
          from: "package",
          to: "package",
          change: "changed",
        },
      ],
    }),
  );
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("1.2.3"), false);
  assert.equal(serialized.includes("1.2.4"), false);
  assert.equal(serialized.includes("@example-org"), false);
});

test("distinguishes removed origin from a server that was local all along", () => {
  const selected = {
    items: [
      {
        kind: "tool",
        server: "always-local",
        tools: [{ name: "read", fingerprint: FP_1 }],
      },
      {
        kind: "tool",
        server: "lost-url",
        url: "https://mcp.example.org/lost?token=secret-value",
        tools: [{ name: "read", fingerprint: FP_1 }],
      },
      {
        kind: "tool",
        server: "lost-pkg",
        package: "npm:@example-org/lost@2.0.0",
        tools: [{ name: "read", fingerprint: FP_1 }],
      },
      {
        kind: "tool",
        server: "gained-url",
        tools: [{ name: "read", fingerprint: FP_1 }],
      },
      {
        kind: "tool",
        server: "switched",
        package: "npm:@example-org/switched@1.0.0",
        tools: [{ name: "read", fingerprint: FP_1 }],
      },
    ],
  };

  const proposed = {
    items: [
      {
        kind: "tool",
        server: "always-local",
        tools: [{ name: "read", fingerprint: FP_1 }],
      },
      {
        kind: "tool",
        server: "lost-url",
        tools: [{ name: "read", fingerprint: FP_1 }],
      },
      {
        kind: "tool",
        server: "lost-pkg",
        tools: [{ name: "read", fingerprint: FP_1 }],
      },
      {
        kind: "tool",
        server: "gained-url",
        url: "https://mcp.example.org/gained",
        tools: [{ name: "read", fingerprint: FP_1 }],
      },
      {
        kind: "tool",
        server: "switched",
        url: "https://mcp.example.org/switched",
        tools: [{ name: "read", fingerprint: FP_1 }],
      },
    ],
  };

  assert.deepEqual(
    crosscheckExportPins(selected, proposed),
    emptyResult({
      matches: false,
      changedServerOrigins: [
        { server: "gained-url", from: "local", to: "url", change: "added" },
        { server: "lost-pkg", from: "package", to: "local", change: "removed" },
        { server: "lost-url", from: "url", to: "local", change: "removed" },
        { server: "switched", from: "package", to: "url", change: "switched" },
      ],
      localServers: ["always-local"],
    }),
  );

  const localOnly = {
    items: [
      {
        kind: "tool",
        server: "always-local",
        tools: [{ name: "read", fingerprint: FP_1 }],
      },
    ],
  };
  assert.deepEqual(
    crosscheckExportPins(localOnly, localOnly),
    emptyResult({ localServers: ["always-local"] }),
  );
});

test("reports mixed omissions, additions, and changes in separate categories", () => {
  const selected = {
    items: [
      {
        kind: "skill",
        repo: "github.com/example-org/skills",
        path: "skills/dropped",
        commit: SHA1_A,
      },
      {
        kind: "skill",
        repo: "github.com/example-org/skills",
        path: "skills/moved",
        commit: SHA1_A,
      },
      {
        kind: "tool",
        server: "shared-srv",
        url: "https://mcp.example.org/old",
        tools: [
          { name: "dropped_tool", fingerprint: FP_1 },
          { name: "changed_tool", fingerprint: FP_1 },
        ],
      },
      {
        kind: "tool",
        server: "removed-srv",
        package: "npm:@example-org/removed@1.0.0",
        tools: [{ name: "gone", fingerprint: FP_2 }],
      },
    ],
  };

  const proposed = {
    items: [
      {
        kind: "skill",
        repo: "github.com/example-org/skills",
        path: "skills/added",
        commit: SHA1_B,
      },
      {
        kind: "skill",
        repo: "github.com/example-org/skills",
        path: "skills/moved",
        commit: SHA1_B,
      },
      {
        kind: "tool",
        server: "shared-srv",
        url: "https://mcp.example.org/new",
        tools: [
          { name: "added_tool", fingerprint: FP_3 },
          { name: "changed_tool", fingerprint: FP_2 },
        ],
      },
      {
        kind: "tool",
        server: "new-srv",
        package: "npm:@example-org/new@1.0.0",
        tools: [{ name: "fresh", fingerprint: FP_3 }],
      },
    ],
  };

  assert.deepEqual(
    crosscheckExportPins(selected, proposed),
    emptyResult({
      matches: false,
      missingSkills: [
        { repo: "github.com/example-org/skills", path: "skills/dropped" },
      ],
      addedSkills: [
        { repo: "github.com/example-org/skills", path: "skills/added" },
      ],
      changedCommits: [
        { repo: "github.com/example-org/skills", path: "skills/moved" },
      ],
      missingTools: [
        { server: "removed-srv", tool: "gone" },
        { server: "shared-srv", tool: "dropped_tool" },
      ],
      addedTools: [
        { server: "new-srv", tool: "fresh" },
        { server: "shared-srv", tool: "added_tool" },
      ],
      changedFingerprints: [{ server: "shared-srv", tool: "changed_tool" }],
      changedServerOrigins: [
        { server: "shared-srv", from: "url", to: "url", change: "changed" },
      ],
    }),
  );
});

test("does not copy addresses, hashes, or arbitrary metadata into the result", () => {
  const secretUrl =
    "https://user:SECRET_PASS@mcp.example.org/api?key=SECRET_KEY";
  const selected = {
    format_version: 1,
    name: "PRIVATE_BELT_NAME",
    version: "1.0.0",
    description: "PRIVATE_DESCRIPTION",
    license: "PRIVATE_LICENSE",
    tasks: ["PRIVATE_TASK"],
    category: "PRIVATE_CATEGORY",
    api_key: "PRIVATE_API_KEY",
    approval: "PRIVATE_APPROVAL",
    override: "PRIVATE_OVERRIDE",
    items: [
      {
        kind: "skill",
        name: "PRIVATE_SKILL_NAME",
        repo: "github.com/example-org/skills",
        path: "skills/one",
        commit: SHA1_A,
        found_on: ["skills.sh"],
        note: "PRIVATE_NOTE",
      },
      {
        kind: "tool",
        server: "api-srv",
        url: secretUrl,
        token: "PRIVATE_ITEM_TOKEN",
        tools: [
          {
            name: "fetch",
            fingerprint: FP_1,
            extra: "PRIVATE_TOOL_META",
          },
        ],
      },
    ],
  };

  const proposed = {
    ...selected,
    items: [
      {
        ...selected.items[0],
        commit: SHA1_B,
      },
      {
        ...selected.items[1],
        url: "https://mcp.example.org/other?key=OTHER_SECRET",
        tools: [{ name: "fetch", fingerprint: FP_2 }],
      },
    ],
  };

  const serialized = JSON.stringify(crosscheckExportPins(selected, proposed));
  for (const forbidden of [
    "SECRET_PASS",
    "SECRET_KEY",
    "OTHER_SECRET",
    "mcp.example.org",
    "PRIVATE_BELT_NAME",
    "PRIVATE_DESCRIPTION",
    "PRIVATE_LICENSE",
    "PRIVATE_TASK",
    "PRIVATE_CATEGORY",
    "PRIVATE_API_KEY",
    "PRIVATE_APPROVAL",
    "PRIVATE_OVERRIDE",
    "PRIVATE_SKILL_NAME",
    "skills.sh",
    "PRIVATE_NOTE",
    "PRIVATE_ITEM_TOKEN",
    "PRIVATE_TOOL_META",
    SHA1_A,
    SHA1_B,
    FP_1,
    FP_2,
  ]) {
    assert.equal(
      serialized.includes(forbidden),
      false,
      `result must not contain ${forbidden}`,
    );
  }
});

test("rejects duplicate identities and conflicting origins without echoing secrets", () => {
  const validBelt = { items: [] };

  assert.throws(
    () =>
      crosscheckExportPins(
        {
          items: [
            {
              kind: "skill",
              repo: "github.com/example-org/skills",
              path: "skills/dup",
              commit: SHA1_A,
            },
            {
              kind: "skill",
              repo: "github.com/example-org/skills",
              path: "skills/dup",
              commit: SHA1_B,
            },
          ],
        },
        validBelt,
      ),
    TypeError,
  );

  assert.throws(
    () =>
      crosscheckExportPins(
        {
          items: [
            {
              kind: "tool",
              server: "dup-srv",
              package: "npm:@example-org/a@1.0.0",
              tools: [{ name: "t", fingerprint: FP_1 }],
            },
            {
              kind: "tool",
              server: "dup-srv",
              package: "npm:@example-org/b@1.0.0",
              tools: [{ name: "t2", fingerprint: FP_1 }],
            },
          ],
        },
        validBelt,
      ),
    TypeError,
  );

  assert.throws(
    () =>
      crosscheckExportPins(
        {
          items: [
            {
              kind: "tool",
              server: "srv",
              tools: [
                { name: "dup-tool", fingerprint: FP_1 },
                { name: "dup-tool", fingerprint: FP_2 },
              ],
            },
          ],
        },
        validBelt,
      ),
    TypeError,
  );

  assert.throws(
    () =>
      crosscheckExportPins(
        {
          items: [
            {
              kind: "tool",
              server: "conflict-srv",
              package: "npm:@example-org/secret@1.0.0",
              url: "https://mcp.example.org/SECRET_URL_TOKEN",
              tools: [{ name: "t", fingerprint: FP_1 }],
            },
          ],
        },
        validBelt,
      ),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.equal(error.message.includes("SECRET_URL_TOKEN"), false);
      assert.equal(error.message.includes("@example-org/secret"), false);
      return true;
    },
  );

  assert.throws(
    () =>
      crosscheckExportPins(
        {
          items: [
            {
              kind: "tool",
              server: "empty-origin",
              url: "",
              tools: [{ name: "t", fingerprint: FP_1 }],
            },
          ],
        },
        validBelt,
      ),
    TypeError,
  );
});
