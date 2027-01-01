import type { Belt } from "../../core/src/belt-reader.ts";
import type {
  Availability,
  UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type BeltItem = Belt["items"][number];
type Selection =
  | { status: "continue"; items: BeltItem[] }
  | { status: "cancelled"; items: [] }
  | { status: "needs-choice"; items: [] };

type Member =
  | { kind: "skill"; name: string; repo: string; path: string }
  | { kind: "tool"; server: string; name: string };

type OmittedMember = Member & {
  reason: UnavailableReason;
  explanation: string;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function reasonLabel(reason: UnavailableReason): string {
  switch (reason) {
    case "repo-no-access":
      return "Repository not accessible";
    case "repo-not-checked":
      return "Repository access could not be checked";
    case "server-without-address":
      return "Local server not present and has no address";
    case "server-presence-not-checked":
      return "Local server presence could not be checked";
  }
}

function memberNode(member: Member | OmittedMember): ViewNode {
  const identity =
    member.kind === "skill"
      ? `${cleanText(member.name)} (${cleanText(member.repo)}/${cleanText(member.path)})`
      : `${cleanText(member.server)} / ${cleanText(member.name)}`;
  return el(
    "li",
    {},
    el("strong", {}, identity),
    ...("reason" in member
      ? [
          el("p", {}, `Reason: ${reasonLabel(member.reason)}`),
          el("p", {}, cleanText(member.explanation)),
        ]
      : []),
  );
}

function membersFor(item: BeltItem): Member[] {
  return item.kind === "skill"
    ? [
        {
          kind: "skill",
          name: item.name,
          repo: item.repo,
          path: item.path,
        },
      ]
    : item.tools.map((tool) => ({
        kind: "tool" as const,
        server: item.server,
        name: tool.name,
      }));
}

/** Compare the original belt with a completed chooseItems result, without side effects. */
export function recipientTaskCoverageCaveatView(
  belt: Pick<Belt, "name" | "version" | "tasks" | "items">,
  availability: Availability<BeltItem>,
  selection: Selection,
): PickerView {
  const selected = new Set<BeltItem>(
    selection.status === "continue" ? selection.items : [],
  );
  const unavailable = new Map(
    availability.unavailable.map((entry) => [entry.item, entry]),
  );
  const retained: Member[] = [];
  const omitted: OmittedMember[] = [];

  if (selection.status === "continue") {
    for (const item of belt.items) {
      if (selected.has(item)) {
        retained.push(...membersFor(item));
        continue;
      }
      const entry = unavailable.get(item);
      if (entry) {
        for (const member of membersFor(item)) {
          omitted.push({
            ...member,
            reason: entry.reason,
            explanation: entry.message,
          });
        }
      }
    }
  }

  const name = cleanText(belt.name);
  const tasks = belt.tasks;
  const body: ViewNode[] = [
    el("h2", {}, `${name} (${cleanText(belt.version)})`),
    el("h3", {}, "Tasks stated for the original belt"),
    ...(tasks && tasks.length > 0
      ? [el("ul", {}, ...tasks.map((task) => el("li", {}, cleanText(task))))]
      : [el("p", {}, "No tasks were stated in the original belt.")]),
  ];

  if (selection.status === "cancelled") {
    body.push(el("p", {}, "Loading was cancelled. No items were loaded."));
  } else if (selection.status === "needs-choice") {
    body.push(el("p", {}, "No valid item selection was made."));
  }

  body.push(
    el(
      "table",
      {},
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", {}, `Retained (${retained.length})`),
          el("th", {}, `Omitted (${omitted.length})`),
        ),
      ),
      el(
        "tbody",
        {},
        el(
          "tr",
          {},
          el(
            "td",
            {},
            retained.length
              ? el("ul", {}, ...retained.map(memberNode))
              : "None",
          ),
          el(
            "td",
            {},
            omitted.length ? el("ul", {}, ...omitted.map(memberNode)) : "None",
          ),
        ),
      ),
    ),
  );

  if (omitted.length > 0) {
    body.push(
      el(
        "p",
        {},
        "Coverage of the original tasks is unconfirmed. Tasks belong to the belt as a whole; the belt does not say which task belongs to which item.",
      ),
    );
  }

  return {
    title: `Original task coverage for ${name}`,
    body,
    announcement: `${retained.length} retained and ${omitted.length} omitted items for ${name}.${omitted.length > 0 ? " Coverage of the original tasks is unconfirmed." : ""}`,
  };
}
