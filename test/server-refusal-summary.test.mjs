import assert from "node:assert/strict";
import test from "node:test";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { buildServerRefusalRemainder } from "../packages/core/src/server-refusal-remainder.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { serverRefusalSummaryView } from "../packages/picker/src/server-refusal-summary.ts";

function skill(folder, digit) {
  return {
    kind: "skill",
    name: "review",
    repo: "github.com/example-org/skills",
    path: `skills/${folder}`,
    commit: digit.repeat(40),
  };
}

function server(name, origin, ...tools) {
  return {
    kind: "tool",
    server: name,
    ...origin,
    tools: tools.map((name) => ({
      name,
      fingerprint: `sha256:${"a".repeat(64)}`,
    })),
  };
}

function belt(items) {
  return { format_version: 1, name: "mixed", version: "1.0.0", items };
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function groups(view) {
  return view.body
    .filter((node) => node.tag === "section")
    .map((section) => {
      const [heading, content] = section.children;
      assert.equal(heading.tag, "h2");
      return [
        text(heading),
        content.tag === "ul" ? content.children.map(text) : text(content),
      ];
    });
}

test("a mixed import keeps every tool with its own server and reason", async () => {
  const first = skill("first", "a");
  const second = skill("second", "b");
  const origin = { package: "npm:sample-tools@1.2.3" };
  const remote = { url: "https://tools.example.test/mcp" };
  const source = belt([
    first,
    server("declined", origin, "search", "edit"),
    server("known", origin, "search", "list"),
    server("missing", {}, "search"),
    server("waiting", remote, "search", "inspect"),
    second,
    server("local", {}, "search"),
    server("proposed", origin, "search", "export"),
    server("conflict", remote, "search"),
  ]);
  const preview = await previewImport(
    { kind: "file", path: "mixed.json" },
    {
      openFile: async () => ({
        isFile: true,
        chunks: (async function* () {
          yield new TextEncoder().encode(JSON.stringify(source));
        })(),
      }),
      fetch: () => assert.fail("A file preview must stay offline"),
    },
  );
  assert.equal(preview.status, "preview");
  const result = buildServerRefusalRemainder({
    belt: preview.belt,
    known: [
      { server: "known", ...origin },
      { server: "local" },
      { server: "conflict", ...origin },
    ],
    answers: { declined: "refuse", proposed: "add" },
  });
  const before = structuredClone(result);
  const view = serverRefusalSummaryView(result);
  assert.deepEqual(groups(view), [
    [
      "Preserved skills",
      [first, second].map(
        (item) => `review — ${item.repo}/${item.path} at ${item.commit}`,
      ),
    ],
    [
      "Available tools",
      ["search on known", "list on known", "search on local"],
    ],
    [
      "Excluded tools",
      [
        "Excluded server declined (tools search, edit) because the offer was refused.",
        "Excluded server missing (tool search) because no package or HTTPS address was provided.",
        "Excluded server conflict (tool search) because another server already uses this name with a different address.",
      ],
    ],
    [
      "Unanswered offers",
      [
        "Server waiting (tools search, inspect) has no answer yet and remains pending.",
      ],
    ],
    [
      "Servers awaiting setup",
      [
        "Server proposed (tools search, export) was marked to add, but still needs separate setup and is not installed yet.",
      ],
    ],
  ]);
  assert.equal(
    view.announcement,
    "Preview. 2 skills preserved, 3 tools available, 4 tools excluded, 1 unanswered offer, 1 server awaiting setup.",
  );
  const page = renderPage(view);
  assert.ok(
    page.includes(
      `aria-live="polite" aria-atomic="true">${view.announcement}</div>`,
    ),
  );
  assert.doesNotMatch(
    page,
    /<(?:form|input|button|select|a)\b|sample-tools|tools\.example\.test|\bnpx\b/,
  );
  assert.deepEqual(result, before);
});

test("an empty preview still explains refusals, unanswered offers and pending setup", () => {
  const origin = { package: "npm:sample-tools@1.2.3" };
  const result = buildServerRefusalRemainder({
    belt: belt([
      server("declined", origin, "read"),
      server("waiting", origin, "read"),
      server("proposed", origin, "read"),
    ]),
    known: [],
    answers: { declined: "refuse", waiting: "unanswered", proposed: "add" },
  });
  const { main, announcement } = renderUpdate(serverRefusalSummaryView(result));
  assert.match(main, /No skills or tools remain in this preview\./);
  assert.match(main, /declined .*refused/);
  assert.match(main, /waiting .*remains pending/);
  assert.match(main, /proposed .*not installed yet/);
  assert.equal(
    announcement,
    "No skills or tools remain in this preview. 1 tool excluded, 1 unanswered offer, 1 server awaiting setup.",
  );
});

test("a preserved skill alone keeps the remainder nonempty after every refusal", () => {
  const result = buildServerRefusalRemainder({
    belt: belt([
      server("remote", { url: "https://example.test" }, "read"),
      skill("only", "a"),
    ]),
    known: [],
    answers: { remote: "refuse" },
  });
  const { main, announcement } = renderUpdate(serverRefusalSummaryView(result));
  assert.match(main, /skills\/only/);
  assert.match(main, /No tools are available/);
  assert.doesNotMatch(main, /No skills or tools remain/);
  assert.equal(
    announcement,
    "Preview. 1 skill preserved, 0 tools available, 1 tool excluded, 0 unanswered offers, 0 servers awaiting setup.",
  );
});

test("a known tool remains available when a different server has an invalid address", () => {
  const result = buildServerRefusalRemainder({
    belt: belt([
      server("invalid", { package: "npm:sample-tools@latest" }, "read"),
      server("local", {}, "read"),
    ]),
    known: [{ server: "local" }],
  });
  const view = serverRefusalSummaryView(result);
  assert.deepEqual(groups(view), [
    ["Preserved skills", "No skills remain."],
    ["Available tools", ["read on local"]],
    [
      "Excluded tools",
      [
        "Excluded server invalid (tool read) because the supplied package or HTTPS address is invalid or ambiguous.",
      ],
    ],
    ["Unanswered offers", "No offers are unanswered."],
    ["Servers awaiting setup", "No servers need setup."],
  ]);
  assert.equal(
    view.announcement,
    "Preview. 0 skills preserved, 1 tool available, 1 tool excluded, 0 unanswered offers, 0 servers awaiting setup.",
  );
});
