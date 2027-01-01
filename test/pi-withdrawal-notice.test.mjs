import assert from "node:assert/strict";
import test from "node:test";
import {
  checkBeltNotice,
  readBeltNotices,
} from "../packages/core/src/belt-notices.ts";
import { createPiWithdrawalNoticeScreen } from "../packages/adapters/pi/src/pi-withdrawal-notice.ts";

const now = new Date("2026-12-30T12:00:00.000Z");
const day = 24 * 60 * 60 * 1000;
const notice = (overrides = {}) => ({
  belt: "starter",
  version: "1.2.0",
  state: "withdrawn",
  reason: "A confirmed issue affects this exact release.",
  at: "2026-12-28T08:00:00.000Z",
  ...overrides,
});
const list = (notices, generated_at = "2026-12-29T09:00:00.000Z") =>
  readBeltNotices({ format_version: 1, generated_at, notices });
const check = (
  notices,
  checkedAt = "2026-12-29T10:00:00.000Z",
  version = "1.2.0",
) =>
  checkBeltNotice({
    belt: "starter",
    version,
    saved: notices === null ? null : { list: notices, checkedAt },
    now,
    maxAgeMs: 3 * day,
  });
const warning = {
  score: "10",
  level: "good",
  label: "Good",
  symbol: "✓",
  message: null,
  note: null,
  confirm: "none",
};
function input(noticeCheck, overrides = {}) {
  return {
    belt: {
      requestId: "request-1",
      name: "Starter belt",
      description: "Ordinary belt details.",
      warning,
      items: [
        {
          id: "skill-1",
          kind: "skill",
          name: "Writer",
          description: "Writes drafts.",
          provider: "Example",
          trust: "community",
          tokens: 40,
        },
      ],
    },
    beltName: "starter",
    version: "1.2.0",
    noticeCheck,
    ...overrides,
  };
}
function openActions(screen) {
  screen.handleInput("\t");
  screen.handleInput("\t");
}
function choose(screen, index = 0) {
  openActions(screen);
  if (index === 1) screen.handleInput("\x1b[B");
  screen.handleInput("\r");
}
function lines(screen, width = 24) {
  return screen.render(width).join("\n");
}

test("exact version warning presents belt, version, reason and dates before belt details", () => {
  const intents = [];
  const screen = createPiWithdrawalNoticeScreen(
    input(check(list([notice()]))),
    (intent) => intents.push(intent),
  );
  const rendered = lines(screen, 100);
  assert.equal(screen.stage(), "notice-review");
  assert.match(rendered, /starter \(1\.2\.0\) is withdrawn/);
  assert.match(
    rendered,
    /Reason: A confirmed issue affects this exact release\./,
  );
  assert.match(rendered, /Notice issued: 2026-12-28T08:00:00\.000Z/);
  assert.match(rendered, /Last checked: 2026-12-29T10:00:00\.000Z/);
  assert.doesNotMatch(rendered, /Ordinary belt details/);
  assert.match(rendered, /Continue to belt review/);
  assert.match(rendered, /Cancel/);
  choose(screen);
  assert.equal(screen.stage(), "belt-review");
  assert.match(lines(screen), /Ordinary belt details/);
  assert.match(lines(screen), /Writer/);
  assert.match(lines(screen), /does not approve loading/);
  assert.deepEqual(intents, [{ type: "continue" }]);
});

test("notice matches the exact version and a fresh withdrawal is reviewed", () => {
  assert.equal(check(list([notice()]), undefined, "2.0.0").status, "clear");
  assert.equal(
    check(list([notice({ version: null })]), undefined, "2.0.0").status,
    "warn",
  );
  const screen = createPiWithdrawalNoticeScreen(
    input(check(list([notice()]), undefined, "1.2.0")),
    () => {},
  );
  assert.equal(screen.stage(), "notice-review");
});

test("cached offline copy shows known last check and still shows a stale withdrawal", () => {
  const staleCheck = check(list([notice()]), "2026-12-20T10:00:00.000Z");
  assert.equal(staleCheck.status, "warn");
  const screen = createPiWithdrawalNoticeScreen(input(staleCheck), () => {});
  const rendered = lines(screen, 100);
  assert.match(
    rendered,
    /Last checked: 2026-12-20T10:00:00\.000Z \(saved result is stale\)/,
  );
  assert.match(rendered, /A confirmed issue affects this exact release/);
});

test("missing check date is explicit", () => {
  const screen = createPiWithdrawalNoticeScreen(
    input(check(list([notice()]), "bad-date")),
    () => {},
  );
  assert.match(lines(screen, 100), /No saved check is available/);
});

test("unknown notice status remains visible in ordinary belt review", () => {
  const unknown = check(null);
  assert.equal(unknown.status, "unknown");
  const screen = createPiWithdrawalNoticeScreen(input(unknown), () => {});
  const rendered = lines(screen, 100);
  assert.equal(screen.stage(), "belt-review");
  assert.match(rendered, /has no confirmed notice status/i);
  assert.match(rendered, /No saved notice check is available/);
});

test("long reasons remain fully readable across terminal wraps", () => {
  const reason = `Confirmed issue. ${"z".repeat(400)}`;
  const longCheck = check(list([notice({ reason })]));
  const screen = createPiWithdrawalNoticeScreen(input(longCheck), () => {});
  const rendered = lines(screen, 18);
  const unwrapped = rendered.replaceAll("\n", "");
  assert.match(unwrapped, /Confirmed issue/);
  assert.equal(unwrapped.split("z").length - 1, 400);
});

test("cancel and Escape never continue to details or load", () => {
  const intents = [];
  const screen = createPiWithdrawalNoticeScreen(
    input(check(list([notice()]))),
    (intent) => intents.push(intent),
  );
  choose(screen, 1);
  assert.equal(screen.stage(), "cancelled");
  assert.match(lines(screen, 100), /The belt was not loaded/);
  assert.deepEqual(intents, [{ type: "cancel" }]);

  const escapeIntents = [];
  const escaped = createPiWithdrawalNoticeScreen(
    input(check(list([notice()]))),
    (intent) => escapeIntents.push(intent),
  );
  escaped.handleInput("\x1b");
  assert.deepEqual(escapeIntents, [{ type: "close" }]);
  assert.equal(escaped.stage(), "notice-review");
});

test("replacing a notice requires a fresh notice review", () => {
  const initial = input(check(list([notice()])));
  const screen = createPiWithdrawalNoticeScreen(initial, () => {});
  choose(screen);
  assert.equal(screen.stage(), "belt-review");

  screen.refresh(
    input(
      check(
        list([
          notice({
            reason: "A replacement notice has newer evidence.",
            at: "2026-12-30T09:00:00.000Z",
          }),
        ]),
      ),
    ),
  );
  assert.equal(screen.stage(), "notice-review");
  assert.match(lines(screen, 100), /A replacement notice has newer evidence/);
  assert.doesNotMatch(lines(screen, 100), /Ordinary belt details/);
});
