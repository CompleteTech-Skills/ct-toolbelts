import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  saveSelectionServerConflictOriginView,
  summarizeSaveSelectionServerOrigins,
} from "../packages/picker/src/save-selection-server-conflict-origin.ts";

const v1 = { package: "npm:@example/docs@1.0.0" };
const v2 = { package: "npm:@example/docs@1.0.1" };
const address = { url: "https://example.org/docs?lang=en&edition=2" };

function candidate(id, origin, names = [id], server = "docs") {
  return {
    ref: { kind: "tool", id },
    item: {
      kind: "tool",
      server,
      ...origin,
      tools: names.map((name) => ({
        name,
        fingerprint: `sha256:${"a".repeat(64)}`,
      })),
    },
  };
}

function question(candidates, unused = []) {
  const event = { round: 1, time: "2026-12-30T12:00:00.000Z" };
  return buildSaveQuestion({
    candidates,
    job: "Read docs",
    takenNames: [],
    events: candidates.flatMap(({ ref }, index) => [
      { ...event, type: "load", cause: "user", item: ref },
      ...(unused.includes(index) ? [] : [{ ...event, type: "use", item: ref }]),
    ]),
  });
}

function elements(nodes) {
  return nodes.flatMap((node) =>
    typeof node === "string" ? [] : [node, ...elements(node.children)],
  );
}

function preview(q, state) {
  const view = saveSelectionServerConflictOriginView(q, state);
  const nodes = elements(view.body);
  const boxes = nodes.filter(({ attrs }) => attrs.type === "checkbox");
  const indexes = (attr) =>
    boxes.filter(({ attrs }) => attrs[attr]).map(({ attrs }) => attrs.value);
  const section = nodes.find(
    ({ attrs }) => attrs["aria-label"] === "Selected tools by origin",
  );
  assert.ok(section);
  assert.doesNotMatch(renderNodes([section]), /<(?:input|button|form|a)\b/);
  assert.deepEqual(
    nodes
      .filter(({ attrs }) => attrs.name === "choice")
      .map(({ attrs }) => attrs.value),
    q.choices,
  );
  return {
    name: nodes.find(({ attrs }) => attrs.name === "name").attrs.value,
    checked: indexes("checked"),
    marked: indexes("aria-invalid"),
    html: renderNodes([section]),
    boxes,
    announcement: view.announcement,
  };
}

test("an unchecked version stays out of the compatible tools' origin group", () => {
  const q = question(
    [candidate("list", v1), candidate("other", v2), candidate("read", v1)],
    [1],
  );
  const initial = preview(q);
  assert.equal(initial.name, "read-docs");
  assert.deepEqual(initial.checked, ["0", "2"]);
  assert.deepEqual(initial.marked, []);
  assert.ok(initial.html.includes(v1.package));
  assert.doesNotMatch(initial.html, /conflict|other|1\.0\.1/i);
  const [group] = summarizeSaveSelectionServerOrigins(q);
  assert.equal(group.hasOriginConflict, false);
  assert.equal(group.origins.length, 1);
  assert.deepEqual(
    group.origins[0].selections.map((row) => row.tools),
    [["list"], ["read"]],
  );
  const cleared = preview(q, { name: "", selected: [] });
  assert.equal(cleared.name, "");
  assert.deepEqual(cleared.checked, []);
  assert.match(cleared.html, /no tools selected/i);
});

