/** Read-only explanation of name-in-use conflicts in missing-server reviews. */

import type { Belt, ToolServerItem } from "../../core/src/belt-reader.ts";
import beltSchema from "../../core/src/belt.schema.json" with { type: "json" };
import type {
  KnownServer,
  ServerPlan,
} from "../../core/src/missing-server-offer.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import {
  readServerOfferChoices,
  serverOfferDetailsView,
  type ServerOfferChoiceResult,
  type ServerOfferDetailsOptions,
} from "./server-offer-details.ts";

export type OriginDescription =
  | {
      readonly kind: "package";
      readonly ecosystem: "npm" | "oci";
      readonly packageName: string;
      readonly version: string;
      readonly raw: string;
    }
  | {
      readonly kind: "url";
      readonly url: string;
      readonly host: string;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: "missing" | "invalid" | "ambiguous";
      readonly detail: string;
    };

export type NameConflictKind =
  | "package-version-change"
  | "address-change"
  | "origin-unavailable"
  | "ambiguous-known-entries";

export type NameConflictToolStatus = "matched" | "unmatched" | "ambiguous";

export type NameConflictEntry = {
  readonly server: string;
  readonly conflictKind: NameConflictKind;
  readonly summary: string;
  readonly toolStatus: NameConflictToolStatus;
  /** Tool names from the supplied belt when uniquely matched; empty otherwise. */
  readonly tools: readonly string[];
  readonly proposedOrigin: OriginDescription;
  readonly knownOrigins: readonly OriginDescription[];
  readonly hasSetupChoice: false;
  readonly readOnly: true;
  readonly offersReplacement: false;
};

export type ServerOfferNameConflictSummary = {
  readonly conflicts: readonly NameConflictEntry[];
  readonly otherBlocked: readonly ServerPlan["blocked"][number][];
  readonly offeredServers: readonly string[];
  readonly presentServers: readonly string[];
  readonly skills: readonly string[];
  readonly blockedToolCount: number;
  readonly hasConflicts: boolean;
  readonly hasAmbiguousKnownEntries: boolean;
};

export type ServerOfferNameConflictViewResult =
  ServerOfferNameConflictSummary & {
    readonly view: PickerView;
  };

export type ServerOfferNameConflictChoiceResult = ServerOfferChoiceResult & {
  readonly nameConflicts: ServerOfferNameConflictSummary;
};

const originFields = beltSchema.$defs.toolServer.properties;
const packagePattern = new RegExp(originFields.package.pattern);
const urlPattern = new RegExp(originFields.url.pattern);

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function parseOrigin(entry: {
  readonly package?: string;
  readonly url?: string;
}): OriginDescription {
  const hasPackage = entry.package !== undefined;
  const hasUrl = entry.url !== undefined;

  if (hasPackage && hasUrl) {
    return {
      kind: "unavailable",
      reason: "ambiguous",
      detail:
        "Both a package and an HTTPS address were supplied, so the origin is ambiguous.",
    };
  }

  if (!hasPackage && !hasUrl) {
    return {
      kind: "unavailable",
      reason: "missing",
      detail: "No package or HTTPS address was supplied.",
    };
  }

  if (hasPackage) {
    const raw = entry.package!;
    if (
      raw.length > originFields.package.maxLength ||
      !packagePattern.test(raw)
    ) {
      return {
        kind: "unavailable",
        reason: "invalid",
        detail: "The supplied package reference is not valid.",
      };
    }
    const colon = raw.indexOf(":");
    const at = raw.lastIndexOf("@");
    if (colon < 1 || at <= colon + 1 || at === raw.length - 1) {
      return {
        kind: "unavailable",
        reason: "invalid",
        detail: "The supplied package reference is not valid.",
      };
    }
    const ecosystem = raw.slice(0, colon);
    if (ecosystem !== "npm" && ecosystem !== "oci") {
      return {
        kind: "unavailable",
        reason: "invalid",
        detail: "The supplied package ecosystem is not supported.",
      };
    }
    return {
      kind: "package",
      ecosystem,
      packageName: raw.slice(colon + 1, at),
      version: raw.slice(at + 1),
      raw,
    };
  }

  const raw = entry.url!;
  if (raw.length > originFields.url.maxLength || !urlPattern.test(raw)) {
    return {
      kind: "unavailable",
      reason: "invalid",
      detail: "The supplied HTTPS address is not valid.",
    };
  }
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol !== "https:" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      parsed.host === ""
    ) {
      return {
        kind: "unavailable",
        reason: "invalid",
        detail: "The supplied HTTPS address is not valid.",
      };
    }
    return {
      kind: "url",
      url: parsed.href,
      host: parsed.host,
    };
  } catch {
    return {
      kind: "unavailable",
      reason: "invalid",
      detail: "The supplied HTTPS address is not valid.",
    };
  }
}

