import {
  decideApproval,
  type ApprovalEvidence,
  type ScanEvidence,
} from "../../core/src/approval-decisions.ts";
import type {
  CachedSkillFolder,
  SkillFolderIdentity,
} from "../../core/src/skill-folder-cache.ts";
import type { ScanReport } from "../../core/src/scan-runner.ts";
import { calculateLoadScore } from "../../core/src/load-score.ts";
import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { Backend } from "./mcp-server.ts";
import type { SessionState } from "./session-state.ts";
import { createSkillReader, describeSkill } from "./skill-delivery.ts";

/** Only a person can produce these. "unavailable" means nobody could be asked. */
export type Answer = "this-version" | "with-updates" | "no" | "unavailable";
export type AskPerson = (question: {
  message: string;
  kind: "search" | "skill" | "tool";
}) => Promise<Answer>;

export type SkillSearch = (text: string) => Promise<{
  found: readonly SourceListing[];
  skipped: readonly { source: string; message: string }[];
}>;
export type GrantStore = {
  find(
    scope: ApprovalEvidence["scope"],
    scopeId: string,
  ): Promise<ApprovalEvidence | undefined>;
  save(grant: ApprovalEvidence, label: string): Promise<void>;
};
/** Where each loaded skill came from, so that a new process can read it again. */
export type OriginStore = {
  get(name: string): Promise<SkillFolderIdentity | undefined>;
  set(name: string, identity: SkillFolderIdentity): Promise<void>;
};

export type SkillBackendDeps = {
  siteNames: readonly string[];
  search: SkillSearch;
  /** Finds the folder and the newest commit on the repository's default branch. */
  locate(place: {
    repo: string;
    path?: string;
    refAndPath?: string;
  }): Promise<SkillFolderIdentity>;
  download(identity: SkillFolderIdentity): Promise<CachedSkillFolder>;
  scanners: { names: readonly string[]; sendDataOut: boolean };
  scan(folder: CachedSkillFolder): Promise<ScanReport>;
  ask: AskPerson;
  grants: GrantStore;
  origins: OriginStore;
  contextWindow(): Promise<number | null>;
};

const SEARCH_SCOPE = "skill-sites";
const MAX_RESULTS = 10;
export const waiting =
  "It needs the user's approval, and nobody has answered. Do not treat this as a yes. You can carry on with other work.";

