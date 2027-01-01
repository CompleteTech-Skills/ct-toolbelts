import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recipientRecheckProblemFocus } from "../packages/picker/src/recipient-recheck-problem-focus.ts";

const north = {
  kind: "skill",
  name: "audit",
  repo: "github.com/example/north",
  path: "skills/audit",
  commit: "a".repeat(40),
};
const south = { ...north, repo: "github.com/example/south" };
const sibling = { ...north, path: "other/audit" };

function server(name) {
  return {
    kind: "tool",
    server: name,
    tools: ["inspect", "report"].map((tool) => ({
      name: tool,
      fingerprint: `sha256:${"b".repeat(64)}`,
    })),
  };
}

function review(items, access = {}, present = {}) {
  return reviewRecipientAvailability(
    { name: "audit", version: "1.0.0", items },
    {
      repoAccess: (repo) => access[repo] ?? "no-access",
      serverPresent(name) {
        if (present[name] === "unknown") throw new Error("Check unavailable");
        return present[name] ?? false;
      },
    },
  );
}

function forms(view) {
  return view.body
    .filter((node) => node.tag === "form")
    .map((form) =>
      Object.fromEntries(
        form.children
          .filter((node) => node.tag === "input")
          .map(({ attrs }) => [attrs.name, [attrs.value]]),
      ),
    );
}

function focus(previous, current, selection) {
  const before = structuredClone([previous, current, selection]);
  const result = recipientRecheckProblemFocus(previous, current, selection);
  assert.deepEqual([previous, current, selection], before);
  const { view } = result;
  const latest = recipientChoiceView(current);
  assert.equal(view.title, latest.title);
  assert.deepEqual(view.body.slice(1), latest.body);
  assert.ok(view.announcement.endsWith(latest.announcement));
  const detail = renderNodes([view.body[0]]);
  assert.doesNotMatch(detail, /<(form|button|input)\b/);
  return { ...result, detail };
}

test("focus follows the exact folder when namesakes reorder and another reason changes", () => {
  const previous = review([north, south, sibling]);
  const current = review([sibling, north, south], { [south.repo]: "unknown" });
  const result = focus(previous, current, {
    kind: "skill",
    repo: north.repo,
    path: north.path,
  });
  assert.equal(result.status, "still-unavailable");
  assert.equal(result.position, 2);
  assert.equal(result.currentReason, "repo-no-access");
  assert.match(result.detail, /Still unavailable/i);
  assert.match(result.detail, /2 of 3/);
  assert.ok(result.detail.includes(north.repo));
  assert.ok(result.detail.includes(north.path));
  assert.doesNotMatch(result.detail, /south|other\/audit/);
  assert.match(result.view.announcement, /north.*skills\/audit/);
  assert.deepEqual(
    forms(result.view).map((form) => form.choice),
    [["cancel"]],
  );

  const changed = focus(previous, current, south);
  assert.equal(changed.status, "reason-changed");
  assert.equal(changed.previousReason, "repo-no-access");
  assert.equal(changed.currentReason, "repo-not-checked");
  assert.match(changed.detail, /south/);
  assert.match(changed.detail, /not accessible.*could not be checked/is);
});

test("a multi-tool server stays one problem even when another server with the same tools returns", () => {
  const local = server("local");
  const other = server("other");
  const previous = review([other, local]);
  const current = review([local, other], {}, { local: "unknown", other: true });
  const result = focus(previous, current, { kind: "tool", server: "local" });
  assert.equal(result.status, "reason-changed");
  assert.equal(result.previousReason, "server-without-address");
  assert.equal(result.currentReason, "server-presence-not-checked");
  assert.match(result.detail, /local.*inspect.*report/s);
  assert.doesNotMatch(result.detail, /other/);
  assert.match(result.view.announcement, /reason changed/i);
  assert.equal(result.position, 1);
});

test("two simultaneous recoveries identify the selected return and require a fresh choice", () => {
  const local = server("local");
  const keep = server("keep");
  const items = [north, south, local, keep];
  const previous = review(items, {}, { keep: true });
  const current = review(
    items.toReversed(),
    { [south.repo]: "readable" },
    { local: true, keep: true },
  );
  const result = focus(previous, current, south);
  assert.equal(result.status, "cleared");
  assert.equal(result.position, null);
  assert.equal(result.previousReason, "repo-no-access");
  assert.equal(result.currentReason, null);
  assert.match(result.detail, /available again/i);
  assert.ok(result.detail.includes(south.repo));
  assert.doesNotMatch(result.detail, /north|local/);
  const recoveredServer = focus(previous, current, local);
  assert.equal(recoveredServer.status, "cleared");
  assert.match(recoveredServer.detail, /local.*inspect.*report/s);
  assert.doesNotMatch(recoveredServer.detail, /south/);

  const [rest, cancel] = forms(result.view);
  assert.deepEqual(rest.choice, ["load-rest"]);
  assert.deepEqual(readRecipientChoice(rest, current).items, [
    keep,
    local,
    south,
  ]);
  assert.equal(readRecipientChoice(cancel, current).status, "cancelled");
  const [oldRest] = forms(recipientChoiceView(previous));
  const stale = readRecipientChoice(oldRest, current);
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
});

