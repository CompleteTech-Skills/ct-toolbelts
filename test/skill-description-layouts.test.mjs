import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  describeSkill,
  createSkillReader,
} from "../packages/server/src/skill-delivery.ts";

async function makeFixture(t, contents) {
  const rawPath = await mkdtemp(join(tmpdir(), "skill-layout-"));
  const path = await realpath(rawPath);
  t.after(() => rm(path, { recursive: true, force: true }));
  await writeFile(join(path, "SKILL.md"), contents, "utf8");
  await mkdir(join(path, "references"));
  await writeFile(join(path, "references", "notes.md"), "Shipped notes\n");
  return {
    path,
    files: ["SKILL.md", "references/notes.md"],
    identity: {
      repository: "example/editor-skills",
      folder: "layout",
      commit: "0123456789abcdef0123456789abcdef01234567",
    },
  };
}

test("UTF-8 BOM and CRLF preserve full instructions and keep body out of summary", async (t) => {
  const skillText =
    "\uFEFF---\r\nname: bom-crlf\r\ndescription: Check editor layouts\r\n---\r\n# Instructions\r\n\r\nBODY SECRET PARAGRAPH\r\n";
  const folder = await makeFixture(t, skillText);
  const delivered = await describeSkill("bom-crlf", folder);
  assert.equal(delivered.shown, "skill bom-crlf: Check editor layouts");
  assert.doesNotMatch(delivered.shown, /BODY SECRET/);

  const reader = createSkillReader((name) => name === "bom-crlf");
  reader.add(delivered);
  const full = await reader.read("bom-crlf");
  assert.ok(full.startsWith(skillText.replace(/^\uFEFF/, "")));
  assert.match(full, /BODY SECRET PARAGRAPH/);
  assert.match(full, /references\/notes\.md/);
});

test("trailing spaces and tabs on YAML document markers are supported", async (t) => {
  const cases = [
    {
      name: "open-and-close-dashes-spaces",
      open: "---   ",
      close: "---\t  ",
      newline: "\r\n",
      bom: "",
    },
    {
      name: "open-dashes-tab-close-dots-spaces",
      open: "--- \t",
      close: "...   ",
      newline: "\n",
      bom: "",
    },
    {
      name: "bom-crlf-trailing-spaces-explicit-end",
      open: "---  ",
      close: "... \t",
      newline: "\r\n",
      bom: "\uFEFF",
    },
  ];

  for (const layout of cases) {
    await t.test(layout.name, async (t) => {
      const nl = layout.newline;
      const body = `# Steps${nl}${nl}First paragraph.${nl}${nl}---${nl}${nl}Second paragraph.${nl}description: BODY MUST STAY OUT${nl}`;
      const skillText = `${layout.bom}${layout.open}${nl}name: ${layout.name}${nl}description: Summary for ${layout.name}${nl}${layout.close}${nl}${body}`;
      const folder = await makeFixture(t, skillText);
      const delivered = await describeSkill(layout.name, folder);
      assert.equal(
        delivered.shown,
        `skill ${layout.name}: Summary for ${layout.name}`,
      );
      assert.doesNotMatch(delivered.shown, /First paragraph|Second paragraph/);
      assert.doesNotMatch(delivered.shown, /BODY MUST STAY OUT/);

      const reader = createSkillReader((name) => name === layout.name);
      reader.add(delivered);
      const full = await reader.read(layout.name);
      assert.ok(full.startsWith(skillText.replace(/^\uFEFF/, "")));
      assert.match(full, /First paragraph\./);
      assert.match(full, /\r?\n---\r?\n/);
      assert.match(full, /Second paragraph\./);
    });
  }
});

test("explicit document end and second horizontal rule do not confuse summary or read", async (t) => {
  const skillText = [
    "---",
    "name: rules-and-end",
    "description: Handle document boundaries",
    "...",
    "# Guide",
    "",
    "Do step one.",
    "",
    "---",
    "",
    "Do step two.",
    "",
    "description: Fake body description",
    "...",
  ].join("\n");
  const folder = await makeFixture(t, skillText);
  const delivered = await describeSkill("rules-and-end", folder);
  assert.equal(
    delivered.shown,
    "skill rules-and-end: Handle document boundaries",
  );
  assert.doesNotMatch(delivered.shown, /Fake body description|Do step/);

  const reader = createSkillReader((name) => name === "rules-and-end");
  reader.add(delivered);
  const full = await reader.read("rules-and-end");
  assert.ok(full.startsWith(skillText));
  assert.equal(
    await reader.read("rules-and-end", "references/notes.md"),
    "Shipped notes\n",
  );
});

