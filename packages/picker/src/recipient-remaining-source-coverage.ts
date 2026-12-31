/**
 * Informational report showing which discovery sources (`found_on`) remain
 * represented after a recipient chooses the available subset of an imported
 * belt via `checkAvailability` and `chooseItems`.
 *
 * Discovery sites are strictly informational and never grant or imply
 * repository access. HOLD pending #68.
 */

import type {
  BeltItem,
  SkillItem,
  ToolServerItem,
} from "../../core/src/belt-reader.ts";
import {
  checkAvailability,
  chooseItems,
  type Availability,
  type RecipientFacts,
  type UnavailableReason,
} from "../../core/src/unavailable-items.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type RemainingSourceSkillEntry = {
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly foundOn: readonly string[];
  readonly sharedSource: boolean;
  readonly reason?: UnavailableReason;
  readonly message?: string;
};

export type RemainingSourceCoverageStatus = "retained" | "partial" | "lost";

export type RemainingSourceCoverageGroup = {
  readonly source: string;
  readonly status: RemainingSourceCoverageStatus;
  readonly totalCount: number;
  readonly retainedCount: number;
  readonly omittedCount: number;
  readonly retained: readonly RemainingSourceSkillEntry[];
  readonly omitted: readonly RemainingSourceSkillEntry[];
};

export type MissingDiscoveryCoverage = {
  readonly totalCount: number;
  readonly retainedCount: number;
  readonly omittedCount: number;
  readonly retained: readonly RemainingSourceSkillEntry[];
  readonly omitted: readonly RemainingSourceSkillEntry[];
};

export type RemainingToolEntry = {
  readonly server: string;
  readonly tools: readonly string[];
  readonly addressKind: "package" | "url" | "local";
};

export type OmittedToolEntry = {
  readonly server: string;
  readonly tools: readonly string[];
  readonly reason: UnavailableReason;
  readonly message: string;
};

export type RemainingSourceCoverageTotals = {
  readonly uniqueSkills: number;
  readonly retainedSkills: number;
  readonly omittedSkills: number;
  readonly multiSourceSkills: number;
  readonly missingDiscoverySkills: number;
  readonly sourceCount: number;
  readonly representedSourceCount: number;
  readonly lostSourceCount: number;
  readonly retainedToolServers: number;
  readonly omittedToolServers: number;
  readonly retainedToolCount: number;
  readonly omittedToolCount: number;
};

export type RemainingSourceCoverageReport = {
  readonly choice: unknown;
  readonly status: "continue" | "cancelled" | "needs-choice";
  readonly availableChoices: readonly Availability<BeltItem>["choices"][number][];
  readonly availability: Availability<BeltItem>;
  readonly chosenItems: readonly BeltItem[];
  readonly toolOnlyRemainder: boolean;
  readonly informational: true;
  readonly sources: readonly RemainingSourceCoverageGroup[];
  readonly missingDiscovery: MissingDiscoveryCoverage;
  readonly retainedTools: readonly RemainingToolEntry[];
  readonly omittedTools: readonly OmittedToolEntry[];
  readonly totals: RemainingSourceCoverageTotals;
  readonly note: string;
};

type MutableSourceGroup = {
  readonly source: string;
  readonly retained: RemainingSourceSkillEntry[];
  readonly omitted: RemainingSourceSkillEntry[];
};

const INFORMATIONAL_NOTE =
  "Discovery sources (found_on) are informational only and never imply repository access or approval.";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function cloneSkillItem(item: SkillItem): SkillItem {
  const cloned: SkillItem = {
    kind: "skill",
    name: item.name,
    repo: item.repo,
    path: item.path,
    commit: item.commit,
  };
  if (item.found_on !== undefined) {
    cloned.found_on = [...item.found_on];
  }
  return cloned;
}

