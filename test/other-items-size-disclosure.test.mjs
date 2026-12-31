import test from "node:test";
import assert from "node:assert/strict";
import {
  createOtherItemsSizeDisclosure,
  toggleOtherItemsSizeDisclosure,
} from "../packages/picker/src/other-items-size-disclosure.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function textContent(node) {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

function elements(node, tag, found = []) {
  if (typeof node === "string") return found;
  if (node.tag === tag) found.push(node);
  for (const child of node.children) elements(child, tag, found);
  return found;
}

function report(items) {
  return { supported: true, items };
}

test("keeps equal count and known subtotal visible while disclosure toggles", () => {
  const source = report([
    { kind: "tool", name: "known", tokens: 0 },
    { kind: "skill", name: "known", tokens: 120 },
    { kind: "tool", name: "unknown", tokens: null },
  ]);
  const collapsed = createOtherItemsSizeDisclosure(source);
  const expanded = toggleOtherItemsSizeDisclosure(collapsed, "expand");
  const returned = toggleOtherItemsSizeDisclosure(expanded, "collapse");
  const collapsedHtml = renderNodes(collapsed.view.body);
  const expandedHtml = renderNodes(expanded.view.body);
  const returnedHtml = renderNodes(returned.view.body);

  for (const html of [collapsedHtml, expandedHtml, returnedHtml]) {
    assert.match(html, /3 items: about 120 tokens \(estimate\)/);
    assert.match(html, /1 item of unknown size/);
  }
  assert.doesNotMatch(collapsedHtml, /tool unknown: Size not known/);
  assert.match(expandedHtml, /tool unknown: Size not known/);
  assert.doesNotMatch(returnedHtml, /tool unknown: Size not known/);
  assert.equal(collapsed.expanded, false);
  assert.equal(expanded.expanded, true);
  assert.equal(returned.expanded, false);
  assert.deepEqual(
    source.items.map((item) => item.tokens),
    [0, 120, null],
  );
});

test("says how many sizes are missing and distinguishes unsupported from empty", () => {
  const unsupported = createOtherItemsSizeDisclosure({
    supported: false,
    reason: "inventory API unavailable",
  });
  const empty = createOtherItemsSizeDisclosure(report([]));
  assert.match(renderNodes(unsupported.view.body), /does not report them/);
  assert.doesNotMatch(renderNodes(unsupported.view.body), /None reported/);
  assert.match(renderNodes(empty.view.body), /None reported/);
  assert.doesNotMatch(renderNodes(empty.view.body), /does not report them/);

  const unknownOnly = createOtherItemsSizeDisclosure(
    report([
      { kind: "tool", name: "a", tokens: null },
      { kind: "tool", name: "b", tokens: null },
    ]),
  );
  assert.match(renderNodes(unknownOnly.view.body), /2 items: Size not known/);
  assert.match(renderNodes(unknownOnly.view.body), /2 sizes are missing/);
});

test("uses a keyboard native submit button and adds no unload controls", () => {
  const disclosure = createOtherItemsSizeDisclosure(
    report([{ kind: "skill", name: "review", tokens: 50 }]),
  );
  const buttons = elements(disclosure.view.body[0], "button");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].attrs.type, "submit");
  assert.equal(buttons[0].attrs["aria-expanded"], "false");
  assert.match(textContent(buttons[0]), /Show item breakdown/);
  const opened = toggleOtherItemsSizeDisclosure(disclosure, "expand");
  const openButton = elements(opened.view.body[0], "button")[0];
  assert.equal(openButton.attrs["aria-expanded"], "true");
  assert.match(textContent(openButton), /Hide item breakdown/);
  assert.deepEqual(elements(opened.view.body[0], "button").map(textContent), [
    "Hide item breakdown",
  ]);
});

test("preserves every entry and equivalent totals for a large repeated-name fixture", () => {
  const items = Array.from({ length: 500 }, (_, index) => ({
    kind: index % 2 === 0 ? "tool" : "skill",
    name: `repeated-${index % 5}`,
    tokens: index % 17 === 0 ? null : index % 31,
  }));
  const collapsed = createOtherItemsSizeDisclosure(report(items));
  const expanded = toggleOtherItemsSizeDisclosure(collapsed, "expand");
  const summary = collapsed.summary;

  assert.equal(summary.count, 500);
  assert.equal(
    summary.unknownSizes,
    items.filter((item) => item.tokens === null).length,
  );
  assert.equal(
    summary.knownTokens,
    items.reduce((total, item) => total + (item.tokens ?? 0), 0),
  );
  assert.equal(elements(expanded.view.body[0], "li").length, 500);
  assert.match(renderNodes(collapsed.view.body), /500 items: about/);
  assert.match(renderNodes(expanded.view.body), /500 items: about/);
});
