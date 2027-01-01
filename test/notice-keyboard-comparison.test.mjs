import assert from "node:assert/strict";
import test from "node:test";
import { createNoticeKeyboardComparison } from "../packages/adapters/pi/src/notice-keyboard-comparison.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";

const warning = {
  outcome: "soft-warning",
  reason: "Covered update",
  requiresHumanApproval: false,
};
const down = "\x1b[B";
const escape = "\x1b";
const pageDown = "\x1b[6~";

function skill(folder, last = "b") {
  return {
    itemId: `skills/${folder}`,
    notice: createUpdateNotice(warning, {
      kind: "skill",
      name: "search",
      repository: "example/skills",
      previousCommit: "a".repeat(40),
      currentCommit: "a".repeat(39) + last,
    }),
  };
}

function tool(server, changedFields, previous = "c") {
  return {
    itemId: `${server}/search`,
    notice: createUpdateNotice(warning, {
      kind: "tool",
      name: "search",
      server,
      previousFingerprint: "sha256:" + previous.repeat(64),
      currentFingerprint: "sha256:" + "c".repeat(63) + "d",
      changedFields,
    }),
  };
}

function press(screen, ...keys) {
  for (const key of keys) screen.handleInput(key);
}

function display(screen) {
  return screen.render(500).join("\n");
}

function readPages(screen) {
  let text = "";
  for (let page = 0; page < 30; page++) {
    const lines = screen.render(18);
    assert.ok(lines.every((line) => line.length <= 18));
    const status = lines.join("").match(/Page (\d+)\/(\d+)/);
    assert.ok(status);
    text += lines
      .filter((line) => line.startsWith("  "))
      .map((line) => line.slice(2))
      .join("");
    if (status[1] === status[2]) return text;
    press(screen, pageDown);
  }
  assert.fail("The reader did not reach the last page");
}

test("same-name skills with the same commits keep their supplied IDs through reorder and return", () => {
  const first = skill("first");
  const second = skill("second");
  const events = [];
  const screen = createNoticeKeyboardComparison([first, second], (event) =>
    events.push(event),
  );
  assert.match(display(screen), /Skill.*search.*skills\/first/);
  assert.match(display(screen), /Skill.*search.*skills\/second/);
  press(screen, "\t", down, "\t", "\r");
  assert.match(display(screen), /Row details · skills\/second/);
  const { previousVersion, currentVersion, changesUrl } = second.notice;
  const text = readPages(screen);
  assert.ok(
    text.includes(
      `Previous version: ${previousVersion} | Current version: ${currentVersion}`,
    ),
  );
  assert.ok(text.indexOf(changesUrl) > text.indexOf(currentVersion));
  const lastPage = screen.render(18);
  screen.refresh([skill("second"), first]);
  assert.deepEqual(screen.render(18), lastPage);
  press(screen, escape);
  assert.match(display(screen), /^> .*skills\/second/m);
  press(screen, "\r");
  assert.match(display(screen), /Row details · skills\/second/);
  assert.deepEqual(events, []);
  press(screen, escape, escape);
  assert.deepEqual(events, [{ type: "close" }]);
});

test("escaped IDs distinguish namesakes in the list and reader across a reorder", () => {
  const { notice } = skill("same");
  const cases = [
    ["repo A", "repo A"],
    ["repo\tA", "repo\\u{9}A"],
    ["repo\\u{9}A", "repo\\\\u{9}A"],
    ["repo\u202eA", "repo\\u{202e}A"],
    ["repo A ", "repo A\\u{20}"],
  ];
  const items = cases.map(([itemId]) => ({ itemId, notice }));
  const screen = createNoticeKeyboardComparison(items);
  const labels = () =>
    screen
      .render(500)
      .filter((line) => line.includes("Skill: search"))
      .map((line) => line.split(" - ")[1]);
  const expected = cases.map(([, label]) => label);
  assert.deepEqual(labels(), expected);
  press(screen, "\t", down, " ");
  assert.equal(screen.render(500)[0], "Row details · repo\\u{9}A");
  screen.refresh(items.toReversed());
  assert.equal(screen.render(500)[0], "Row details · repo\\u{9}A");
  press(screen, escape);
  assert.deepEqual(labels(), expected.toReversed());
  assert.match(display(screen), /^> .*repo\\u\{9\}A$/m);
  press(screen, down, " ");
  assert.equal(screen.render(500)[0], "Row details · repo A");
  press(screen, escape, "\x1b[A", "\x1b[A", " ");
  assert.equal(screen.render(500)[0], "Row details · repo\\\\u{9}A");
});

