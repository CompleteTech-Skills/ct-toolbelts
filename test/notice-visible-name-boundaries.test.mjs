import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";

const warning = {
  outcome: "soft-warning",
  reason: "Approved item changed",
  requiresHumanApproval: false,
};
const skill = {
  kind: "skill",
  name: "writer",
  repository: "github.com/example/skills",
  previousCommit: "a".repeat(40),
  currentCommit: "b".repeat(40),
};
const tool = {
  kind: "tool",
  name: "search",
  server: "catalog",
  previousFingerprint: `sha256:${"c".repeat(64)}`,
  currentFingerprint: `sha256:${"d".repeat(64)}`,
  changedFields: ["inputSchema"],
};

for (const [description, prefix, cluster] of [
  ["surrogate pair", "a".repeat(199), "🚀"],
  ["combining marks", "b".repeat(198), "e\u0301\u0323"],
  ["joined emoji", "c".repeat(197), "👩‍💻"],
  ["flag", "d".repeat(197), "🇨🇦"],
  ["oversized first cluster", "", "e" + "\u0301".repeat(250)],
]) {
  test(`skill truncation leaves out the entire ${description}`, () => {
    const notice = createUpdateNotice(warning, {
      ...skill,
      name: prefix + cluster + "tail",
    });
    const url = `https://github.com/example/skills/compare/${skill.previousCommit}...${skill.currentCommit}`;
    assert.equal(notice.name, prefix + "…");
    assert.equal(notice.previousVersion, skill.previousCommit);
    assert.equal(notice.currentVersion, skill.currentCommit);
    assert.equal(notice.changesUrl, url);
    assert.equal(
      notice.text,
      `${prefix}… changed from aaaaaaaaaaaa to bbbbbbbbbbbb. Changes: ${url}`,
    );
  });
}

test("tool and server names are cleaned and shortened independently", () => {
  const name = "x".repeat(197);
  const server = "y".repeat(195);
  const notice = createUpdateNotice(warning, {
    ...tool,
    name: name + "\n👍🏽tail",
    server: server + "\u202e👩‍💻tail",
  });
  assert.equal(notice.name, name + " …");
  assert.equal(notice.server, server + " …");
  assert.equal(notice.previousVersion, tool.previousFingerprint);
  assert.equal(notice.currentVersion, tool.currentFingerprint);
  assert.equal(notice.changesUrl, null);
  assert.deepEqual(notice.changedFields, tool.changedFields);
  assert.equal(
    notice.text,
    `${name} … on server ${server} … changed from sha256:cccccccccccc to sha256:dddddddddddd. Changed fields: inputSchema.`,
  );
});

test("short ASCII and exact-limit names need no ellipsis", () => {
  const exact = "z".repeat(198) + "🚀";
  assert.equal(createUpdateNotice(warning, skill).name, "writer");
  assert.equal(
    createUpdateNotice(warning, { ...skill, name: exact }).name,
    exact,
  );
  const notice = createUpdateNotice(warning, { ...tool, server: exact });
  assert.equal(notice.name, "search");
  assert.equal(notice.server, exact);
});

test("the last complete cluster that fits beside the ellipsis stays visible", () => {
  const prefix = "x".repeat(197) + "e\u0301";
  const notice = createUpdateNotice(warning, { ...skill, name: prefix + "ab" });
  assert.equal(notice.name, prefix + "…");
  assert.equal(notice.name.length, 200);
});

test("other outcomes produce no notice or item reads", () => {
  for (const outcome of [
    "allowed",
    "approval-required",
    "paused",
    "unverified",
  ]) {
    const decision = {
      outcome,
      reason: "Other outcome",
      requiresHumanApproval: outcome !== "allowed",
    };
    for (const item of [skill, tool]) {
      assert.equal(
        createUpdateNotice(decision, {
          ...item,
          get name() {
            assert.fail("Unexpected name read");
          },
        }),
        null,
      );
    }
  }
});
