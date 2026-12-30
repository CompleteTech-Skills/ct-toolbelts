import test from "node:test";
import assert from "node:assert/strict";
import {
  handleUnload,
  REFRESH_LOADED_ITEMS_ACTION,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = (score) => ({
  score,
  level: "good",
  label: "Good",
  symbol: "+",
  message: null,
  note: null,
  confirm: "none",
});

const snapshot = (loaded, staying = [], score = "18") => ({
  loaded,
  staying,
  warning: warning(score),
});

const row = (id, name, tokens) => ({ id, kind: "skill", name, tokens });

for (const scenario of [
  {
    name: "successful unload",
    callback: async () => ({ ok: true }),
    recoveryLoaded: [
      row("large", "Largest", 900),
      row("small", "Smallest", 100),
    ],
    recoveryStaying: [row("retained", "Retained", 300)],
    outcome: /Target unloaded\./,
  },
  {
    name: "refused unload",
    callback: async () => ({ ok: false, message: "Still busy." }),
    recoveryLoaded: [
      row("target", "Target", 700),
      row("small", "Smallest", 100),
    ],
    recoveryStaying: [row("retained", "Retained", 300)],
    outcome: /Target was not unloaded\. Still busy\./,
  },
  {
    name: "throwing unload",
    callback: async () => {
      throw new Error("private callback details");
    },
    recoveryLoaded: [
      row("target", "Target", 700),
      row("small", "Smallest", 100),
    ],
    recoveryStaying: [row("retained", "Retained", 300)],
    outcome: /unload request failed, so its outcome could not be confirmed/,
  },
]) {
  test(`${scenario.name} with failed snapshot offers read-only recovery`, async () => {
    let reads = 0;
    let unloads = 0;
    const before = snapshot(
      [row("target", "Target", 700), row("old", "Old", 50)],
      [],
      "91",
    );
    const recovered = snapshot(
      scenario.recoveryLoaded,
      scenario.recoveryStaying,
      "24",
    );
    const deps = {
      async read() {
        reads += 1;
        if (reads === 1) return before;
        if (reads === 2) throw new Error("snapshot temporarily unavailable");
        return recovered;
      },
      async unload(id) {
        unloads += 1;
        assert.equal(id, "target");
        return await scenario.callback();
      },
    };

    const unavailable = await handleUnload({ item: ["target"] }, deps);
    const unavailableHtml = renderNodes(unavailable.body);
    assert.equal(unloads, 1);
    assert.match(unavailable.announcement, scenario.outcome);
    assert.match(
      unavailable.announcement,
      /updated size and score data are unavailable/,
    );
    assert.match(unavailableHtml, /Refresh loaded items and score/);
    assert.doesNotMatch(unavailableHtml, /91|Unload Target|Unload Old/);
    assert.doesNotMatch(unavailableHtml, /<form[^>]*>.*name="item"/);

    const refreshed = await handleUnload(
      { action: [REFRESH_LOADED_ITEMS_ACTION] },
      deps,
    );
    const refreshedHtml = renderNodes(refreshed.body);
    assert.equal(unloads, 1);
    assert.equal(reads, 3);
    assert.match(refreshed.announcement, /Loaded items and score refreshed/);
    assert.match(refreshed.announcement, /24/);
    assert.match(refreshedHtml, /Good<\/strong> 24/);
    assert.ok(
      refreshedHtml.indexOf("Largest") < refreshedHtml.indexOf("Smallest"),
    );
    assert.match(refreshedHtml, /Retained/);
    assert.match(refreshedHtml, /Unload Largest|Unload Target/);
  });
}
