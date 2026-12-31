import test from "node:test";
import assert from "node:assert/strict";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { recipientSurvivorReviewView } from "../packages/picker/src/recipient-survivor-review.ts";

const skill = (name, repo, path) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "0123456789abcdef0123456789abcdef01234567",
});
const tool = (server, names, packageAddress) => ({
  kind: "tool",
  server,
  ...(packageAddress ? { package: packageAddress } : {}),
  tools: names.map((name) => ({
    name,
    fingerprint:
      "sha256:1111111111111111111111111111111111111111111111111111111111111111",
  })),
});
const belt = (items) => ({
  name: "sample-belt",
  version: "1.2.3",
  description: "Original description covers every original member.",
  items,
});
const facts = (repoAccess = () => "readable", serverPresent = () => true) => ({
  repoAccess,
  serverPresent,
});
const htmlFor = (value, recipientFacts) =>
  renderPage(recipientSurvivorReviewView(value, recipientFacts));
const retainedCell = (html) => html.match(/<td>([\s\S]*?)<\/td>/)?.[1] ?? "";
const omittedCell = (html) =>
  html.match(/<td>[\s\S]*?<\/td>\s*<td>([\s\S]*?)<\/td>/)?.[1] ?? "";

test("same skill names in different repositories keep distinct membership and original order", () => {
  const items = [
    skill("shared-name", "github.com/a/skills", "skills/one"),
    skill("middle", "github.com/c/skills", "skills/middle"),
    skill("shared-name", "github.com/b/skills", "skills/two"),
  ];
  const html = htmlFor(
    belt(items),
    facts((repo) =>
      repo === "github.com/b/skills" ? "no-access" : "readable",
    ),
  );

  const retained = retainedCell(html);
  const omitted = omittedCell(html);
  assert.ok(
    retained.indexOf("github.com/a/skills/skills/one") <
      retained.indexOf("github.com/c/skills/skills/middle"),
  );
  assert.ok(retained.includes("github.com/a/skills/skills/one"));
  assert.ok(!retained.includes("github.com/b/skills/skills/two"));
  assert.ok(omitted.includes("github.com/b/skills/skills/two"));
  assert.ok(omitted.includes("Repository not accessible"));
});

test("multi-tool servers show each retained and omitted tool with its server and reason", () => {
  const items = [
    tool("available-db", ["query", "tables"], "npm:@example/db@1.0.0"),
    tool("missing-local", ["read", "write"]),
  ];
  const html = htmlFor(
    belt(items),
    facts(
      () => "readable",
      (server) => server !== "missing-local",
    ),
  );
  const retained = retainedCell(html);
  const omitted = omittedCell(html);

  assert.ok(retained.includes("available-db / query"));
  assert.ok(retained.includes("available-db / tables"));
  assert.ok(omitted.includes("missing-local / read"));
  assert.ok(omitted.includes("missing-local / write"));
  assert.ok(omitted.includes("Local server not present and has no address"));
});

test("unknown access is omitted with a distinct explanation", () => {
  const html = htmlFor(
    belt([
      skill("uncertain", "github.com/example/uncertain", "nested/uncertain"),
    ]),
    facts(() => "unknown"),
  );
  assert.ok(
    omittedCell(html).includes("Repository access could not be checked"),
  );
  assert.ok(
    omittedCell(html).includes(
      "Repository access could not be checked: github.com/example/uncertain.",
    ),
  );
  assert.match(html, /Retained \(0\)/);
});

test("retained display matches chooseItems load-rest output", () => {
  const items = [
    skill("first", "github.com/a/skills", "skills/first"),
    tool("missing", ["skip"]),
    tool("remote", ["search", "fetch"], "npm:@example/remote@2.0.0"),
    skill("last", "github.com/b/skills", "skills/last"),
  ];
  const recipientFacts = facts(
    (repo) => (repo.includes("/a/") ? "no-access" : "readable"),
    () => false,
  );
  const availability = checkAvailability(items, recipientFacts);
  const selected = chooseItems(availability, "load-rest");
  assert.equal(selected.status, "continue");
  const html = htmlFor(belt(items), recipientFacts);
  const retained = retainedCell(html);
  const expected = selected.items.flatMap((item) =>
    item.kind === "skill"
      ? [`${item.repo}/${item.path}`]
      : item.tools.map((entry) => `${item.server} / ${entry.name}`),
  );
  for (const member of expected) assert.ok(retained.includes(member), member);
  assert.equal((retained.match(/<li>/g) ?? []).length, expected.length);
});

test("fully available belt keeps all members and describes the original whole", () => {
  const html = htmlFor(
    belt([
      skill("open", "github.com/a/open", "skills/open"),
      tool("remote", ["call"], "npm:@example/tool@1.0.0"),
    ]),
    facts(),
  );
  assert.match(
    html,
    /Original belt description: Original description covers every original member\./,
  );
  assert.match(html, /Remaining capabilities have not been verified\./);
  assert.match(html, /Retained \(2\)/);
  assert.match(html, /Omitted \(0\)/);
  assert.match(html, /remote \/ call/);
});

test("no remaining items displays an explicit empty retained column", () => {
  const html = htmlFor(
    belt([
      skill("private", "github.com/a/private", "skills/private"),
      tool("gone", ["one", "two"]),
    ]),
    facts(
      () => "no-access",
      () => false,
    ),
  );
  assert.match(html, /Retained \(0\)/);
  assert.match(html, /Omitted \(3\)/);
  assert.match(retainedCell(html), /None/);
  assert.ok(omittedCell(html).includes("github.com/a/private/skills/private"));
  assert.ok(omittedCell(html).includes("gone / one"));
  assert.ok(omittedCell(html).includes("gone / two"));
});
