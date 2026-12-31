import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { beltUpdateMemberDiff } from "../packages/picker/src/belt-update-member-diff.ts";

const commit = (letter) => letter.repeat(40);
const fingerprint = (digit) => `sha256:${digit.repeat(64)}`;
const skill = (name, repo, path, revision = "a") => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: commit(revision),
});
const server = (name, tools, pkg = `npm:@example/${name}@1.0.0`) => ({
  kind: "tool",
  server: name,
  package: pkg,
  tools,
});
const tool = (name, digit) => ({ name, fingerprint: fingerprint(digit) });
const belt = (items) => ({
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  items,
});

function parsed(value) {
  const result = readBelt(JSON.stringify(value), "local");
  assert.equal(result.ok, true);
  return result.belt;
}

test("groups mixed additions by repository folder and server, preserving counts and order independence", () => {
  const original = parsed(
    belt([
      skill("guide", "github.com/example/skills", "skills/one"),
      server("site-tools", [tool("check_links", "1")]),
    ]),
  );
  const candidateItems = [
    skill("guide", "github.com/example/skills", "skills/one"),
    server("fresh-tools", [tool("lookup", "3"), tool("search", "4")]),
    skill("guide", "github.com/example/skills", "skills/two", "b"),
    server("site-tools", [tool("read_meta", "2"), tool("check_links", "1")]),
    skill("review", "github.com/another/skills", "review", "c"),
  ];
  const diff = beltUpdateMemberDiff(original, candidateItems);
  assert.deepEqual(diff.unchanged, { skills: 1, tools: 1 });
  assert.deepEqual(
    diff.addedSkills.map(({ skill: item, location }) => [item.name, location]),
    [
      ["guide", "new-folder"],
      ["review", "new-repository"],
    ],
  );
  assert.deepEqual(
    diff.addedTools.map(({ server: item, location, tools }) => [
      item.server,
      location,
      tools.map(({ name }) => name),
    ]),
    [
      ["fresh-tools", "new-server", ["lookup", "search"]],
      ["site-tools", "existing-server", ["read_meta"]],
    ],
  );

  const reordered = beltUpdateMemberDiff(original, [
    server("site-tools", [tool("check_links", "1")]),
    skill("guide", "github.com/example/skills", "skills/one"),
  ]);
  assert.deepEqual(reordered.unchanged, { skills: 1, tools: 1 });
  assert.deepEqual(reordered.addedSkills, []);
  assert.deepEqual(reordered.addedTools, []);
});

test("keeps same display names from different origins distinct", () => {
  const original = parsed(
    belt([skill("shared", "github.com/first/repo", "skills/shared")]),
  );
  const diff = beltUpdateMemberDiff(original, [
    skill("shared", "github.com/first/repo", "skills/shared"),
    skill("shared", "github.com/second/repo", "skills/shared", "b"),
  ]);
  assert.deepEqual(diff.unchanged, { skills: 1, tools: 0 });
  assert.equal(diff.addedSkills.length, 1);
  assert.equal(diff.addedSkills[0].skill.repo, "github.com/second/repo");
  assert.equal(diff.addedSkills[0].location, "new-repository");
});

test("reports same-name tool servers with different origins as conflicts", () => {
  const original = parsed(
    belt([
      server("docs", [tool("search", "1")], "npm:@org-a/docs@1.0.0"),
      {
        kind: "tool",
        server: "remote",
        url: "https://one.example/mcp",
        tools: [tool("read", "3")],
      },
    ]),
  );
  const diff = beltUpdateMemberDiff(original, [
    server("docs", [tool("fetch", "2")], "npm:@org-b/docs@1.0.0"),
    {
      kind: "tool",
      server: "remote",
      url: "https://two.example/mcp",
      tools: [tool("write", "4")],
    },
  ]);

  assert.deepEqual(diff.addedTools, []);
  assert.deepEqual(diff.conflicts, ["docs/fetch", "remote/write"]);
});

test("labels an empty same-name server origin conflict by server name", () => {
  const original = parsed(
    belt([server("docs", [tool("search", "1")], "npm:@org-a/docs@1.0.0")]),
  );
  const diff = beltUpdateMemberDiff(original, [
    server("docs", [], "npm:@org-b/docs@1.0.0"),
  ]);

  assert.deepEqual(diff.addedTools, []);
  assert.deepEqual(diff.conflicts, ["docs"]);
});

test("surfaces existing conflicts without resolving them", () => {
  const original = parsed(
    belt([
      skill("guide", "github.com/example/skills", "skills/guide"),
      server("site-tools", [tool("check_links", "1")]),
    ]),
  );
  const diff = beltUpdateMemberDiff(original, original.items, [
    "guide",
    "site-tools/check_links",
  ]);
  assert.deepEqual(diff.conflicts, ["guide", "site-tools/check_links"]);
  assert.deepEqual(diff.unchanged, { skills: 1, tools: 1 });
  assert.deepEqual(diff.addedSkills, []);
  assert.deepEqual(diff.addedTools, []);
});

test("conflict-free previews match parsed results for update and save as new", async () => {
  const original = belt([
    skill("guide", "github.com/example/skills", "skills/guide"),
    server("site-tools", [tool("check_links", "1")]),
  ]);
  const entry = {
    id: "entry",
    origin: "saved",
    storedAt: "2026-12-31T00:00:00.000Z",
    name: original.name,
    version: original.version,
    text: JSON.stringify(original),
  };
  const added = [
    skill("extra", "github.com/example/skills", "skills/extra", "b"),
    server("site-tools", [tool("read_meta", "2")]),
    server("new-tools", [tool("lookup", "3"), tool("search", "4")]),
    server("site-tools", [tool("fetch", "5")], "npm:@other/site-tools@1.0.0"),
  ];
  const offer = offerBeltUpdate(entry, original, added);
  assert.ok(offer);
  assert.deepEqual(offer.conflicts, ["site-tools/fetch"]);
  const diff = beltUpdateMemberDiff(
    parsed(original),
    offer.items,
    offer.conflicts,
  );
  const library = {
    async replaceIfUnchanged(_id, _expected, text) {
      return { status: "stored", entry: { ...entry, text, version: "1.3.0" } };
    },
    async put(text) {
      return {
        status: "stored",
        entry: { ...entry, id: "copy", text, version: "1.0.0" },
      };
    },
  };

  for (const choice of ["update", "save-as-new"]) {
    const result = await answerBeltUpdate({
      offer,
      belt: original,
      answer:
        choice === "update" ? { choice } : { choice, name: "sample-copy" },
      library,
    });
    assert.equal(result.status, choice === "update" ? "updated" : "saved");
    const saved = parsed(JSON.parse(result.entry.text));
    const actual = beltUpdateMemberDiff(
      parsed(original),
      saved.items,
      offer.conflicts,
    );
    assert.deepEqual(actual, diff);
  }
});
