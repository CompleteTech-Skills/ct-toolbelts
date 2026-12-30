import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const docsDir = join(root, "docs");
const readmePath = join(root, "README.md");
const decisionsPath = join(docsDir, "decisions.md");
const indexEntryPath = join(docsDir, "index-entry.md");

const firstReleaseSites = [
  "SkillsMP",
  "skills.sh",
  "Skills Directory",
  "agentskill.sh",
];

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

function isRelativeLink(target) {
  return target.length > 0 && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(target);
}

test("README Where It Searches lists the four first-release sites and defers LobeHub", async () => {
  const readme = await readFile(readmePath, "utf8");
  const section = extractSection(readme, "### Where It Searches");
  const match = section.match(
    /If none fits,[\s\S]*?(?=\s+Searches go straight)/,
  );
  assert.ok(match, "expected the first-release search sentence");
  const sentence = match[0];

  assert.match(sentence, /\bfour sites\b/i);
  assert.doesNotMatch(sentence, /\bfive sites\b/i);
  for (const site of firstReleaseSites) {
    assert.ok(sentence.includes(site), `expected ${site} in: ${sentence}`);
  }

  const listPart = sentence.split(";")[0];
  assert.doesNotMatch(
    listPart,
    /lobehub/i,
    "first-release site list must not include LobeHub",
  );
  assert.match(sentence, /LobeHub.*planned for later/i);
});

test("decisions.md table and Search Sites section record the four-site decision", async () => {
  const decisions = await readFile(decisionsPath, "utf8");

  assert.match(
    decisions,
    /^\|\s*Which sites the first release searches\s*\|\s*SkillsMP, skills\.sh, Skills Directory and agentskill\.sh\. LobeHub comes later\.\s*\|\s*\[#80\]\(https:\/\/github\.com\/CompleteTech-Skills\/ct-toolbelts\/issues\/80\)\s*\|$/m,
  );

  const section = extractSection(decisions, "## Search Sites");
  for (const site of firstReleaseSites) {
    assert.ok(section.includes(site), `expected ${site} in Search Sites`);
  }
  assert.match(section, /\bfour sites\b/i);
  assert.match(section, /LobeHub is not part of the first release/i);
  assert.match(section, /\*\*Why:\*\*/);
  assert.match(section, /\bWork:/);

  const firstReleaseSentence = section.match(/Decided on[^.]*\./);
  assert.ok(firstReleaseSentence, "expected decision sentence");
  assert.doesNotMatch(
    firstReleaseSentence[0],
    /lobehub/i,
    "first-release sentence must not name LobeHub as one of the four sites",
  );

  assert.doesNotMatch(decisions, /\bfive sites\b/i);
});

test("every relative link in the Search Sites section of decisions.md resolves", async () => {
  const decisions = await readFile(decisionsPath, "utf8");
  const section = extractSection(decisions, "## Search Sites");
  const linkPattern = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
  const relativeLinks = [];

  for (const match of section.matchAll(linkPattern)) {
    const rawTarget = match[1];
    if (isRelativeLink(rawTarget)) {
      relativeLinks.push(rawTarget);
    }
  }

  for (const rawTarget of relativeLinks) {
    const filePart = rawTarget.split("#")[0];
    const resolved = resolve(dirname(decisionsPath), filePart);
    await access(resolved);
  }
});

test("other docs do not promise five sources in the first release", async () => {
  const indexEntry = await readFile(indexEntryPath, "utf8");
  assert.doesNotMatch(indexEntry, /\bfive sources\b/i);
  assert.match(indexEntry, /\bfour sources\b/i);
});
