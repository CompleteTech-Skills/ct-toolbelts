/** Pure batch adapter that evaluates a belt's named tools with decideApproval. */

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalEvidence,
  type ApprovalFacts,
  type ApprovalOperation,
  type ApprovalScope,
  type ApprovalSetting,
  type ScanEvidence,
} from "./approval-decisions.ts";
import type { Belt, BeltItem } from "./belt-reader.ts";

/** Caller-supplied per-tool facts required alongside the belt definition. */
export interface NamedToolFact {
  readonly server: string;
  readonly name: string;
  readonly isNewItem?: boolean;
  readonly scan?: ScanEvidence;
  readonly evidence?: ApprovalEvidence;
}

/** Input to decideNamedTools. All facts must be supplied by the caller. */
export interface NamedToolDecisionInput {
  readonly belt: Pick<Belt, "items">;
  readonly operation: ApprovalOperation;
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly setting: ApprovalSetting;
  readonly evidence?: ApprovalEvidence;
  readonly toolFacts: readonly NamedToolFact[];
}

/** Decision for a single expanded server/name tool identity. */
export interface NamedToolDecision extends ApprovalDecision {
  readonly server: string;
  readonly name: string;
  readonly itemId: string;
  readonly fingerprint: string;
}

interface ExpandedTool {
  readonly server: string;
  readonly name: string;
  readonly itemId: string;
  readonly fingerprint: string;
  readonly malformedReason?: string;
}

function makeUnverified(
  entry: ExpandedTool,
  reason: string,
): NamedToolDecision {
  return Object.freeze({
    server: entry.server,
    name: entry.name,
    itemId: entry.itemId,
    fingerprint: entry.fingerprint,
    outcome: "unverified",
    reason,
    requiresHumanApproval: true,
  });
}

function makeDecision(
  entry: ExpandedTool,
  decision: ApprovalDecision,
): NamedToolDecision {
  return Object.freeze({
    server: entry.server,
    name: entry.name,
    itemId: entry.itemId,
    fingerprint: entry.fingerprint,
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
  });
}

function isExactNonblank(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim() === value
  );
}

function isValidIdentityPart(value: unknown): value is string {
  return isExactNonblank(value) && !value.includes("/");
}

function expandBeltTools(items: readonly BeltItem[]): ExpandedTool[] {
  const expanded: ExpandedTool[] = [];
  for (const item of items) {
    if (item === null || typeof item !== "object" || item.kind !== "tool") {
      continue;
    }
    const server = typeof item.server === "string" ? item.server : "";
    if (!Array.isArray(item.tools)) {
      expanded.push({
        server,
        name: "",
        itemId: "",
        fingerprint: "",
        malformedReason:
          "Tool server entry has an invalid or missing tools list.",
      });
      continue;
    }
    for (const tool of item.tools) {
      const name =
        tool !== null &&
        typeof tool === "object" &&
        typeof tool.name === "string"
          ? tool.name
          : "";
      const fingerprint =
        tool !== null &&
        typeof tool === "object" &&
        typeof tool.fingerprint === "string"
          ? tool.fingerprint
          : "";
      const itemId =
        isValidIdentityPart(server) && isValidIdentityPart(name)
          ? `${server}/${name}`
          : "";
      let malformedReason: string | undefined;
      if (!isValidIdentityPart(server)) {
        malformedReason = "Tool server name is missing, invalid, or ambiguous.";
      } else if (!isValidIdentityPart(name)) {
        malformedReason = "Tool name is missing, invalid, or ambiguous.";
      } else if (!isExactNonblank(fingerprint)) {
        malformedReason = "Tool fingerprint is missing or invalid.";
      }
      expanded.push({ server, name, itemId, fingerprint, malformedReason });
    }
  }
  return expanded;
}

/**
 * Expand grouped tool server entries in a belt into individual `server/name`
 * identities in input order and delegate each decision to `decideApproval`.
 *
 * Returns frozen decisions only. It performs no I/O, writes no grants, invokes
 * no tools, and runs no content checks.
 */