function sameOrigin(a: OriginDescription, b: OriginDescription): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "package" && b.kind === "package") {
    return (
      a.ecosystem === b.ecosystem &&
      a.packageName === b.packageName &&
      a.version === b.version
    );
  }
  if (a.kind === "url" && b.kind === "url") {
    return a.url === b.url;
  }
  return false;
}

function classifyConflict(
  server: string,
  proposed: OriginDescription,
  knownOrigins: readonly OriginDescription[],
): { conflictKind: NameConflictKind; summary: string } {
  const safeServer = cleanText(server);

  if (knownOrigins.length === 0) {
    return {
      conflictKind: "origin-unavailable",
      summary: `Blocked: "${safeServer}" is marked name-in-use, but no matching entry was found in the supplied known-server inventory. The origin could not be compared and no replacement is offered.`,
    };
  }

  if (knownOrigins.length > 1) {
    return {
      conflictKind: "ambiguous-known-entries",
      summary: `Blocked: ${knownOrigins.length} known entries share the name "${safeServer}" and cannot be uniquely matched. Review each known origin below. This entry stays read-only and no replacement is offered.`,
    };
  }

  const known = knownOrigins[0];
  if (proposed.kind === "unavailable" || known.kind === "unavailable") {
    return {
      conflictKind: "origin-unavailable",
      summary: `Blocked: "${safeServer}" is already in use, but origin details are unavailable for a full comparison. This entry stays read-only and no replacement is offered.`,
    };
  }

  if (
    proposed.kind === "package" &&
    known.kind === "package" &&
    proposed.ecosystem === known.ecosystem &&
    proposed.packageName === known.packageName &&
    proposed.version !== known.version
  ) {
    return {
      conflictKind: "package-version-change",
      summary: `Blocked: "${safeServer}" is already known for package ${cleanText(`${known.ecosystem}:${known.packageName}`)} at version ${cleanText(known.version)}, while the belt proposes version ${cleanText(proposed.version)}. This entry stays read-only and no replacement is offered.`,
    };
  }

  if (sameOrigin(proposed, known)) {
    return {
      conflictKind: "origin-unavailable",
      summary: `Blocked: "${safeServer}" is marked name-in-use in the plan, but the supplied belt and known-server inventory show the same origin. This entry stays read-only and no replacement is offered.`,
    };
  }

  return {
    conflictKind: "address-change",
    summary: `Blocked: "${safeServer}" is already known at a different address than the one proposed by the belt. This entry stays read-only and no replacement is offered.`,
  };
}

function conflictKindLabel(kind: NameConflictKind): string {
  switch (kind) {
    case "package-version-change":
      return "Package version change";
    case "address-change":
      return "Address change";
    case "origin-unavailable":
      return "Origin details unavailable";
    case "ambiguous-known-entries":
      return "Multiple known entries (cannot be uniquely matched)";
  }
}

