import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  mayShowReminder,
  readReminderAnswer,
  repoPage,
  starReminderView,
} from "../packages/picker/src/star-reminder-view.ts";

const sampleMessage = {
  id: "msg-1",
  text: "If Tool Belts helped, you can star the repo on GitHub.",
  repo: "CompleteTech-Skills/ct-toolbelts",
};

const showMoment = {
  agentWorking: false,
  presence: "present",
  turnedOff: false,
};

test("mayShowReminder allows only when finished, present, not turned off, and message is valid", () => {
  assert.equal(mayShowReminder(sampleMessage, showMoment), true);

  assert.equal(mayShowReminder(null, showMoment), false);
  assert.equal(mayShowReminder(undefined, showMoment), false);
  assert.equal(
    mayShowReminder({ ...sampleMessage, id: "" }, showMoment),
    false,
  );
  assert.equal(
    mayShowReminder({ ...sampleMessage, text: "" }, showMoment),
    false,
  );
  assert.equal(
    mayShowReminder({ ...sampleMessage, repo: "not a repo" }, showMoment),
    false,
  );

  const hiddenMoments = [
    { ...showMoment, agentWorking: true },
    { ...showMoment, agentWorking: undefined },
    { ...showMoment, agentWorking: "false" },
    { ...showMoment, agentWorking: 0 },
    { ...showMoment, presence: "absent" },
    { ...showMoment, presence: "unknown" },
    { ...showMoment, presence: "" },
    { ...showMoment, presence: undefined },
    { ...showMoment, presence: true },
    { ...showMoment, turnedOff: true },
    { ...showMoment, turnedOff: undefined },
    { ...showMoment, turnedOff: "false" },
    { ...showMoment, turnedOff: 0 },
    null,
    undefined,
    {},
  ];

  for (const moment of hiddenMoments) {
    assert.equal(mayShowReminder(sampleMessage, moment), false);
  }
});

test("repoPage accepts valid owner/name and refuses bad repos", () => {
  assert.equal(
    repoPage("CompleteTech-Skills/ct-toolbelts"),
    "https://github.com/CompleteTech-Skills/ct-toolbelts",
  );
  assert.equal(
    repoPage("owner_1.2-3/repo_4.5-6"),
    "https://github.com/owner_1.2-3/repo_4.5-6",
  );

  const badRepos = [
    "",
    "only-one",
    "a/b/c",
    "/repo",
    "owner/",
    "./repo",
    "../repo",
    "owner/.",
    "owner/..",
    "owner/repo?x=1",
    "owner/repo#frag",
    "owner/repo name",
    "https://github.com/owner/repo",
    "owner\\repo",
    123,
    null,
    undefined,
  ];

  for (const repo of badRepos) {
    assert.throws(() => repoPage(repo), TypeError);
  }
});