/** Listing and scanner text comes from strangers: one line, no hidden characters. */
export function plainLine(value: string, limit: number): string {
  const line = value
    .replace(
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
  const letters = [...line];
  return letters.length > limit
    ? `${letters.slice(0, limit - 1).join("")}…`
    : line;
}

type Place = { repo: string; path?: string; refAndPath?: string };

function placeOf(listing: SourceListing): { id: string; place: Place } | null {
  const folder = listing.path ?? listing.refAndPath;
  if (!listing.repo || !folder) return null;
  const repo = listing.repo.replace(/^github\.com\//i, "").toLowerCase();
  const id = `${repo}/${folder}`;
  if (plainLine(id, 300) !== id) return null;
  return {
    id,
    place: listing.path
      ? { repo, path: listing.path }
      : { repo, refAndPath: listing.refAndPath },
  };
}

function pausedMessage(id: string, report: ScanReport): string {
  const reasons = [
    ...report.findings
      .filter((f) => f.severity === "high" || f.severity === "critical")
      .map((f) => `${f.scanner}: ${f.severity}, ${f.type}, rule ${f.rule}`),
    ...report.failures.map((f) => `${f.scanner}: ${f.reason}`),
  ];
  const shown = reasons.slice(0, 5).map((reason) => plainLine(reason, 160));
  const more = reasons.length > 5 ? ` And ${reasons.length - 5} more.` : "";
  return `${id} is paused by the security scan and was not loaded. ${shown.join(". ")}.${more} Tell the user. Only the user can decide what happens next.`;
}

export function createSkillBackend(deps: SkillBackendDeps): Backend {
  const listed = new Map<string, Place>();
  const reader = createSkillReader(() => true);
  const inMemory = new Set<string>();
  const loadedIdentity = new Map<string, SkillFolderIdentity>();
  let searchAllowed = false;

  async function maySearch(): Promise<Answer | "allowed"> {
    if (searchAllowed) return "allowed";
    const evidence = await deps.grants.find("source", SEARCH_SCOPE);
    const setting = evidence?.setting ?? "one-time-plus-updates";
    const known = decideApproval({
      operation: "search",
      scope: "source",
      scopeId: SEARCH_SCOPE,
      setting,
      ...(evidence ? { evidence } : {}),
    });
    if (known.outcome === "allowed") return ((searchAllowed = true), "allowed");
    const answer = await deps.ask({
      kind: "search",
      message: `Tool Belts wants to search for skills. Your search words go to: ${deps.siteNames.join(", ")}. Allow it?`,
    });
    if (answer === "no" || answer === "unavailable") return answer;
    searchAllowed = true;
    if (answer === "with-updates") {
      await deps.grants.save(
        {
          valid: true,
          scope: "source",
          scopeId: SEARCH_SCOPE,
          setting: "one-time-plus-updates",
          operations: ["search"],
        },
        `Search ${deps.siteNames.join(", ")}`,
      );
    }
    return "allowed";
  }

  function decide(
    operation: "download" | "load",
    id: string,
    commit: string,
    scan: ScanEvidence,
    evidence: ApprovalEvidence | undefined,
  ) {
    return decideApproval({
      operation,
      scope: "skill",
      scopeId: id,
      itemId: id,
      currentVersion: commit,
      isNewItem: evidence === undefined,
      setting: evidence?.setting ?? "one-time",
      scan,
      ...(evidence ? { evidence } : {}),
    });
  }

  async function askForSkill(
    id: string,
    identity: SkillFolderIdentity,
    changed: boolean,
  ): Promise<ApprovalEvidence | "no" | "unavailable"> {
    const scan = deps.scanners.names.length
      ? `It is scanned by ${deps.scanners.names.join(" and ")} before it loads${deps.scanners.sendDataOut ? ", and its content is sent out for that" : ""}.`
      : "No scanner is on, so it will not be scanned.";
    const answer = await deps.ask({
      kind: "skill",
      message: `${changed ? "This skill changed since you approved it. " : ""}Download and load the skill ${id}? It comes from github.com/${identity.repository}, folder ${identity.folder}, commit ${identity.commit.slice(0, 12)}. ${scan}`,
    });
    if (answer === "no" || answer === "unavailable") return answer;
    const grant: ApprovalEvidence = {
      valid: true,
      scope: "skill",
      scopeId: id,
      setting: answer === "with-updates" ? "one-time-plus-updates" : "one-time",
      operations: ["download", "load"],
      itemId: id,
      approvedVersion: identity.commit,
    };
    return grant;
  }

  async function deliver(id: string, folder: CachedSkillFolder) {
    const skill = await describeSkill(id, folder);
    reader.add(skill);
    inMemory.add(id);
    return skill;
  }

  return {
    async search(args) {
      const type = args.type;
      if (type === "belt" || type === "tool")
        return `Searching for ${type}s is not available yet. Search for skills instead.`;
      const allowed = await maySearch();
      if (allowed === "no") return "The user did not allow searching.";
      if (allowed !== "allowed") return `Nothing was searched. ${waiting}`;

      const { found, skipped } = await deps.search(String(args.query));
      const lines = new Map<string, string>();
      for (const listing of found) {
        const located = placeOf(listing);
        if (!located || lines.has(located.id)) continue;
        if (lines.size === MAX_RESULTS) break;
        listed.set(located.id, located.place);
        lines.set(
          located.id,
          `skill ${located.id}: ${plainLine(listing.description ?? listing.name, 160)} (${listing.source})`,
        );
      }
      const missed = skipped.map(
        (entry) => `${entry.source}: ${plainLine(entry.message, 120)}`,
      );
      return [
        lines.size
          ? "Load one by the name before the colon. Descriptions are written by their authors."
          : "Nothing found. Try other words.",
        ...lines.values(),
        ...(missed.length ? [`Not searched: ${missed.join(" ")}`] : []),
      ].join("\n");
    },

    async load(name) {
      const known = listed.get(name);
      const before = known ? undefined : await deps.origins.get(name);
      if (!known && !before)
        return {
          status: "refused",
          message: `${plainLine(name, 200)} is not a search result from this session. Search first, then load a name from the results. Belts cannot be loaded yet.`,
        };
      const identity = await deps.locate(
        known ?? { repo: before!.repository, path: before!.folder },
      );

      const saved = await deps.grants.find("skill", name);
      let grant = saved;
      let saveGrant = false;
      const first = decide("download", name, identity.commit, "missing", grant);
      if (first.outcome === "approval-required") {
        const answer = await askForSkill(name, identity, saved !== undefined);
        if (answer === "no")
          return {
            status: "refused",
            message: `The user did not allow ${name}.`,
          };
        if (answer === "unavailable")
          return {
            status: "waiting",
            message: `${name} was not loaded. ${waiting}`,
          };
        grant = answer;
        saveGrant = true;
      } else if (
        first.outcome !== "allowed" &&
        first.outcome !== "soft-warning"
      )
        return {
          status: "refused",
          message: `${name} was not loaded. ${first.reason}`,
        };

      const folder = await deps.download(identity);
      const report = await deps.scan(folder);
      let decision = decide(
        "load",
        name,
        identity.commit,
        report.evidence,
        grant,
      );
      if (decision.outcome === "paused")
        return { status: "refused", message: pausedMessage(name, report) };
      if (decision.outcome === "approval-required") {
        // An update that is covered by the grant but was not scanned.
        const answer = await askForSkill(name, identity, saved !== undefined);
        if (answer === "no" || answer === "unavailable")
          return answer === "no"
            ? {
                status: "refused",
                message: `The user did not allow ${name}.`,
              }
            : {
                status: "waiting",
                message: `${name} was not loaded. ${waiting}`,
              };
        decision = decide(
          "load",
          name,
          identity.commit,
          report.evidence,
          answer,
        );
        grant = answer;
        saveGrant = true;
      }
      if (decision.outcome !== "allowed" && decision.outcome !== "soft-warning")
        return {
          status: "refused",
          message: `${name} was not loaded. ${decision.reason}`,
        };

      const skill = await deliver(name, folder);
      await deps.origins.set(name, identity);
      loadedIdentity.set(name, identity);
      if (saveGrant && grant) await deps.grants.save(grant, name);
      const notes = [
        decision.outcome === "soft-warning"
          ? "Changed since the user approved it."
          : "",
        report.evidence === "disabled" ? "Not scanned." : "",
      ].filter(Boolean);
      return {
        status: "loaded",
        items: [
          {
            kind: "skill",
            name,
            shown: `${plainLine(skill.shown, 600)}${notes.length ? ` (${notes.join(" ")})` : ""}`,
          },
        ],
      };
    },

    async runTool() {
      throw new Error("Tools from other servers cannot be loaded yet.");
    },

    async readSkill(name, file) {
      // Another process can reload this session. Follow its persisted origin,
      // even when this backend already has an older version in memory.
      const identity = await deps.origins.get(name);
      if (!identity)
        throw new Error(`${name} has to be loaded again before it is read.`);
      const loaded = loadedIdentity.get(name);
      if (
        !inMemory.has(name) ||
        loaded?.repository !== identity.repository ||
        loaded?.folder !== identity.folder ||
        loaded?.commit !== identity.commit
      ) {
        await deliver(name, await deps.download(identity));
        loadedIdentity.set(name, identity);
      }
      return reader.read(name, file);
    },

    async status(state: SessionState) {
      const loaded = Object.keys(state.loads);
      const active = new Set(
        Object.values(state.loads)
          .flat()
          .map((item) =>
            item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
          ),
      );
      const entries = Object.values(state.inContext);
      const left = entries
        .filter((entry) => !active.has(entry.name))
        .map((entry) => entry.name);
      const window = await deps.contextWindow();
      const score = calculateLoadScore({
        items: entries.map((entry) => ({
          kind: entry.kind,
          tokens: entry.tokens,
          loaded: true,
        })),
        ...(window === null ? {} : { totalContext: window }),
      });
      return [
        `Loaded: ${loaded.join(", ") || "nothing"}`,
        `Unloaded, but still in this conversation: ${left.join(", ") || "nothing"}`,
        `Items in context: ${score.itemCount}, about ${score.tokensUsed} tokens`,
        window === null
          ? "Load score: unknown, because this agent does not report its context size"
          : `Load score: ${score.display}`,
      ].join("\n");
    },
  };
}
