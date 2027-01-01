/**
 * Sender-facing recipient checklist built from an export portability preflight.
 *
 * Groups affected skills by repository and affected tools by addressless or
 * conflicting server, keeping each distinct item and its exact revision once
 * per origin. Preserves separate wording for private and unknown repository
 * visibility, counts affected items separately from origins to check, and
 * explicitly avoids predicting that public items will load.
 *
 * Performs no serialization, credential handling, sharing, network access, or
 * mutation of inputs.
 */

import {
  verifyExportPreflightRevision,
  type ExportPortabilityPreflightResult,
  type SelectedLibraryEntry,
} from "./export-portability-preflight.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type RecipientChecklistStatus =
  "clear" | "warnings" | "cancelled" | "stale";

export type RecipientChecklistSkillItem = {
  readonly name: string;
  readonly path: string;
  readonly commit: string;
  readonly visibility: "private" | "unknown";
};

export type RecipientChecklistRepositoryGroup = {
  readonly repo: string;
  readonly visibility: "private" | "unknown" | "mixed";
  readonly visibilities: readonly ("private" | "unknown")[];
  readonly items: readonly RecipientChecklistSkillItem[];
  readonly itemCount: number;
  readonly guidance: string;
};

export type RecipientChecklistToolItem = {
  readonly name: string;
  readonly revision: string | null;
};

export type RecipientChecklistServerGroup = {
  readonly server: string;
  readonly originKind: "missing" | "conflicting" | "mixed";
  readonly originKinds: readonly ("missing" | "conflicting")[];
  readonly tools: readonly RecipientChecklistToolItem[];
  readonly toolCount: number;
  readonly guidance: string;
};

export type RecipientChecklistCounts = {
  readonly affectedSkillItems: number;
  readonly repositoriesToCheck: number;
  readonly privateRepositoriesToCheck: number;
  readonly unknownVisibilityRepositoriesToCheck: number;
  readonly privateSkillItems: number;
  readonly unknownVisibilitySkillItems: number;
  readonly affectedToolItems: number;
  readonly serversToCheck: number;
  readonly missingOriginServersToCheck: number;
  readonly conflictingOriginServersToCheck: number;
  readonly totalAffectedItems: number;
  readonly totalOriginsToCheck: number;
};

export type ExportWarningRecipientChecklist = {
  readonly status: RecipientChecklistStatus;
  readonly readOnly: true;
  readonly exported: false;
  readonly shared: false;
  readonly serialized: false;
  readonly handledCredentials: false;
  readonly contactedNetwork: false;
  readonly publicLoadPrediction: "not_predicted";
  readonly entryId: string;
  readonly entryName: string;
  readonly entryVersion: string;
  readonly entryRevision: string;
  readonly repositories: readonly RecipientChecklistRepositoryGroup[];
  readonly servers: readonly RecipientChecklistServerGroup[];
  readonly counts: RecipientChecklistCounts;
  readonly summary: string;
  readonly disclaimer: string;
};

export type ExportWarningRecipientChecklistOptions = {
  readonly entry?: SelectedLibraryEntry;
};

const NON_PREDICTION_DISCLAIMER =
  "This checklist summarizes portability warnings from the preflight review only. It does not predict that public items will load for a recipient.";

const PRIVATE_REPO_GUIDANCE =
  "Private repository: a recipient may need access to this repository before loading its skills.";

const UNKNOWN_VISIBILITY_GUIDANCE =
  "Unknown visibility: confirm whether this repository is public or private; a recipient may need access if it is private.";

const MISSING_SERVER_GUIDANCE =
  "Missing server origin: this belt has no package or URL origin for this server, so a recipient may need to configure it separately.";

const CONFLICTING_SERVER_GUIDANCE =
  "Conflicting server origin: this server has both a package and a URL origin instead of one portable origin, so a recipient may need the intended origin confirmed.";

const UNSAFE_TEXT_PATTERN =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;
const URL_SCHEME_PATTERN = /\b(?:https?|ssh|git|ftp):\/\/\S+/gi;