test("same-name tools show only their own server, full fingerprints and supplied fields", () => {
  const alpha = tool("alpha", ["description"]);
  const beta = tool("beta", ["inputSchema", "annotations"]);
  const screen = createNoticeKeyboardComparison([alpha, beta]);
  assert.match(display(screen), /search on server alpha/);
  assert.match(display(screen), /search on server beta/);
  press(screen, "\t", down, " ");
  const text = readPages(screen);
  assert.match(text, /search on server beta/);
  assert.ok(
    text.includes(
      `Previous version: ${beta.notice.previousVersion} | Current version: ${beta.notice.currentVersion}`,
    ),
  );
  assert.match(text, /Changed fields: inputSchema, annotations/);
  assert.match(text, /Comparison link: Not available/);
  assert.doesNotMatch(text, /alpha|description|https?:/);
  press(screen, escape, "\x1b[A", " ");
  assert.match(display(screen), /Changed fields: description/);
  assert.doesNotMatch(display(screen), /beta|annotations/);
});

test("only supplied comparison text is shown and keys in the reader have no external actions", () => {
  const entry = skill("local");
  const gamma = tool("gamma");
  const address = "https://example.org/changes?first=1&last=2";
  const events = [];
  const screen = createNoticeKeyboardComparison(
    [
      { ...entry, notice: { ...entry.notice, changesUrl: null } },
      { ...gamma, notice: { ...gamma.notice, changesUrl: address } },
    ],
    (event) => events.push(event),
  );
  press(screen, "\t", " ");
  assert.match(display(screen), /Comparison link: Not available/);
  assert.doesNotMatch(display(screen), /github|https?:|Changed fields/);
  press(screen, escape, down, " ");
  const before = display(screen);
  assert.ok(before.includes(address));
  assert.doesNotMatch(before, /Changed fields|github/);
  press(screen, "\r", "\t", " ", "y", "open", "\r\n");
  assert.equal(display(screen), before);
  assert.deepEqual(events, []);
});

test("a replacement revision invalidates the open comparison and can be inspected from the same row", () => {
  const other = skill("other");
  const old = skill("selected");
  const next = skill("selected", "c");
  const screen = createNoticeKeyboardComparison([other, old]);
  press(screen, "\t", down, " ", pageDown);
  screen.refresh([next, other]);
  assert.match(display(screen), /warning changed/i);
  assert.doesNotMatch(display(screen), /Row details/);
  assert.match(display(screen), /^> .*skills\/selected/m);
  press(screen, " ");
  assert.ok(display(screen).includes(next.notice.changesUrl));
  assert.ok(!display(screen).includes(old.notice.currentVersion));
  screen.refresh([other]);
  assert.match(display(screen), /no longer available/i);
  press(screen, " ");
  assert.doesNotMatch(display(screen), /Row details/);
  press(screen, down, " ");
  assert.match(display(screen), /Row details · skills\/other/);
});

test("a removal notice survives repeated refreshes until the warning returns", () => {
  const entry = skill("removed");
  const screen = createNoticeKeyboardComparison([entry]);
  press(screen, "\t", " ");
  screen.refresh([]);
  screen.refresh([]);
  assert.match(display(screen), /no longer available/i);
  screen.refresh([entry]);
  assert.doesNotMatch(display(screen), /no longer available/i);
});

