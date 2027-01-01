import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { sharedCommitGroupsSection } from "../packages/picker/src/notice-shared-commit-groups.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const decision = {
  outcome: "soft-warning",
  reason: "An approved item changed",
  requiresHumanApproval: false,
};

function skillNotice(name, repository, previousVersion, currentVersion) {
  return createUpdateNotice(decision, {
    kind: "skill",
    name,
    repository,
    previousCommit: previousVersion,
    currentCommit: currentVersion,
  });
}

function linksIn(html) {
  return [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((match) => {
    const attributes = Object.fromEntries(
      [...match[1].matchAll(/([a-z][a-z0-9:_-]*)="([^"]*)"/gi)].map(
        ([, name, value]) => [name.toLowerCase(), value],
      ),
    );
    return { attributes, text: match[2] };
  });
}

test("shared comparison links stay distinct and visible names match accessible names", () => {
  const oldPrefix = "0123456789ab";
  const newPrefix = "abcdef012345";
  const oldOne = `${oldPrefix}${"1".repeat(28)}`;
  const newOne = `${newPrefix}${"1".repeat(28)}`;
  const oldTwo = `${oldPrefix}${"2".repeat(28)}`;
  const newTwo = `${newPrefix}${"2".repeat(28)}`;
  const reversedOld = `${newPrefix}${"3".repeat(28)}`;
  const reversedNew = `${oldPrefix}${"3".repeat(28)}`;
  const otherRepoOld = `${oldPrefix}${"4".repeat(28)}`;
  const otherRepoNew = `${newPrefix}${"4".repeat(28)}`;
  const entries = [
    {
      notice: skillNotice("one-a", "acme/skills", oldOne, newOne),
      folder: "one/a",
    },
    {
      notice: skillNotice("one-b", "acme/skills", oldOne, newOne),
      folder: "one/b",
    },
    {
      notice: skillNotice("two-a", "acme/skills", oldTwo, newTwo),
      folder: "two/a",
    },
    {
      notice: skillNotice("two-b", "acme/skills", oldTwo, newTwo),
      folder: "two/b",
    },
    {
      notice: skillNotice("reverse-a", "acme/skills", reversedOld, reversedNew),
      folder: "reverse/a",
    },
    {
      notice: skillNotice("reverse-b", "acme/skills", reversedOld, reversedNew),
      folder: "reverse/b",
    },
    {
      notice: skillNotice("other-a", "acme/other", otherRepoOld, otherRepoNew),
      folder: "other/a",
    },
    {
      notice: skillNotice("other-b", "acme/other", otherRepoOld, otherRepoNew),
      folder: "other/b",
    },
    {
      notice: {
        ...skillNotice("offline", "acme/skills", oldOne, newOne),
        changesUrl: null,
      },
      folder: "offline/skill",
    },
  ];

  const section = sharedCommitGroupsSection(entries);
  assert.ok(section !== null);
  const html = renderNodes([section]);
  const links = linksIn(html);
  assert.equal(links.length, 4);

  const [first, second, reversed, differentRepository] = links;
  assert.equal(first.attributes.href, entries[0].notice.changesUrl);
  assert.equal(second.attributes.href, entries[2].notice.changesUrl);
  assert.equal(first.attributes["aria-label"], first.text);
  assert.equal(second.attributes["aria-label"], second.text);
  assert.ok(first.text.includes(`from ${oldOne} to ${newOne}`));
  assert.ok(second.text.includes(`from ${oldTwo} to ${newTwo}`));

  assert.equal(
    reversed.text,
    `Compare versions for github.com/acme/skills from ${newPrefix} to ${oldPrefix} (2 skills)`,
  );
  assert.equal(
    differentRepository.text,
    `Compare versions for github.com/acme/other from ${oldPrefix} to ${newPrefix} (2 skills)`,
  );
  assert.equal(reversed.attributes["aria-label"], reversed.text);
  assert.equal(
    differentRepository.attributes["aria-label"],
    differentRepository.text,
  );
  assert.match(html, /offline\/skill/);
  assert.match(html, /No comparison is available\./);
  assert.equal(
    new Set(links.map((link) => link.attributes["aria-label"])).size,
    4,
  );
});
