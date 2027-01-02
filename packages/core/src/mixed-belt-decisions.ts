/** Pure per-item approval decisions for a belt containing skills and tools. */

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalEvidence,
  type ApprovalOperation,
  type ApprovalScope,
  type ApprovalSetting,
  type ScanEvidence,
} from "./approval-decisions.ts";
import type { Belt, SkillItem } from "./belt-reader.ts";
import {
  decideNamedTools,
  type NamedToolDecision,
  type NamedToolFact,
} from "./named-tool-decisions.ts";

export interface MixedSkillFact {
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly isNewItem?: boolean;
  readonly scan?: ScanEvidence;
  readonly evidence?: ApprovalEvidence;
}

export interface MixedToolFact {
  readonly server: string;
  readonly name: string;
  readonly fingerprint: string;
  readonly isNewItem?: boolean;
  readonly scan?: ScanEvidence;
  readonly evidence?: ApprovalEvidence;
}

export interface MixedBeltDecisionInput {
  readonly belt: Pick<Belt, "items">;
  readonly operation: ApprovalOperation;
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly setting: ApprovalSetting;
  readonly evidence?: ApprovalEvidence;
  readonly skillFacts: readonly MixedSkillFact[];
  readonly toolFacts: readonly MixedToolFact[];
}

export interface MixedBeltDecision extends ApprovalDecision {
  readonly kind: "skill" | "tool";
  readonly itemId: string;
  readonly name: string;
  readonly version: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
}

function unresolved(
  item: Omit<MixedBeltDecision, keyof ApprovalDecision>,
  reason: string,
): MixedBeltDecision {
  return Object.freeze({
    ...item,
    outcome: "unverified",
    reason,
    requiresHumanApproval: true,
  });
}

function skillId(skill: Pick<SkillItem, "repo" | "path">): string {
  return `${skill.repo}/${skill.path}`;
}

function exactNonblank(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.trim() === value
  );
}

function identityPart(value: unknown): value is string {
  return exactNonblank(value) && !value.includes("/");
}

