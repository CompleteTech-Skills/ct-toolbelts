import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  pickerBeltFreshnessNotice,
  pickerBeltFreshnessView,
} from "../packages/picker/src/picker-belt-freshness.ts";

const fresh = {
  status: "saved",
  fetchedAt: "2026-12-30T12:00:00.000Z",
  skipped: 0,
  entryCount: 4,
};
const unavailableRecord = {
  kind: "record",
  id: "private-id",
  origin: "saved",
  name: "/private/local/folder/name",
  reason: "unreadable at /private/local/folder/name",
};
const unavailableLibrary = { kind: "library", name: "/private/library" };

function preview() {
  return [
    {
      tag: "section",
      attrs: { id: "selection-preview" },
      children: [
        "1 selected result: 1 skill, 0 tools. Score: ",
        { tag: "strong", attrs: {}, children: ["42"] },
      ],
    },
  ];
}

test("fresh saved data has no notice and leaves the selection preview intact", () => {
  const selection = preview();
  const composed = pickerBeltFreshnessView(
    { publicData: fresh, unreadable: [] },
    selection,
  );
  assert.deepEqual(composed, selection);
  assert.notEqual(composed, selection);
  assert.equal(renderNodes(composed), renderNodes(selection));
});

test("stale empty public fallback reports timestamp while single item picks and score remain", () => {
  const selection = preview();
  const composed = pickerBeltFreshnessView(
    {
      publicData: {
        status: "stale",
        fetchedAt: "2026-12-28T09:10:11.000Z",
        skipped: 2,
        entryCount: 0,
      },
      unreadable: [],
    },
    selection,
  );
  const html = renderNodes(composed);
  assert.match(html, /Public belt list is stale/);
  assert.match(html, /2026-12-28T09:10:11\.000Z/);
  assert.match(html, /2 public entries were skipped/);
  assert.match(html, /selection-preview/);
  assert.match(
    html,
    /1 selected result: 1 skill, 0 tools\. Score: <strong>42<\/strong>/,
  );
  assert.deepEqual(composed.at(-1), selection[0]);
});

test("unavailable public data and unreadable local counts expose no paths or reasons", () => {
  const notice = pickerBeltFreshnessNotice({
    publicData: {
      status: "unavailable",
      reason: "failed reading /private/cache/index.json",
    },
    unreadable: [unavailableRecord, unavailableLibrary],
  });
  const html = renderNodes([notice]);
  assert.match(html, /Public belt list is unavailable/);
  assert.match(html, /1 local record is unavailable/);
  assert.match(html, /1 local library is unavailable/);
  assert.doesNotMatch(html, /private|unreadable at/);
});

test("a successful refresh clears stale and unavailable notices", () => {
  const stale = pickerBeltFreshnessNotice({
    publicData: {
      status: "stale",
      fetchedAt: "2026-12-28T09:10:11.000Z",
      skipped: 1,
      entryCount: 0,
    },
    unreadable: [unavailableRecord],
  });
  assert.ok(stale);
  assert.equal(
    pickerBeltFreshnessNotice({
      publicData: {
        status: "download",
        fetchedAt: "2026-12-31T08:00:00.000Z",
        skipped: 0,
        entryCount: 3,
      },
      unreadable: [],
    }),
    null,
  );
});

test("fresh data still reports only readable counts for unavailable local records", () => {
  const html = renderNodes([
    pickerBeltFreshnessNotice({
      publicData: fresh,
      unreadable: [unavailableRecord, unavailableRecord],
    }),
  ]);
  assert.match(html, /2 local records are unavailable/);
  assert.doesNotMatch(html, /private-id|private\/local/);
});
