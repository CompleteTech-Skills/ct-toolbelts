import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { announceScoreChange } from "../packages/picker/src/accessibility.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const SLOW_DOWN_MESSAGE =
  "Hey bro, slow down. This may not perform as well as you think.";
const WARNING_MESSAGE = "Results may suffer with this much loaded.";

const retained = {
  kind: "tool",
  tokens: 10,
  loaded: false,
  inContext: true,
  definitionInContext: true,
};
const deferred = [
  {
    kind: "tool",
    tokens: 100,
    loaded: false,
    inContext: false,
    definitionInContext: false,
  },
  {
    kind: "tool",
    tokens: 100,
    loaded: false,
    inContext: false,
    definitionInContext: false,
  },
  {
    kind: "tool",
    tokens: 100,
    loaded: false,
    inContext: false,
    definitionInContext: false,
  },
];
const neverEntered = {
  kind: "tool",
  tokens: 9_000,
  loaded: false,
  inContext: false,
  definitionInContext: false,
};

const steps = [
  {
    name: "only retained text",
    entered: [],
    capacity: 10_000,
    display: "0.8",
    level: "good",
    confirmPresent: "none",
    confirmAbsent: "none",
  },
  {
    name: "first definition enters",
    entered: [0],
    capacity: 1_000,
    display: "28.5",
    level: "warning",
    confirmPresent: "none",
    confirmAbsent: "none",
  },
  {
    name: "second definition enters",
    entered: [0, 1],
    capacity: 1_000,
    display: "54",
    level: "slow-down",
    confirmPresent: "none",
    confirmAbsent: "none",
  },
  {
    name: "third definition enters",
    entered: [0, 1, 2],
    capacity: 1_000,
    display: "79.5",
    level: "strong-warning",
    confirmPresent: "click",
    confirmAbsent: "waiting",
  },
  {
    name: "middle definition leaves first",
    entered: [0, 2],
    capacity: 1_000,
    display: "54",
    level: "slow-down",
    confirmPresent: "none",
    confirmAbsent: "none",
  },
  {
    name: "first definition leaves second",
    entered: [2],
    capacity: 2_000,
    display: "14.8",
    level: "good",
    confirmPresent: "none",
    confirmAbsent: "none",
  },
  {
    name: "last definition disappears",
    entered: [],
    capacity: 10_000,
    display: "0.8",
    level: "good",
    confirmPresent: "none",
    confirmAbsent: "none",
  },
];

function viewText(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : viewText(node.children)))
    .join("");
}

test("deferred definitions roundtrip through warning levels as they enter and leave context", () => {
  let previousWarning = null;
  let lastDefinitionAnnouncement = null;

  for (const step of steps) {
    const items = [
      { ...retained, id: "retained-tool", name: "retained-tool" },
      ...deferred.map((item, index) => ({
        ...item,
        id: `deferred-${index}`,
        name: `deferred-${index}`,
        ...(step.entered.includes(index)
          ? { inContext: true, definitionInContext: true }
          : {}),
      })),
      { ...neverEntered, id: "never-entered", name: "never-entered" },
    ];
    const score = calculateLoadScore({ items, totalContext: step.capacity });
    const warningPresent = describeScore(score, {
      estimate: false,
      personPresent: true,
    });
    const warningAbsent = describeScore(score, {
      estimate: false,
      personPresent: false,
    });

    assert.equal(score.display, step.display, step.name);
    assert.equal(score.level, step.level, step.name);
    assert.equal(
      warningPresent.symbol,
      {
        good: "+",
        warning: "!",
        "slow-down": ">",
        "strong-warning": "!!",
      }[step.level],
    );
    assert.equal(warningPresent.confirm, step.confirmPresent);
    assert.equal(warningAbsent.confirm, step.confirmAbsent);
    if (step.confirmPresent === "click") {
      assert.equal(mayLoad(warningPresent, false), false);
      assert.equal(mayLoad(warningPresent, true), true);
      assert.equal(mayLoad(warningAbsent, true), false);
    } else {
      assert.equal(mayLoad(warningPresent, false), true);
      assert.equal(mayLoad(warningAbsent, false), true);
    }

    const expectedMessage =
      step.level === "warning"
        ? WARNING_MESSAGE
        : step.level === "slow-down" || step.level === "strong-warning"
          ? SLOW_DOWN_MESSAGE
          : null;
    assert.equal(warningPresent.message, expectedMessage);
    assert.equal(warningAbsent.message, expectedMessage);

    const snapshot = {
      loaded: step.entered.map((index) => ({
        id: `deferred-${index}`,
        kind: "tool",
        name: `deferred-${index}`,
        tokens: 100,
      })),
      staying: [
        {
          id: "retained-tool",
          kind: "tool",
          name: "retained-tool",
          tokens: 10,
        },
      ],
      warning: warningPresent,
    };
    const view = loadedItemsView(snapshot);
    const pickerWarning = viewText(view.body[0].children);
    assert.ok(
      pickerWarning.includes(
        `${warningPresent.symbol} ${warningPresent.label} ${step.display}`,
      ),
    );
    if (expectedMessage === null)
      assert.equal(pickerWarning.includes(SLOW_DOWN_MESSAGE), false);
    else assert.ok(pickerWarning.includes(expectedMessage));

    const announcement = announceScoreChange(previousWarning, warningPresent);
    if (step.name === "last definition disappears") {
      assert.equal(
        announcement,
        `Load score ${scoreWarningText(warningPresent)}`,
      );
      assert.equal(scoreWarningText(warningPresent), "0.8 Good");
      assert.equal(pickerWarning, "+ Good 0.8");
      lastDefinitionAnnouncement = announcement;
    }
    previousWarning = warningPresent;
  }

  assert.equal(lastDefinitionAnnouncement, "Load score 0.8 Good");
});
