import test from "node:test";
import assert from "node:assert/strict";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const sharedPrefix = "a".repeat(12);
const firstOld = `${sharedPrefix}${"1".repeat(28)}`;
const firstNew = `${sharedPrefix}${"2".repeat(28)}`;
const secondOld = `${sharedPrefix}${"3".repeat(28)}`;
const secondNew = `${sharedPrefix}${"4".repeat(28)}`;

function skillNotice({ name, repository, previousVersion, currentVersion }) {
  return {
    kind: "skill",
    name,
    server: null,
    previousVersion,
    currentVersion,
    changesUrl: `https://github.com/${repository}/compare/${previousVersion}...${currentVersion}`,
    changedFields: [],
    text: "informational notice",
  };
}

function toolNotice() {
  return {
    kind: "tool",
    name: "search",
    server: "local",
    previousVersion: `sha256:${"1".repeat(64)}`,
    currentVersion: `sha256:${"2".repeat(64)}`,
    changesUrl: null,
    changedFields: ["description"],
    text: "informational tool notice",
  };
}

function linksIn(node) {
  if (node === null || typeof node !== "object") return [];
  return [
    ...(node.tag === "a" ? [node] : []),
    ...node.children.flatMap(linksIn),
  ];
}

function renderedLinkNames(html) {
  return [...html.matchAll(/<a\b[^>]*aria-label="([^"]*)"[^>]*>/g)].map(
    (match) => match[1],
  );
}

test("comparison link names distinguish repository, skill, and full ordered versions", () => {
  const longName = `writer's <guide> & ${"extended-".repeat(20)}skill`;
  const notices = [
    skillNotice({
      name: "same-skill",
      repository: "org.one/skills-one",
      previousVersion: firstOld,
      currentVersion: firstNew,
    }),
    skillNotice({
      name: "same-skill",
      repository: "org-two/skills_two",
      previousVersion: firstOld,
      currentVersion: firstNew,
    }),
    skillNotice({
      name: "same-skill",
      repository: "org-two/skills_two",
      previousVersion: secondNew,
      currentVersion: secondOld,
    }),
    skillNotice({
      name: longName,
      repository: "punctuation.org/repo.name",
      previousVersion: firstOld,
      currentVersion: secondNew,
    }),
  ];

  const section = updateNoticesSection(notices);
  assert.equal(section.tag, "section");
  const list = section.children[1];
  assert.equal(list.tag, "ul");
  const rows = list.children;
  assert.equal(rows.length, notices.length);
  const links = rows.flatMap(linksIn);
  assert.equal(links.length, notices.length);

  const expectedNames = [
    `Compare versions for skill same-skill in org.one/skills-one from ${firstOld} to ${firstNew}`,
    `Compare versions for skill same-skill in org-two/skills_two from ${firstOld} to ${firstNew}`,
    `Compare versions for skill same-skill in org-two/skills_two from ${secondNew} to ${secondOld}`,
    `Compare versions for skill ${longName} in punctuation.org/repo.name from ${firstOld} to ${secondNew}`,
  ];
  assert.deepEqual(
    links.map((link) => link.attrs["aria-label"]),
    expectedNames,
  );
  assert.deepEqual(
    links.map((link, index) => link.attrs.href === notices[index].changesUrl),
    [true, true, true, true],
  );

  const html = renderNodes([section]);
  assert.deepEqual(
    renderedLinkNames(html),
    expectedNames.map((name) =>
      name
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll("'", "&#39;"),
    ),
  );
  assert.match(html, /Previous version: <code>/);
  assert.ok(html.includes(firstOld));
  assert.ok(html.includes(secondNew));
});

test("tool notices without comparison URLs remain informational", () => {
  const section = updateNoticesSection([toolNotice()]);
  const row = section.children[1].children[0];
  assert.equal(linksIn(row).length, 0);
  const html = renderNodes([section]);
  assert.match(html, /<li><code>description<\/code><\/li>/);
  assert.doesNotMatch(html, /<a\b/);
});
