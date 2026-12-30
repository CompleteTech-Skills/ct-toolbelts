import {
  chooseSuggestion,
  type ItemSuggestion,
  type SuggestItem,
} from "../../core/src/belt-item-suggestion.ts";
import type { LoadScore } from "../../core/src/load-score.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { describeScore } from "./score-warning.ts";

function scoreText(label: string, score: LoadScore): ViewNode[] {
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });
  const parts: ViewNode[] = [
    el("p", {}, `${label}: ${warning.label} (${warning.score})`),
  ];
  if (warning.note !== null) parts.push(el("p", {}, warning.note));
  if (warning.message !== null) parts.push(el("p", {}, warning.message));
  return parts;
}

function itemList(title: string, items: readonly SuggestItem[]): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, title),
    items.length === 0
      ? el("p", {}, "None.")
      : el(
          "ul",
          {},
          ...items.map((item) =>
            el(
              "li",
              {},
              el("strong", {}, `${item.kind}: ${item.name}`),
              el("p", {}, item.description),
              el("p", {}, `about ${item.tokens} tokens (estimate)`),
            ),
          ),
        ),
  );
}

export function subsetComparisonScreen(suggestion: ItemSuggestion): PickerView {
  const body: ViewNode[] = [
    ...scoreText("Suggested load score", suggestion.suggestedScore),
    ...scoreText("Full belt load score", suggestion.fullScore),
    itemList("Items to load", suggestion.keep),
    itemList("Items left out", suggestion.leaveOut),
  ];

  if (suggestion.choices.some((choice) => choice === "suggested")) {
    body.push(
      actionForm(
        "choose-suggestion",
        { choice: "suggested" },
        el("button", { type: "submit" }, "Load suggested items"),
      ),
    );
  }
  body.push(
    actionForm(
      "choose-suggestion",
      { choice: "full" },
      el("button", { type: "submit" }, "Load full belt"),
    ),
    actionForm(
      "choose-suggestion",
      { choice: "cancel" },
      el("button", { type: "submit" }, "Cancel"),
    ),
  );

  return {
    title: "Compare belt items",
    body,
    announcement: `Suggested load score ${suggestion.suggestedScore.display}; full belt load score ${suggestion.fullScore.display}.`,
  };
}

export function readSuggestionChoice(
  values: ActionValues,
  suggestion: ItemSuggestion,
): ReturnType<typeof chooseSuggestion> {
  const choices = Object.hasOwn(values, "choice") ? values.choice : undefined;
  if (
    !Array.isArray(choices) ||
    choices.length !== 1 ||
    typeof choices[0] !== "string"
  ) {
    return { status: "needs-choice" };
  }
  return chooseSuggestion(suggestion, choices[0]);
}
