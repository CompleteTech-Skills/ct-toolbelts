import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { noticeDirectionAcrossForksSection } from "../packages/picker/src/notice-direction-across-forks.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const softWarning = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function skill(name, repository, previous, current) {
  return createUpdateNotice(softWarning, {
    kind: "skill",
    name,
    repository,
    previousCommit: previous,
    currentCommit: current,
  });
}

function tool(name, server, previous, current, changedFields) {
  return createUpdateNotice(softWarning, {
    kind: "tool",
    name,
    server,
    previousFingerprint: `sha256:${previous}`,
    currentFingerprint: `sha256:${current}`,
    changedFields,
  });
}

test("shows fork destinations moving in different directions from one pinned version", () => {
  const pin = "a".repeat(40);
  const newer = "b".repeat(40);
  const older = "c".repeat(40);
  const notices = [
    {
      notice: skill("release-check", "fork-one/skills", pin, newer),
      folder: "skills/release-check",
    },
    {
      notice: skill("release-check", "fork-two/skills", pin, older),
      folder: "skills/release-check",
    },
    {
      notice: skill("release-check", "fork-three/skills", newer, pin),
      folder: "skills/release-check",
    },
  ];
  const html = renderNodes([noticeDirectionAcrossForksSection(notices)]);

  assert.match(html, /Previous version:[\s\S]*?Proposed version:/);
  assert.ok(html.includes(`from ${pin} to ${newer}`));
  assert.ok(
    html.includes(`github.com/fork-one/skills/compare/${pin}...${newer}`),
  );
  assert.ok(
    html.includes(`github.com/fork-two/skills/compare/${pin}...${older}`),
  );
  assert.equal((html.match(/<a\b/g) ?? []).length, 3);
  assert.match(html, /fork-one\/skills/);
  assert.match(html, /fork-two\/skills/);
  assert.ok(
    html.includes(`github.com/fork-three/skills/compare/${newer}...${pin}`),
  );
});

test("keeps distinct folders, servers, and same-prefix full versions separate", () => {
  const previousA = "1".repeat(12) + "a".repeat(28);
  const previousB = "1".repeat(12) + "b".repeat(28);
  const currentA = "2".repeat(12) + "a".repeat(28);
  const currentB = "2".repeat(12) + "b".repeat(28);
  const notices = [
    {
      notice: skill("same", "fork/skills", previousA, currentA),
      folder: "one/same",
    },
    {
      notice: skill("same", "fork/skills", previousB, currentB),
      folder: "two/same",
    },
    {
      notice: tool("inspect", "server-one", "3".repeat(64), "4".repeat(64), [
        "description",
      ]),
    },
    {
      notice: tool("inspect", "server-two", "3".repeat(64), "5".repeat(64), [
        "inputSchema",
      ]),
    },
  ];
  const html = renderNodes([noticeDirectionAcrossForksSection(notices)]);

  assert.ok(html.includes("one/same"));
  assert.ok(html.includes("two/same"));
  assert.ok(html.includes("server-one"));
  assert.ok(html.includes("server-two"));
  assert.ok(html.includes("Reported definition changes: description"));
  assert.ok(html.includes("Reported definition changes: inputSchema"));
  assert.equal((html.match(/<a\b/g) ?? []).length, 2);
  assert.ok(html.includes(previousA));
  assert.ok(html.includes(previousB));
});

test("keeps every existing link for repeated destinations and never invents a tool link", () => {
  const previous = "d".repeat(40);
  const first = skill("same", "fork/skills", previous, "e".repeat(40));
  const second = skill("same", "fork/skills", previous, "f".repeat(40));
  const noLinkTool = tool(
    "inspect",
    "local-server",
    "6".repeat(64),
    "7".repeat(64),
    [],
  );
  const html = renderNodes([
    noticeDirectionAcrossForksSection([
      { notice: first, folder: "same" },
      { notice: second, folder: "same" },
      { notice: noLinkTool },
    ]),
  ]);

  assert.equal((html.match(/<a\b/g) ?? []).length, 2);
  assert.ok(html.includes(first.changesUrl));
  assert.ok(html.includes(second.changesUrl));
  assert.match(html, /No comparison is available/);
  assert.ok(!html.includes("local-server/compare"));
  assert.match(html, /Previous version:[\s\S]*?Proposed version:/);
});

test("returns null without notices", () => {
  assert.equal(noticeDirectionAcrossForksSection([]), null);
  assert.equal(noticeDirectionAcrossForksSection(null), null);
});