function countByName(names: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

function toolItemsByServer(belt: Belt): Map<string, ToolServerItem[]> {
  const map = new Map<string, ToolServerItem[]>();
  for (const item of belt.items) {
    if (item.kind !== "tool") continue;
    const existing = map.get(item.server);
    if (existing === undefined) {
      map.set(item.server, [item]);
    } else {
      existing.push(item);
    }
  }
  return map;
}

function isViewElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function sectionHeadingText(node: ViewNode): string | undefined {
  if (!isViewElement(node) || node.tag !== "section") return undefined;
  const heading = node.children.find(
    (child): child is ViewElement => isViewElement(child) && child.tag === "h2",
  );
  if (heading === undefined || heading.children.length !== 1) return undefined;
  const text = heading.children[0];
  return typeof text === "string" ? text : undefined;
}

/** Compose a ServerPlan, reviewed Belt, and KnownServer inventory to explain name-in-use conflicts without side effects. */
export function summarizeNameConflicts(
  plan: ServerPlan,
  belt: Belt,
  known: readonly KnownServer[],
): ServerOfferNameConflictSummary {
  const itemsByServer = toolItemsByServer(belt);
  const blockedCounts = countByName(plan.blocked.map((entry) => entry.server));
  const offerCounts = countByName(plan.offers.map((offer) => offer.server));
  const presentCounts = countByName(plan.present);

  const conflicts: NameConflictEntry[] = [];
  const otherBlocked: ServerPlan["blocked"][number][] = [];

  for (const entry of plan.blocked) {
    if (entry.reason !== "name-in-use") {
      otherBlocked.push(entry);
      continue;
    }

    const beltMatches = itemsByServer.get(entry.server) ?? [];
    const blockedCount = blockedCounts.get(entry.server) ?? 0;
    const offerCount = offerCounts.get(entry.server) ?? 0;
    const presentCount = presentCounts.get(entry.server) ?? 0;

    let toolStatus: NameConflictToolStatus;
    let tools: readonly string[];
    let proposedOrigin: OriginDescription;

    if (beltMatches.length === 0) {
      toolStatus = "unmatched";
      tools = [];
      proposedOrigin = {
        kind: "unavailable",
        reason: "missing",
        detail:
          "No matching server entry was found in the supplied belt, so the proposed origin and dependent tools are unavailable.",
      };
    } else if (
      beltMatches.length > 1 ||
      blockedCount > 1 ||
      offerCount > 0 ||
      presentCount > 0
    ) {
      toolStatus = "ambiguous";
      tools = [];
      proposedOrigin = {
        kind: "unavailable",
        reason: "ambiguous",
        detail:
          "Multiple entries match this server name in the supplied belt or plan, so the proposed origin and dependent tools were not guessed.",
      };
    } else {
      const matched = beltMatches[0];
      toolStatus = "matched";
      tools = matched.tools.map((tool) => tool.name);
      proposedOrigin = parseOrigin(matched);
    }

    const knownMatches = known.filter((item) => item.server === entry.server);
    const knownOrigins = knownMatches.map(parseOrigin);
    const { conflictKind, summary } = classifyConflict(
      entry.server,
      proposedOrigin,
      knownOrigins,
    );

    conflicts.push({
      server: entry.server,
      conflictKind,
      summary,
      toolStatus,
      tools,
      proposedOrigin,
      knownOrigins,
      hasSetupChoice: false,
      readOnly: true,
      offersReplacement: false,
    });
  }

  const skills = belt.items
    .filter((item) => item.kind === "skill")
    .map((item) => item.name);

  const blockedToolCount = conflicts.reduce(
    (sum, conflict) => sum + conflict.tools.length,
    0,
  );

  return {
    conflicts,
    otherBlocked,
    offeredServers: plan.offers.map((offer) => offer.server),
    presentServers: [...plan.present],
    skills,
    blockedToolCount,
    hasConflicts: conflicts.length > 0,
    hasAmbiguousKnownEntries: conflicts.some(
      (conflict) => conflict.conflictKind === "ambiguous-known-entries",
    ),
  };
}

function renderOriginDetails(
  label: string,
  origin: OriginDescription,
): ViewNode[] {
  if (origin.kind === "package") {
    return [
      el("dt", {}, `${label} package`),
      el(
        "dd",
        {},
        el("code", {}, cleanText(`${origin.ecosystem}:${origin.packageName}`)),
      ),
      el("dt", {}, `${label} version`),
      el("dd", {}, el("code", {}, cleanText(origin.version))),
    ];
  }
  if (origin.kind === "url") {
    return [
      el("dt", {}, `${label} HTTPS address`),
      el("dd", {}, el("code", {}, cleanText(origin.url))),
      el("dt", {}, `${label} host`),
      el("dd", {}, el("code", {}, cleanText(origin.host))),
    ];
  }
  return [
    el("dt", {}, `${label} origin`),
    el("dd", {}, cleanText(origin.detail)),
  ];
}

function renderDependentTools(entry: NameConflictEntry): ViewNode[] {
  if (entry.toolStatus === "unmatched") {
    return [
      el("dt", {}, "Dependent offered tools"),
      el(
        "dd",
        {},
        "Unavailable: no matching server entry was found in the supplied belt.",
      ),
    ];
  }
  if (entry.toolStatus === "ambiguous") {
    return [
      el("dt", {}, "Dependent offered tools"),
      el(
        "dd",
        {},
        "Unavailable: multiple belt or plan entries share this server name, so tools were not guessed.",
      ),
    ];
  }
  if (entry.tools.length === 0) {
    return [
      el("dt", {}, "Dependent offered tools"),
      el("dd", {}, "No tools listed for this server."),
    ];
  }
  return [
    el("dt", {}, "Dependent offered tools"),
    el(
      "dd",
      {},
      el(
        "ul",
        {},
        ...entry.tools.map((tool) =>
          el("li", {}, el("code", {}, cleanText(tool))),
        ),
      ),
    ),
  ];
}

function renderConflictSection(
  summary: ServerOfferNameConflictSummary,
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, "Name-in-use conflicts"),
    el(
      "p",
      {},
      "Conflicting entries are read-only and keep their existing server unchanged. No replacement is offered here, no credentials are collected, nothing is installed or contacted, and no settings are modified.",
    ),
    summary.conflicts.length === 0
      ? el("p", {}, "No name-in-use conflicts in this plan.")
      : el(
          "ul",
          {},
          ...summary.conflicts.map((entry) => {
            const originRows: ViewNode[] = [
              ...renderOriginDetails("Proposed", entry.proposedOrigin),
            ];
            if (entry.knownOrigins.length === 0) {
              originRows.push(
                el("dt", {}, "Known origin"),
                el(
                  "dd",
                  {},
                  "No known server entry with this name was supplied in the inventory.",
                ),
              );
            } else {
              entry.knownOrigins.forEach((knownOrigin, index) => {
                const label =
                  entry.knownOrigins.length > 1
                    ? `Known ${index + 1}`
                    : "Known";
                originRows.push(...renderOriginDetails(label, knownOrigin));
              });
            }
            originRows.push(...renderDependentTools(entry));

            return el(
              "li",
              {},
              el("h3", {}, cleanText(entry.server)),
              el(
                "p",
                {},
                el("strong", {}, conflictKindLabel(entry.conflictKind)),
              ),
              el("p", {}, cleanText(entry.summary)),
              el("dl", {}, ...originRows),
              el(
                "p",
                {},
                "Read-only: no setup choice or replacement is offered for this server.",
              ),
            );
          }),
        ),
  );
}