test("preview marks both versions and keeps edits until an explicit, compatible save", async () => {
  const q = question(
    [
      candidate("pair", v1, ["read", "list"]),
      candidate("print", v2),
      candidate("search", v1),
      candidate("other", v2, ["print"], "archive"),
      candidate("unused", {}),
    ],
    [1, 4],
  );
  const state = {
    name: "edited-docs",
    selected: [3, 1, 0, 2, 1].map((i) => q.items[i].ref),
  };
  const before = structuredClone({ q, state });
  const writes = [];
  const put = async (text) => {
    writes.push(JSON.parse(text));
    return { status: "stored", entry: { id: "saved" } };
  };
  function save(draft) {
    return submitSaveQuestion(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: ["save"],
        name: [draft.name],
        selected: draft.checked,
      },
      put,
    );
  }

  const draft = preview(q, state);
  assert.equal(draft.name, state.name);
  assert.deepEqual(draft.checked, ["0", "1", "2", "3"]);
  assert.deepEqual(draft.marked, ["0", "1", "2"]);
  assert.match(draft.html, /origin conflict.*docs.*one origin/i);
  assert.match(draft.announcement, /docs/);
  for (const index of draft.marked) {
    const ids = draft.boxes[index].attrs["aria-describedby"].split(" ");
    assert.ok(ids.includes(`save-item-status-${index}`));
    assert.ok(ids.some((id) => draft.html.includes(`id="${id}"`)));
  }
  const [docs, archive] = summarizeSaveSelectionServerOrigins(
    q,
    state.selected,
  );
  assert.equal(docs.server, "docs");
  assert.equal(docs.hasOriginConflict, true);
  assert.equal(archive.hasOriginConflict, false);
  assert.deepEqual(
    docs.origins.map(({ package: pkg, selections }) => [
      pkg,
      selections.map(({ index, ref, tools }) => [index, ref, tools]),
    ]),
    [
      [
        v1.package,
        [
          [0, q.items[0].ref, ["read", "list"]],
          [2, q.items[2].ref, ["search"]],
        ],
      ],
      [v2.package, [[1, q.items[1].ref, ["print"]]]],
    ],
  );
  assert.match(draft.html, /1\.0\.0.*read.*list.*pair.*search.*1\.0\.1.*print/);
  assert.doesNotMatch(draft.html, /unused|local only/i);
  assert.deepEqual(preview(q, state), draft);
  assert.deepEqual({ q, state }, before);
  const refused = await save(draft);
  assert.equal(refused.result.status, "invalid");
  assert.deepEqual(refused.result.problems, ["Conflict: docs/print"]);

  const corrected = preview(q, {
    ...state,
    selected: state.selected.filter(({ id }) => id !== "print"),
  });
  assert.equal(corrected.name, state.name);
  assert.deepEqual(corrected.checked, ["0", "2", "3"]);
  assert.deepEqual(corrected.marked, []);
  assert.doesNotMatch(corrected.html, /conflict/i);
  assert.equal(corrected.announcement, null);
  assert.deepEqual(writes, []);
  assert.equal((await save(corrected)).result.status, "saved");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].name, state.name);
  assert.deepEqual(writes[0].items[0], {
    ...q.items[0].item,
    tools: [...q.items[0].item.tools, ...q.items[2].item.tools],
  });
});

test("local and exact HTTPS origins stay distinct even for identical tool labels", () => {
  const q = question([
    candidate("local", {}, ["read"]),
    candidate("remote", address, ["read"]),
    candidate("older", { url: address.url.replace("edition=2", "edition=1") }, [
      "read",
    ]),
  ]);
  const initial = preview(q);
  assert.deepEqual(initial.marked, ["0", "1", "2"]);
  assert.match(
    initial.html,
    /Local only.*read.*local.*https:\/\/example\.org\/docs\?lang=en&amp;edition=2.*remote.*edition=1.*older/,
  );
  const corrected = preview(q, { selected: [q.items[1].ref] });
  assert.deepEqual(corrected.checked, ["1"]);
  assert.deepEqual(corrected.marked, []);
  assert.doesNotMatch(corrected.html, /Local only|edition=1|conflict/i);
});

test("skill references and same-origin fingerprint errors are not origin conflicts", () => {
  const changed = candidate("new", v1, ["read"]);
  changed.item.tools[0].fingerprint = `sha256:${"b".repeat(64)}`;
  const q = question(
    [
      candidate("read", v1),
      changed,
      candidate("shared", v2),
      {
        ref: { kind: "skill", id: "shared" },
        item: {
          kind: "skill",
          name: "docs",
          repo: "github.com/example/skills",
          path: "docs",
          commit: "c".repeat(40),
        },
      },
    ],
    [2],
  );
  const draft = preview(q);
  assert.deepEqual(draft.checked, ["0", "1", "3"]);
  assert.deepEqual(draft.marked, []);
  assert.doesNotMatch(draft.html, /origin conflict|1\.0\.1/i);
});

test("correcting one server leaves the other server's explanation in place", () => {
  const q = question([
    candidate("list", v1),
    candidate("lookup", {}, ["list"], "archive"),
    candidate("read", v2),
    candidate("search", address, ["read"], "archive"),
  ]);
  const initial = preview(q);
  assert.deepEqual(initial.marked, ["0", "1", "2", "3"]);
  const description = (box) => box.attrs["aria-describedby"].split(" ").at(-1);
  assert.notEqual(description(initial.boxes[0]), description(initial.boxes[1]));
  assert.equal(description(initial.boxes[0]), description(initial.boxes[2]));
  assert.equal(description(initial.boxes[1]), description(initial.boxes[3]));

  const draft = preview(q, {
    name: "my-collection",
    selected: q.items.slice(1).map(({ ref }) => ref),
    message: "That belt name is already taken.",
  });
  assert.equal(draft.name, "my-collection");
  assert.deepEqual(draft.checked, ["1", "2", "3"]);
  assert.deepEqual(draft.marked, ["1", "3"]);
  assert.match(draft.announcement, /already taken.*archive/);
  assert.doesNotMatch(draft.announcement, /docs/);
});
