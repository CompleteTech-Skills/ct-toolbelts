import assert from "node:assert/strict";
import test from "node:test";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { createPiUpdateNoticeDetails } from "../packages/adapters/pi/src/pi-update-notice-details.ts";

const warning = { outcome: "soft-warning" };
const a = "a".repeat(39) + "1";
const b = "a".repeat(39) + "2";
const up = "\x1b[A";
const down = "\x1b[B";
const esc = "\x1b";
const enter = "\r";

function skill(repository, previousCommit = a, currentCommit = b) {
  return createUpdateNotice(warning, {
    kind: "skill",
    name: "review",
    repository,
    previousCommit,
    currentCommit,
  });
}

function tool(name, server, changedFields = ["description", "inputSchema"]) {
  const prefix = "sha256:" + "f".repeat(63);
  return createUpdateNotice(warning, {
    kind: "tool",
    name,
    server,
    changedFields,
    previousFingerprint: prefix + "1",
    currentFingerprint: prefix + "2",
  });
}

function press(screen, ...keys) {
  for (const key of keys) screen.handleInput(key);
}

function render(screen, width) {
  const lines = screen.render(width);
  for (const line of lines) {
    assert.doesNotMatch(line, /[\p{Cc}\u202e\u2066]/u);
    assert.ok([...line].length <= width, line);
  }
  return lines;
}

// Read only the indented content, paging with the same keys as a terminal user.
function readDetails(screen, width = 16) {
  press(screen, "\x1b[H");
  let content = "";
  for (let page = 1; page <= 30; page++) {
    const lines = render(screen, width);
    const status = /Page (\d+)\/(\d+)/.exec(lines.join(""));
    assert.ok(status, lines.join("\n"));
    assert.equal(Number(status[1]), page);
    content += lines
      .filter((line) => line.startsWith("  "))
      .map((line) => line.slice(2))
      .join("");
    if (status[1] === status[2]) return content;
    press(screen, "\x1b[6~");
  }
  assert.fail("Did not reach the last page");
}

test("compact namesake rows keep the exact repository and comparison direction", () => {
  const forward = skill("example/first");
  const fork = skill("example/second");
  const reverse = skill("example/second", b, a);
  const screen = createPiUpdateNoticeDetails([forward, fork, reverse]);
  const rows = render(screen, 80).filter((line) => line.includes("review"));
  assert.equal(rows.length, 3);
  assert.equal(new Set(rows).size, 3);
  assert.match(rows[0], /example\/first/);
  assert.match(rows[1], /example\/second/);
  const list = render(screen, 14).join("");
  assert.match(list, /Update warnings/);
  assert.ok(!list.includes(a) && !list.includes(b) && !list.includes("https:"));

  press(screen, "\t", down);
  screen.refresh([reverse, forward, { ...fork }]);
  press(screen, "\t", enter);
  const details = readDetails(screen, 14);
  assert.ok(details.includes("Skill: review"));
  assert.ok(details.includes(`Previous: ${a}`));
  assert.ok(details.includes(`Current: ${b}`));
  assert.ok(
    details.includes(`https://github.com/example/second/compare/${a}...${b}`),
  );
  assert.ok(!details.includes(forward.changesUrl));

  screen.refresh([forward, fork, reverse]);
  press(screen, esc);
  assert.match(
    render(screen, 80).find((line) => line.startsWith("> [")),
    /second/,
  );
  press(screen, down, enter);
  const rollback = readDetails(screen, 12);
  assert.ok(rollback.includes(`Previous: ${b}`));
  assert.ok(rollback.includes(`Current: ${a}`));
  assert.ok(rollback.includes(reverse.changesUrl));
  assert.ok(!rollback.includes(fork.changesUrl));
});

test("tools keep their server, name, full fingerprints and current field evidence", () => {
  const first = tool("find", "alpha");
  const second = tool("list", "alpha");
  const other = tool("list", "beta", []);
  const screen = createPiUpdateNoticeDetails([first, second, other]);
  const list = render(screen, 16).join("");
  assert.match(list, /find.*alpha.*list.*alpha.*list.*beta/);
  assert.doesNotMatch(list, /inputSchema|sha256:/);
  press(screen, down, enter);
  const details = readDetails(screen);
  assert.ok(details.includes("Tool: list"));
  assert.ok(details.includes("Server: alpha"));
  assert.ok(details.includes(`Previous: ${second.previousVersion}`));
  assert.ok(details.includes(`Current: ${second.currentVersion}`));
  assert.ok(details.includes("Changed fields: description, inputSchema"));
  assert.doesNotMatch(details, /https?:|beta|find/);

  screen.refresh([other, first, tool("list", "alpha", ["outputSchema"])]);
  const refreshed = readDetails(screen);
  assert.match(refreshed, /Changed fields: outputSchema/);
  assert.doesNotMatch(refreshed, /inputSchema|beta|find/);
  press(screen, esc, up, enter);
  assert.match(readDetails(screen), /Tool: find.*Server: alpha/);
  press(screen, esc, up, enter);
  assert.match(readDetails(screen), /Server: beta.*No comparison is available/);
});

