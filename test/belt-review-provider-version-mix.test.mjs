import assert from "node:assert/strict";
import test from "node:test";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { beltReviewRequest } from "../packages/picker/src/belt-review-rows.ts";
import {
  beltReviewProviderVersionMixSection,
  beltReviewProviderVersionMixView,
} from "../packages/picker/src/belt-review-provider-version-mix.ts";
import { el, renderNodes } from "../packages/picker/src/picker-view.ts";

const repo = "github.com/example/skills";
const first = "a".repeat(39) + "1";
const second = "a".repeat(39) + "2";
const long = "b".repeat(64);

function skill(path, commit, repository = repo) {
  return { kind: "skill", name: "check", repo: repository, path, commit };
}

function fact(
  item,
  outcome = "approval-required",
  provider = "Example",
  flags = [],
) {
  const identity =
    item.kind === "skill"
      ? { kind: "skill", repo: item.repo, path: item.path }
      : { kind: "tool", server: item.server, name: item.tools[0].name };
  return {
    identity,
    version: item.commit ?? item.tools[0].fingerprint,
    provider,
    trust: "Reviewed source",
    flags,
    decision: {
      outcome,
      reason: outcome,
      requiresHumanApproval: !["allowed", "soft-warning"].includes(outcome),
    },
  };
}

function review(...rows) {
  const items = rows.map(([item]) => item);
  const facts = rows.map((args) => fact(...args)).reverse();
  return beltReviewRequest(
    { format_version: 1, name: "checks", version: "1.0.0", items },
    "current",
    facts,
  );
}

test("groups original folders at each full commit and leaves every form field intact", () => {
  const tool = {
    kind: "tool",
    server: "checks",
    package: "npm:checks@1.0.0",
    tools: [{ name: "check", fingerprint: "sha256:" + long }],
  };
  const request = review(
    [
      skill("checks/new", first),
      "approval-required",
      "Example",
      ["one & two", "large"],
    ],
    [tool, "approval-required", "Example", ["tool flag"]],
    [skill("checks/other", second)],
    [skill("checks/old", first), "allowed", "Example", ["prior flag"]],
    [skill("checks/more", first)],
    [skill("unrelated", first, "github.com/example/other")],
  );
  const before = structuredClone(request);
  const choices = [
    el("input", { type: "radio", name: "scope", value: "once" }),
  ];
  const submit = { submitAction: "next-page", submitLabel: "Continue" };
  const base = beltApprovalView(request, choices, new Map(), submit);
  const view = beltReviewProviderVersionMixView(
    request,
    choices,
    new Map(),
    submit,
  );
  const section = beltReviewProviderVersionMixSection(request);
  assert.deepEqual(view, {
    ...base,
    body: [base.body[0], section, ...base.body.slice(1)],
  });
  assert.deepEqual(request, before);
  const html = renderNodes([section]);
  assert.equal(html.split(repo).length, 2);
  assert.equal(html.split(first).length, 2);
  assert.equal(html.split(second).length, 2);
  const [atFirst, atSecond] = html.split(first)[1].split(second);
  assert.match(atFirst, /checks\/new.*?Needs approval.*?one &amp; two, large/);
  assert.match(atFirst, /checks\/old.*?Covered.*?prior flag/);
  assert.match(atFirst, /checks\/more.*?Needs approval/);
  assert.match(atSecond, /checks\/other.*?Needs approval/);
  assert.equal(html.match(/Needs approval/g).length, 3);
  assert.doesNotMatch(
    html,
    /unrelated|tool flag|sha256:|<form|<button|<input|<select|<a /,
  );
  const page = renderNodes(view.body);
  assert.equal(page.match(/name="item"/g).length, 5);
  assert.ok(page.includes(tool.tools[0].fingerprint));
  assert.match(page, /Reviewed source/);
});

test("distinguishes an unknown provider from a publisher named like the fallback", () => {
  const request = review(
    [skill("unknown-a", first), "allowed", null],
    [skill("named-a", first), "approval-required", "Provider not known"],
    [skill("unknown-b", long), "approval-required", null],
    [skill("named-b", second), "approval-required", "Provider not known"],
  );
  const html = renderNodes([beltReviewProviderVersionMixSection(request)]);
  const [named, unknown] = html.split("Provider not known (unknown publisher)");
  assert.match(
    named,
    /Provider not known \(named provider\).*named-a.*named-b/,
  );
  assert.doesNotMatch(named, /unknown-[ab]/);
  assert.match(unknown, /unknown-a.*Covered.*unknown-b.*Needs approval/);
  assert.ok(unknown.includes(long));
  assert.doesNotMatch(unknown, /named-[ab]/);
});

test("a shared provider, repository or name alone cannot create a mix", () => {
  const request = review(
    [skill("a", first)],
    [skill("b", first)],
    [skill("a", second, "github.com/example/another")],
    [skill("c", second), "approval-required", null],
  );
  const row = request.items[0];
  request.items.push(
    { ...row, id: "missing", origin: undefined, version: second },
    {
      ...row,
      id: "wrong",
      origin: { kind: "tool", server: "checks" },
      version: second,
    },
    {
      ...row,
      id: "short",
      origin: { ...row.origin, path: "short" },
      version: second.slice(0, 8),
    },
  );
  assert.equal(beltReviewProviderVersionMixSection(request), null);
  assert.deepEqual(
    beltReviewProviderVersionMixView(request, []),
    beltApprovalView(request, []),
  );
});

test("covered, paused and unresolved rows never become questions on refresh", () => {
  const a = skill(".", first);
  const b = skill("other", second);
  const request = review([a, "soft-warning"], [b, "paused"]);
  const view = beltReviewProviderVersionMixView(request, []);
  assert.match(renderNodes(view.body), /Covered.*Paused/);
  assert.doesNotMatch(
    renderNodes(view.body),
    /Needs approval|approve-belt|name="item"/,
  );
  const belt = {
    format_version: 1,
    name: "checks",
    version: "1.0.0",
    items: [a, b],
  };
  const partial = beltReviewRequest(belt, "current", [fact(a)]);
  assert.equal(beltReviewProviderVersionMixSection(partial), null);
  assert.deepEqual(
    beltReviewProviderVersionMixView(partial, []),
    beltApprovalView(partial, []),
  );
  const unresolved = beltReviewRequest(belt, "current", []);
  const refreshed = beltReviewProviderVersionMixView(unresolved, []);
  const html = renderNodes(refreshed.body);
  assert.match(html, /Unverified.*Unverified/);
  assert.doesNotMatch(html, /Needs approval|approve-belt|name="item"/);
});
