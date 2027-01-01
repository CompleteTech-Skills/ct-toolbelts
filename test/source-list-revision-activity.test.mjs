import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  BUILT_IN_SOURCES,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceListRevisionActivityView } from "../packages/picker/src/source-list-revision-activity.ts";

const viewFor = (result) =>
  renderNodes(sourceListRevisionActivityView(result).body);
const stateAt = (revision, sources, waiting = []) => ({
  list: { format: 1, revision, sources },
  waiting,
});

test("built-in revision shows the four enabled sites and the disabled site", () => {
  const html = viewFor({
    state: stateAt(1, BUILT_IN_SOURCES.sources),
    notices: [],
  });
  assert.match(html, /Retained list revision 1/);
  assert.match(html, /4 active sites/);
  assert.match(html, /SkillsMP[\s\S]*Active/);
  assert.match(html, /LobeHub[\s\S]*Disabled/);
});

test("same-name active sites keep distinct identities and pending replacement is separate", () => {
  const first = { ...BUILT_IN_SOURCES.sources[0], name: "Catalog" };
  const second = {
    ...BUILT_IN_SOURCES.sources[1],
    id: "catalog-two",
    name: "Catalog",
  };
  const proposed = { ...first, baseUrl: "https://replacement.example" };
  const html = viewFor({
    state: stateAt(8, [first, second], [proposed]),
    notices: [],
  });
  assert.match(html, /Active and disabled sites/);
  assert.match(html, /Waiting for review/);
  assert.match(html, /skillsmp/);
  assert.match(html, /catalog-two/);
  assert.match(html, /https:\/\/skillsmp\.com/);
  assert.match(html, /https:\/\/replacement\.example/);
});

test("failed read and failed save are identified while the retained revision remains visible", async () => {
  const initial = stateAt(4, BUILT_IN_SOURCES.sources);
  const readFailure = await loadSources({
    readSaved: async () => {
      throw new Error("read unavailable");
    },
    save: async () => assert.fail("read failure must not write"),
  });
  const readHtml = viewFor(readFailure);
  assert.match(readHtml, /Retained list revision 1/);
  assert.match(readHtml, /could not be read/i);

  const changed = BUILT_IN_SOURCES.sources.map((entry) =>
    entry.id === "skillsmp"
      ? { ...entry, baseUrl: "https://new-catalog.example" }
      : entry,
  );
  const saveFailure = await loadSources({
    readSaved: async () => JSON.stringify(initial),
    save: async () => {
      throw new Error("write unavailable");
    },
    fetchText: async () =>
      JSON.stringify({ format: 1, revision: 5, sources: changed }),
  });
  const saveHtml = viewFor(saveFailure);
  assert.match(saveHtml, /Retained list revision 5/);
  assert.match(saveHtml, /could not be saved/i);
  assert.match(saveHtml, /skillsmp[\s\S]*Active/);
  assert.match(
    saveHtml,
    /Waiting for review[\s\S]*https:\/\/new-catalog\.example/,
  );
});

test("recovery and a removed proposal are reflected from current local state", async () => {
  const old = stateAt(1, BUILT_IN_SOURCES.sources);
  const remote = {
    format: 1,
    revision: 2,
    sources: [
      ...BUILT_IN_SOURCES.sources,
      {
        ...BUILT_IN_SOURCES.sources[0],
        id: "pending",
        name: "Pending",
        baseUrl: "https://pending.example",
      },
    ],
  };
  const failed = await loadSources({
    readSaved: async () => JSON.stringify(old),
    save: async () => {},
    fetchText: async () => {
      throw new Error("offline");
    },
  });
  assert.match(viewFor(failed), /update could not be loaded/i);
  const recovered = await loadSources({
    readSaved: async () => JSON.stringify(old),
    save: async () => {},
    fetchText: async () => JSON.stringify(remote),
  });
  assert.match(viewFor(recovered), /Retained list revision 2/);
  assert.match(viewFor(recovered), /Pending[\s\S]*Waiting for review/);

  const removed = applySourceUpdate(recovered.state, {
    format: 1,
    revision: 3,
    sources: BUILT_IN_SOURCES.sources,
  });
  assert.equal(
    removed.state.waiting.some((entry) => entry.id === "pending"),
    false,
  );
  const html = viewFor({
    ...removed,
    notices: [
      ...removed.notices,
      {
        kind: "removed",
        id: "pending",
        message: "Pending proposal was removed.",
      },
    ],
  });
  assert.match(html, /Removed proposals/);
  assert.match(html, /pending/);
  assert.doesNotMatch(html, /https:\/\/pending\.example/);
});
