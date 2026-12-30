import assert from "node:assert/strict";
import test from "node:test";
import {
  applySourceUpdate,
  BUILT_IN_SOURCES,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { sourceChangeView } from "../packages/picker/src/source-change-view.ts";

function collectTags(node, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push(node.tag.toLowerCase());
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectTags(child, out);
  }
  return out;
}

function assertInformationalOnly(view) {
  const forbidden = new Set([
    "button",
    "form",
    "input",
    "select",
    "option",
    "a",
  ]);
  for (const node of view.body) {
    for (const tag of collectTags(node)) {
      assert.equal(
        forbidden.has(tag),
        false,
        `view must stay informational and not render <${tag}>`,
      );
    }
  }
}

const makeSource = (overrides = {}) => ({
  id: "skillsmp",
  name: "SkillsMP",
  connector: "skillsmp",
  baseUrl: "https://skillsmp.com",
  enabled: true,
  saveResults: false,
  dailyLimit: 50,
  ...overrides,
});

test("newer revision with new, changed, and removed sources shows each section distinctly", () => {
  const before = {
    list: {
      format: 1,
      revision: 1,
      sources: [
        makeSource(),
        makeSource({
          id: "skills.sh",
          name: "skills.sh",
          connector: "skills.sh",
          baseUrl: "https://skills.sh",
          saveResults: true,
          dailyLimit: undefined,
        }),
      ],
    },
    waiting: [],
  };

  const update = {
    format: 1,
    revision: 2,
    sources: [
      makeSource({
        baseUrl: "https://next-skillsmp.example",
      }),
      makeSource({
        id: "catalog",
        name: "Example Catalog",
        connector: "skills-directory",
        baseUrl: "https://catalog.example",
        enabled: true,
        saveResults: false,
        dailyLimit: 25,
      }),
    ],
  };

  const result = applySourceUpdate(before, update);
  const view = sourceChangeView(result);
  assertInformationalOnly(view);

  const html = renderNodes(view.body);
  assert.equal(view.title, "Source list changes");
  assert.ok(view.announcement !== null);
  assert.match(view.announcement, /1 new source/);
  assert.match(view.announcement, /1 address or connector change/);
  assert.match(view.announcement, /1 removed source/);

  // New source
  assert.match(html, /New sources waiting for approval/);
  assert.match(html, /Example Catalog/);
  assert.match(html, /https:\/\/catalog\.example/);
  assert.match(html, /skills-directory/);

  // Address change distinguishes old active address from proposed address
  assert.match(html, /Address or connector changes waiting for approval/);
  assert.match(html, /Current active address/);
  assert.match(html, /https:\/\/skillsmp\.com/);
  assert.match(html, /Proposed address/);
  assert.match(html, /https:\/\/next-skillsmp\.example/);
  assert.ok(
    html.indexOf("Current active address") <
      html.indexOf("https://skillsmp.com"),
  );
  assert.ok(
    html.indexOf("Proposed address") <
      html.indexOf("https://next-skillsmp.example"),
  );

  // Removed source
  assert.match(html, /Removed sources/);
  assert.match(html, /skills\.sh/);
  assert.match(html, /Source skills\.sh was removed\./);
});

test("connector change distinguishes active connector from proposed connector", () => {
  const before = {
    list: {
      format: 1,
      revision: 1,
      sources: [makeSource()],
    },
    waiting: [],
  };
  const update = {
    format: 1,
    revision: 2,
    sources: [
      makeSource({
        connector: "skills-directory",
        baseUrl: "https://skillsmp.com",
      }),
    ],
  };

  const result = applySourceUpdate(before, update);
  const view = sourceChangeView(result);
  assertInformationalOnly(view);

  const html = renderNodes(view.body);
  assert.match(html, /Current active connector/);
  assert.match(html, /Proposed connector/);
  assert.match(html, /<code>skillsmp<\/code>/);
  assert.match(html, /<code>skills-directory<\/code>/);
});

test("offline reopen with pending entries shows waiting sources even when notices are empty", async () => {
  const savedState = {
    list: {
      format: 1,
      revision: 2,
      sources: BUILT_IN_SOURCES.sources,
    },
    waiting: [
      makeSource({
        id: "new-site",
        name: "Offline Pending Site",
        connector: "skills-directory",
        baseUrl: "https://offline-pending.example",
        enabled: true,
        saveResults: false,
        dailyLimit: undefined,
      }),
      makeSource({
        id: "skillsmp",
        name: "SkillsMP",
        connector: "skillsmp",
        baseUrl: "https://proposed-skillsmp.example",
      }),
    ],
  };

  const result = await loadSources({
    readSaved: async () => JSON.stringify(savedState),
    save: async () => {},
  });

  assert.equal(result.notices.length, 0);
  const view = sourceChangeView(result);
  assertInformationalOnly(view);

  const html = renderNodes(view.body);
  assert.ok(view.announcement !== null);
  assert.match(view.announcement, /1 new source/);
  assert.match(view.announcement, /1 address or connector change/);

  assert.match(html, /New sources waiting for approval/);
  assert.match(html, /Offline Pending Site/);
  assert.match(html, /https:\/\/offline-pending\.example/);

  assert.match(html, /Address or connector changes waiting for approval/);
  assert.match(html, /Current active address/);
  assert.match(html, /https:\/\/skillsmp\.com/);
  assert.match(html, /Proposed address/);
  assert.match(html, /https:\/\/proposed-skillsmp\.example/);
});

