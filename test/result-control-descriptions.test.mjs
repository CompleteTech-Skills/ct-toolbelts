import assert from "node:assert/strict";
import test from "node:test";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { composeRetainedSearchView } from "../packages/picker/src/retained-search-badges.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";

const skill = {
  id: "skill-a",
  name: "Review",
  kind: "skill",
  description: "Check spelling & grammar.",
  provider: "Editors",
  sources: ["north", "south"],
  trust: "Verified",
  scores: [
    { source: "north", label: "Rating", value: 4, max: 5 },
    { source: "south", label: "Rating", value: "82%" },
  ],
};
const tool = {
  id: "tool-b",
  name: "Review",
  kind: "tool",
  description: "",
  provider: null,
  sources: [],
  trust: "Unknown",
  scores: [],
};
const belt = {
  id: "belt-c",
  name: "Review",
  kind: "belt",
  provider: "Designers",
  sources: ["west"],
  trust: "Unverified",
  scores: [{ source: "west", label: "Votes", value: 0 }],
};
const savedBelt = {
  ...belt,
  id: "belt-d",
  description: "Check the layout.",
  provider: "Studio",
  sources: ["local"],
  trust: "Saved",
  scores: [],
};

const scoreLines = {
  "skill-a": ["north: Rating 4 / 5", "south: Rating 82%"],
  "belt-c": ["west: Votes 0"],
};

function checkDescription(html, item, control, row) {
  const refs = control.attrs["aria-describedby"];
  assert.ok(refs, `missing description for ${row.id}`);
  const ids = refs.split(/\s+/);
  assert.equal(new Set(ids).size, ids.length);
  const targets = ids.map((id) => {
    assert.equal(
      html.split(` id="${id}"`).length,
      2,
      `${id} occurs exactly once`,
    );
    const target = item.children.find((node) => node.attrs.id === id);
    assert.ok(target, `${id} belongs to ${row.id}`);
    // A label on the target can replace its contents in the description.
    assert.equal(target.attrs["aria-label"], undefined);
    assert.equal(target.attrs["aria-labelledby"], undefined);
    return target;
  });
  const expected = [
    [
      "dl",
      [
        "Kind",
        row.kind,
        "Provider",
        row.provider ?? "Provider not known",
        "Sources",
        row.sources.join(", ") || "None",
        "Trust",
        row.trust,
      ],
    ],
  ];
  if (row.description) expected.push(["p", [row.description]]);
  if (row.scores.length) expected.push(["ul", scoreLines[row.id]]);
  assert.deepEqual(
    targets.map((node) => [
      node.tag,
      node.children.flatMap((child) =>
        typeof child === "string" ? [child] : child.children,
      ),
    ]),
    expected,
  );
  assert.ok(html.includes(`aria-describedby="${refs}"`));
}

for (const [state, rows] of [
  ["results", [skill, belt, tool, savedBelt]],
  ["offline", [savedBelt, tool, belt, skill]],
  ["results", [{ ...skill, description: undefined, scores: [] }]],
]) {
  const view = searchView({
    state,
    rows,
    text: "review",
    selectedIds: [skill.id],
    skipped:
      state === "offline" ? [{ source: "north", reason: "offline" }] : [],
  });
  const list = view.body.find((node) => node.attrs.id === "search-results");
  const title =
    rows.length === 1
      ? "A single result"
      : state === "offline"
        ? "The reordered offline list"
        : "The results list";

  test(`${title} describes each control with only its own visible context`, () => {
    const html = renderPage(view);
    assert.ok(html.includes(renderUpdate(view).main));
    assert.equal(list.children.length, rows.length);
    for (const [index, row] of rows.entries()) {
      const item = list.children[index];
      const action = item.children.at(-1);
      const control = action.children.find(
        (node) => node.tag === "button" || node.attrs.type === "checkbox",
      );
      checkDescription(html, item, control, row);
    }
  });

  test(`${title} preserves keyboard order, action labels and form values`, () => {
    assert.doesNotMatch(
      renderUpdate(view).main,
      / (?:hidden|inert|disabled|aria-hidden|aria-disabled|tabindex)(?=[ =>])/,
    );
    const { keyboardOrder } = checkKeyboardReadingOrder(view);
    assert.deepEqual(
      keyboardOrder.map(({ id, label }) => [id, label]),
      [
        ["search-text", "Search"],
        [null, "Search"],
        ...rows.map((row, index) =>
          row.kind === "belt"
            ? [`view-belt-${index}`, `View belt: ${row.name}`]
            : [`result-item-${index}`, `Select ${row.name}`],
        ),
        ["pick-items-submit", "Choose selected"],
      ],
    );
    const form = view.body.find((node) => node.attrs.id === "pick-items-form");
    assert.equal(form.tag, "form");
    assert.deepEqual(form.children[0].attrs, {
      type: "hidden",
      name: "action",
      value: "pick-items",
    });
    assert.equal(form.children[1].attrs.type, "submit");
    for (const [index, row] of rows.entries()) {
      const action = list.children[index].children.at(-1);
      if (row.kind === "belt") {
        assert.equal(action.tag, "form");
        const [operation, value, button] = action.children;
        assert.deepEqual(operation.attrs, {
          type: "hidden",
          name: "action",
          value: "view-belt",
        });
        assert.deepEqual(value.attrs, {
          type: "hidden",
          name: "belt",
          value: row.id,
        });
        assert.equal(button.tag, "button");
        assert.equal(button.attrs.type, "submit");
        assert.equal(button.children.join(""), `View belt: ${row.name}`);
      } else {
        const [checkbox, label] = action.children;
        assert.equal(checkbox.tag, "input");
        const { id, type, name, value, checked } = checkbox.attrs;
        assert.equal(type, "checkbox");
        assert.equal(checkbox.attrs.form, form.attrs.id);
        assert.equal(checked, row.id === skill.id ? true : undefined);
        assert.equal(label.attrs.for, id);
        assert.equal(label.children.join(""), `Select ${row.name}`);
        assert.deepEqual(readPicks({ [name]: [value] }, rows), {
          ok: true,
          ids: [row.id],
        });
      }
    }
  });
}

test("a retained badge follows the row details, description and scores until it clears", () => {
  const retained = {
    id: "usage-a",
    kind: skill.kind,
    name: skill.name,
    tokens: 150,
  };
  const searchState = {
    state: "results",
    text: "review",
    rows: [tool, skill],
    skipped: [],
  };
  for (const staying of [[retained], []]) {
    const { view } = composeRetainedSearchView({
      searchState,
      retainedSnapshot: { staying },
      resultToUsageIds: { [skill.id]: retained.id },
      newSession: { supported: true },
    });
    const html = renderUpdate(view).main;
    const refs = "result-1-details result-description-1 result-scores-1";
    const expected = staying.length ? refs + " result-retained-1" : refs;
    const inputs = html.match(/<input [^>]*type="checkbox"[^>]*>/g);
    assert.equal(inputs.length, 2);
    assert.ok(inputs[1].includes(`value="${skill.id}"`));
    assert.ok(inputs[1].includes(`aria-describedby="${expected}"`));
    assert.match(inputs[0], /aria-describedby="result-0-details"/);
    assert.equal(html.includes('id="result-retained-1"'), staying.length > 0);
  }
});
