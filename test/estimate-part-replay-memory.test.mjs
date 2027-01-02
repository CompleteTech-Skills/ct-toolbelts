import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function withoutDistances(items) {
  const strip = ({
    charactersUntilNextToken: _charactersUntilNextToken,
    trailingCharactersToRemoveForOneToken:
      _trailingCharactersToRemoveForOneToken,
    ...item
  }) => item;
  return Array.isArray(items) ? items.map(strip) : strip(items);
}

const skillEvent = (text, extra = {}) => ({
  kind: "skill",
  name: "many-parts",
  event: "instructions-read",
  text,
  ...extra,
});

test("part replay retires obsolete bookkeeping and preserves fragment semantics", () => {
  const events = [];
  const check = (expectedText, expectedResidentTokens) => {
    const usage = contextUsage({ events });
    assert.equal(usage.items[0].tokens, estimateItemSize(expectedText));
    assert.equal(usage.items[0].residentTokens, expectedResidentTokens);
  };

  for (let index = 0; index < 12; index += 1) {
    events.push(skillEvent("echo", { part: `part-${index}` }));
  }
  check("echo".repeat(12), undefined);
  events.push(skillEvent("echo", { part: "part-0" }));
  check("echo".repeat(12), undefined);

  events.push(skillEvent("echoecho", { textMode: "current" }));
  check("echoecho", undefined);
  events.push(skillEvent("echo", { part: "part-0", resident: true }));
  check("echoecho", estimateItemSize("echoecho"));

  events.push(skillEvent("z", { textMode: "current" }));
  check("z", estimateItemSize("echoecho"));
  events.push(skillEvent("echo", { part: "part-0" }));
  check("zecho", estimateItemSize("echoecho"));
  events.push(skillEvent("echo", { part: "part-0" }));
  check("zecho", estimateItemSize("echoecho"));
  events.push(skillEvent("echo", { part: "part-1" }));
  check("zechoecho", estimateItemSize("echoecho"));

  events.push(skillEvent("", { textMode: "current" }));
  check("", estimateItemSize("echoecho"));
  events.push(skillEvent("echo", { part: "part-0" }));
  check("echo", estimateItemSize("echoecho"));

  const high = "\ud83d";
  const low = "\ude00";
  events.push(skillEvent(high, { part: "high" }));
  check(`echo${high}`, estimateItemSize("echoecho"));
  events.push(skillEvent(low, { part: "low" }));
  check(`echo${high}${low}`, estimateItemSize("echoecho"));

  events.push(skillEvent("😀", { textMode: "current" }));
  check("😀", estimateItemSize("echoecho"));
  events.push(skillEvent("", { textMode: "current", resident: false }));
  check("", undefined);
  events.push(skillEvent(high, { part: "high" }));
  check(high, undefined);
  events.push(skillEvent(low, { part: "low" }));
  check(`${high}${low}`, undefined);
});

test("reported usage still takes precedence over part replay", () => {
  const reported = [
    {
      kind: "skill",
      name: "reported",
      tokens: 17,
      loaded: true,
      resident: true,
    },
  ];
  const usage = contextUsage({
    reported,
    events: [skillEvent("ignored", { part: "part-0" })],
  });
  assert.equal(usage.basis, "reported");
  assert.deepEqual(withoutDistances(usage.items), reported);
});
