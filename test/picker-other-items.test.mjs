import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  otherItemsSection,
  summarizeOtherItems,
  withoutLoaded,
} from "../packages/picker/src/other-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function collectTags(node, found = []) {
  if (typeof node === "string") return found;
  found.push(node.tag.toLowerCase());
  for (const child of node.children) {
    collectTags(child, found);
  }
  return found;
}

function collectAttrs(node, found = []) {
  if (typeof node === "string") return found;
  found.push({ tag: node.tag.toLowerCase(), attrs: node.attrs });
  for (const child of node.children) {
    collectAttrs(child, found);
  }
  return found;
}

test("renders a separate estimate line, plain note, and sorted items", () => {
  const items = [
    { kind: "tool", name: "alpha", tokens: 200 },
    { kind: "skill", name: "zeta", tokens: 500 },
    { kind: "tool", name: "beta", tokens: null },
    { kind: "skill", name: "B-tie", tokens: 200 },
    { kind: "tool", name: "a-tie", tokens: 200 },
  ];
  const section = otherItemsSection({ supported: true, items });
  const html = renderNodes([section]);

  assert.match(html, /<h2>Not loaded by Tool Belts<\/h2>/);
  assert.match(
    html,
    /<p>5 items: about 1100 tokens \(estimate\), plus 1 item of unknown size<\/p>/,
  );
  assert.match(
    html,
    /<p>These use context too\. They do not change the load score, and Tool Belts cannot unload them\.<\/p>/,
  );

  // Largest first, unknown sizes last, ties by name in code-unit order ("B-tie" < "a-tie" < "alpha").
  const listItems = [...html.matchAll(/<li>([^<]*)<\/li>/g)].map((m) => m[1]);
  assert.deepEqual(listItems, [
    "skill zeta: about 500 tokens (estimate)",
    "skill B-tie: about 200 tokens (estimate)",
    "tool a-tie: about 200 tokens (estimate)",
    "tool alpha: about 200 tokens (estimate)",
    "tool beta: Size not known",
  ]);
  // Input array was not reordered.
  assert.equal(items[0].name, "alpha");
});

test("handles unknown sizes without turning null into zero", () => {
  const allUnknown = [
    { kind: "tool", name: "one", tokens: null },
    { kind: "skill", name: "two", tokens: null },
  ];
  assert.deepEqual(summarizeOtherItems(allUnknown), {
    count: 2,
    knownTokens: 0,
    unknownSizes: 2,
  });
  const allUnknownHtml = renderNodes([
    otherItemsSection({ supported: true, items: allUnknown }),
  ]);
  assert.match(allUnknownHtml, /<p>2 items: Size not known<\/p>/);
  assert.doesNotMatch(allUnknownHtml, /about 0 tokens/);

  const mixed = [
    { kind: "tool", name: "known", tokens: 120 },
    { kind: "skill", name: "u1", tokens: null },
    { kind: "tool", name: "u2", tokens: null },
  ];
  assert.deepEqual(summarizeOtherItems(mixed), {
    count: 3,
    knownTokens: 120,
    unknownSizes: 2,
  });
  const mixedHtml = renderNodes([
    otherItemsSection({ supported: true, items: mixed }),
  ]);
  assert.match(
    mixedHtml,
    /<p>3 items: about 120 tokens \(estimate\), plus 2 items of unknown size<\/p>/,
  );
  assert.match(
    mixedHtml,
    /<li>tool known: about 120 tokens \(estimate\)<\/li>/,
  );
  assert.match(mixedHtml, /<li>skill u1: Size not known<\/li>/);
  assert.match(mixedHtml, /<li>tool u2: Size not known<\/li>/);

  const zeroOnly = [{ kind: "tool", name: "empty-tool", tokens: 0 }];
  assert.deepEqual(summarizeOtherItems(zeroOnly), {
    count: 1,
    knownTokens: 0,
    unknownSizes: 0,
  });
  const zeroHtml = renderNodes([
    otherItemsSection({ supported: true, items: zeroOnly }),
  ]);
  assert.match(zeroHtml, /<p>1 item: about 0 tokens \(estimate\)<\/p>/);
});

test("has no button, form, input, checkbox, select, or link at any depth", () => {
  const reports = [
    {
      supported: true,
      items: [
        { kind: "tool", name: "t1", tokens: 100 },
        { kind: "skill", name: "s1", tokens: null },
      ],
    },
    { supported: true, items: [] },
    { supported: false, reason: "agent omits preexisting tools" },
  ];
  const forbiddenTags = new Set(["button", "form", "input", "select", "a"]);

  for (const report of reports) {
    const tree = otherItemsSection(report);
    const tags = collectTags(tree);
    for (const tag of tags) {
      assert.equal(
        forbiddenTags.has(tag),
        false,
        `Forbidden tag found: ${tag}`,
      );
    }
    for (const entry of collectAttrs(tree)) {
      assert.notEqual(entry.attrs.type, "checkbox");
      assert.equal(Object.hasOwn(entry.attrs, "href"), false);
    }
  }
});