test("a missing selection stays distinct from a namesake becoming available", () => {
  const previous = review([north, south, sibling]);
  const current = review([south, sibling], { [south.repo]: "readable" });
  const result = focus(previous, current, north);
  assert.equal(result.status, "missing");
  assert.equal(result.position, null);
  assert.equal(result.currentReason, null);
  assert.ok(result.detail.includes(north.repo));
  assert.ok(result.detail.includes(north.path));
  assert.match(result.detail, /missing from the current belt/i);
  assert.doesNotMatch(result.detail, /cleared|available again|restored/i);
  assert.match(result.view.announcement, /missing/i);

  const cleared = focus(previous, current, south);
  assert.equal(cleared.status, "cleared");
  assert.equal(cleared.position, null);
  assert.equal(cleared.currentReason, null);
  assert.ok(cleared.detail.includes(south.repo));

  const blocked = focus(previous, current, sibling);
  assert.equal(blocked.status, "still-unavailable");
  assert.equal(blocked.position, 1);
  assert.equal(blocked.currentReason, "repo-no-access");
  assert.match(blocked.detail, /Problem 1 of 1/);

  for (const { view } of [result, cleared, blocked]) {
    const [rest, cancel] = forms(view);
    assert.deepEqual(rest.choice, ["load-rest"]);
    assert.deepEqual(readRecipientChoice(rest, current).items, [south]);
    assert.equal(readRecipientChoice(cancel, current).status, "cancelled");
  }
});

test("a new problem ahead of the selected server counts toward its current position", () => {
  const local = server("local");
  const previous = review([local]);
  const current = review([north, local], {}, { local: "unknown" });
  const result = focus(previous, current, local);
  assert.equal(result.status, "reason-changed");
  assert.equal(result.currentReason, "server-presence-not-checked");
  assert.equal(result.position, 2);
  assert.match(result.detail, /Problem 2 of 2/);
});

test("a replacement server with identical tools cannot clear a missing server", () => {
  const previous = review([server("audit")]);
  const current = review([server("audit-new")], {}, { "audit-new": true });
  const result = focus(previous, current, { kind: "tool", server: "audit" });
  assert.equal(result.status, "missing");
  assert.match(result.detail, /audit.*inspect.*report/s);
  assert.doesNotMatch(result.detail, /audit-new|available again/i);
  assert.match(result.view.announcement, /audit.*missing/i);
});

test("an updated explanation keeps the same reason and the last recovery offers load-all", () => {
  const previous = review([north]);
  const revised = structuredClone(previous);
  revised.availability.unavailable[0].message = "Access is still denied.";
  const result = focus(previous, revised, north);
  assert.equal(result.status, "still-unavailable");
  assert.match(result.detail, /Access is still denied/);
  const current = review([north], { [north.repo]: "readable" });
  const recovered = focus(previous, current, north);
  assert.equal(recovered.status, "cleared");
  assert.deepEqual(
    forms(recovered.view).map((form) => form.choice),
    [["load-all"], ["cancel"]],
  );
});

test("unrelated, ambiguous or previously available selections cannot claim a recovery", () => {
  const previous = review([north, south], { [south.repo]: "readable" });
  const before = structuredClone(previous);
  for (const [current, selection] of [
    [previous, south],
    [previous, sibling],
    [{ ...previous, beltName: "another" }, north],
    [{ ...previous, beltVersion: "2.0.0" }, north],
    [review([north, north]), north],
    [review([north, north], { [north.repo]: "readable" }), north],
    [review([{ ...north, commit: "c".repeat(40) }, south]), north],
  ]) {
    assert.throws(
      () => recipientRecheckProblemFocus(previous, current, selection),
      RangeError,
    );
  }
  assert.deepEqual(previous, before);
});

test("a server with a changed tool fingerprint cannot claim a recovery", () => {
  const local = server("local");
  const changed = server("local");
  changed.tools[1].fingerprint = `sha256:${"c".repeat(64)}`;
  const previous = review([local]);
  const current = review([changed], {}, { local: true });
  assert.throws(
    () => recipientRecheckProblemFocus(previous, current, local),
    RangeError,
  );
});
