import test from "node:test";
import assert from "node:assert/strict";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = {
  score: "42",
  level: "steady",
  label: "Steady",
  symbol: "=",
  message: null,
  note: null,
  confirm: "none",
};

const row = (id, name, tokens, kind = "skill") => ({
  id,
  kind,
  name,
  tokens,
});

const scenarios = [
  {
    name: "same ID remains loaded with a changed name and size",
    after: {
      loaded: [row("target", "Renamed target", 950), row("other", "Other", 20)],
      staying: [],
    },
    notice:
      "Unload request for Original target succeeded. Current snapshot: Renamed target is still loaded. 42 Steady",
    loadedButtons: ["Unload Renamed target", "Unload Other"],
    retained: false,
  },
  {
    name: "a namesake with a different ID is a disappearance",
    after: {
      loaded: [row("namesake", "Original target", 500)],
      staying: [],
    },
    notice: "Original target unloaded. 42 Steady",
    loadedButtons: ["Unload Original target"],
    retained: false,
  },
  {
    name: "target moves to retained text only",
    after: {
      loaded: [row("other", "Other", 300)],
      staying: [row("target", "Original target", 500)],
    },
    notice:
      "Original target unloaded. 42 Steady Still counting: Original target.",
    loadedButtons: ["Unload Other"],
    retained: true,
  },
  {
    name: "target ordinarily disappears",
    after: { loaded: [row("other", "Other", 300)], staying: [] },
    notice: "Original target unloaded. 42 Steady",
    loadedButtons: ["Unload Other"],
    retained: false,
  },
];

for (const scenario of scenarios) {
  test(`successful unload reflects ${scenario.name} in the fresh snapshot`, async () => {
    const before = {
      loaded: [row("target", "Original target", 500)],
      staying: [],
      warning,
    };
    const current = { ...scenario.after, warning };
    const unloadCalls = [];
    let reads = 0;
    const view = await handleUnload(
      { item: ["target"] },
      {
        async read() {
          reads += 1;
          return reads === 1 ? before : current;
        },
        async unload(id) {
          unloadCalls.push(id);
          return { ok: true };
        },
      },
    );

    const html = renderNodes(view.body);
    assert.deepEqual(unloadCalls, ["target"]);
    assert.equal(reads, 2);
    assert.equal(view.announcement, scenario.notice);
    assert.ok(html.includes(`<p role="status">${scenario.notice}</p>`));
    assert.equal(
      html.match(/<p role="status">(.*?)<\/p>/)?.[1],
      view.announcement,
    );
    assert.deepEqual(
      [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) =>
        match[1].replaceAll(/<[^>]*>/g, ""),
      ),
      scenario.loadedButtons,
    );
    assert.ok(html.includes(warning.score));
    if (scenario.retained) {
      assert.match(html, /Unloaded, but still counting/);
      assert.match(html, /Original target/);
    } else {
      assert.equal(html.includes("Unloaded, but still counting"), false);
    }
  });
}