function sanitizeText(value: string): string {
  return value
    .replace(UNSAFE_TEXT_PATTERN, "")
    .replace(URL_SCHEME_PATTERN, "[address omitted]")
    .trim();
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function emptyCounts(): RecipientChecklistCounts {
  return Object.freeze({
    affectedSkillItems: 0,
    repositoriesToCheck: 0,
    privateRepositoriesToCheck: 0,
    unknownVisibilityRepositoriesToCheck: 0,
    privateSkillItems: 0,
    unknownVisibilitySkillItems: 0,
    affectedToolItems: 0,
    serversToCheck: 0,
    missingOriginServersToCheck: 0,
    conflictingOriginServersToCheck: 0,
    totalAffectedItems: 0,
    totalOriginsToCheck: 0,
  });
}

function makeEmptyChecklist(
  review: ExportPortabilityPreflightResult,
  status: "clear" | "cancelled" | "stale",
  summary: string,
): ExportWarningRecipientChecklist {
  return Object.freeze({
    status,
    readOnly: true,
    exported: false,
    shared: false,
    serialized: false,
    handledCredentials: false,
    contactedNetwork: false,
    publicLoadPrediction: "not_predicted",
    entryId: sanitizeText(review.entryId),
    entryName: sanitizeText(review.entryName),
    entryVersion: sanitizeText(review.entryVersion),
    entryRevision: sanitizeText(review.entryRevision),
    repositories: Object.freeze([] as const),
    servers: Object.freeze([] as const),
    counts: emptyCounts(),
    summary,
    disclaimer: NON_PREDICTION_DISCLAIMER,
  });
}

function buildRepositoryGuidance(
  visibilities: readonly ("private" | "unknown")[],
): string {
  const hasPrivate = visibilities.includes("private");
  const hasUnknown = visibilities.includes("unknown");
  if (hasPrivate && hasUnknown) {
    return `${PRIVATE_REPO_GUIDANCE} ${UNKNOWN_VISIBILITY_GUIDANCE}`;
  }
  return hasPrivate ? PRIVATE_REPO_GUIDANCE : UNKNOWN_VISIBILITY_GUIDANCE;
}

function buildServerGuidance(
  originKinds: readonly ("missing" | "conflicting")[],
): string {
  const hasMissing = originKinds.includes("missing");
  const hasConflicting = originKinds.includes("conflicting");
  if (hasMissing && hasConflicting) {
    return `${MISSING_SERVER_GUIDANCE} ${CONFLICTING_SERVER_GUIDANCE}`;
  }
  return hasMissing ? MISSING_SERVER_GUIDANCE : CONFLICTING_SERVER_GUIDANCE;
}

function hasNonBlankText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function indexNonPortableToolRevisions(
  entry: SelectedLibraryEntry | undefined,
): Map<string, Map<string, string[]>> {
  const byServer = new Map<string, Map<string, string[]>>();
  if (!entry) return byServer;
  for (const item of entry.belt.items) {
    if (item.kind !== "tool") continue;
    const hasPackage = hasNonBlankText(item.package);
    const hasUrl = hasNonBlankText(item.url);
    const isNonPortable = hasPackage === hasUrl;
    if (!isNonPortable) continue;

    const server = sanitizeText(item.server);
    let toolsByName = byServer.get(server);
    if (!toolsByName) {
      toolsByName = new Map<string, string[]>();
      byServer.set(server, toolsByName);
    }
    for (const tool of item.tools) {
      const name = sanitizeText(tool.name);
      const revision = sanitizeText(tool.fingerprint);
      let revisions = toolsByName.get(name);
      if (!revisions) {
        revisions = [];
        toolsByName.set(name, revisions);
      }
      if (!revisions.includes(revision)) {
        revisions.push(revision);
      }
    }
  }
  return byServer;
}

function addSkillWarning(
  repoGroups: Map<
    string,
    {
      repo: string;
      visibilities: Set<"private" | "unknown">;
      items: Map<
        string,
        Map<
          string,
          Map<string, Map<"private" | "unknown", RecipientChecklistSkillItem>>
        >
      >;
    }
  >,
  warning: {
    readonly skillName: string;
    readonly repo: string;
    readonly path: string;
    readonly commit: string;
    readonly visibility: "private" | "unknown";
  },
): void {
  const repo = sanitizeText(warning.repo).toLowerCase();
  const name = sanitizeText(warning.skillName);
  const path = sanitizeText(warning.path);
  const commit = sanitizeText(warning.commit);
  const visibility = warning.visibility;

  let group = repoGroups.get(repo);
  if (!group) {
    group = {
      repo,
      visibilities: new Set(),
      items: new Map(),
    };
    repoGroups.set(repo, group);
  }
  group.visibilities.add(visibility);

  let byPath = group.items.get(name);
  if (!byPath) {
    byPath = new Map();
    group.items.set(name, byPath);
  }
  let byCommit = byPath.get(path);
  if (!byCommit) {
    byCommit = new Map();
    byPath.set(path, byCommit);
  }
  let byVisibility = byCommit.get(commit);
  if (!byVisibility) {
    byVisibility = new Map();
    byCommit.set(commit, byVisibility);
  }
  if (!byVisibility.has(visibility)) {
    byVisibility.set(
      visibility,
      Object.freeze({ name, path, commit, visibility }),
    );
  }
}

function addToolEntry(
  toolsMap: Map<string, Set<string | null>>,
  name: string,
  revision: string | null,
): void {
  let revisions = toolsMap.get(name);
  if (!revisions) {
    revisions = new Set();
    toolsMap.set(name, revisions);
  }
  revisions.add(revision);
}

/**
 * Build a fresh, read-only sender-facing checklist from a portability preflight
 * result. Pass a new preflight result to replace any earlier checklist.
 *
 * When `options.entry` is supplied, its revision must match the preflight
 * review; matching entries let tool items display exact SHA-256 fingerprints.
 */
export function buildExportWarningRecipientChecklist(
  review: ExportPortabilityPreflightResult,
  options: ExportWarningRecipientChecklistOptions = {},
): ExportWarningRecipientChecklist {
  if (review.status === "cancelled") {
    return makeEmptyChecklist(
      review,
      "cancelled",
      "Export portability review was cancelled. No recipient checklist is shown.",
    );
  }

  if (options.entry !== undefined) {
    const check = verifyExportPreflightRevision(review, options.entry);
    if (!check.ok) {
      return makeEmptyChecklist(review, "stale", check.message);
    }
  }

  if (review.warnings.length === 0) {
    return makeEmptyChecklist(
      review,
      "clear",
      "No portability warnings were found in this preflight review. 0 affected items across 0 origins to check.",
    );
  }

  const repoGroups = new Map<
    string,
    {
      repo: string;
      visibilities: Set<"private" | "unknown">;
      items: Map<
        string,
        Map<
          string,
          Map<string, Map<"private" | "unknown", RecipientChecklistSkillItem>>
        >
      >;
    }
  >();

  const serverGroups = new Map<
    string,
    {
      server: string;
      originKinds: Set<"missing" | "conflicting">;
      tools: Map<string, Set<string | null>>;
    }
  >();

  const toolRevisionsByServer = indexNonPortableToolRevisions(options.entry);

  for (const warning of review.warnings) {
    if (
      warning.code === "private_repository_skill" ||
      warning.code === "unknown_repository_visibility"
    ) {
      addSkillWarning(repoGroups, warning);
      continue;
    }

    const server = sanitizeText(warning.server);
    let group = serverGroups.get(server);
    if (!group) {
      group = {
        server,
        originKinds: new Set(),
        tools: new Map(),
      };
      serverGroups.set(server, group);
    }
    group.originKinds.add(warning.originKind);

    const serverRevisions = toolRevisionsByServer.get(server);
    for (const rawToolName of warning.affectedTools) {
      const name = sanitizeText(rawToolName);
      const revisions = serverRevisions?.get(name);
      if (revisions && revisions.length > 0) {
        for (const revision of revisions) {
          addToolEntry(group.tools, name, revision);
        }
      } else {
        addToolEntry(group.tools, name, null);
      }
    }
  }

  let affectedSkillItems = 0;
  let privateSkillItems = 0;
  let unknownVisibilitySkillItems = 0;
  let privateRepositoriesToCheck = 0;
  let unknownVisibilityRepositoriesToCheck = 0;

  const repositories: RecipientChecklistRepositoryGroup[] = Array.from(
    repoGroups.values(),
  )
    .sort((left, right) => compareCodeUnits(left.repo, right.repo))
    .map((group) => {
      const items: RecipientChecklistSkillItem[] = [];
      for (const byPath of group.items.values()) {
        for (const byCommit of byPath.values()) {
          for (const byVisibility of byCommit.values()) {
            for (const item of byVisibility.values()) {
              items.push(item);
            }
          }
        }
      }
      items.sort(
        (left, right) =>
          compareCodeUnits(left.name, right.name) ||
          compareCodeUnits(left.path, right.path) ||
          compareCodeUnits(left.commit, right.commit) ||
          compareCodeUnits(left.visibility, right.visibility),
      );

      for (const item of items) {
        affectedSkillItems += 1;
        if (item.visibility === "private") privateSkillItems += 1;
        else unknownVisibilitySkillItems += 1;
      }

      const visibilities: readonly ("private" | "unknown")[] = Object.freeze(
        Array.from(group.visibilities).sort(compareCodeUnits),
      );
      if (visibilities.includes("private")) privateRepositoriesToCheck += 1;
      if (visibilities.includes("unknown")) {
        unknownVisibilityRepositoriesToCheck += 1;
      }
      const visibility = visibilities.length === 1 ? visibilities[0] : "mixed";

      return Object.freeze({
        repo: group.repo,
        visibility,
        visibilities,
        items: Object.freeze(items),
        itemCount: items.length,
        guidance: buildRepositoryGuidance(visibilities),
      });
    });

  let affectedToolItems = 0;
  let missingOriginServersToCheck = 0;
  let conflictingOriginServersToCheck = 0;

  const servers: RecipientChecklistServerGroup[] = Array.from(
    serverGroups.values(),
  )
    .sort((left, right) => compareCodeUnits(left.server, right.server))
    .map((group) => {
      const tools: RecipientChecklistToolItem[] = [];
      for (const [name, revisions] of group.tools.entries()) {
        for (const revision of revisions) {
          tools.push(Object.freeze({ name, revision }));
        }
      }
      tools.sort(
        (left, right) =>
          compareCodeUnits(left.name, right.name) ||
          compareCodeUnits(left.revision ?? "", right.revision ?? ""),
      );
      affectedToolItems += tools.length;

      const originKinds: readonly ("missing" | "conflicting")[] = Object.freeze(
        Array.from(group.originKinds).sort(compareCodeUnits),
      );
      if (originKinds.includes("missing")) missingOriginServersToCheck += 1;
      if (originKinds.includes("conflicting")) {
        conflictingOriginServersToCheck += 1;
      }
      const originKind = originKinds.length === 1 ? originKinds[0] : "mixed";

      return Object.freeze({
        server: group.server,
        originKind,
        originKinds,
        tools: Object.freeze(tools),
        toolCount: tools.length,
        guidance: buildServerGuidance(originKinds),
      });
    });

  const repositoriesToCheck = repositories.length;
  const serversToCheck = servers.length;
  const totalAffectedItems = affectedSkillItems + affectedToolItems;
  const totalOriginsToCheck = repositoriesToCheck + serversToCheck;

  const counts: RecipientChecklistCounts = Object.freeze({
    affectedSkillItems,
    repositoriesToCheck,
    privateRepositoriesToCheck,
    unknownVisibilityRepositoriesToCheck,
    privateSkillItems,
    unknownVisibilitySkillItems,
    affectedToolItems,
    serversToCheck,
    missingOriginServersToCheck,
    conflictingOriginServersToCheck,
    totalAffectedItems,
    totalOriginsToCheck,
  });

  const summaryParts = [
    `${plural(totalAffectedItems, "affected item", "affected items")} across ${plural(totalOriginsToCheck, "origin", "origins")} to check.`,
  ];
  if (repositoriesToCheck > 0) {
    summaryParts.push(
      `${plural(affectedSkillItems, "affected skill", "affected skills")} across ${plural(repositoriesToCheck, "repository", "repositories")}.`,
    );
  }
  if (serversToCheck > 0) {
    summaryParts.push(
      `${plural(affectedToolItems, "affected tool", "affected tools")} across ${plural(serversToCheck, "server", "servers")}.`,
    );
  }

  return Object.freeze({
    status: "warnings",
    readOnly: true,
    exported: false,
    shared: false,
    serialized: false,
    handledCredentials: false,
    contactedNetwork: false,
    publicLoadPrediction: "not_predicted",
    entryId: sanitizeText(review.entryId),
    entryName: sanitizeText(review.entryName),
    entryVersion: sanitizeText(review.entryVersion),
    entryRevision: sanitizeText(review.entryRevision),
    repositories: Object.freeze(repositories),
    servers: Object.freeze(servers),
    counts,
    summary: summaryParts.join(" "),
    disclaimer: NON_PREDICTION_DISCLAIMER,
  });
}

function renderRepositorySection(
  group: RecipientChecklistRepositoryGroup,
): ViewNode {
  const heading = `${group.repo} (${group.visibility}, ${plural(group.itemCount, "affected skill", "affected skills")})`;
  const itemNodes = group.items.map((item) =>
    el(
      "li",
      {},
      `${item.name} — path: ${item.path}; visibility: ${item.visibility}; commit: `,
      el("code", {}, item.commit),
    ),
  );
  return el(
    "section",
    {},
    el("h3", {}, heading),
    el("p", {}, group.guidance),
    el("ul", {}, ...itemNodes),
  );
}

function renderServerSection(group: RecipientChecklistServerGroup): ViewNode {
  const heading = `${group.server} (${group.originKind} origin, ${plural(group.toolCount, "affected tool", "affected tools")})`;
  const toolNodes =
    group.tools.length === 0
      ? [el("li", {}, "No affected tools listed.")]
      : group.tools.map((tool) =>
          tool.revision === null
            ? el("li", {}, `${tool.name} — revision not included in preflight`)
            : el(
                "li",
                {},
                `${tool.name} — revision: `,
                el("code", {}, tool.revision),
              ),
        );
  return el(
    "section",
    {},
    el("h3", {}, heading),
    el("p", {}, group.guidance),
    el("ul", {}, ...toolNodes),
  );
}

/**
 * Render a local, read-only sender-facing checklist view. Never adds sharing,
 * export, credential, or network actions.
 */
export function renderExportWarningRecipientChecklist(
  checklist: ExportWarningRecipientChecklist,
): PickerView {
  const title = "Recipient checklist for export portability warnings";

  if (checklist.status === "cancelled" || checklist.status === "stale") {
    return {
      title,
      body: [el("p", {}, checklist.summary), el("p", {}, checklist.disclaimer)],
      announcement: checklist.summary,
    };
  }

  if (checklist.status === "clear") {
    return {
      title,
      body: [el("p", {}, checklist.summary), el("p", {}, checklist.disclaimer)],
      announcement: checklist.summary,
    };
  }

  const body: ViewNode[] = [
    el("p", {}, checklist.summary),
    el("p", {}, checklist.disclaimer),
  ];

  if (checklist.repositories.length > 0) {
    body.push(
      el(
        "h2",
        {},
        `Repositories to check (${checklist.counts.repositoriesToCheck})`,
      ),
    );
    for (const group of checklist.repositories) {
      body.push(renderRepositorySection(group));
    }
  }

  if (checklist.servers.length > 0) {
    body.push(
      el("h2", {}, `Servers to check (${checklist.counts.serversToCheck})`),
    );
    for (const group of checklist.servers) {
      body.push(renderServerSection(group));
    }
  }

  return {
    title,
    body,
    announcement: checklist.summary,
  };
}