function cloneToolItem(item: ToolServerItem): ToolServerItem {
  const cloned: ToolServerItem = {
    kind: "tool",
    server: item.server,
    tools: item.tools.map((tool) => ({
      name: tool.name,
      fingerprint: tool.fingerprint,
    })),
  };
  if (item.package !== undefined) {
    cloned.package = item.package;
  }
  if (item.url !== undefined) {
    cloned.url = item.url;
  }
  return cloned;
}

function cloneBeltItem(item: BeltItem): BeltItem {
  return item.kind === "skill" ? cloneSkillItem(item) : cloneToolItem(item);
}

function normalizeFoundOn(foundOn: readonly string[] | undefined): string[] {
  if (!Array.isArray(foundOn)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of foundOn) {
    if (typeof raw !== "string") continue;
    const cleaned = cleanText(raw).trim();
    if (cleaned.length === 0 || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

function toSkillEntry(
  item: SkillItem,
  foundOn: readonly string[],
  omission?: { readonly reason: UnavailableReason; readonly message: string },
): RemainingSourceSkillEntry {
  const base: RemainingSourceSkillEntry = {
    name: cleanText(item.name),
    repo: cleanText(item.repo),
    path: cleanText(item.path),
    commit: cleanText(item.commit),
    foundOn: Object.freeze([...foundOn]),
    sharedSource: foundOn.length > 1,
    ...(omission === undefined
      ? {}
      : {
          reason: omission.reason,
          message: cleanText(omission.message),
        }),
  };
  return Object.freeze(base);
}

function toolAddressKind(item: ToolServerItem): "package" | "url" | "local" {
  if (item.package !== undefined) return "package";
  if (item.url !== undefined) return "url";
  return "local";
}

function sourceStatus(
  retainedCount: number,
  omittedCount: number,
): RemainingSourceCoverageStatus {
  if (retainedCount === 0) return "lost";
  if (omittedCount === 0) return "retained";
  return "partial";
}

/**
 * Evaluate item availability with `checkAvailability`, apply the recipient's
 * choice with `chooseItems`, and report which discovery sources (`found_on`)
 * remain represented across retained versus omitted skills. For cancellation
 * or an unaccepted choice, coverage is empty. The availability field still
 * records the results of the access checks.
 *
 * Skills missing discovery metadata are tracked separately under
 * `missingDiscovery`. Tool servers and their omission reasons are preserved
 * outside all source totals. Never mutates inputs or infers repo access from
 * discovery sites.
 */
export function buildRemainingSourceCoverage(
  items: readonly BeltItem[],
  facts: RecipientFacts,
  choice: unknown,
): RemainingSourceCoverageReport {
  const clonedItems = items.map(cloneBeltItem);
  const availability = checkAvailability(clonedItems, facts);
  const decision = chooseItems(availability, choice);

  const sourceGroups = new Map<string, MutableSourceGroup>();
  const missingRetained: RemainingSourceSkillEntry[] = [];
  const missingOmitted: RemainingSourceSkillEntry[] = [];
  const retainedTools: RemainingToolEntry[] = [];
  const omittedTools: OmittedToolEntry[] = [];

  let retainedSkills = 0;
  let omittedSkills = 0;
  let multiSourceSkills = 0;
  let missingDiscoverySkills = 0;
  let retainedToolCount = 0;
  let omittedToolCount = 0;

  function getOrCreateGroup(source: string): MutableSourceGroup {
    let group = sourceGroups.get(source);
    if (group === undefined) {
      group = { source, retained: [], omitted: [] };
      sourceGroups.set(source, group);
    }
    return group;
  }

  for (const item of decision.items) {
    if (item.kind === "tool") {
      const toolNames = Object.freeze(
        item.tools.map((tool) => cleanText(tool.name)),
      );
      retainedToolCount += toolNames.length;
      retainedTools.push(
        Object.freeze({
          server: cleanText(item.server),
          tools: toolNames,
          addressKind: toolAddressKind(item),
        }),
      );
      continue;
    }

    retainedSkills += 1;
    const foundOn = normalizeFoundOn(item.found_on);
    const entry = toSkillEntry(item, foundOn);
    if (foundOn.length > 1) multiSourceSkills += 1;
    if (foundOn.length === 0) {
      missingDiscoverySkills += 1;
      missingRetained.push(entry);
      continue;
    }
    for (const source of foundOn) {
      getOrCreateGroup(source).retained.push(entry);
    }
  }

  const omissions =
    decision.status === "continue" ? availability.unavailable : [];
  for (const unavailable of omissions) {
    const { item } = unavailable;
    if (item.kind === "tool") {
      const affected =
        unavailable.tools.length > 0
          ? unavailable.tools
          : item.tools.map((tool) => tool.name);
      const toolNames = Object.freeze(affected.map(cleanText));
      omittedToolCount += toolNames.length;
      omittedTools.push(
        Object.freeze({
          server: cleanText(item.server),
          tools: toolNames,
          reason: unavailable.reason,
          message: cleanText(unavailable.message),
        }),
      );
      continue;
    }

    omittedSkills += 1;
    const foundOn = normalizeFoundOn(item.found_on);
    const entry = toSkillEntry(item, foundOn, {
      reason: unavailable.reason,
      message: unavailable.message,
    });
    if (foundOn.length > 1) multiSourceSkills += 1;
    if (foundOn.length === 0) {
      missingDiscoverySkills += 1;
      missingOmitted.push(entry);
      continue;
    }
    for (const source of foundOn) {
      getOrCreateGroup(source).omitted.push(entry);
    }
  }

  const sources: readonly RemainingSourceCoverageGroup[] = Object.freeze(
    [...sourceGroups.values()]
      .sort((left, right) => compareCodeUnits(left.source, right.source))
      .map((group) => {
        const retainedCount = group.retained.length;
        const omittedCount = group.omitted.length;
        return Object.freeze({
          source: group.source,
          status: sourceStatus(retainedCount, omittedCount),
          totalCount: retainedCount + omittedCount,
          retainedCount,
          omittedCount,
          retained: Object.freeze([...group.retained]),
          omitted: Object.freeze([...group.omitted]),
        });
      }),
  );

  const representedSourceCount = sources.filter(
    (group) => group.retainedCount > 0,
  ).length;
  const lostSourceCount = sources.length - representedSourceCount;

  const missingDiscovery: MissingDiscoveryCoverage = Object.freeze({
    totalCount: missingRetained.length + missingOmitted.length,
    retainedCount: missingRetained.length,
    omittedCount: missingOmitted.length,
    retained: Object.freeze([...missingRetained]),
    omitted: Object.freeze([...missingOmitted]),
  });

  const frozenRetainedTools = Object.freeze([...retainedTools]);
  const frozenOmittedTools = Object.freeze([...omittedTools]);
  const frozenChosenItems = Object.freeze([...decision.items]);
  const frozenChoices = Object.freeze([...availability.choices]);

  const totals: RemainingSourceCoverageTotals = Object.freeze({
    uniqueSkills: retainedSkills + omittedSkills,
    retainedSkills,
    omittedSkills,
    multiSourceSkills,
    missingDiscoverySkills,
    sourceCount: sources.length,
    representedSourceCount,
    lostSourceCount,
    retainedToolServers: frozenRetainedTools.length,
    omittedToolServers: frozenOmittedTools.length,
    retainedToolCount,
    omittedToolCount,
  });

  const toolOnlyRemainder =
    decision.status === "continue" &&
    retainedSkills === 0 &&
    frozenRetainedTools.length > 0;

  return Object.freeze({
    choice,
    status: decision.status,
    availableChoices: frozenChoices,
    availability,
    chosenItems: frozenChosenItems,
    toolOnlyRemainder,
    informational: true,
    sources,
    missingDiscovery,
    retainedTools: frozenRetainedTools,
    omittedTools: frozenOmittedTools,
    totals,
    note: INFORMATIONAL_NOTE,
  });
}

function formatSkillLine(entry: RemainingSourceSkillEntry): string {
  const shared = entry.sharedSource
    ? ` (shared: ${entry.foundOn.join(", ")})`
    : "";
  const reason =
    entry.message === undefined
      ? ""
      : ` — ${entry.reason ?? "unavailable"}: ${entry.message}`;
  return `${entry.name} (${entry.path})${shared}${reason}`;
}

function noSelectionMessage(
  report: RemainingSourceCoverageReport,
): string | undefined {
  if (report.status === "cancelled") {
    return "Import cancelled. No items chosen to load.";
  }
  if (report.status === "needs-choice") {
    return `Choice not accepted. Available choices: ${report.availableChoices.join(", ")}. No items chosen to load.`;
  }
}

/**
 * Format a `RemainingSourceCoverageReport` as concise plain text suitable for
 * terminal output or accessible live regions.
 */
export function formatRemainingSourceCoverage(
  report: RemainingSourceCoverageReport,
): string {
  const message = noSelectionMessage(report);
  if (message !== undefined) return `${message}\n${report.note}`;

  const lines: string[] = [];
  if (report.toolOnlyRemainder) {
    lines.push(
      `Tool-only remainder: ${countLabel(report.totals.retainedToolServers, "tool server", "tool servers")} (${countLabel(report.totals.retainedToolCount, "tool", "tools")}) retained and 0 skills retained.`,
    );
  } else {
    lines.push(
      `Remaining coverage: ${countLabel(report.totals.retainedSkills, "skill", "skills")} retained, ${countLabel(report.totals.omittedSkills, "skill", "skills")} omitted across ${countLabel(report.totals.sourceCount, "discovery source", "discovery sources")} (${report.totals.representedSourceCount} represented, ${report.totals.lostSourceCount} lost).`,
    );
  }

  if (report.totals.multiSourceSkills > 0) {
    lines.push(
      `Note: ${countLabel(report.totals.multiSourceSkills, "skill is", "skills are")} listed on multiple discovery sites and counted under each site.`,
    );
  }

  if (report.sources.length > 0) {
    lines.push("Discovery sources:");
    for (const group of report.sources) {
      lines.push(
        `- ${group.source} [${group.status}]: ${group.retainedCount} retained, ${group.omittedCount} omitted`,
      );
      for (const entry of group.retained) {
        lines.push(`  retained: ${formatSkillLine(entry)}`);
      }
      for (const entry of group.omitted) {
        lines.push(`  omitted: ${formatSkillLine(entry)}`);
      }
    }
  } else {
    lines.push("Discovery sources: none recorded.");
  }

  if (report.missingDiscovery.totalCount > 0) {
    lines.push(
      `Missing discovery metadata (excluded from source totals): ${report.missingDiscovery.retainedCount} retained, ${report.missingDiscovery.omittedCount} omitted`,
    );
    for (const entry of report.missingDiscovery.retained) {
      lines.push(`  retained: ${formatSkillLine(entry)}`);
    }
    for (const entry of report.missingDiscovery.omitted) {
      lines.push(`  omitted: ${formatSkillLine(entry)}`);
    }
  }

  if (report.retainedTools.length > 0 || report.omittedTools.length > 0) {
    lines.push(
      `Tools (outside source totals): ${countLabel(report.totals.retainedToolServers, "server", "servers")} retained (${countLabel(report.totals.retainedToolCount, "tool", "tools")}), ${countLabel(report.totals.omittedToolServers, "server", "servers")} omitted (${countLabel(report.totals.omittedToolCount, "tool", "tools")})`,
    );
    for (const tool of report.retainedTools) {
      lines.push(
        `  retained server: ${tool.server} (${tool.addressKind}) — ${tool.tools.join(", ") || "no tools listed"}`,
      );
    }
    for (const tool of report.omittedTools) {
      lines.push(
        `  omitted server: ${tool.server} — ${tool.tools.join(", ") || "no tools listed"} — ${tool.reason}: ${tool.message}`,
      );
    }
  }

  lines.push(report.note);
  return lines.join("\n");
}

function renderSourceGroup(group: RemainingSourceCoverageGroup): ViewNode {
  const children: ViewNode[] = [
    el("h4", {}, `${group.source} (${group.status})`),
    el(
      "p",
      {},
      `${group.retainedCount} retained, ${group.omittedCount} omitted`,
    ),
  ];

  if (group.retained.length > 0) {
    children.push(
      el(
        "ul",
        { "aria-label": `Retained skills from ${group.source}` },
        ...group.retained.map((entry) =>
          el("li", {}, `Retained: ${formatSkillLine(entry)}`),
        ),
      ),
    );
  }

  if (group.omitted.length > 0) {
    children.push(
      el(
        "ul",
        { "aria-label": `Omitted skills from ${group.source}` },
        ...group.omitted.map((entry) =>
          el("li", {}, `Omitted: ${formatSkillLine(entry)}`),
        ),
      ),
    );
  }

  return el("li", {}, ...children);
}

/**
 * Render a passive read-only `ViewElement` section for the recipient picker.
 */
export function remainingSourceCoverageSection(
  report: RemainingSourceCoverageReport,
): ViewElement {
  const children: ViewNode[] = [
    el("h3", {}, "Remaining discovery source coverage"),
    el("p", {}, report.note),
  ];

  const message = noSelectionMessage(report);
  if (message !== undefined) {
    return el("section", {}, ...children, el("p", {}, message));
  }

  if (report.toolOnlyRemainder) {
    children.push(
      el(
        "p",
        {},
        `Only tools remain available (${countLabel(report.totals.retainedToolServers, "server", "servers")}, ${countLabel(report.totals.retainedToolCount, "tool", "tools")}); no skills remain.`,
      ),
    );
  }

  if (report.sources.length > 0) {
    children.push(
      el(
        "ul",
        { "aria-label": "Discovery sources" },
        ...report.sources.map(renderSourceGroup),
      ),
    );
  } else {
    children.push(el("p", {}, "No discovery sources recorded for skills."));
  }

  if (report.missingDiscovery.totalCount > 0) {
    children.push(
      el(
        "section",
        { "aria-label": "Skills without discovery metadata" },
        el("h4", {}, "Missing discovery metadata"),
        el(
          "p",
          {},
          `${report.missingDiscovery.retainedCount} retained, ${report.missingDiscovery.omittedCount} omitted (excluded from source totals).`,
        ),
        el(
          "ul",
          {},
          ...report.missingDiscovery.retained.map((entry) =>
            el("li", {}, `Retained: ${formatSkillLine(entry)}`),
          ),
          ...report.missingDiscovery.omitted.map((entry) =>
            el("li", {}, `Omitted: ${formatSkillLine(entry)}`),
          ),
        ),
      ),
    );
  }

  if (report.retainedTools.length > 0 || report.omittedTools.length > 0) {
    children.push(
      el(
        "section",
        { "aria-label": "Tool servers outside source totals" },
        el("h4", {}, "Tools (outside source totals)"),
        el(
          "ul",
          {},
          ...report.retainedTools.map((tool) =>
            el(
              "li",
              {},
              `Retained server: ${tool.server} (${tool.addressKind}) — ${tool.tools.join(", ") || "no tools listed"}`,
            ),
          ),
          ...report.omittedTools.map((tool) =>
            el(
              "li",
              {},
              `Omitted server: ${tool.server} — ${tool.tools.join(", ") || "no tools listed"} — ${tool.reason}: ${tool.message}`,
            ),
          ),
        ),
      ),
    );
  }

  return el("section", {}, ...children);
}
