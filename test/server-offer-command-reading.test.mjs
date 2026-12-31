import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { serverOfferCommandReading } from "../packages/picker/src/server-offer-command-reading.ts";

test("renders ordered executable and argument boundaries, exact package details, HTTPS tools, and blocked entries", () => {
  const plan = {
    present: [],
    offers: [
      {
        server: "local-tools",
        tools: ["find files", "repeat", "repeat"],
        kind: "runs-program",
        package: "npm:@example/pkg@2.4.6",
        version: "2.4.6",
        command: [
          "runner <safe>",
          "--label=two words",
          "repeat",
          "repeat",
          "!@#$%^&*()",
        ],
      },
      {
        server: "remote-tools",
        tools: ["lookup", "search_docs"],
        kind: "contacts-address",
        url: "https://tools.example.test/mcp?mode=read&v=2",
        host: "tools.example.test",
      },
    ],
    blocked: [{ server: "blocked-tools", reason: "bad-address" }],
  };

  const node = serverOfferCommandReading(plan);
  assert.equal(node.tag, "section");
  assert.equal(node.children[0].tag, "h2");
  const html = renderNodes([node]);

  const orderedParts = [
    "Executable: <code>runner &lt;safe&gt;</code>",
    "Argument 1: <code>--label=two words</code>",
    "Argument 2: <code>repeat</code>",
    "Argument 3: <code>repeat</code>",
    "Argument 4: <code>!@#$%^&amp;*()</code>",
  ];
  let previous = -1;
  for (const part of orderedParts) {
    const position = html.indexOf(part);
    assert.ok(position > previous, `expected ordered part: ${part}`);
    previous = position;
  }

  assert.match(html, /Package: <code>npm:@example\/pkg@2\.4\.6<\/code>/);
  assert.match(html, /Version: <code>2\.4\.6<\/code>/);
  const invocation = html.match(/<ol>([\s\S]*?)<\/ol>/)?.[1] ?? "";
  assert.equal((invocation.match(/<code>repeat<\/code>/g) ?? []).length, 2);
  assert.match(html, /<code>find files<\/code>/);
  assert.match(html, /<code>search_docs<\/code>/);
  assert.match(
    html,
    /HTTPS address: <code>https:\/\/tools\.example\.test\/mcp\?mode=read&amp;v=2<\/code>/,
  );
  assert.match(
    html,
    /Blocked servers[\s\S]*blocked-tools: blocked \(bad-address\)/,
  );
  assert.doesNotMatch(html, /remote-tools[\s\S]*?Proposed program invocation/);
  assert.doesNotMatch(html, /<button|type="button"|copy to run/i);
});

test("an HTTPS offer lists its address and affected tools without a local command", () => {
  const html = renderNodes([
    serverOfferCommandReading({
      present: [],
      offers: [
        {
          server: "web",
          tools: ["get page"],
          kind: "contacts-address",
          url: "https://web.example.test/mcp",
          host: "web.example.test",
        },
      ],
      blocked: [],
    }),
  ]);

  assert.match(
    html,
    /HTTPS address: <code>https:\/\/web\.example\.test\/mcp<\/code>/,
  );
  assert.match(html, /<code>get page<\/code>/);
  assert.doesNotMatch(
    html,
    /Executable:|Argument \d+:|program invocation|runs a program/i,
  );
});

test("removes unsafe control characters from rendered offer text", () => {
  const html = renderNodes([
    serverOfferCommandReading({
      present: [],
      offers: [
        {
          server: "safe\u202e-name",
          tools: ["tool\u0007name"],
          kind: "runs-program",
          package: "npm:@scope/pkg@1.0.0",
          version: "1.0.0",
          command: ["run\u0000ner", "<script>&\"'"],
        },
      ],
      blocked: [],
    }),
  ]);

  assert.equal(html.includes("\u202e"), false);
  assert.equal(html.includes("\u0007"), false);
  assert.equal(html.includes("\u0000"), false);
  assert.match(html, /<code>&lt;script&gt;&amp;&quot;&#39;<\/code>/);
});