test("update failure explains fallback to the previous copy without claiming a refresh", async () => {
  const saved = JSON.stringify({
    list: {
      format: 1,
      revision: 3,
      sources: BUILT_IN_SOURCES.sources,
    },
    waiting: [],
  });

  const result = await loadSources({
    readSaved: async () => saved,
    save: async () => {},
    fetchText: async () => {
      throw new Error("network offline");
    },
  });

  const view = sourceChangeView(result);
  assertInformationalOnly(view);

  const html = renderNodes(view.body);
  assert.match(html, /Update failed/);
  assert.match(
    html,
    /The source update could not be loaded; the last good list is in use\./,
  );
  assert.match(html, /previous copy/i);
  assert.match(html, /not refreshed/i);
  assert.doesNotMatch(html, /successfully refreshed/i);
  assert.doesNotMatch(html, /refresh succeeded/i);
  assert.doesNotMatch(html, /updated successfully/i);
  assert.match(view.announcement ?? "", /update failed/i);
});

test("multiple update-failed notices are all rendered", () => {
  const view = sourceChangeView({
    state: { list: BUILT_IN_SOURCES, waiting: [] },
    notices: [
      {
        kind: "update-failed",
        message:
          "Saved sources could not be read; the built-in list is in use for this session.",
      },
      {
        kind: "update-failed",
        message:
          "The source update could not be loaded; the last good list is in use.",
      },
    ],
  });
  assertInformationalOnly(view);

  const html = renderNodes(view.body);
  assert.match(
    html,
    /Saved sources could not be read; the built-in list is in use for this session\./,
  );
  assert.match(
    html,
    /The source update could not be loaded; the last good list is in use\./,
  );
  assert.match(view.announcement ?? "", /2 update failures/);
});

test("unchanged list reports current revision and no pending changes", () => {
  const view = sourceChangeView({
    state: { list: BUILT_IN_SOURCES, waiting: [] },
    notices: [],
  });
  assertInformationalOnly(view);

  assert.equal(view.announcement, null);
  const html = renderNodes(view.body);
  assert.match(html, /No source changes or pending updates\./);
  assert.match(html, /Revision 1/);
  assert.match(html, /5 active sources/);
  assert.doesNotMatch(html, /New sources waiting for approval/);
  assert.doesNotMatch(
    html,
    /Address or connector changes waiting for approval/,
  );
  assert.doesNotMatch(html, /Removed sources/);
  assert.doesNotMatch(html, /Update failed/);
});

test("escapes display names, ids, and notice messages containing HTML characters", () => {
  const hostileName = `<script>alert("xss")</script> & 'friends'`;
  const hostileId = `bad"id<1>`;

  const view = sourceChangeView({
    state: {
      list: {
        format: 1,
        revision: 2,
        sources: [
          makeSource({
            id: hostileId,
            name: hostileName,
          }),
        ],
      },
      waiting: [
        makeSource({
          id: `new-<img src=x onerror=alert(1)>`,
          name: hostileName,
          connector: "skills-directory",
          baseUrl: "https://new-site.example",
        }),
        makeSource({
          id: hostileId,
          name: hostileName,
          baseUrl: "https://changed-site.example",
        }),
      ],
    },
    notices: [
      {
        kind: "new-source",
        id: `new-<img src=x onerror=alert(1)>`,
        message: `New source ${hostileName} is waiting for approval.`,
      },
      {
        kind: "removed",
        id: `rem-<svg/onload=alert(1)>`,
        message: `Source ${hostileName} was removed.`,
      },
      {
        kind: "update-failed",
        message: `Failed: ${hostileName}`,
      },
    ],
  });

  assertInformationalOnly(view);
  const page = renderPage(view);
  const update = renderUpdate(view);

  assert.doesNotMatch(page, /<script>alert/);
  assert.doesNotMatch(page, /<img src=x/);
  assert.doesNotMatch(page, /<svg\/onload/);
  assert.doesNotMatch(update.main, /<script>alert/);
  assert.match(
    page,
    /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt; &amp; &#39;friends&#39;/,
  );
  assert.match(page, /bad&quot;id&lt;1&gt;/);
  assert.match(page, /new-&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(page, /rem-&lt;svg\/onload=alert\(1\)&gt;/);
});

test("does not duplicate a waiting source when its matching notice is also present", () => {
  const before = {
    list: {
      format: 1,
      revision: 1,
      sources: [makeSource()],
    },
    waiting: [],
  };
  const result = applySourceUpdate(before, {
    format: 1,
    revision: 2,
    sources: [
      makeSource({ baseUrl: "https://next-skillsmp.example" }),
      makeSource({
        id: "new-one",
        name: "Brand New",
        connector: "skills-directory",
        baseUrl: "https://brand-new.example",
      }),
    ],
  });

  const view = sourceChangeView(result);
  const html = renderNodes(view.body);
  assert.equal((html.match(/https:\/\/brand-new\.example/g) ?? []).length, 1);
  assert.equal(
    (html.match(/https:\/\/next-skillsmp\.example/g) ?? []).length,
    1,
  );
});

test("renders notices without matching waiting entries and does not mutate inputs", () => {
  const input = {
    state: {
      list: { format: 1, revision: 4, sources: [makeSource()] },
      waiting: [],
    },
    notices: [
      {
        kind: "new-source",
        id: "orphan-new",
        message: "New source Orphan is waiting for approval.",
      },
      {
        kind: "address-changed",
        id: "skillsmp",
        message:
          "Address or connector changed for SkillsMP; approval is required.",
      },
    ],
  };
  const snapshot = structuredClone(input);

  const view = sourceChangeView(input);
  assertInformationalOnly(view);

  const html = renderNodes(view.body);
  assert.match(html, /New source Orphan is waiting for approval\./);
  assert.match(html, /orphan-new/);
  assert.match(
    html,
    /Address or connector changed for SkillsMP; approval is required\./,
  );
  assert.deepEqual(input, snapshot);
});
