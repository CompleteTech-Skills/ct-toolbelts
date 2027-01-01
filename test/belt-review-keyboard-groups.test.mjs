import assert from "node:assert/strict";
import test from "node:test";
import { createBeltReviewKeyboardGroups } from "../packages/adapters/pi/src/belt-review-keyboard-groups.ts";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { summarizeBeltReviewRequest } from "../packages/picker/src/belt-review-progress.ts";
import { beltReviewProviderEvidence } from "../packages/picker/src/belt-review-provider-evidence.ts";

const up = "\x1b[A",
  down = "\x1b[B",
  left = "\x1b[D",
  right = "\x1b[C";
const enter = "\r",
  esc = "\x1b",
  home = "\x1b[H",
  end = "\x1b[F";
const longVersion = "sha256:" + "abcdef01".repeat(32);

function item(id, provider, outcome, changes = {}) {
  return {
    id,
    provider,
    kind: "tool",
    name: "search",
    version: "1.0",
    trust: "Community",
    flags: [],
    origin: { kind: "tool", server: id },
    decision: {
      outcome,
      reason: `reason for ${id}`,
      requiresHumanApproval: !["allowed", "soft-warning"].includes(outcome),
    },
    ...changes,
  };
}

function request(items, requestId = "r1") {
  return { requestId, belt: "Research", items };
}

function mixed() {
  return request([
    item("missing", null, "unverified", { origin: undefined }),
    item("two", "Alpha", "approval-required", {
      version: longVersion,
      flags: ["network", "changed"],
    }),
    item("old", "Alpha", "allowed"),
    item("unknown", null, "approval-required"),
    item("paused", "Beta", "paused", { flags: ["scan paused"] }),
    item("one", "Alpha", "approval-required", { version: longVersion }),
    item("named", "Provider not known", "approval-required", {
      kind: "skill",
      version: "d".repeat(40),
      origin: {
        kind: "skill",
        repo: "github.com/example/research",
        path: "skills/search",
      },
    }),
    item("changed", "Beta", "soft-warning"),
  ]);
}

function open(input) {
  const intents = [];
  const screen = createBeltReviewKeyboardGroups(input, (intent) =>
    intents.push(intent),
  );
  const press = (...keys) => keys.forEach((key) => screen.handleInput(key));
  const text = () => screen.render(160).join("\n");
  const focus = () => screen.view().focusRowId;
  return { screen, intents, press, text, focus };
}

function comparePage(screen, input) {
  const view = screen.view();
  const page = beltApprovalView(input, []);
  const submitted = page.body
    .filter((node) => node.tag === "form")
    .flatMap((form) => form.children)
    .filter((node) => node.attrs?.name === "item")
    .map((node) => JSON.parse(node.attrs.value));
  const questions = view.rows.filter((row) => row.section === "ask");
  assert.deepEqual(
    questions.map((row) => [row.id.slice("item:".length), row.version]),
    submitted,
  );
  const progress = summarizeBeltReviewRequest(input);
  const evidence = beltReviewProviderEvidence(input);
  const headers = view.rows.filter((row) => row.section === "provider");
  assert.deepEqual(
    headers.map((row) => row.text),
    progress.providers.map((group) => group.label),
  );
  for (const [index, group] of progress.providers.entries()) {
    const header = headers[index];
    assert.equal(
      header.detail,
      `Total: ${group.total} | Questions: ${group.needsDecision} | Covered: ${group.covered} | Blocked: ${group.blocked}`,
    );
    const start = view.rows.indexOf(header) + 1;
    const rows = view.rows.slice(start, start + group.total);
    const source = evidence.providers[index];
    const members = [
      ...source.repositories.flatMap((repo) =>
        repo.folders.flatMap((folder) => folder.skills),
      ),
      ...source.servers.flatMap((server) => server.tools),
      ...source.unknownOrigins,
    ];
    const sections = {
      "approval-required": "ask",
      "soft-warning": "covered",
      allowed: "covered",
      paused: "blocked",
      unverified: "blocked",
    };
    assert.deepEqual(
      rows.map((row) => [row.id, row.version, row.section]).sort(),
      members
        .map(({ id, version, outcome }) => [
          `item:${id}`,
          version,
          sections[outcome],
        ])
        .sort(),
    );
    assert.deepEqual(
      rows.map((row) => row.section),
      [
        ...Array(group.needsDecision).fill("ask"),
        ...Array(group.covered).fill("covered"),
        ...Array(group.blocked).fill("blocked"),
      ],
    );
  }
  assert.equal(view.rows.length, input.items.length + headers.length);
  assert.deepEqual(view.actions, []);
  assert.ok(view.rows.every((row) => !row.selected));
}

