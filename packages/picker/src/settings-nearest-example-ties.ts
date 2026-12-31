import { scoreSettingsNearestExamples } from "./score-settings-nearest-example.ts";
import { el, type ViewNode } from "./picker-view.ts";

function exampleText(example: { name: string; score: { display: string } }) {
  return `${example.score.display} — ${example.name}`;
}

export function scoreSettingsNearestExampleTies(settings: unknown): {
  section: ViewNode;
  announcement: string;
} {
  const result = scoreSettingsNearestExamples(settings);
  const heading = "Worked examples nearest each score limit";

  if (!result.valid) {
    return {
      section: el(
        "section",
        { "aria-label": heading },
        el("h2", {}, heading),
        el(
          "ul",
          { class: "error", role: "alert" },
          ...result.problems.map((problem) => el("li", {}, problem)),
        ),
      ),
      announcement: result.problems.join(" "),
    };
  }

  const summary = result.boundaries.map((boundary) => {
    const sides = [
      `${boundary.belowLabel}: ${boundary.below.map(exampleText).join("; ") || "none"}`,
      `${boundary.equalLabel}: ${boundary.equal.map(exampleText).join("; ") || "none"}`,
      `${boundary.aboveLabel}: ${boundary.above.map(exampleText).join("; ") || "none"}`,
    ];
    return `${boundary.label} ${boundary.limit}. ${sides.join(". ")}.`;
  });

  const body: ViewNode[] = [
    el("h2", {}, heading),
    el("p", {}, result.contextLabel),
    ...result.boundaries.map((boundary) => {
      const groups: { label: string; examples: typeof boundary.below }[] = [
        { label: boundary.belowLabel, examples: boundary.below },
        { label: boundary.equalLabel, examples: boundary.equal },
        { label: boundary.aboveLabel, examples: boundary.above },
      ];
      return el(
        "section",
        { "aria-label": `${boundary.label} ${boundary.limit}` },
        el("h3", {}, `${boundary.label}: ${boundary.limit}`),
        ...groups.map(({ label, examples }) =>
          el(
            "div",
            {},
            el("h4", {}, label),
            examples.length === 0
              ? el("p", {}, "None")
              : el(
                  "ul",
                  {},
                  ...examples.map((example) =>
                    el("li", {}, exampleText(example)),
                  ),
                ),
          ),
        ),
      );
    }),
  ];

  return {
    section: el("section", { "aria-label": heading }, ...body),
    announcement: summary.join(" "),
  };
}
