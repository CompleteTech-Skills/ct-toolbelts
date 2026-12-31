import test from "node:test";
import assert from "node:assert/strict";
import {
  SERVER_OFFER_REVIEW_ACTION,
  serverOfferFieldName,
} from "../packages/picker/src/server-offer-details.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { serverOfferRemainderPreview } from "../packages/picker/src/server-offer-remainder-preview.ts";

const fingerprint = `sha256:${"b".repeat(64)}`;

function skill(name, path, commit) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/skills",
    path,
    commit,
  };
}

function server(name, source, toolName) {
  return {
    kind: "tool",
    server: name,
    ...(source === undefined ? {} : { url: source }),
    tools: [{ name: toolName, fingerprint }],
  };
}

function values(...decisions) {
  return {
    action: [SERVER_OFFER_REVIEW_ACTION],
    ...Object.fromEntries(
      decisions.map((decision, index) => [
        serverOfferFieldName(index),
        [decision],
      ]),
    ),
  };
}

const firstCommit = "0123456789abcdef0123456789abcdef01234567";
const secondCommit = "abcdef0123456789abcdef0123456789abcdef01";

test("declining every offered server still previews skills with exact identities", () => {
  const belt = {
    format_version: 1,
    name: "mixed",
    version: "1.0.0",
    items: [
      skill("shared", "skills/first", firstCommit),
      server("one", "https://one.example.test/mcp", "first_tool"),
      skill("shared", "skills/second", secondCommit),
      server("two", "https://two.example.test/mcp", "second_tool"),
    ],
  };
  const result = serverOfferRemainderPreview({
    belt,
    known: [],
    values: values("refuse", "refuse"),
  });

  assert.deepEqual(result.skills, [
    {
      itemIndex: 0,
      name: "shared",
      repo: "github.com/example-org/skills",
      path: "skills/first",
      commit: firstCommit,
    },
    {
      itemIndex: 2,
      name: "shared",
      repo: "github.com/example-org/skills",
      path: "skills/second",
      commit: secondCommit,
    },
  ]);
  assert.equal(result.emptyRemainder, false);
  assert.equal(result.available.length, 0);
  const html = renderPage(result.view);
  assert.match(html, /Skills remaining/);
  assert.match(html, /skills\/first/);
  assert.match(html, /skills\/second/);
  assert.match(html, new RegExp(firstCommit));
  assert.match(html, new RegExp(secondCommit));
  assert.match(html, /No tools remain available/);
  assert.doesNotMatch(html, /Empty remainder/);
});

test("keeps pending offers distinct while showing the skill remainder", () => {
  const result = serverOfferRemainderPreview({
    belt: {
      format_version: 1,
      name: "pending",
      version: "1.0.0",
      items: [
        skill("review", "skills/review", firstCommit),
        server("wait", "https://wait.example.test/mcp", "wait_tool"),
      ],
    },
    known: [],
    values: values(),
  });

  assert.equal(result.pending.length, 1);
  assert.equal(result.skills.length, 1);
  const html = renderPage(result.view);
  assert.match(html, /Skills remaining/);
  assert.match(html, /Waiting for an answer/);
  assert.match(html, /remains pending/);
});

test("shows known server tools alongside skills", () => {
  const result = serverOfferRemainderPreview({
    belt: {
      format_version: 1,
      name: "known",
      version: "1.0.0",
      items: [
        skill("review", "skills/review", firstCommit),
        server("known", undefined, "read_status"),
      ],
    },
    known: [{ server: "known", url: "https://known.example.test/mcp" }],
    values: values(),
  });

  assert.equal(result.available[0].tool, "read_status");
  assert.equal(result.skills[0].path, "skills/review");
});

test("explains addressless servers separately from an empty tool list", () => {
  const result = serverOfferRemainderPreview({
    belt: {
      format_version: 1,
      name: "addressless",
      version: "1.0.0",
      items: [
        skill("review", "skills/review", firstCommit),
        server("missing", undefined, "orphan_tool"),
      ],
    },
    known: [],
    values: values(),
  });

  assert.equal(result.available.length, 0);
  assert.equal(result.excluded[0].reason, "no-address");
  assert.equal(result.emptyRemainder, false);
  const html = renderPage(result.view);
  assert.match(html, /No tools remain available/);
  assert.match(html, /no package or HTTPS address/);
  assert.match(html, /Skills remaining/);
  assert.doesNotMatch(html, /Empty remainder/);
});

test("a tools-only belt can have an empty remainder", () => {
  const result = serverOfferRemainderPreview({
    belt: {
      format_version: 1,
      name: "tools-only",
      version: "1.0.0",
      items: [server("one", "https://one.example.test/mcp", "first_tool")],
    },
    known: [],
    values: values("refuse"),
  });

  assert.equal(result.skills.length, 0);
  assert.equal(result.emptyRemainder, true);
  const html = renderPage(result.view);
  assert.match(html, /No skills remain/);
  assert.match(html, /Empty remainder/);
  assert.match(html, /no belt items to load/);
});

test("cancelling the preview causes no setup or load", () => {
  const belt = {
    format_version: 1,
    name: "cancel",
    version: "1.0.0",
    items: [
      skill("review", "skills/review", firstCommit),
      server("offered", "https://offered.example.test/mcp", "call_tool"),
    ],
  };
  const before = structuredClone(belt);
  const cancelled = serverOfferRemainderPreview({
    belt,
    known: [],
    values: values("add"),
  });

  assert.equal(cancelled.status, "proposed");
  assert.equal(cancelled.needsSetup[0].installed, false);
  assert.equal(
    cancelled.remainder.items.some((item) => item.kind === "tool"),
    false,
  );
  assert.deepEqual(belt, before);
  assert.match(renderPage(cancelled.view), /Preview only/);
  assert.match(renderPage(cancelled.view), /still needs separate setup/);
});
