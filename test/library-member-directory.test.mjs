import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibraryMemberDirectory } from "../packages/core/src/library-member-directory.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function beltYaml({ name, version, skills = [], servers = [] }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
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
  }
  for (const server of servers) {
    lines.push(
      "  - kind: tool",
      `    server: ${server.server}`,
      ...(server.package ? [`    package: ${server.package}`] : []),
      ...(server.url ? [`    url: ${server.url}`] : []),
      "    tools:",
    );
    for (const tool of server.tools) {
      lines.push(
        `      - name: ${tool.name}`,
        `        fingerprint: ${tool.fingerprint}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

function createClock(startIso = "2026-12-30T12:00:00.000Z") {
  let ms = Date.parse(startIso);
  return () => {
    const value = new Date(ms);
    ms += 1000;
    return value;
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-member-directory-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function snapshotFiles(root) {
  const names = (await readdir(root)).sort();
  const entries = [];
  for (const name of names) {
    entries.push([name, await readFile(join(root, name), "utf8")]);
  }
  return entries;
}

test("finds same-name saved and imported copies across two independent handles without modifying storage", async (t) => {
  const root = await makeRoot(t);
  const clock = createClock();
  const writer = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const reader = openBeltLibrary({ root, read: readByOrigin, now: clock });

  const saved = await writer.put(
    beltYaml({
      name: "shared-belt",
      version: "1.0.0",
      skills: [
        {
          name: "site-check",
          repo: "github.com/example-org/skills",
          path: "skills/site-check",
          commit: COMMIT_A,
        },
      ],
      servers: [
        {
          server: "site-tools",
          package: "npm:@example-org/site-tools@1.0.0",
          tools: [{ name: "check_links", fingerprint: FP_A }],
        },
      ],
    }),
    "saved",
  );
  const imported = await writer.put(
    beltYaml({
      name: "shared-belt",
      version: "2.0.0",
      skills: [
        {
          name: "site-check",
          repo: "github.com/example-org/skills",
          path: "skills/site-check",
          commit: COMMIT_B,
        },
      ],
      servers: [
        {
          server: "site-tools",
          package: "npm:@example-org/site-tools@2.0.0",
          tools: [{ name: "check_links", fingerprint: FP_B }],
        },
      ],
    }),
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  const beforeFiles = await snapshotFiles(root);
  const directory = await readLibraryMemberDirectory(reader);
  assert.deepEqual(await snapshotFiles(root), beforeFiles);

  assert.equal(directory.complete, true);
  assert.deepEqual(directory.problems, {
    unreadable: [],
    rejected: [],
    replaced: [],
  });

  const skillLookup = directory.findSkill(
    "github.com/example-org/skills",
    "skills/site-check",
  );
  assert.equal(skillLookup.status, "found");
  assert.equal(skillLookup.complete, true);
  assert.deepEqual(skillLookup.byCommit, [
    {
      commit: COMMIT_A,
      occurrences: [
        {
          id: saved.entry.id,
          origin: "saved",
          storedAt: saved.entry.storedAt,
          beltName: "shared-belt",
          beltVersion: "1.0.0",
          repo: "github.com/example-org/skills",
          path: "skills/site-check",
          skillName: "site-check",
          commit: COMMIT_A,
        },
      ],
    },
    {
      commit: COMMIT_B,
      occurrences: [
        {
          id: imported.entry.id,
          origin: "imported",
          storedAt: imported.entry.storedAt,
          beltName: "shared-belt",
          beltVersion: "2.0.0",
          repo: "github.com/example-org/skills",
          path: "skills/site-check",
          skillName: "site-check",
          commit: COMMIT_B,
        },
      ],
    },
  ]);

  const toolLookup = directory.findTool("site-tools", "check_links");
  assert.equal(toolLookup.status, "found");
  assert.equal(toolLookup.complete, true);
  assert.deepEqual(toolLookup.byFingerprint, [
    {
      fingerprint: FP_A,
      occurrences: [
        {
          id: saved.entry.id,
          origin: "saved",
          storedAt: saved.entry.storedAt,
          beltName: "shared-belt",
          beltVersion: "1.0.0",
          server: "site-tools",
          toolName: "check_links",
          fingerprint: FP_A,
          package: "npm:@example-org/site-tools@1.0.0",
        },
      ],
    },
    {
      fingerprint: FP_B,
      occurrences: [
        {
          id: imported.entry.id,
          origin: "imported",
          storedAt: imported.entry.storedAt,
          beltName: "shared-belt",
          beltVersion: "2.0.0",
          server: "site-tools",
          toolName: "check_links",
          fingerprint: FP_B,
          package: "npm:@example-org/site-tools@2.0.0",
        },
      ],
    },
  ]);

  // Exact pin filters match only the requested commit or fingerprint.
  const onlyCommitB = directory.findSkill(
    "github.com/example-org/skills",
    "skills/site-check",
    COMMIT_B,
  );
  assert.equal(onlyCommitB.status, "found");
  assert.equal(onlyCommitB.commit, COMMIT_B);
  assert.deepEqual(
    onlyCommitB.occurrences.map((item) => item.id),
    [imported.entry.id],
  );

  const onlyFpA = directory.findTool("site-tools", "check_links", FP_A);
  assert.equal(onlyFpA.status, "found");
  assert.equal(onlyFpA.fingerprint, FP_A);
  assert.deepEqual(
    onlyFpA.occurrences.map((item) => item.id),
    [saved.entry.id],
  );

  // Absent lookups report definitive absence when coverage is complete.
  const missingSkill = directory.findSkill(
    "github.com/example-org/skills",
    "skills/missing",
  );
  assert.equal(missingSkill.status, "absent");
  assert.equal(missingSkill.complete, true);
  assert.deepEqual(missingSkill.occurrences, []);
  assert.deepEqual(missingSkill.byCommit, []);

  // Mutating returned results does not affect subsequent reads.
  skillLookup.occurrences.pop();
  skillLookup.byCommit[0].occurrences.pop();
  assert.equal(
    directory.findSkill("github.com/example-org/skills", "skills/site-check")
      .occurrences.length,
    2,
  );
});

test("tracks a skill and tool moving between copies across independent snapshots", async (t) => {
  const root = await makeRoot(t);
  const clock = createClock();
  const writer = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const reader = openBeltLibrary({ root, read: readByOrigin, now: clock });

  const movedSkill = {
    name: "moving-skill",
    repo: "github.com/example-org/skills",
    path: "skills/moving",
    commit: COMMIT_A,
  };
  const anchorSkill = {
    name: "anchor-skill",
    repo: "github.com/example-org/skills",
    path: "skills/anchor",
    commit: COMMIT_A,
  };
  const movedServer = {
    server: "shared-server",
    url: "https://example.org/mcp",
    tools: [{ name: "moving_tool", fingerprint: FP_A }],
  };
  const anchorServer = {
    server: "anchor-server",
    url: "https://example.org/anchor",
    tools: [{ name: "anchor_tool", fingerprint: FP_B }],
  };

  const alphaV1 = beltYaml({
    name: "belt-alpha",
    version: "1.0.0",
    skills: [movedSkill],
    servers: [movedServer],
  });
  const betaV1 = beltYaml({
    name: "belt-beta",
    version: "1.0.0",
    skills: [anchorSkill],
    servers: [anchorServer],
  });

  const alpha = await writer.put(alphaV1, "saved");
  const beta = await writer.put(betaV1, "imported");
  assert.equal(alpha.status, "stored");
  assert.equal(beta.status, "stored");

  const before = await readLibraryMemberDirectory(reader);
  assert.deepEqual(
    before
      .findSkill(movedSkill.repo, movedSkill.path)
      .occurrences.map((item) => item.id),
    [alpha.entry.id],
  );
  assert.deepEqual(
    before
      .findTool("shared-server", "moving_tool")
      .occurrences.map((item) => item.id),
    [alpha.entry.id],
  );

  const alphaV2 = beltYaml({
    name: "belt-alpha",
    version: "1.1.0",
    skills: [anchorSkill],
    servers: [anchorServer],
  });
  const betaV2 = beltYaml({
    name: "belt-beta",
    version: "1.1.0",
    skills: [anchorSkill, movedSkill],
    servers: [anchorServer, movedServer],
  });

  assert.equal(
    (await writer.replaceIfUnchanged(alpha.entry.id, alphaV1, alphaV2, "saved"))
      .status,
    "stored",
  );
  assert.equal(
    (await writer.replaceIfUnchanged(beta.entry.id, betaV1, betaV2, "imported"))
      .status,
    "stored",
  );

  const after = await readLibraryMemberDirectory(reader);
  assert.deepEqual(
    after
      .findSkill(movedSkill.repo, movedSkill.path)
      .occurrences.map((item) => item.id),
    [beta.entry.id],
  );
  assert.deepEqual(
    after
      .findTool("shared-server", "moving_tool")
      .occurrences.map((item) => item.id),
    [beta.entry.id],
  );
  assert.equal(
    after.findTool("shared-server", "moving_tool").occurrences[0].url,
    "https://example.org/mcp",
  );

  // Earlier snapshot still points at belt-alpha.
  assert.deepEqual(
    before
      .findSkill(movedSkill.repo, movedSkill.path)
      .occurrences.map((item) => item.id),
    [alpha.entry.id],
  );
});

test("surfaces unreadable and rejected copies as incomplete coverage", async (t) => {
  const root = await makeRoot(t);
  const clock = createClock();
  const library = openBeltLibrary({ root, read: readByOrigin, now: clock });

  const healthy = await library.put(
    beltYaml({
      name: "healthy-belt",
      version: "1.0.0",
      skills: [
        {
          name: "alpha",
          repo: "github.com/example-org/skills",
          path: "skills/alpha",
          commit: COMMIT_A,
        },
      ],
    }),
    "saved",
  );
  const rejected = await library.put(
    beltYaml({
      name: "rejected-belt",
      version: "1.0.0",
      skills: [
        {
          name: "beta",
          repo: "github.com/example-org/skills",
          path: "skills/beta",
          commit: COMMIT_A,
        },
      ],
    }),
    "imported",
  );
  assert.equal(healthy.status, "stored");
  assert.equal(rejected.status, "stored");

  const rejectedPath = join(root, `${rejected.entry.id}.json`);
  const record = JSON.parse(await readFile(rejectedPath, "utf8"));
  record.text = `${record.text}description: 7\n`;
  await writeFile(rejectedPath, JSON.stringify(record));
  await writeFile(join(root, "corrupt.json"), "{");

  const directory = await readLibraryMemberDirectory(library);
  assert.equal(directory.complete, false);
  assert.deepEqual(directory.problems.unreadable, [{ file: "corrupt.json" }]);
  assert.equal(directory.problems.rejected.length, 1);
  assert.equal(
    directory.problems.rejected[0].file,
    `${rejected.entry.id}.json`,
  );
  assert.equal(directory.problems.rejected[0].origin, "imported");
  assert.deepEqual(directory.problems.replaced, []);

  // Empty result must be reported as incomplete, never absent.
  const missing = directory.findSkill(
    "github.com/example-org/skills",
    "skills/beta",
  );
  assert.equal(missing.status, "incomplete");
  assert.equal(missing.complete, false);
  assert.deepEqual(missing.occurrences, []);

  // Found result still surfaces incomplete coverage.
  const found = directory.findSkill(
    "github.com/example-org/skills",
    "skills/alpha",
  );
  assert.equal(found.status, "found");
  assert.equal(found.complete, false);
  assert.equal(found.occurrences.length, 1);
  assert.equal(found.occurrences[0].id, healthy.entry.id);
});

test("detects concurrent replacement between listing and individual read", async (t) => {
  const root = await makeRoot(t);
  const clock = createClock();
  const writer = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const reader = openBeltLibrary({ root, read: readByOrigin, now: clock });

  const v1 = beltYaml({
    name: "raced-belt",
    version: "1.0.0",
    skills: [
      {
        name: "old-skill",
        repo: "github.com/example-org/skills",
        path: "skills/old",
        commit: COMMIT_A,
      },
    ],
  });
  const v2 = beltYaml({
    name: "raced-belt",
    version: "2.0.0",
    skills: [
      {
        name: "new-skill",
        repo: "github.com/example-org/skills",
        path: "skills/new",
        commit: COMMIT_B,
      },
    ],
  });

  const initial = await writer.put(v1, "saved");
  assert.equal(initial.status, "stored");

  let replacedOnce = false;
  const racedReader = {
    listDetailed: () => reader.listDetailed(),
    async readOrThrow(id) {
      if (!replacedOnce) {
        replacedOnce = true;
        const result = await writer.replaceIfUnchanged(
          initial.entry.id,
          v1,
          v2,
          "saved",
        );
        assert.equal(result.status, "stored");
      }
      return reader.readOrThrow(id);
    },
  };

  const directory = await readLibraryMemberDirectory(racedReader);
  assert.equal(directory.complete, false);
  assert.deepEqual(directory.problems.replaced, [
    {
      id: initial.entry.id,
      file: `${initial.entry.id}.json`,
      origin: "saved",
      name: "raced-belt",
      version: "1.0.0",
      reason: "replaced",
    },
  ]);

  const lookup = directory.findSkill(
    "github.com/example-org/skills",
    "skills/old",
  );
  assert.equal(lookup.status, "incomplete");
  assert.equal(lookup.complete, false);
  assert.deepEqual(lookup.occurrences, []);
});

test("detects same-version text-only replacement during revision recheck", async (t) => {
  const root = await makeRoot(t);
  const fixedNow = () => new Date("2026-12-30T12:00:00.000Z");
  const writer = openBeltLibrary({ root, read: readByOrigin, now: fixedNow });
  const reader = openBeltLibrary({ root, read: readByOrigin, now: fixedNow });

  const v1 = beltYaml({
    name: "same-clock-belt",
    version: "1.0.0",
    servers: [
      {
        server: "build",
        package: "npm:build@1.0.0",
        tools: [{ name: "lint", fingerprint: FP_A }],
      },
    ],
  });
  const v2 = beltYaml({
    name: "same-clock-belt",
    version: "1.0.0",
    servers: [
      {
        server: "build",
        package: "npm:build@1.0.0",
        tools: [{ name: "lint", fingerprint: FP_B }],
      },
    ],
  });

  const initial = await writer.put(v1, "saved");
  assert.equal(initial.status, "stored");

  let readCalls = 0;
  const racedReader = {
    listDetailed: () => reader.listDetailed(),
    async readOrThrow(id) {
      readCalls += 1;
      const entry = await reader.readOrThrow(id);
      if (readCalls === 1) {
        const result = await writer.replaceIfUnchanged(
          initial.entry.id,
          v1,
          v2,
          "saved",
        );
        assert.equal(result.status, "stored");
      }
      return entry;
    },
  };

  const directory = await readLibraryMemberDirectory(racedReader);
  assert.equal(directory.complete, false);
  assert.deepEqual(directory.problems.replaced, [
    {
      id: initial.entry.id,
      file: `${initial.entry.id}.json`,
      origin: "saved",
      name: "same-clock-belt",
      version: "1.0.0",
      reason: "replaced",
    },
  ]);

  const lookup = directory.findTool("build", "lint");
  assert.equal(lookup.status, "incomplete");
  assert.equal(lookup.complete, false);
  assert.deepEqual(lookup.occurrences, []);
});

test("reports disappearing and failing individual reads as incomplete coverage", async (t) => {
  const root = await makeRoot(t);
  const clock = createClock();
  const library = openBeltLibrary({ root, read: readByOrigin, now: clock });

  const missingEntry = await library.put(
    beltYaml({
      name: "vanishing-belt",
      version: "1.0.0",
      skills: [
        {
          name: "sample",
          repo: "github.com/example-org/skills",
          path: "skills/sample",
          commit: COMMIT_A,
        },
      ],
    }),
    "saved",
  );
  const failingEntry = await library.put(
    beltYaml({
      name: "failing-belt",
      version: "1.0.0",
      skills: [
        {
          name: "sample",
          repo: "github.com/example-org/skills",
          path: "skills/sample",
          commit: COMMIT_B,
        },
      ],
    }),
    "imported",
  );
  assert.equal(missingEntry.status, "stored");
  assert.equal(failingEntry.status, "stored");

  const flakyReader = {
    listDetailed: () => library.listDetailed(),
    async readOrThrow(id) {
      if (id === missingEntry.entry.id) return undefined;
      if (id === failingEntry.entry.id) throw new Error("disk failure");
      return library.readOrThrow(id);
    },
  };

  const directory = await readLibraryMemberDirectory(flakyReader);
  assert.equal(directory.complete, false);
  assert.deepEqual(
    directory.problems.replaced.map((item) => ({
      id: item.id,
      reason: item.reason,
    })),
    [
      { id: failingEntry.entry.id, reason: "read-failed" },
      { id: missingEntry.entry.id, reason: "missing" },
    ].sort((a, b) => (a.id < b.id ? -1 : 1)),
  );
});

test("handles prototype property names safely in member lookups", async (t) => {
  const root = await makeRoot(t);
  const clock = createClock();
  const library = openBeltLibrary({ root, read: readByOrigin, now: clock });

  const stored = await library.put(
    beltYaml({
      name: "proto-belt",
      version: "1.0.0",
      skills: [
        {
          name: "sample",
          repo: "github.com/example-org/skills",
          path: "skills/sample",
          commit: COMMIT_A,
        },
      ],
    }),
    "saved",
  );
  assert.equal(stored.status, "stored");

  const directory = await readLibraryMemberDirectory(library, {
    parse: () => ({
      ok: true,
      belt: {
        format_version: 1,
        name: "proto-belt",
        version: "1.0.0",
        items: [
          {
            kind: "skill",
            name: "toString",
            repo: "__proto__",
            path: "constructor",
            commit: COMMIT_A,
          },
          {
            kind: "tool",
            server: "__proto__",
            tools: [{ name: "valueOf", fingerprint: FP_A }],
          },
        ],
      },
    }),
  });

  assert.equal(directory.complete, true);
  assert.equal(directory.findSkill("__proto__", "constructor").status, "found");
  assert.equal(directory.findTool("__proto__", "valueOf").status, "found");
  assert.equal(directory.findSkill("toString", "valueOf").status, "absent");
  assert.equal(directory.findTool("constructor", "toString").status, "absent");
});
