import assert from "node:assert/strict";
import test from "node:test";
import { summarizeOtherItems } from "../packages/picker/src/other-items.ts";
import {
  otherItemsSizeBandsSection,
  summarizeOtherItemsSizeBands,
} from "../packages/picker/src/other-items-size-bands.ts";
import { filterOtherItems } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function checkBands(report, tools, skills) {
  const bands = summarizeOtherItemsSizeBands(report);
  const total = summarizeOtherItems(report.items);
  assert.deepEqual(bands, { supported: true, tools, skills, total });
  for (const field of ["count", "knownTokens", "unknownSizes"]) {
    assert.equal(bands.tools[field] + bands.skills[field], total[field], field);
  }
  return bands;
}

function render(bands) {
  const html = renderNodes([otherItemsSizeBandsSection(bands)]);
  assert.doesNotMatch(html, /<(?:button|form|input|select|a)\b/i);
  return html;
}

test("counts every remaining occurrence by kind after the picker filters membership", () => {
  const report = filterOtherItems(
    {
      supported: true,
      items: [
        { kind: "skill", name: "active", tokens: 100 },
        { kind: "tool", name: "retained", tokens: 200 },
        { kind: "tool", name: "shared", tokens: 8 },
        { kind: "skill", name: "shared", tokens: 5 },
        { kind: "tool", name: "shared", tokens: 4 },
        { kind: "tool", name: "active", tokens: null },
        { kind: "skill", name: "retained", tokens: null },
      ],
    },
    {
      loaded: [{ id: "a", kind: "skill", name: "active", tokens: 100 }],
      staying: [{ id: "b", kind: "tool", name: "retained", tokens: 200 }],
    },
  );
  report.items.forEach(Object.freeze);
  Object.freeze(report.items);
  const bands = checkBands(
    Object.freeze(report),
    { count: 3, knownTokens: 12, unknownSizes: 1 },
    { count: 2, knownTokens: 5, unknownSizes: 1 },
  );
  const html = render(bands);
  assert.match(
    html,
    /Tools — 3 items, 12 estimated tokens plus 1 unknown size/,
  );
  assert.match(
    html,
    /Skills — 2 items, 5 estimated tokens plus 1 unknown size/,
  );
  assert.doesNotMatch(html, /shared|active|retained/);
});

test("distinguishes a measured zero from an entirely unknown group", () => {
  const bands = checkBands(
    {
      supported: true,
      items: [
        { kind: "tool", name: "zero", tokens: 0 },
        { kind: "skill", name: "first", tokens: null },
        { kind: "skill", name: "second", tokens: null },
      ],
    },
    { count: 1, knownTokens: 0, unknownSizes: 0 },
    { count: 2, knownTokens: 0, unknownSizes: 2 },
  );
  const html = render(bands);
  assert.match(html, /Tools — 1 item, 0 estimated tokens, 0 unknown sizes/);
  assert.match(html, /Skills — 2 items, 2 unknown sizes/);
  assert.equal(html.match(/0 estimated tokens/g)?.length, 1);
});

const empty = { count: 0, knownTokens: 0, unknownSizes: 0 };

test("refresh drops the previous kind and its subtotal without changing the earlier view", () => {
  const skill = { kind: "skill", name: "same", tokens: 1 };
  const tool = { kind: "tool", name: "same", tokens: 90 };
  const skills = { count: 1, knownTokens: 1, unknownSizes: 0 };
  const before = checkBands(
    { supported: true, items: [skill, tool] },
    { count: 1, knownTokens: 90, unknownSizes: 0 },
    skills,
  );
  const after = checkBands({ supported: true, items: [skill] }, empty, skills);
  const html = render(after);
  assert.match(html, /Tools — none reported/);
  assert.match(html, /Skills — 1 item, 1 estimated token, 0 unknown sizes/);
  assert.doesNotMatch(html, /90/);
  assert.match(render(before), /Tools — 1 item, 90 estimated tokens/);
});

test("unsupported reporting preserves its reason as text and differs from an empty report", () => {
  const report = { supported: false, reason: "Missing <inventory>" };
  const bands = summarizeOtherItemsSizeBands(report);
  assert.deepEqual(bands, report);
  const unavailable = render(bands);
  assert.match(unavailable, /Missing &lt;inventory&gt;/);
  assert.doesNotMatch(unavailable, /none reported|estimated tokens/i);

  const html = render(checkBands({ supported: true, items: [] }, empty, empty));
  assert.match(html, /Tools — none reported/);
  assert.match(html, /Skills — none reported/);
  assert.doesNotMatch(html, /unavailable|estimated tokens/i);
});

test("uses the existing size validation for either kind", () => {
  for (const kind of ["tool", "skill"]) {
    for (const tokens of [-1, Infinity, NaN]) {
      assert.throws(
        () =>
          summarizeOtherItemsSizeBands({
            supported: true,
            items: [{ kind, name: "invalid", tokens }],
          }),
        RangeError,
      );
    }
  }
});