test("one read-only review matches page totals, providers and item versions across all outcomes", () => {
  const input = mixed();
  const { screen, text, focus } = open(input);
  comparePage(screen, input);
  assert.equal(focus(), "item:one");
  assert.match(text(), /Total: 8 \| Questions: 4 \| Covered: 2 \| Blocked: 2/);
  assert.match(text(), /Provider not known \(named provider\)/);
  assert.match(text(), /Provider not known \(unknown publisher\)/);
  assert.match(text(), /soft-warning: reason for changed/);
  assert.match(text(), /paused: reason for paused/);
  assert.match(text(), /unverified: reason for missing/);
  assert.doesNotMatch(text(), /toggle|confirm|run action/i);
});

test("arrows and Tab skip headers, respect boundaries and reach providers without questions", () => {
  const { press, text, intents, focus } = open(mixed());
  press(up, left, " ", "yes", "approve\r", "\x1b[200~\r\x1b[201~");
  assert.deepEqual(intents, []);
  press(down, right);
  assert.equal(focus(), "item:changed");
  press(down, enter);
  assert.match(text(), /Row details · item:paused/);
  assert.match(text(), /Blocked.*paused/s);
  assert.match(text(), /scan paused/);
  press(" ", "\t", enter, esc);
  assert.equal(focus(), "item:paused");
  press("\t", enter);
  assert.match(text(), /github.com\/example\/research/);
  assert.match(text(), /skills\/search/);
  press(esc, right, right);
  assert.equal(focus(), "item:unknown");
  press(end, down, enter);
  assert.match(text(), /origin not provided/i);
  press(esc, "\x1b[Z");
  assert.equal(focus(), "item:named");
  press(home, esc);
  assert.deepEqual(intents.at(-1), { type: "return", requestId: "r1" });
  assert.ok(intents.slice(0, -1).every((intent) => intent.type === "navigate"));
});

test("the detail reader pages through the exact namesake and returns to its row", () => {
  const { screen, press, text, intents, focus } = open(mixed());
  press(down, enter);
  const pages = [];
  for (let i = 0; i < 6; i++) {
    const lines = screen.render(30);
    assert.ok(lines.every((line) => line.length <= 30));
    pages.push(
      ...lines
        .filter((line) => line.startsWith("  "))
        .map((line) => line.slice(2)),
    );
    press("\x1b[6~");
  }
  const details = pages.join("");
  assert.ok(details.includes(longVersion));
  assert.match(
    details,
    /Trust: Community.*Flags: network, changed.*Server: two/,
  );
  assert.doesNotMatch(details, /Server: one/);
  press(home);
  assert.match(text(), /Row details · item:two/);
  press(esc);
  assert.equal(focus(), "item:two");
  assert.match(text(), /^> .*tool: search/m);
  assert.deepEqual(
    intents,
    ["review", "details", "review"].map((mode) => ({
      type: "navigate",
      requestId: "r1",
      rowId: "item:two",
      mode,
    })),
  );
});

test("no questions leaves covered and blocked details available, including after an empty list", () => {
  const { screen, press, text, intents, focus } = open(request([]));
  press(enter, up, down, left, right, end, home);
  assert.deepEqual(intents, []);
  assert.equal(focus(), undefined);
  assert.match(text(), /No items/);
  const input = request(
    mixed().items.filter((i) => i.decision.outcome !== "approval-required"),
    "r2",
  );
  screen.refresh(input);
  comparePage(screen, input);
  assert.match(text(), /No outstanding questions/);
  press(enter);
  assert.match(text(), /Covered/);
  assert.match(text(), /Server: old/);
  press(esc, right, enter);
  assert.match(text(), /soft-warning: reason for changed/);
  screen.refresh(request([], "r3"));
  assert.match(text(), /No items/);
  assert.doesNotMatch(text(), /changed/);
  press(esc);
  assert.deepEqual(intents.at(-1), { type: "return", requestId: "r3" });
});

