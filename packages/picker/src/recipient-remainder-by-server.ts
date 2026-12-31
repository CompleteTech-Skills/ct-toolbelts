/**
 * Read-only breakdown of remaining usable items grouped by complete server
 * entry, accompanying recipientChoiceView using an existing Availability result.
 * Never loads items, adds servers, or changes access.
 */

import {
  chooseItems,
  type Availability,
  type LoadableItem,
  type UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ServerToolIdentity = {
  readonly id: string;
  readonly server: string;
  readonly name: string;
  readonly fingerprint: string;
};

export type ServerRemainderEntry<T extends LoadableItem = LoadableItem> = {
  readonly id: string;
  readonly server: string;
  readonly status: "available" | "unavailable";
  readonly source: string;
  readonly package?: string;
  readonly url?: string;
  readonly reason: UnavailableReason | null;
  readonly reasonLabel: string | null;
  readonly message: string | null;
  readonly tools: readonly ServerToolIdentity[];
  readonly item: Extract<T, { kind: "tool" }>;
};

export type SkillRemainderEntry<T extends LoadableItem = LoadableItem> = {
  readonly id: string;
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly status: "available" | "unavailable";
  readonly reason: UnavailableReason | null;
  readonly reasonLabel: string | null;
  readonly message: string | null;
  readonly item: Extract<T, { kind: "skill" }>;
};

export type RemainderTotals = {
  readonly availableServers: number;
  readonly unavailableServers: number;
  readonly availableTools: number;
  readonly unavailableTools: number;
  readonly availableSkills: number;
  readonly unavailableSkills: number;
  readonly availableItems: number;
  readonly unavailableItems: number;
  readonly loadRestOffered: boolean;
  readonly loadRestItems: number;
  readonly reconciledWithLoadRest: boolean;
};

export type RecipientRemainderByServer<T extends LoadableItem = LoadableItem> =
  {
    readonly availableServers: readonly ServerRemainderEntry<T>[];
    readonly unavailableServers: readonly ServerRemainderEntry<T>[];
    readonly availableSkills: readonly SkillRemainderEntry<T>[];
    readonly unavailableSkills: readonly SkillRemainderEntry<T>[];
    readonly choices: readonly Availability<T>["choices"][number][];
    readonly totals: RemainderTotals;
    readonly summary: string;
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

function countWord(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function serverSource(item: Extract<LoadableItem, { kind: "tool" }>): string {
  if (item.package !== undefined) return item.package;
  if (item.url !== undefined) return item.url;
  return "Local server";
}

function serverIdentity(item: Extract<LoadableItem, { kind: "tool" }>): string {
  return JSON.stringify([
    "server",
    item.server,
    item.package ?? null,
    item.url ?? null,
    item.tools.map((tool) => [tool.name, tool.fingerprint]),
  ]);
}

function toolIdentity(
  item: Extract<LoadableItem, { kind: "tool" }>,
  tool: { readonly name: string; readonly fingerprint: string },
  index: number,
): string {
  return JSON.stringify([
    "tool",
    item.server,
    item.package ?? null,
    item.url ?? null,
    index,
    tool.name,
    tool.fingerprint,
  ]);
}

function skillIdentity(item: Extract<LoadableItem, { kind: "skill" }>): string {
  return JSON.stringify([
    "skill",
    item.name,
    item.repo,
    item.path,
    item.commit,
  ]);
}

function toServerEntry<T extends LoadableItem>(
  item: Extract<T, { kind: "tool" }>,
  status: "available" | "unavailable",
  reason: UnavailableReason | null,
  message: string | null,
): ServerRemainderEntry<T> {
  return {
    id: serverIdentity(item),
    server: item.server,
    status,
    source: serverSource(item),
    ...(item.package !== undefined ? { package: item.package } : {}),
    ...(item.url !== undefined ? { url: item.url } : {}),
    reason,
    reasonLabel: reason === null ? null : reasonLabel(reason),
    message,
    tools: item.tools.map((tool, index) => ({
      id: toolIdentity(item, tool, index),
      server: item.server,
      name: tool.name,
      fingerprint: tool.fingerprint,
    })),
    item,
  };
}

function toSkillEntry<T extends LoadableItem>(
  item: Extract<T, { kind: "skill" }>,
  status: "available" | "unavailable",
  reason: UnavailableReason | null,
  message: string | null,
): SkillRemainderEntry<T> {
  return {
    id: skillIdentity(item),
    name: item.name,
    repo: item.repo,
    path: item.path,
    commit: item.commit,
    status,
    reason,
    reasonLabel: reason === null ? null : reasonLabel(reason),
    message,
    item,
  };
}

function buildSummary(totals: RemainderTotals): string {
  const serverPart = `${countWord(totals.availableServers, "available server", "available servers")} (${countWord(totals.availableTools, "tool", "tools")}), ${countWord(totals.unavailableServers, "unavailable server", "unavailable servers")} (${countWord(totals.unavailableTools, "tool", "tools")})`;
  const skillPart = `${countWord(totals.availableSkills, "available skill", "available skills")}, ${countWord(totals.unavailableSkills, "unavailable skill", "unavailable skills")}`;
  if (totals.loadRestOffered) {
    return `${serverPart}; ${skillPart}. Reconciled with load-rest: ${countWord(totals.loadRestItems, "item", "items")} selected (${totals.reconciledWithLoadRest ? "matches" : "mismatch"}).`;
  }
  if (totals.availableItems === 0) {
    return `${serverPart}; ${skillPart}. No items can be loaded; only cancel is offered.`;
  }
  return `${serverPart}; ${skillPart}. All ${countWord(totals.availableItems, "item", "items")} are available.`;
}

/**
 * Group complete server entries by availability, list every tool under its
 * server with exact identities and any supplied reason, keep skills separate,
 * and reconcile totals with the existing load-rest choice without mutating or
 * loading any item.
 */
export function summarizeRecipientRemainderByServer<T extends LoadableItem>(
  availability: Availability<T>,
): RecipientRemainderByServer<T> {
  const availableServers: ServerRemainderEntry<T>[] = [];
  const unavailableServers: ServerRemainderEntry<T>[] = [];
  const availableSkills: SkillRemainderEntry<T>[] = [];
  const unavailableSkills: SkillRemainderEntry<T>[] = [];

  for (const item of availability.available) {
    if (item.kind === "tool") {
      availableServers.push(
        toServerEntry(
          item as Extract<T, { kind: "tool" }>,
          "available",
          null,
          null,
        ),
      );
    } else {
      availableSkills.push(
        toSkillEntry(
          item as Extract<T, { kind: "skill" }>,
          "available",
          null,
          null,
        ),
      );
    }
  }

  for (const entry of availability.unavailable) {
    if (entry.item.kind === "tool") {
      unavailableServers.push(
        toServerEntry(
          entry.item as Extract<T, { kind: "tool" }>,
          "unavailable",
          entry.reason,
          entry.message,
        ),
      );
    } else {
      unavailableSkills.push(
        toSkillEntry(
          entry.item as Extract<T, { kind: "skill" }>,
          "unavailable",
          entry.reason,
          entry.message,
        ),
      );
    }
  }

  const availableTools = availableServers.reduce(
    (sum, entry) => sum + entry.tools.length,
    0,
  );
  const unavailableTools = unavailableServers.reduce(
    (sum, entry) => sum + entry.tools.length,
    0,
  );
  const availableItems = availableServers.length + availableSkills.length;
  const unavailableItems = unavailableServers.length + unavailableSkills.length;

  const loadRestOffered = availability.choices.includes("load-rest");
  const loadRestResult = loadRestOffered
    ? chooseItems(availability, "load-rest")
    : null;
  const loadRestItems =
    loadRestResult !== null && loadRestResult.status === "continue"
      ? loadRestResult.items.length
      : 0;
  const loadRestMatchesOrder =
    loadRestResult !== null &&
    loadRestResult.status === "continue" &&
    loadRestResult.items.length === availability.available.length &&
    loadRestResult.items.every(
      (item, index) => item === availability.available[index],
    );
  const reconciledWithLoadRest = loadRestOffered
    ? loadRestMatchesOrder && loadRestItems === availableItems
    : availableItems === availability.available.length;

  const totals: RemainderTotals = {
    availableServers: availableServers.length,
    unavailableServers: unavailableServers.length,
    availableTools,
    unavailableTools,
    availableSkills: availableSkills.length,
    unavailableSkills: unavailableSkills.length,
    availableItems,
    unavailableItems,
    loadRestOffered,
    loadRestItems,
    reconciledWithLoadRest,
  };

  return {
    availableServers,
    unavailableServers,
    availableSkills,
    unavailableSkills,
    choices: [...availability.choices],
    totals,
    summary: buildSummary(totals),
  };
}

function renderServerEntry<T extends LoadableItem>(
  entry: ServerRemainderEntry<T>,
): ViewNode {
  const details: ViewNode[] = [
    el("dt", {}, "Status"),
    el("dd", {}, entry.status === "available" ? "Available" : "Unavailable"),
    el("dt", {}, "Source"),
    el("dd", {}, cleanText(entry.source)),
  ];
  if (entry.reasonLabel !== null) {
    details.push(el("dt", {}, "Reason"), el("dd", {}, entry.reasonLabel));
  }
  if (entry.message !== null) {
    details.push(
      el("dt", {}, "Explanation"),
      el("dd", {}, cleanText(entry.message)),
    );
  }
  details.push(
    el("dt", {}, "Tools"),
    el(
      "dd",
      {},
      entry.tools.length === 0
        ? "None listed."
        : el(
            "ul",
            {},
            ...entry.tools.map((tool) =>
              el(
                "li",
                {},
                el(
                  "span",
                  {},
                  `${cleanText(entry.server)} / ${cleanText(tool.name)}`,
                ),
                el("code", {}, ` (${cleanText(tool.fingerprint)})`),
              ),
            ),
          ),
    ),
  );
  return el(
    "li",
    {},
    el("strong", {}, cleanText(entry.server)),
    el("dl", {}, ...details),
  );
}

function renderSkillEntry<T extends LoadableItem>(
  entry: SkillRemainderEntry<T>,
): ViewNode {
  const details: ViewNode[] = [
    el("dt", {}, "Status"),
    el("dd", {}, entry.status === "available" ? "Available" : "Unavailable"),
    el("dt", {}, "Repository"),
    el("dd", {}, cleanText(entry.repo)),
    el("dt", {}, "Path"),
    el("dd", {}, cleanText(entry.path)),
    el("dt", {}, "Commit"),
    el("dd", {}, cleanText(entry.commit)),
  ];
  if (entry.reasonLabel !== null) {
    details.push(el("dt", {}, "Reason"), el("dd", {}, entry.reasonLabel));
  }
  if (entry.message !== null) {
    details.push(
      el("dt", {}, "Explanation"),
      el("dd", {}, cleanText(entry.message)),
    );
  }
  return el(
    "li",
    {},
    el("strong", {}, cleanText(entry.name)),
    el("dl", {}, ...details),
  );
}

/**
 * Build a read-only PickerView section summarizing remaining items by server,
 * listing skills separately and reconciling totals with load-rest.
 */
export function recipientRemainderByServerSection<T extends LoadableItem>(
  availability: Availability<T>,
): ViewNode {
  const breakdown = summarizeRecipientRemainderByServer(availability);
  const { totals } = breakdown;

  return el(
    "section",
    {},
    el("h3", {}, "Remainder by server"),
    el("p", {}, cleanText(breakdown.summary)),
    el(
      "div",
      {},
      el(
        "h4",
        {},
        `Available servers (${totals.availableServers} / ${countWord(totals.availableTools, "tool", "tools")})`,
      ),
      breakdown.availableServers.length === 0
        ? el("p", {}, "No servers are available.")
        : el("ul", {}, ...breakdown.availableServers.map(renderServerEntry)),
    ),
    el(
      "div",
      {},
      el(
        "h4",
        {},
        `Unavailable servers (${totals.unavailableServers} / ${countWord(totals.unavailableTools, "tool", "tools")})`,
      ),
      breakdown.unavailableServers.length === 0
        ? el("p", {}, "No servers are unavailable.")
        : el("ul", {}, ...breakdown.unavailableServers.map(renderServerEntry)),
    ),
    el(
      "div",
      {},
      el(
        "h4",
        {},
        `Skills (${totals.availableSkills} available, ${totals.unavailableSkills} unavailable)`,
      ),
      breakdown.availableSkills.length === 0 &&
        breakdown.unavailableSkills.length === 0
        ? el("p", {}, "No skills listed.")
        : el(
            "ul",
            {},
            ...breakdown.availableSkills.map(renderSkillEntry),
            ...breakdown.unavailableSkills.map(renderSkillEntry),
          ),
    ),
  );
}

/**
 * Accompany a recipientChoiceView with the remainder-by-server section while
 * keeping all existing nodes and action forms in their original order.
 */
export function withRecipientRemainderByServer<T extends LoadableItem>(
  view: PickerView,
  availability: Availability<T>,
): PickerView {
  const section = recipientRemainderByServerSection(availability);
  const firstFormIndex = view.body.findIndex(
    (node) => typeof node !== "string" && node.tag === "form",
  );
  const body =
    firstFormIndex === -1
      ? [...view.body, section]
      : [
          ...view.body.slice(0, firstFormIndex),
          section,
          ...view.body.slice(firstFormIndex),
        ];

  return {
    ...view,
    body,
  };
}