test("a revision prompt survives repeated refreshes and inspecting another warning", () => {
  const other = skill("other");
  const next = skill("second", "c");
  const screen = createNoticeKeyboardComparison([other, skill("second")]);
  press(screen, "\t", down, " ");
  screen.refresh([next, other]);
  screen.refresh([next, other]);
  assert.match(display(screen), /Inspect it again\./);
  press(screen, down, " ");
  assert.match(display(screen), /Row details · skills\/other/);
  press(screen, escape);
  assert.match(display(screen), /skills\/second.*Inspect it again\./);
  press(screen, "\x1b[A", " ");
  assert.ok(display(screen).includes(next.notice.currentVersion));
  press(screen, escape);
  assert.doesNotMatch(display(screen), /Inspect it again/);
});

test("pending prompts clear independently when a warning disappears or is inspected", () => {
  const first = skill("first", "c");
  const second = skill("second", "d");
  const screen = createNoticeKeyboardComparison([
    skill("first"),
    skill("second"),
  ]);
  press(screen, "\t", " ");
  screen.refresh([first, skill("second")]);
  press(screen, down, " ");
  screen.refresh([first, second]);
  assert.match(display(screen), /skills\/first.*Inspect it again\./);
  assert.match(display(screen), /skills\/second.*Inspect it again\./);
  screen.refresh([second]);
  screen.refresh([second, first]);
  assert.doesNotMatch(display(screen), /skills\/first.*Inspect it again/);
  assert.match(display(screen), /skills\/second.*Inspect it again\./);
  press(screen, "\t", "\r", escape);
  assert.doesNotMatch(display(screen), /Inspect it again/);
});

test("a new previous fingerprint changes the comparison even when the current one stays the same", () => {
  const original = tool("alpha", [], "a");
  const replacement = tool("alpha", [], "b");
  const screen = createNoticeKeyboardComparison([original]);
  press(screen, "\t", " ");
  assert.ok(display(screen).includes(original.notice.previousVersion));
  screen.refresh([replacement]);
  assert.match(display(screen), /warning changed/i);
  press(screen, " ");
  const text = display(screen);
  assert.ok(text.includes(replacement.notice.previousVersion));
  assert.ok(text.includes(original.notice.currentVersion));
  assert.ok(!text.includes(original.notice.previousVersion));
});

test("blank and duplicate identities are rejected without replacing a usable snapshot", () => {
  const entry = skill("only");
  assert.throws(
    () => createNoticeKeyboardComparison([{ ...entry, itemId: " " }]),
    /item id/i,
  );
  const screen = createNoticeKeyboardComparison([entry]);
  press(screen, "\t", " ");
  const before = display(screen);
  assert.throws(
    () => screen.refresh([entry, skill("only", "d")]),
    /duplicate/i,
  );
  assert.equal(display(screen), before);
  screen.refresh([]);
  press(screen, " ", "\t", "\r");
  assert.match(display(screen), /no items/i);
  assert.doesNotMatch(display(screen), /Row details/);
});

test("comparison snapshots isolate caller edits and keep terminal controls out of both views", () => {
  const entry = tool("alpha");
  entry.itemId += "\u202e";
  entry.notice = {
    ...entry.notice,
    name: "search\n",
    changedFields: ["outputSchema\t"],
    changesUrl: "link\x07",
  };
  const screen = createNoticeKeyboardComparison([entry]);
  entry.notice.changedFields[0] = "description";
  assert.ok(screen.render(72).every((line) => !/[\p{Cc}\u202e]/u.test(line)));
  press(screen, "\t", " ");
  assert.match(display(screen), /outputSchema/);
  assert.doesNotMatch(display(screen), /description/);
  assert.ok(screen.render(72).every((line) => !/[\p{Cc}\u202e]/u.test(line)));
});