test("starReminderView discloses its destination and renders three controls in order", () => {
  const view = starReminderView(sampleMessage);
  assert.equal(view.announcement, null);
  assert.equal(view.body.length, 5);

  const [textNode, disclosureNode, linkNode, notNowForm, neverForm] = view.body;
  assert.equal(textNode.tag, "p");
  assert.deepEqual(textNode.children, [sampleMessage.text]);

  assert.equal(disclosureNode.tag, "p");
  assert.equal(
    renderNodes([disclosureNode]),
    "<p>Repository: <code>CompleteTech-Skills/ct-toolbelts</code>. Opens separately in a new tab.</p>",
  );

  assert.equal(linkNode.tag, "a");
  assert.equal(
    linkNode.attrs.href,
    "https://github.com/CompleteTech-Skills/ct-toolbelts",
  );
  assert.equal(
    linkNode.attrs["aria-label"],
    "Star CompleteTech-Skills/ct-toolbelts on GitHub (opens in a new tab)",
  );
  assert.deepEqual(linkNode.children, [
    "Star CompleteTech-Skills/ct-toolbelts on GitHub",
  ]);

  assert.equal(notNowForm.tag, "form");
  const notNowInputs = notNowForm.children.filter(
    (node) => typeof node === "object" && node.tag === "input",
  );
  assert.deepEqual(
    notNowInputs.map((node) => [node.attrs.name, node.attrs.value]),
    [
      ["action", "reminder-not-now"],
      ["message", "msg-1"],
      ["answer", "not-now"],
    ],
  );
  const notNowButtons = notNowForm.children.filter(
    (node) => typeof node === "object" && node.tag === "button",
  );
  assert.equal(notNowButtons.length, 1);
  assert.deepEqual(notNowButtons[0].children, ["Not now"]);

  assert.equal(neverForm.tag, "form");
  const neverInputs = neverForm.children.filter(
    (node) => typeof node === "object" && node.tag === "input",
  );
  assert.deepEqual(
    neverInputs.map((node) => [node.attrs.name, node.attrs.value]),
    [
      ["action", "reminder-never"],
      ["message", "msg-1"],
      ["answer", "never"],
    ],
  );
  const neverButtons = neverForm.children.filter(
    (node) => typeof node === "object" && node.tag === "button",
  );
  assert.equal(neverButtons.length, 1);
  assert.deepEqual(neverButtons[0].children, ["Don't ask again"]);

  const html = renderNodes(view.body);
  const starIdx = html.indexOf(
    "Star CompleteTech-Skills/ct-toolbelts on GitHub",
  );
  const notNowIdx = html.indexOf("Not now");
  const neverIdx = html.indexOf("Don&#39;t ask again");
  assert.ok(starIdx > -1 && starIdx < notNowIdx && notNowIdx < neverIdx);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /target="_blank"/);
});

test("starReminderView rejects bad repo and escapes hostile text via renderNodes", () => {
  assert.throws(
    () => starReminderView({ ...sampleMessage, repo: "../evil" }),
    TypeError,
  );

  const hostile = `<script>alert("xss")</script> & 'quote'`;
  const view = starReminderView({
    id: `id-"<>'&`,
    text: hostile,
    repo: "owner/name",
  });
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /<script>/i);
  assert.ok(
    html.includes(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &#39;quote&#39;",
    ),
  );
  assert.ok(html.includes('value="id-&quot;&lt;&gt;&#39;&amp;"'));
});

test("readReminderAnswer accepts one valid answer for the current message only", () => {
  assert.equal(
    readReminderAnswer(
      { message: ["msg-1"], answer: ["not-now"] },
      sampleMessage,
    ),
    "not-now",
  );
  assert.equal(
    readReminderAnswer(
      {
        action: ["reminder-never"],
        message: ["msg-1"],
        answer: ["never"],
      },
      sampleMessage,
    ),
    "never",
  );

  const rejectedValues = [
    null,
    undefined,
    {},
    { message: ["msg-old"], answer: ["not-now"] },
    { message: ["msg-1", "msg-1"], answer: ["not-now"] },
    { message: [], answer: ["not-now"] },
    { message: ["msg-1"], answer: ["not-now", "not-now"] },
    { message: ["msg-1"], answer: ["not-now", "never"] },
    { message: ["msg-1"], answer: [] },
    { message: ["msg-1"], answer: ["star"] },
    { message: ["msg-1"], answer: ["yes"] },
    { answer: ["not-now"] },
    { message: ["msg-1"] },
  ];

  for (const values of rejectedValues) {
    assert.equal(readReminderAnswer(values, sampleMessage), null);
  }
});

test("source imports nothing from packages/server and documents never passing text to the agent", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sourcePath = path.join(
    here,
    "..",
    "packages",
    "picker",
    "src",
    "star-reminder-view.ts",
  );
  const source = await fs.readFile(sourcePath, "utf8");
  assert.doesNotMatch(source, /packages\/server/);
  assert.doesNotMatch(source, /\.\.\/\.\.\/server/);
  assert.match(source, /never pass this text to the agent/i);
});