test("a matching warning without fields cannot hide a comparison in either order", () => {
  const item = {
    kind: "tool",
    name: "read",
    server: "alpha",
    previousFingerprint: "sha256:" + "a".repeat(64),
    currentFingerprint: "sha256:" + "b".repeat(64),
  };
  const missing = createUpdateNotice(warning, item);
  const supplied = createUpdateNotice(warning, {
    ...item,
    changedFields: ["inputSchema"],
  });
  const screen = createPiUpdateNoticeDetails([supplied, missing]);
  assert.equal(
    render(screen, 80).filter((line) => line.includes("read")).length,
    1,
  );
  press(screen, enter);
  assert.match(readDetails(screen), /Changed fields: inputSchema$/);

  screen.refresh([missing, supplied]);
  assert.match(readDetails(screen), /Changed fields: inputSchema$/);
  screen.refresh([missing]);
  const details = readDetails(screen);
  assert.match(details, /No comparison is available/);
  assert.doesNotMatch(details, /inputSchema/);
});

test("matching tool warnings show each field once and only for the current change", () => {
  const first = tool("read", "alpha", ["description", "inputSchema"]);
  const second = tool("read", "alpha", ["inputSchema", "outputSchema"]);
  const other = tool("read", "beta", ["title"]);
  const screen = createPiUpdateNoticeDetails([first, other, second]);
  press(screen, enter);
  assert.match(
    readDetails(screen),
    /Changed fields: description, inputSchema, outputSchema$/,
  );
  screen.refresh([second, other]);
  assert.match(
    readDetails(screen),
    /Changed fields: inputSchema, outputSchema$/,
  );
  press(screen, esc, down, enter);
  assert.match(readDetails(screen), /Server: beta.*Changed fields: title$/);
});

test("replacement, removal and empty refresh return to a usable list without stale details", () => {
  const events = [];
  const original = skill("example/tools");
  const replacement = skill("example/tools", b, a);
  const screen = createPiUpdateNoticeDetails([original], (event) =>
    events.push(event),
  );
  press(screen, enter);
  assert.ok(readDetails(screen).includes(original.changesUrl));
  screen.refresh([replacement]);
  const list = render(screen, 18).join("");
  assert.match(list, /no longer available/);
  assert.doesNotMatch(list, /Row details|https:/);
  press(screen, enter);
  assert.ok(readDetails(screen).includes(replacement.changesUrl));
  screen.refresh([]);
  press(screen, down, enter, " ");
  assert.match(render(screen, 12).join(""), /No update warnings/);
  screen.refresh([original]);
  press(screen, enter);
  assert.ok(readDetails(screen).includes(original.changesUrl));
  press(screen, esc);
  assert.deepEqual(events, []);
  press(screen, esc);
  assert.deepEqual(events, [{ type: "close" }]);
});

test("missing links stay absent and supplied text cannot create terminal actions", () => {
  const events = [];
  const notice = {
    ...skill("example/skills", "c".repeat(64), "d".repeat(64)),
    name: "name\n\u202ehere",
    changesUrl: null,
    text: "unused summary",
  };
  const screen = createPiUpdateNoticeDetails([notice], (event) =>
    events.push(event),
  );
  render(screen, 16);
  press(screen, enter, enter, " ", "\t", "open\r");
  const details = readDetails(screen);
  assert.match(details, /No comparison is available/);
  assert.ok(details.includes(notice.previousVersion));
  assert.ok(details.includes(notice.currentVersion));
  assert.doesNotMatch(details, /https?:|unused summary|approve|confirm/i);
  assert.deepEqual(events, []);
});

test("indistinguishable summaries never substitute a different fingerprint pair", () => {
  const base = {
    ...tool("read", "alpha"),
    currentVersion: "sha256:" + "f".repeat(40) + "e" + "f".repeat(22) + "2",
  };
  const differentStart = {
    ...base,
    previousVersion: base.previousVersion.slice(0, -1) + "3",
  };
  const differentEnd = {
    ...base,
    currentVersion: base.currentVersion.slice(0, -1) + "4",
  };
  const screen = createPiUpdateNoticeDetails([
    differentStart,
    base,
    differentEnd,
  ]);
  const summaries = render(screen, 80)
    .filter((line) => line.includes("read"))
    .map((line) => line.slice(1));
  assert.equal(summaries.length, 3);
  assert.equal(new Set(summaries).size, 1);
  press(screen, down, enter);
  screen.refresh([differentEnd, differentStart, { ...base }]);
  const text = readDetails(screen);
  assert.ok(text.includes(base.previousVersion));
  assert.ok(text.includes(base.currentVersion));
  screen.refresh([differentStart, differentEnd]);
  assert.match(render(screen, 18).join(""), /no longer available/);
  press(screen, down, enter);
  assert.ok(readDetails(screen).includes(differentEnd.currentVersion));
  press(screen, esc);
  assert.doesNotMatch(render(screen, 18).join(""), /no longer available/);
});
