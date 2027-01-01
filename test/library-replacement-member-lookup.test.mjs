import assert from "node:assert/strict";
import test from "node:test";
import { reviewLibraryReplacement } from "../packages/core/src/library-replacement-review.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

function belt(skills, servers, version = "1.0.0") {
  const lines = [
    "format_version: 1",
    "name: lookup-belt",
    `version: ${version}`,
    "items:",
  ];
  for (const item of skills) {
    lines.push(
      "  - kind: skill",
      `    name: ${item.name}`,
      `    repo: ${item.repo}`,
      `    path: ${item.path}`,
      `    commit: ${item.commit}`,
    );
  }
  for (const server of servers) {
    lines.push(
      "  - kind: tool",
      `    server: ${server.server}`,
      `    package: npm:${server.server}@1.0.0`,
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

const skill = (path, commit = COMMIT_A) => ({
  kind: "skill",
  name: `skill-${path}`,
  repo: "github.com/example/skills",
  path,
  commit,
});
const tool = (server, name, fingerprint = FP_A) => ({
  kind: "tool",
  server,
  name,
  fingerprint,
});
const entry = (text) => ({
  id: "lookup-id",
  origin: "saved",
  storedAt: "2026-01-01T00:00:00.000Z",
  name: "lookup-belt",
  version: "1.0.0",
  text,
});

function flatten(skills, servers) {
  return [
    ...skills,
    ...servers.flatMap((server) =>
      server.tools.map((item) =>
        tool(server.server, item.name, item.fingerprint),
      ),
    ),
  ];
}

function key(member) {
  return member.kind === "skill"
    ? JSON.stringify(["skill", member.repo, member.path])
    : JSON.stringify(["tool", member.server, member.name]);
}

// Deliberately simple quadratic reference, used only on small inputs.
function reference(oldMembers, nextMembers) {
  const changedSkills = [];
  const changedTools = [];
  for (const old of oldMembers) {
    const next = nextMembers.find((member) => key(member) === key(old));
    if (
      old.kind === "skill" &&
      next?.kind === "skill" &&
      old.commit !== next.commit
    )
      changedSkills.push({
        repo: old.repo,
        path: old.path,
        name: next.name,
        from: old.commit,
        to: next.commit,
      });
    if (
      old.kind === "tool" &&
      next?.kind === "tool" &&
      old.fingerprint !== next.fingerprint
    )
      changedTools.push({
        server: old.server,
        name: old.name,
        from: old.fingerprint,
        to: next.fingerprint,
      });
  }
  return {
    changedSkills,
    changedTools,
    added: nextMembers.filter(
      (next) => !oldMembers.some((old) => key(old) === key(next)),
    ),
    removed: oldMembers.filter(
      (old) => !nextMembers.some((next) => key(old) === key(next)),
    ),
  };
}

test("matches an independent member diff reference on small mixed cases", () => {
  const scenarios = [
    {
      oldSkills: [skill("one"), skill("two")],
      nextSkills: [skill("two"), skill("one", COMMIT_B), skill("three")],
      oldServers: [
        {
          server: "alpha",
          tools: [
            { name: "run", fingerprint: FP_A },
            { name: "lint", fingerprint: FP_A },
          ],
        },
      ],
      nextServers: [
        {
          server: "alpha",
          tools: [
            { name: "lint", fingerprint: FP_A },
            { name: "run", fingerprint: FP_B },
            { name: "test", fingerprint: FP_B },
          ],
        },
      ],
    },
    {
      oldSkills: [skill("a", COMMIT_B)],
      nextSkills: [skill("a"), skill("b")],
      oldServers: [
        { server: "alpha", tools: [{ name: "one", fingerprint: FP_B }] },
      ],
      nextServers: [
        { server: "beta", tools: [{ name: "one", fingerprint: FP_A }] },
      ],
    },
  ];
  for (const scenario of scenarios) {
    const oldText = belt(scenario.oldSkills, scenario.oldServers);
    const nextText = belt(scenario.nextSkills, scenario.nextServers, "2.0.0");
    const result = reviewLibraryReplacement(entry(oldText), nextText, "saved");
    assert.equal(result.status, "preview");
    assert.deepEqual(
      {
        changedSkills: result.changedSkills,
        changedTools: result.changedTools,
        added: result.added,
        removed: result.removed,
      },
      reference(
        flatten(scenario.oldSkills, scenario.oldServers),
        flatten(scenario.nextSkills, scenario.nextServers),
      ),
    );
  }
});

test("reviews a maximum-sized mixed belt after extensive reordering", () => {
  const oldSkills = Array.from({ length: 25 }, (_, index) =>
    skill(`folder-${String(index).padStart(2, "0")}`),
  );
  const oldServers = Array.from({ length: 25 }, (_, serverIndex) => ({
    server: `server-${String(serverIndex).padStart(2, "0")}`,
    tools: Array.from(
      { length: serverIndex === 24 ? 49 : 50 },
      (_, toolIndex) => ({
        name: `tool-${String(toolIndex).padStart(2, "0")}`,
        fingerprint: FP_A,
      }),
    ),
  }));
  const nextSkills = oldSkills
    .toReversed()
    .map((item, index) => (index < 3 ? { ...item, commit: COMMIT_B } : item));
  nextSkills.push(skill("folder-added"));
  nextSkills.splice(8, 1);
  const nextServers = oldServers.toReversed().map((server) => ({
    ...server,
    tools: server.tools
      .toReversed()
      .map((item) =>
        server.server === "server-00" &&
        ["tool-00", "tool-01"].includes(item.name)
          ? { ...item, fingerprint: FP_B }
          : item,
      ),
  }));
  nextServers[0].tools.push({ name: "tool-added", fingerprint: FP_B });
  nextServers[1].tools.splice(4, 1);

  const oldText = belt(oldSkills, oldServers);
  const nextText = belt(nextSkills, nextServers, "2.0.0");
  assert.ok(Buffer.byteLength(oldText, "utf8") < 1_000_000);
  assert.ok(Buffer.byteLength(nextText, "utf8") < 1_000_000);
  const result = reviewLibraryReplacement(entry(oldText), nextText, "saved");
  assert.equal(result.status, "preview", JSON.stringify(result));
  assert.equal(result.changedSkills.length, 3);
  assert.equal(result.changedTools.length, 2);
  assert.equal(result.added.length, 2);
  assert.equal(result.removed.length, 2);
  assert.deepEqual(
    result.changedSkills.map((item) => item.path),
    ["folder-22", "folder-23", "folder-24"],
  );
  assert.deepEqual(result.added.map(key), [
    JSON.stringify(["skill", "github.com/example/skills", "folder-added"]),
    JSON.stringify(["tool", "server-24", "tool-added"]),
  ]);
  assert.deepEqual(result.removed.map(key), [
    JSON.stringify(["skill", "github.com/example/skills", "folder-16"]),
    JSON.stringify(["tool", "server-23", "tool-45"]),
  ]);
});