export function decideNamedTools(
  input: NamedToolDecisionInput,
): readonly NamedToolDecision[] {
  if (
    input === null ||
    typeof input !== "object" ||
    input.belt === null ||
    typeof input.belt !== "object" ||
    !Array.isArray(input.belt.items)
  ) {
    throw new TypeError("A belt with an items array is required.");
  }

  const expanded = expandBeltTools(input.belt.items);
  const idCounts = new Map<string, number>();
  for (const entry of expanded) {
    if (entry.itemId) {
      idCounts.set(entry.itemId, (idCounts.get(entry.itemId) ?? 0) + 1);
    }
  }

  const factsById = new Map<string, NamedToolFact[]>();
  const toolFactsValid = Array.isArray(input.toolFacts);
  if (toolFactsValid) {
    for (const fact of input.toolFacts) {
      if (
        fact === null ||
        typeof fact !== "object" ||
        !isValidIdentityPart(fact.server) ||
        !isValidIdentityPart(fact.name)
      ) {
        continue;
      }
      const key = `${fact.server}/${fact.name}`;
      const list = factsById.get(key);
      if (list) list.push(fact);
      else factsById.set(key, [fact]);
    }
  }

  const versioned =
    input.operation === "download" || input.operation === "load";
  const decisions: NamedToolDecision[] = [];

  for (const entry of expanded) {
    if (entry.malformedReason !== undefined) {
      decisions.push(makeUnverified(entry, entry.malformedReason));
      continue;
    }

    if ((idCounts.get(entry.itemId) ?? 0) > 1) {
      decisions.push(
        makeUnverified(
          entry,
          "Duplicate server/name identity in the belt is ambiguous.",
        ),
      );
      continue;
    }

    if (!toolFactsValid) {
      decisions.push(
        makeUnverified(
          entry,
          "Caller-supplied tool facts are missing or invalid.",
        ),
      );
      continue;
    }

    const matches = factsById.get(entry.itemId) ?? [];
    if (matches.length > 1) {
      if (versioned && matches.some((fact) => fact.scan === "failed")) {
        decisions.push(
          makeDecision(
            entry,
            decideApproval({
              operation: input.operation,
              scope: input.scope,
              scopeId: input.scopeId,
              setting: input.setting,
              itemId: entry.itemId,
              currentVersion: entry.fingerprint,
              isNewItem: false,
              scan: "failed",
            }),
          ),
        );
        continue;
      }
      decisions.push(
        makeUnverified(
          entry,
          "More than one tool fact matches this server/name identity.",
        ),
      );
      continue;
    }

    const fact = matches[0];
    const effectiveEvidence =
      fact !== undefined && Object.hasOwn(fact, "evidence")
        ? fact.evidence
        : input.evidence;

    if (input.operation === "search") {
      const searchFacts: ApprovalFacts = {
        operation: "search",
        scope: input.scope,
        scopeId: input.scopeId,
        setting: input.setting,
        itemId: entry.itemId,
        currentVersion: entry.fingerprint,
        ...(fact?.isNewItem !== undefined ? { isNewItem: fact.isNewItem } : {}),
        ...(fact?.scan !== undefined ? { scan: fact.scan } : {}),
        ...(effectiveEvidence !== undefined
          ? { evidence: effectiveEvidence }
          : {}),
      };
      decisions.push(makeDecision(entry, decideApproval(searchFacts)));
      continue;
    }

    if (fact === undefined) {
      decisions.push(
        makeUnverified(entry, "Item evidence is missing for this named tool."),
      );
      continue;
    }

    if (versioned && fact.scan === "failed") {
      decisions.push(
        makeDecision(
          entry,
          decideApproval({
            operation: input.operation,
            scope: input.scope,
            scopeId: input.scopeId,
            setting: input.setting,
            itemId: entry.itemId,
            currentVersion: entry.fingerprint,
            isNewItem:
              typeof fact.isNewItem === "boolean" ? fact.isNewItem : false,
            scan: "failed",
            ...(effectiveEvidence !== undefined
              ? { evidence: effectiveEvidence }
              : {}),
          }),
        ),
      );
      continue;
    }

    if (typeof fact.isNewItem !== "boolean") {
      decisions.push(
        makeUnverified(
          entry,
          "The item status is missing or invalid for this named tool.",
        ),
      );
      continue;
    }

    if (versioned && fact.scan === undefined) {
      decisions.push(
        makeUnverified(entry, "Scan evidence is missing for this named tool."),
      );
      continue;
    }

    const facts: ApprovalFacts = {
      operation: input.operation,
      scope: input.scope,
      scopeId: input.scopeId,
      setting: input.setting,
      itemId: entry.itemId,
      currentVersion: entry.fingerprint,
      isNewItem: fact.isNewItem,
      scan: fact.scan as ScanEvidence,
      ...(effectiveEvidence !== undefined
        ? { evidence: effectiveEvidence }
        : {}),
    };
    decisions.push(makeDecision(entry, decideApproval(facts)));
  }

  return Object.freeze(decisions);
}
