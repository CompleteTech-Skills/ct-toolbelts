/**
 * Read-only clarification for source names that identify more than one source
 * ID in an injected review snapshot. It composes the existing review controls
 * and never fetches, routes, or changes source configuration.
 */

import type { SourceEntry } from "../../connectors/src/source-list.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { sourceReviewView } from "./source-review-actions.ts";
import type { SourceChangeViewInput } from "./source-change-view.ts";

type NamedEntry = {
  readonly entry: SourceEntry;
  readonly status: "Current" | "Proposed";
};

function row(entry: SourceEntry, status: NamedEntry["status"]): ViewNode {
  const enabled = entry.enabled ? "Enabled" : "Disabled";
  return el(
    "li",
    {},
    el("strong", {}, entry.name),
    " — ",
    status,
    " source (",
    el("code", {}, entry.id),
    ")",
    el(
      "dl",
      {},
      el("dt", {}, "Connector"),
      el("dd", {}, el("code", {}, entry.connector)),
      el("dt", {}, "Destination"),
      el("dd", {}, el("code", {}, entry.baseUrl)),
      el("dt", {}, "Enabled"),
      el("dd", {}, enabled),
    ),
  );
}

function identityKey(entry: SourceEntry): string {
  return JSON.stringify([
    entry.id,
    entry.name,
    entry.connector,
    entry.baseUrl,
    entry.enabled,
    entry.saveResults,
    entry.dailyLimit,
  ]);
}

function collisionSection(input: SourceChangeViewInput): ViewNode | null {
  const groups = new Map<string, NamedEntry[]>();
  const add = (entry: SourceEntry, status: NamedEntry["status"]): void => {
    const group = groups.get(entry.name);
    if (group === undefined) groups.set(entry.name, [{ entry, status }]);
    else group.push({ entry, status });
  };

  for (const entry of input.state.list.sources) add(entry, "Current");
  for (const entry of input.state.waiting) add(entry, "Proposed");

  const collisions = [...groups.entries()].flatMap(([name, entries]) => {
    if (new Set(entries.map(({ entry }) => entry.id)).size < 2) return [];
    const seen = new Set<string>();
    const unique = entries.filter(({ entry }) => {
      const key = identityKey(entry);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return [{ name, entries: unique }];
  });
  if (collisions.length === 0) return null;

  return el(
    "section",
    { "aria-label": "Ambiguous source names" },
    el("h2", {}, "Ambiguous source names"),
    el(
      "p",
      {},
      "These labels refer to different source IDs. Current entries are active; proposed entries are waiting for review. An address change keeps the same ID, while a different ID is a separate source even when destinations match.",
    ),
    ...collisions.map(({ name, entries }) =>
      el(
        "section",
        { "aria-label": `Source name ${name}` },
        el("h3", {}, name),
        el("ul", {}, ...entries.map(({ entry, status }) => row(entry, status))),
      ),
    ),
  );
}

/** Compose a read-only name clarification with the existing source review view. */
export function sourceReviewNameCollisionsView(
  input: SourceChangeViewInput,
): PickerView {
  const reviewView = sourceReviewView(input);
  const section = collisionSection(input);
  if (section === null) return reviewView;
  if (input.state.waiting.length === 0) {
    return { ...reviewView, body: [...reviewView.body, section] };
  }
  const controls = reviewView.body.at(-1);
  if (controls === undefined || typeof controls === "string") {
    return {
      ...reviewView,
      body: [...reviewView.body, section],
    };
  }
  return {
    ...reviewView,
    body: [...reviewView.body.slice(0, -1), section, controls],
  };
}
