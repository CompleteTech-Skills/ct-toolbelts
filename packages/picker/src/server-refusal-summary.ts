import type { ServerRefusalRemainder } from "../../core/src/server-refusal-remainder.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

function section(heading: string, rows: readonly ViewNode[], empty: string) {
  return el(
    "section",
    {},
    el("h2", {}, heading),
    rows.length === 0
      ? el("p", {}, empty)
      : el("ul", {}, ...rows.map((row) => el("li", {}, row))),
  );
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** Present the existing proposal without asking for or applying server choices. */
export function serverRefusalSummaryView(
  result: ServerRefusalRemainder,
): PickerView {
  const skills = result.remainder.items
    .filter((item) => item.kind === "skill")
    .map((skill) =>
      el(
        "span",
        {},
        el("strong", {}, skill.name),
        " — ",
        el("code", {}, `${skill.repo}/${skill.path}`),
        " at ",
        el("code", {}, skill.commit),
      ),
    );
  const available = result.presentServers.flatMap(({ server, tools }) =>
    tools.map((tool) =>
      el("span", {}, el("code", {}, tool), " on ", el("strong", {}, server)),
    ),
  );
  const excludedCount = result.excluded.reduce(
    (total, entry) => total + entry.tools.length,
    0,
  );
  const empty = "No skills or tools remain in this preview.";
  const remaining = result.emptyRemainder
    ? empty
    : `Preview. ${count(skills.length, "skill")} preserved, ${count(available.length, "tool")} available,`;

  return {
    title: "Server choices and remaining belt items",
    body: [
      el(
        "p",
        {},
        "Preview only. This summary does not install or contact servers or change settings.",
      ),
      ...(result.emptyRemainder ? [el("p", {}, el("strong", {}, empty))] : []),
      section("Preserved skills", skills, "No skills remain."),
      section("Available tools", available, "No tools are available."),
      section(
        "Excluded tools",
        result.excluded.map((entry) => entry.message),
        "No tools are excluded.",
      ),
      section(
        "Unanswered offers",
        result.pendingOffers.map((entry) => entry.message),
        "No offers are unanswered.",
      ),
      section(
        "Servers awaiting setup",
        result.needsSetup.map((entry) => entry.message),
        "No servers need setup.",
      ),
    ],
    announcement: `${remaining} ${count(excludedCount, "tool")} excluded, ${count(result.pendingOffers.length, "unanswered offer")}, ${count(result.needsSetup.length, "server")} awaiting setup.`,
  };
}