test("distinguishes unsupported reports from empty supported reports", () => {
  const unsupported = otherItemsSection({
    supported: false,
    reason: "not exposed by CLI",
  });
  const empty = otherItemsSection({ supported: true, items: [] });

  const unsupportedHtml = renderNodes([unsupported]);
  const emptyHtml = renderNodes([empty]);

  assert.notEqual(unsupportedHtml, emptyHtml);
  assert.match(unsupportedHtml, /This agent does not report them/);
  assert.match(unsupportedHtml, /not exposed by CLI/);
  assert.doesNotMatch(unsupportedHtml, /None reported/);
  assert.match(emptyHtml, /None reported/);
  assert.doesNotMatch(emptyHtml, /This agent does not report them/);
});

test("removes loaded items without mutating input or dropping unsupported reports", () => {
  const unsupported = { supported: false, reason: "no API" };
  assert.deepEqual(
    withoutLoaded(unsupported, [{ kind: "tool", name: "x" }]),
    unsupported,
  );
  assert.equal(
    withoutLoaded(unsupported, [{ kind: "tool", name: "x" }]),
    unsupported,
  );

  const items = [
    { kind: "tool", name: "search", tokens: 300 },
    { kind: "skill", name: "search", tokens: 150 },
    { kind: "tool", name: "lint", tokens: 100 },
  ];
  const report = { supported: true, items };
  const loaded = [{ kind: "tool", name: "search" }];

  const filtered = withoutLoaded(report, loaded);
  assert.deepEqual(filtered, {
    supported: true,
    items: [
      { kind: "skill", name: "search", tokens: 150 },
      { kind: "tool", name: "lint", tokens: 100 },
    ],
  });
  // Input report and items array remain unchanged.
  assert.equal(report.items.length, 3);
  assert.equal(items.length, 3);
});

test("keeps a skill and a tool with the same name apart", () => {
  const report = {
    supported: true,
    items: [
      { kind: "skill", name: "helper", tokens: 80 },
      { kind: "tool", name: "helper", tokens: 120 },
    ],
  };

  const withoutSkill = withoutLoaded(report, [
    { kind: "skill", name: "helper" },
  ]);
  assert.deepEqual(withoutSkill, {
    supported: true,
    items: [{ kind: "tool", name: "helper", tokens: 120 }],
  });

  const withoutTool = withoutLoaded(report, [{ kind: "tool", name: "helper" }]);
  assert.deepEqual(withoutTool, {
    supported: true,
    items: [{ kind: "skill", name: "helper", tokens: 80 }],
  });

  const html = renderNodes([otherItemsSection(report)]);
  assert.match(html, /<li>tool helper: about 120 tokens \(estimate\)<\/li>/);
  assert.match(html, /<li>skill helper: about 80 tokens \(estimate\)<\/li>/);
});

test("escapes hostile names and reasons when rendered by renderNodes", () => {
  const hostile = `<script>alert("x")</script>&'`;
  const itemHtml = renderNodes([
    otherItemsSection({
      supported: true,
      items: [{ kind: "tool", name: hostile, tokens: 42 }],
    }),
  ]);
  assert.doesNotMatch(itemHtml, /<script>/);
  assert.match(
    itemHtml,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/,
  );

  const reasonHtml = renderNodes([
    otherItemsSection({ supported: false, reason: hostile }),
  ]);
  assert.doesNotMatch(reasonHtml, /<script>/);
  assert.match(
    reasonHtml,
    /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;&amp;&#39;/,
  );
});

test("refuses invalid token sizes with RangeError", () => {
  for (const bad of [
    -1,
    -0.1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    "10",
  ]) {
    const items = [{ kind: "tool", name: "bad", tokens: bad }];
    assert.throws(() => summarizeOtherItems(items), RangeError);
    assert.throws(
      () => withoutLoaded({ supported: true, items }, []),
      RangeError,
    );
    assert.throws(
      () => otherItemsSection({ supported: true, items }),
      RangeError,
    );
  }
});

test("does not import the load-score module or export LoadItem-shaped values", async () => {
  const source = await readFile(
    new URL("../packages/picker/src/other-items.ts", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /load-score/);
  assert.doesNotMatch(source, /LoadItem/);
});