test("descriptions containing literal separator characters are preserved", async (t) => {
  const cases = [
    {
      name: "plain-inline-separators",
      frontMatter: "description: Keep --- and ... literal",
      expected: "Keep --- and ... literal",
    },
    {
      name: "quoted-inline-separators",
      frontMatter: 'description: "Use --- and ... carefully"',
      expected: "Use --- and ... carefully",
    },
    {
      name: "block-indented-separators",
      frontMatter: "description: |\n  Line one\n  ---\n  Line two\n  ...",
      expected: "Line one --- Line two ...",
    },
  ];

  for (const item of cases) {
    await t.test(item.name, async (t) => {
      const skillText = `---\r\n${item.frontMatter.replace(/\n/g, "\r\n")}\r\n---\r\nHIDDEN BODY\r\n`;
      const folder = await makeFixture(t, skillText);
      const delivered = await describeSkill(item.name, folder);
      assert.equal(delivered.shown, `skill ${item.name}: ${item.expected}`);
      assert.doesNotMatch(delivered.shown, /HIDDEN BODY/);

      const reader = createSkillReader((name) => name === item.name);
      reader.add(delivered);
      const full = await reader.read(item.name);
      assert.ok(full.startsWith(skillText));
    });
  }
});

test("empty, unfinished, and invalid headers fail with the skill name", async (t) => {
  const invalidLayouts = [
    ["empty-dashes", "---\n---\nBody text\n"],
    ["empty-explicit-end", "---\n...\nBody text\n"],
    ["empty-bom-crlf-spaces", "\uFEFF---  \r\n... \t\r\nBody text\r\n"],
    [
      "unfinished-header",
      "---\nname: open\ndescription: Never closed\nBody paragraph\n",
    ],
    [
      "unfinished-header-spaces",
      "---  \r\nname: open\r\ndescription: Never closed\r\n",
    ],
    ["four-dashes-open", "----\ndescription: Too many dashes\n---\nBody\n"],
    [
      "non-whitespace-after-open",
      "--- extra\ndescription: Invalid open marker\n---\nBody\n",
    ],
    [
      "horizontal-rule-only-in-body",
      "Intro paragraph\n---\ndescription: Not front matter\n---\n",
    ],
  ];

  for (const [label, contents] of invalidLayouts) {
    await t.test(label, async (t) => {
      const folder = await makeFixture(t, contents);
      await assert.rejects(
        describeSkill(`bad-${label}`, folder),
        new RegExp(`bad-${label}.*description`),
      );
    });
  }
});

test("unloaded skill cannot be read for instructions or shipped files", async (t) => {
  const skillText =
    "\uFEFF---  \r\ndescription: Loaded check\r\n...  \r\nPRIVATE INSTRUCTIONS\r\n";
  const folder = await makeFixture(t, skillText);
  const delivered = await describeSkill("gated", folder);

  let loaded = false;
  const reader = createSkillReader((name) => loaded && name === "gated");
  await assert.rejects(
    reader.read("gated"),
    /gated is not loaded\. Do not follow it from memory\./,
  );
  await assert.rejects(
    reader.read("gated", "references/notes.md"),
    /gated is not loaded\. Do not follow it from memory\./,
  );

  reader.add(delivered);
  loaded = true;
  assert.match(await reader.read("gated"), /PRIVATE INSTRUCTIONS/);

  loaded = false;
  await assert.rejects(
    reader.read("gated"),
    /gated is not loaded\. Do not follow it from memory\./,
  );
  await assert.rejects(
    reader.read("gated", "references/notes.md"),
    /gated is not loaded\. Do not follow it from memory\./,
  );

  loaded = true;
  reader.remove("gated");
  await assert.rejects(
    reader.read("gated"),
    /gated is not loaded\. Do not follow it from memory\./,
  );
});
