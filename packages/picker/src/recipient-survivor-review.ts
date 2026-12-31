import type { Belt } from "../../core/src/belt-reader.ts";
import {
  checkAvailability,
  chooseItems,
  type LoadableItem,
  type RecipientFacts,
  type UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type RetainedMember =
  | { kind: "skill"; name: string; repo: string; path: string }
  | { kind: "tool"; server: string; name: string };

type OmittedMember =
  | {
      kind: "skill";
      name: string;
      repo: string;
      path: string;
      reason: UnavailableReason;
      explanation: string;
    }
  | {
      kind: "tool";
      server: string;
      name: string;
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

function memberText(member: RetainedMember | OmittedMember): ViewNode {
  if (member.kind === "skill") {
    return el(
      "li",
      {},
      el("strong", {}, cleanText(member.name)),
      el(
        "p",
        {},
        `Folder: ${cleanText(member.repo)}/${cleanText(member.path)}`,
      ),
      ...("reason" in member
        ? [
            el("p", {}, `Reason: ${reasonLabel(member.reason)}`),
            el("p", {}, cleanText(member.explanation)),
          ]
        : []),
    );
  }
  return el(
    "li",
    {},
    el("strong", {}, `${cleanText(member.server)} / ${cleanText(member.name)}`),
    ...("reason" in member
      ? [
          el("p", {}, `Reason: ${reasonLabel(member.reason)}`),
          el("p", {}, cleanText(member.explanation)),
        ]
      : []),
  );
}

/** Build a read-only membership comparison using only supplied recipient facts. */
export function recipientSurvivorReviewView(
  belt: Pick<Belt, "name" | "version" | "description" | "items">,
  facts: RecipientFacts,
): PickerView {
  const availability = checkAvailability(belt.items, facts);
  const selection = chooseItems(
    availability,
    availability.choices.includes("load-rest")
      ? "load-rest"
      : availability.choices.includes("load-all")
        ? "load-all"
        : "cancel",
  );
  const selected = new Set<LoadableItem>(
    selection.status === "continue" ? selection.items : [],
  );
  const unavailable = new Map(
    availability.unavailable.map((entry) => [entry.item, entry]),
  );
  const retained: RetainedMember[] = [];
  const omitted: OmittedMember[] = [];

  for (const item of belt.items) {
    if (item.kind === "skill") {
      if (selected.has(item)) {
        retained.push({
          kind: "skill",
          name: item.name,
          repo: item.repo,
          path: item.path,
        });
      } else {
        const entry = unavailable.get(item);
        if (entry) {
          omitted.push({
            kind: "skill",
            name: item.name,
            repo: item.repo,
            path: item.path,
            reason: entry.reason,
            explanation: entry.message,
          });
        }
      }
      continue;
    }

    if (selected.has(item)) {
      for (const tool of item.tools) {
        retained.push({ kind: "tool", server: item.server, name: tool.name });
      }
    } else {
      const entry = unavailable.get(item);
      if (entry) {
        for (const tool of item.tools) {
          omitted.push({
            kind: "tool",
            server: item.server,
            name: tool.name,
            reason: entry.reason,
            explanation: entry.message,
          });
        }
      }
    }
  }

  const safeName = cleanText(belt.name);
  const safeDescription = cleanText(
    belt.description ?? "No description provided.",
  );
  return {
    title: `Remaining members of ${safeName}`,
    announcement: `${retained.length} retained and ${omitted.length} omitted members for ${safeName}. Remaining capabilities have not been verified.`,
    body: [
      el("h2", {}, `${safeName} (${cleanText(belt.version)})`),
      el("p", {}, `Original belt description: ${safeDescription}`),
      el(
        "p",
        {},
        "This description refers to the original whole belt. Remaining capabilities have not been verified.",
      ),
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
                ? el("ul", {}, ...retained.map(memberText))
                : "None",
            ),
            el(
              "td",
              {},
              omitted.length
                ? el("ul", {}, ...omitted.map(memberText))
                : "None",
            ),
          ),
        ),
      ),
    ],
  };
}