function renderSkillsSection(skills: readonly string[]): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, "Skills in this belt"),
    skills.length === 0
      ? el("p", {}, "No skills listed in this belt.")
      : el(
          "div",
          {},
          el(
            "p",
            {},
            "These skills remain available even if you refuse an offered server or leave a conflicting server read-only.",
          ),
          el(
            "ul",
            {},
            ...skills.map((skill) =>
              el("li", {}, el("code", {}, cleanText(skill))),
            ),
          ),
        ),
  );
}

/** Build a PickerView that explains name-in-use conflicts while leaving unrelated offers reviewable. */
export function serverOfferNameConflictReviewView(
  plan: ServerPlan,
  belt: Belt,
  known: readonly KnownServer[],
  options?: ServerOfferDetailsOptions,
): ServerOfferNameConflictViewResult {
  const summary = summarizeNameConflicts(plan, belt, known);
  const baseView = serverOfferDetailsView(plan, options);

  const body: ViewNode[] = [];
  let inserted = false;
  for (const node of baseView.body) {
    body.push(node);
    if (sectionHeadingText(node) === "Blocked servers") {
      body.push(renderConflictSection(summary));
      inserted = true;
    }
  }
  if (!inserted) {
    body.push(renderConflictSection(summary));
  }
  body.push(renderSkillsSection(summary.skills));

  const baseAnnouncement =
    baseView.announcement === null ? "" : `${baseView.announcement} `;
  const conflictCount = summary.conflicts.length;
  const conflictAnnouncement =
    conflictCount === 0
      ? "No name-in-use conflicts."
      : summary.hasAmbiguousKnownEntries
        ? `${conflictCount} name-in-use ${conflictCount === 1 ? "conflict" : "conflicts"} (read-only); some known entries cannot be uniquely matched.`
        : `${conflictCount} name-in-use ${conflictCount === 1 ? "conflict" : "conflicts"} (read-only); no replacement offered.`;

  return {
    ...summary,
    view: {
      title: baseView.title,
      body,
      announcement: `${baseAnnouncement}${conflictAnnouncement}`,
    },
  };
}

/** Read proposed choices for unrelated offers through the existing form and attach conflict details. */
export function readServerOfferChoicesWithNameConflictReview(
  values: ActionValues,
  plan: ServerPlan,
  belt: Belt,
  known: readonly KnownServer[],
): ServerOfferNameConflictChoiceResult {
  const choiceResult = readServerOfferChoices(values, plan);
  let notice: string;
  if (choiceResult.status === "invalid") {
    notice = choiceResult.message;
  } else {
    const unansweredCount = choiceResult.choices.filter(
      (entry) => entry.decision === "unanswered",
    ).length;
    const noticeParts = ["Proposed choices recorded for review only."];
    if (unansweredCount > 0) {
      noticeParts.push(
        `${unansweredCount} ${unansweredCount === 1 ? "offer" : "offers"} still unanswered.`,
      );
    }
    if (choiceResult.hasRefused) {
      noticeParts.push("Other offers remain available after a refusal.");
    }
    notice = noticeParts.join(" ");
  }

  const composed = serverOfferNameConflictReviewView(plan, belt, known, {
    choices: choiceResult.choices,
    notice,
  });

  return {
    ...choiceResult,
    view: composed.view,
    nameConflicts: {
      conflicts: composed.conflicts,
      otherBlocked: composed.otherBlocked,
      offeredServers: composed.offeredServers,
      presentServers: composed.presentServers,
      skills: composed.skills,
      blockedToolCount: composed.blockedToolCount,
      hasConflicts: composed.hasConflicts,
      hasAmbiguousKnownEntries: composed.hasAmbiguousKnownEntries,
    },
  };
}
