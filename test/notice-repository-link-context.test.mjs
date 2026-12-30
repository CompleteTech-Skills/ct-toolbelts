import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function skillNotice(repository, previousCommit, currentCommit) {
  return createUpdateNotice(decision, {
    kind: "skill",
    name: "site-check",
    repository,
    previousCommit,
    currentCommit,
  });
}

function toolNotice() {
  return createUpdateNotice(decision, {
    kind: "tool",
    name: "check_links",
    server: "link-server",
    previousFingerprint: `sha256:${"a".repeat(64)}`,
    currentFingerprint: `sha256:${"b".repeat(64)}`,
  });
}

function rowsFor(notices) {
  const html = renderNodes([updateNoticesSection(notices)]);
  return [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => {
    const content = match[1];
    const heading = content.match(/<h3>([\s\S]*?)<\/h3>/)?.[1];
    const link = content.match(/<a ([^>]*)>([\s\S]*?)<\/a>/);
    const attributes = Object.fromEntries(
      [...(link?.[1] ?? "").matchAll(/([a-z-]+)="([^"]*)"/g)].map((part) => [
        part[1],
        part[2],
      ]),
    );
    return {
      heading,
      linkText: link?.[2],
      href: attributes.href,
      accessibleName: attributes["aria-label"],
    };
  });
}

test("same-name skills with matching commits keep repository-distinct link context", () => {
  const previous = "1".repeat(40);
  const current = "2".repeat(40);
  const first = skillNotice("org-one/skills", previous, current);
  const second = skillNotice("org-two/skills", previous, current);

  const rows = rowsFor([first, second]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].heading, "skill: site-check (org-one/skills)");
  assert.equal(rows[1].heading, "skill: site-check (org-two/skills)");

  for (const [index, [notice, repository]] of [
    [first, "org-one/skills"],
    [second, "org-two/skills"],
  ].entries()) {
    assert.equal(rows[index].linkText, "Compare versions");
    assert.equal(rows[index].href, notice.changesUrl);
    assert.equal(
      rows[index].accessibleName,
      `Compare versions for site-check (${repository}) from ${previous.slice(0, 12)} to ${current.slice(0, 12)}`,
    );
    assert.ok(rows[index].accessibleName.includes(rows[index].linkText));
  }
});

test("single skill keeps the comparison URL and old-to-new context", () => {
  const previous = "3".repeat(40);
  const current = "4".repeat(40);
  const notice = skillNotice("solo/skill-repo", previous, current);
  const [row] = rowsFor([notice]);

  assert.equal(row.heading, "skill: site-check (solo/skill-repo)");
  assert.equal(row.href, notice.changesUrl);
  assert.equal(
    row.accessibleName,
    `Compare versions for site-check (solo/skill-repo) from ${previous.slice(0, 12)} to ${current.slice(0, 12)}`,
  );
});

test("tools without comparison links remain unlinked", () => {
  const [row] = rowsFor([toolNotice()]);

  assert.match(row.heading, /check_links on server link-server/);
  assert.equal(row.linkText, undefined);
  assert.equal(row.href, undefined);
  assert.equal(row.accessibleName, undefined);
});
