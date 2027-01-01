import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const supportPath = join(root, "SUPPORT.md");
const issueTemplatesDir = join(root, ".github", "ISSUE_TEMPLATE");

function extractSection(markdown, heading) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === heading);
  assert.notEqual(start, -1, `missing heading: ${heading}`);
  const level = heading.match(/^#+/)[0].length;
  const end = lines.findIndex(
    (line, idx) =>
      idx > start && /^#+\s/.test(line) && line.match(/^#+/)[0].length <= level,
  );
  return lines.slice(start + 1, end === -1 ? undefined : end).join("\n");
}

function extractMarkdownLinks(markdown) {
  const links = [];
  const pattern = /\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  for (const match of markdown.matchAll(pattern)) {
    links.push({ text: match[1], target: match[2] });
  }
  return links;
}

function githubHeadingSlug(headingText) {
  return headingText
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-");
}

function extractHeadingSlugs(markdown) {
  const slugs = new Set();
  for (const line of markdown.split(/\r?\n/)) {
    const match = line.match(/^#+\s+(.+?)\s*#*$/);
    if (match) {
      slugs.add(githubHeadingSlug(match[1]));
    }
  }
  return slugs;
}

test("SUPPORT.md removes the disabled private advisory form link and claims that it works", async () => {
  const text = await readFile(supportPath, "utf8");
  const questions = extractSection(text, "## Questions and ideas");

  assert.doesNotMatch(text, /security\/advisories/i);
  assert.doesNotMatch(questions, /\bSECURITY\.md\b/i);
  assert.doesNotMatch(questions, /\breport\s+one\s+\[?privately\]?/i);
  assert.doesNotMatch(questions, /\bwhat happens next\b/i);
  assert.doesNotMatch(text, /mailto:/i);
  assert.doesNotMatch(text, /CompleteTech-LLC\/\.github/i);
});

test("SUPPORT.md keeps public-issue warnings and ordinary support instructions", async () => {
  const text = await readFile(supportPath, "utf8");
  const questions = extractSection(text, "## Questions and ideas");

  assert.match(questions, /This repository and its issues are public\./);
  assert.match(
    questions,
    /Do not post secrets, personal or private information, vulnerabilities, or belt contents that could cause harm if shared\./,
  );
  assert.match(
    questions,
    /Do not report a vulnerability or harmful belt in a public issue\./,
  );
  assert.match(
    questions,
    /public issue forms[\s\S]*do not|None of the public issue forms[\s\S]*confidential reports/i,
  );

  const links = extractMarkdownLinks(questions).map((entry) => entry.target);
  assert.ok(
    links.includes(
      "https://github.com/CompleteTech-Skills/ct-toolbelts/issues",
    ),
    "expected existing issues search link",
  );
  assert.ok(
    links.includes(
      "https://github.com/CompleteTech-Skills/ct-toolbelts/issues/new/choose",
    ),
    "expected issue chooser link",
  );
});

test("SUPPORT.md form names match the checkout issue form templates", async () => {
  const text = await readFile(supportPath, "utf8");
  const questions = extractSection(text, "## Questions and ideas");

  const entries = await readdir(issueTemplatesDir);
  const templateNames = [];
  for (const entry of entries) {
    if (!entry.endsWith(".yml") || entry === "config.yml") continue;
    const raw = await readFile(join(issueTemplatesDir, entry), "utf8");
    const parsed = parseYaml(raw);
    assert.equal(typeof parsed?.name, "string", `missing name in ${entry}`);
    templateNames.push(parsed.name);
  }

  const listedForms = [...questions.matchAll(/^- \*\*([^*]+)\*\*/gm)].map(
    (match) => match[1],
  );

  assert.deepEqual(
    [...listedForms].sort(),
    [...templateNames].sort(),
    "SUPPORT.md form names must match .github/ISSUE_TEMPLATE/*.yml",
  );
});

test("SUPPORT.md local documentation links and anchors resolve in the checkout", async () => {
  const text = await readFile(supportPath, "utf8");
  const links = extractMarkdownLinks(text);
  const localLinks = links.filter(
    ({ target }) =>
      target.length > 0 && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target),
  );

  assert.ok(localLinks.length >= 4, "expected local documentation links");

  for (const { target } of localLinks) {
    const [filePart, anchor] = target.split("#");
    const resolved = resolve(dirname(supportPath), filePart);
    await assert.doesNotReject(
      () => access(resolved),
      `missing local target: ${target}`,
    );

    if (anchor) {
      const targetText = await readFile(resolved, "utf8");
      const slugs = extractHeadingSlugs(targetText);
      assert.ok(
        slugs.has(anchor),
        `missing anchor "#${anchor}" in ${filePart}`,
      );
    }
  }
});