test("refresh follows identity through regrouping and changes, never a removed namesake", () => {
  const { screen, press, text, focus, intents } = open(mixed());
  press(down, enter, end);
  const next = request(
    [
      item("two", "Zeta", "paused", { version: "2.0", trust: "New trust" }),
      item("one", "Zeta", "approval-required"),
      item("new", "A", "approval-required"),
    ],
    "r2",
  );
  screen.refresh(next);
  comparePage(screen, next);
  assert.match(text(), /Zeta/);
  assert.match(text(), /Blocked.*paused: reason for two/s);
  assert.match(text(), /Version: 2.0.*Trust: New trust/s);
  press(esc);
  assert.equal(focus(), "item:two");
  assert.equal(intents.at(-1).requestId, "r2");
  press(enter);
  const remaining = request(next.items.slice(1), "r3");
  screen.refresh(remaining);
  comparePage(screen, remaining);
  assert.doesNotMatch(text(), /Row details|Server: two/);
  assert.equal(focus(), "item:one");
  press(enter);
  assert.match(text(), /Server: one/);
  screen.refresh(request([item("new", "A", "allowed")], "r4"));
  assert.equal(focus(), "item:new");
  assert.match(text(), /No outstanding questions/);
});

test("duplicate ids fail atomically and input or view mutations cannot alter inspection", () => {
  const bad = request([
    item("a", null, "allowed"),
    item("a", "named", "paused"),
  ]);
  assert.throws(() => open(bad), /duplicate/i);
  const input = request([item("a", "Alpha", "approval-required")]);
  const { screen, press, text, intents } = open(input);
  input.items[0].flags.push("edited");
  input.items[0].origin.server = "edited";
  input.items[0].decision.outcome = "paused";
  screen.view().rows[1].detail = "edited";
  press(enter);
  const before = text();
  assert.doesNotMatch(before, /edited|paused/);
  assert.throws(() => screen.refresh(bad), /duplicate/i);
  assert.equal(text(), before);
  assert.equal(intents.length, 1);
});

test("narrow list and reader treat terminal controls as display data", () => {
  const { screen, press } = open(
    request([
      item("id", "A\u202eB", "allowed", {
        name: "query\nname",
        trust: "known\tvalue",
      }),
    ]),
  );
  for (const key of ["", enter]) {
    press(key);
    const lines = screen.render(18);
    assert.ok(lines.every((line) => line.length <= 18));
    assert.doesNotMatch(lines.join(""), /[\p{Cc}\u202e]/u);
  }
});

test("a newly covered question stays readable but disappears from the question count", () => {
  const old = item("old", "Alpha", "allowed");
  const { screen, press, text, focus } = open(
    request([old, item("latest", "Beta", "approval-required")]),
  );
  assert.equal(focus(), "item:latest");
  assert.match(text(), /Questions: 1/);
  press(left);
  assert.equal(focus(), "item:old");
  press(right, enter);
  const updated = request([old, item("latest", "Beta", "allowed")], "r2");
  screen.refresh(updated);
  comparePage(screen, updated);
  assert.match(text(), /Row details · item:latest/);
  assert.match(text(), /Covered/);
  press(esc);
  assert.equal(focus(), "item:latest");
  assert.doesNotMatch(text(), /Needs approval/);
  assert.match(text(), /No outstanding questions/);
});

test("the overview keeps short fields together and wraps wide names by terminal columns", () => {
  const { screen } = open(
    request([
      item("east", "Alpha", "approval-required", { name: "界".repeat(12) }),
    ]),
  );
  const lines = screen.render(40);
  assert.ok(lines.some((line) => line.includes("Trust: Community")));
  assert.ok(lines.some((line) => line.includes("Enter: details")));
  for (const line of lines) {
    assert.ok(line.replaceAll("界", "xx").length <= 40, line);
  }
});