/** Evaluate each belt member once, using only matching caller supplied facts. */
export function decideMixedBelt(
  input: MixedBeltDecisionInput,
): readonly MixedBeltDecision[] {
  if (
    input === null ||
    typeof input !== "object" ||
    input.belt === null ||
    typeof input.belt !== "object" ||
    !Array.isArray(input.belt.items)
  ) {
    throw new TypeError("A belt with an items array is required.");
  }

  const toolFactsByIdentity = new Map<string, Map<string, MixedToolFact[]>>();
  let namedToolFacts: NamedToolFact[] | undefined;
  if (Array.isArray(input.toolFacts)) {
    namedToolFacts = [];
    for (const fact of input.toolFacts) {
      if (!fact || typeof fact !== "object") continue;
      const server = fact.server;
      const name = fact.name;
      namedToolFacts.push({
        server,
        name,
        isNewItem: fact.isNewItem,
        scan: fact.scan,
        ...(Object.hasOwn(fact, "evidence") ? { evidence: fact.evidence } : {}),
      });
      if (typeof server === "string" && typeof name === "string") {
        let byName = toolFactsByIdentity.get(server);
        if (byName === undefined) {
          byName = new Map<string, MixedToolFact[]>();
          toolFactsByIdentity.set(server, byName);
        }
        const list = byName.get(name);
        if (list === undefined) {
          byName.set(name, [fact]);
        } else {
          list.push(fact);
        }
      }
    }
  }

  const toolDecisions = decideNamedTools({
    belt: input.belt,
    operation: input.operation,
    scope: input.scope,
    scopeId: input.scopeId,
    setting: input.setting,
    ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
    toolFacts:
      namedToolFacts === undefined
        ? (input.toolFacts as never)
        : namedToolFacts,
  });
  const skillFactsByIdentity = new Map<string, MixedSkillFact[]>();
  if (Array.isArray(input.skillFacts)) {
    for (const fact of input.skillFacts) {
      if (
        !fact ||
        typeof fact !== "object" ||
        !exactNonblank(fact.repo) ||
        !exactNonblank(fact.path)
      )
        continue;
      const key = `${fact.repo}\0${fact.path}`;
      const list = skillFactsByIdentity.get(key) ?? [];
      list.push(fact);
      skillFactsByIdentity.set(key, list);
    }
  }

  let toolIndex = 0;
  const result: MixedBeltDecision[] = [];
  for (const beltItem of input.belt.items) {
    if (!beltItem || typeof beltItem !== "object") continue;
    if (beltItem.kind === "skill") {
      const itemId = skillId(beltItem);
      const base = {
        kind: "skill" as const,
        itemId,
        name: beltItem.name,
        version: beltItem.commit,
        repo: beltItem.repo,
        path: beltItem.path,
        server: null,
      };
      const key = `${beltItem.repo}\0${beltItem.path}`;
      const matches = skillFactsByIdentity.get(key) ?? [];
      if (input.operation === "search") {
        const decision = decideApproval({
          operation: "search",
          scope: input.scope,
          scopeId: input.scopeId,
          setting: input.setting,
          itemId,
          currentVersion: beltItem.commit,
          ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
        });
        result.push(Object.freeze({ ...base, ...decision }));
        continue;
      }
      const failedExactScan =
        (input.operation === "download" || input.operation === "load") &&
        matches.some(
          (fact) => fact.commit === beltItem.commit && fact.scan === "failed",
        );
      if (matches.length !== 1) {
        if (failedExactScan) {
          const failed = matches.find(
            (fact) => fact.commit === beltItem.commit && fact.scan === "failed",
          )!;
          const decision = decideApproval({
            operation: input.operation,
            scope: input.scope,
            scopeId: input.scopeId,
            setting: input.setting,
            itemId,
            currentVersion: beltItem.commit,
            isNewItem: failed.isNewItem ?? false,
            scan: "failed",
            ...(Object.hasOwn(failed, "evidence")
              ? { evidence: failed.evidence }
              : input.evidence === undefined
                ? {}
                : { evidence: input.evidence }),
          });
          result.push(Object.freeze({ ...base, ...decision }));
          continue;
        }
        result.push(
          unresolved(
            base,
            matches.length === 0
              ? "Skill evidence is missing for this repository and path."
              : "More than one skill fact matches this repository and path.",
          ),
        );
        continue;
      }
      const fact = matches[0];
      if (fact.commit !== beltItem.commit) {
        result.push(
          unresolved(
            base,
            "Skill commit evidence does not match the exact belt commit.",
          ),
        );
        continue;
      }
      const scanFailed =
        (input.operation === "download" || input.operation === "load") &&
        fact.scan === "failed";
      if (typeof fact.isNewItem !== "boolean" && !scanFailed) {
        result.push(
          unresolved(
            base,
            "The item status is missing or invalid for this skill.",
          ),
        );
        continue;
      }
      if (
        (input.operation === "download" || input.operation === "load") &&
        fact.scan === undefined
      ) {
        result.push(
          unresolved(base, "Scan evidence is missing for this skill."),
        );
        continue;
      }
      const decision = decideApproval({
        operation: input.operation,
        scope: input.scope,
        scopeId: input.scopeId,
        setting: input.setting,
        itemId,
        currentVersion: beltItem.commit,
        ...(fact.isNewItem === undefined && scanFailed
          ? { isNewItem: false }
          : fact.isNewItem === undefined
            ? {}
            : { isNewItem: fact.isNewItem }),
        ...(fact.scan === undefined ? {} : { scan: fact.scan }),
        ...(Object.hasOwn(fact, "evidence")
          ? { evidence: fact.evidence }
          : input.evidence === undefined
            ? {}
            : { evidence: input.evidence }),
      } as Parameters<typeof decideApproval>[0]);
      result.push(Object.freeze({ ...base, ...decision }));
      continue;
    }
    if (beltItem.kind === "tool") {
      if (!Array.isArray(beltItem.tools)) {
        // decideNamedTools emits one unverified placeholder for this server.
        toolIndex += 1;
        continue;
      }
      const tools = Array.isArray(beltItem.tools) ? beltItem.tools : [];
      for (const tool of tools) {
        const decision = toolDecisions[toolIndex++];
        const server =
          typeof beltItem.server === "string" ? beltItem.server : "";
        const name =
          tool && typeof tool === "object" && typeof tool.name === "string"
            ? tool.name
            : "";
        const fingerprint =
          tool &&
          typeof tool === "object" &&
          typeof tool.fingerprint === "string"
            ? tool.fingerprint
            : "";
        const id =
          identityPart(server) && identityPart(name) ? `${server}/${name}` : "";
        const factMatches = toolFactsByIdentity.get(server)?.get(name) ?? [];
        const exact =
          factMatches.length === 1 &&
          factMatches[0].fingerprint === fingerprint;
        const failedExactScan =
          (input.operation === "download" || input.operation === "load") &&
          factMatches.some(
            (fact) =>
              fact.fingerprint === fingerprint && fact.scan === "failed",
          );
        const effective =
          input.operation === "search"
            ? decision
            : failedExactScan && factMatches.length > 1
              ? decision
              : !exact
                ? unresolved(
                    {
                      kind: "tool" as const,
                      itemId: id,
                      name,
                      version: fingerprint,
                      repo: null,
                      path: null,
                      server,
                    },
                    factMatches.length === 0
                      ? "Tool fingerprint evidence is missing for this server and tool."
                      : factMatches.length > 1
                        ? "More than one tool fact matches this server and tool."
                        : "Tool fingerprint evidence does not match the exact belt fingerprint.",
                  )
                : decision;
        result.push(
          Object.freeze({
            kind: "tool",
            itemId: id,
            name,
            version: fingerprint,
            repo: null,
            path: null,
            server,
            outcome: effective?.outcome ?? "unverified",
            reason:
              effective?.reason ??
              "Tool decision evidence is missing or ambiguous.",
            requiresHumanApproval: effective?.requiresHumanApproval ?? true,
          }),
        );
      }
    }
  }
  return Object.freeze(result);
}
