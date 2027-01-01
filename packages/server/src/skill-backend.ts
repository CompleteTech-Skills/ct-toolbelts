import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalEvidence,
  type ScanEvidence,
} from "../../core/src/approval-decisions.ts";
import type {
  CachedSkillFolder,
  SkillFolderIdentity,
} from "../../core/src/skill-folder-cache.ts";
import {
  createSessionAllowances,
  effectiveScan,
  pauseScreen,
  resolvePause,
  type FlaggedItem,
  type PauseScreen,
} from "../../core/src/flagged-items.ts";
import {
  createOverrides,
  isMalwareType,
  overrideCovers,
  scanType,
  type ScanOverride,
} from "../../core/src/scan-overrides.ts";
import type { ScanReport } from "../../core/src/scan-runner.ts";
import { calculateLoadScore } from "../../core/src/load-score.ts";
import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { Backend } from "./mcp-server.ts";
import type { SessionState } from "./session-state.ts";
import { prepareSkill, type PreparedForBelt } from "./belt-item-prepare.ts";
import { createSkillReader, describeSkill } from "./skill-delivery.ts";

/** Only a person can produce these. "unavailable" means nobody could be asked. */
export type Answer =
  "this-version" | "with-updates" | "new-items-too" | "no" | "unavailable";
export type AskPerson = (question: {
  message: string;
  kind:
    | "search"
    | "skill"
    | "tool"
    | "flagged"
    | "flagged-once"
    | "belt"
    | "belt-as-is"
    | "go-on";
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
  /** Findings that the person allowed for good. */
  overrides: {
    list(): Promise<readonly ScanOverride[]>;
    add(added: readonly ScanOverride[]): Promise<void>;
  };
  contextWindow(): Promise<number | null>;
};

/** What a belt needs from the skills part. Nothing here asks for approval. */
export type SkillParts = {
  scannerNames: readonly string[];
  maySearch(): Promise<Answer | "allowed">;
  /** Whether searching was allowed, now or for good. Never asks. */
  searchAllowed(): Promise<boolean>;
  decide(
    id: string,
    commit: string,
    scan: ScanEvidence,
    grant: ApprovalEvidence | undefined,
  ): ApprovalDecision;
  /** Downloads and scans one skill with an approval that was already given. */
  prepare(
    id: string,
    identity: SkillFolderIdentity,
    grant: ApprovalEvidence | undefined,
  ): Promise<PreparedForBelt>;
};

/**
 * The one name of a skill, wherever it was found. A search result may have the
 * branch in its name, so that name only finds the folder.
 */
export const skillId = (
  identity: Pick<SkillFolderIdentity, "repository" | "folder">,
) => `${identity.repository}/${identity.folder}`;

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

const MAX_REASONS = 20;
const REASON_LIMIT = 300;

/**
 * What the scan found. "text" is for the person, and "complete" is false when
 * some of it had to be left out. "forAgent" leaves out the file names: the
 * author of the skill chose them, so they could hold orders for the agent.
 */
function flagReasons(screen: PauseScreen): {
  text: string;
  complete: boolean;
  forAgent: string;
} {
  const findings = screen.blocking.flatMap((group) => group.findings);
  const failures = screen.failures.map(
    (f) => `${f.scanner}: ${f.reason.replace(/\.$/, "")}`,
  );
  const list = (reasons: readonly string[]) => {
    const more = reasons.length - MAX_REASONS;
    return `${reasons
      .slice(0, MAX_REASONS)
      .map((reason) => plainLine(reason, REASON_LIMIT))
      .join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
  };
  // One line for each finding, because "always" covers each of them.
  const reasons = [
    ...findings.map((finding) => {
      const place = finding.file
        ? ` in "${finding.file.replaceAll('"', "'")}"${finding.line === null ? "" : `, line ${finding.line}`}`
        : "";
      return `${finding.severity}, ${finding.type}${place} (${finding.scanner}, rule ${finding.rule})`;
    }),
    ...failures,
  ];
  return {
    text: `${list(reasons)}${findings.some(({ file }) => file) ? ". The skill's author chose the names in quotes" : ""}`,
    complete:
      reasons.length <= MAX_REASONS &&
      reasons.every((reason) => [...reason].length <= REASON_LIMIT),
    forAgent: list([
      ...new Set(
        findings.map(
          ({ severity, type, scanner, rule }) =>
            `${severity}, ${type} (${scanner}, rule ${rule})`,
        ),
      ),
      ...failures,
    ]),
  };
}

export function createSkillBackend(
  deps: SkillBackendDeps,
): Backend & { parts: SkillParts } {
  const listed = new Map<string, Place>();
  const reader = createSkillReader(() => true);
  const inMemory = new Set<string>();
  const loadedIdentity = new Map<string, SkillFolderIdentity>();
  let searchAllowed = false;
  const allowances = createSessionAllowances();

  async function alreadyAllowed(): Promise<boolean> {
    if (searchAllowed) return true;
    const evidence = await deps.grants.find("source", SEARCH_SCOPE);
    const setting = evidence?.setting ?? "one-time-plus-updates";
    const known = decideApproval({
      operation: "search",
      scope: "source",
      scopeId: SEARCH_SCOPE,
      setting,
      ...(evidence ? { evidence } : {}),
    });
    searchAllowed = known.outcome === "allowed";
    return searchAllowed;
  }

  async function maySearch(): Promise<Answer | "allowed"> {
    if (await alreadyAllowed()) return "allowed";
    const answer = await deps.ask({
      kind: "search",
      message: `Tool Belts wants to search for skills. Your search words go to: ${deps.siteNames.join(", ")}. It also downloads the public belt list from GitHub. Allow it?`,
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
    if (evidence?.scope === "belt")
      return decideApproval({
        operation,
        scope: "belt",
        scopeId: evidence.scopeId,
        itemId: id,
        currentVersion: commit,
        isNewItem: true,
        setting: evidence.setting,
        scan,
        evidence,
      });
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

  /**
   * Lets the person decide about a flagged skill. Null means it stays paused.
   * A yes comes back as a function that remembers it, for when the skill loads.
   */
  async function askAboutFlags(
    screen: PauseScreen,
  ): Promise<(() => Promise<void>) | null> {
    const reasons = flagReasons(screen);
    // Nobody can allow something that the question does not show.
    if (!reasons.complete || !screen.choices.includes("allow-once"))
      return null;
    const forGood = screen.choices.includes("override");
    // Malware is only ever allowed finding by finding. Other types are not.
    const wholeTypes = [
      ...new Set(
        screen.blocking
          .map((group) => scanType(group.type))
          .filter((type) => !isMalwareType(type)),
      ),
    ];
    const always =
      forGood && wholeTypes.length
        ? ` "Always" also covers later findings of this type in this skill: ${plainLine(wholeTypes.join(", "), 200)}.`
        : "";
    const answer = await deps.ask({
      kind: forGood ? "flagged" : "flagged-once",
      message: `${
        screen.blocking.length
          ? `The security scan paused the skill ${screen.item.id}. It found: ${reasons.text}. This can be a false alarm or a real attack. Load it anyway?`
          : `The skill ${screen.item.id} could not be checked: ${reasons.text}. Load it without a complete check?`
      } Only say yes if you trust github.com/${screen.item.repository}.${always}`,
    });
    if (answer === "this-version") {
      return async () => {
        resolvePause(screen, "allow-once", "person", allowances);
      };
    }
    if (answer === "with-updates" && forGood) {
      const done = resolvePause(screen, "override", "person", allowances);
      if (done.status !== "override") return null;
      const added = createOverrides(
        {
          repository: screen.item.repository,
          path: screen.item.path,
          skillSha256: screen.skillSha256,
        },
        done.covers,
        { by: "person", now: () => new Date() },
      );
      return () => deps.overrides.add(added);
    }
    return null;
  }

  /** Scans a folder, and lets the person decide about what the scan found. */
  async function check(
    name: string,
    folder: CachedSkillFolder,
  ): Promise<{
    report: ScanReport;
    evidence: ScanEvidence;
    refused?: string;
    /** Saves the person's answer about the findings. Call it on loading. */
    remember?: () => Promise<void>;
  }> {
    const report = await deps.scan(folder);
    const item: FlaggedItem = {
      id: name,
      version: folder.identity.commit,
      repository: folder.identity.repository,
      path: folder.identity.folder,
    };
    const saidYes = await deps.overrides.list();
    const covered = (finding: ScanReport["findings"][number]) =>
      overrideCovers(
        saidYes,
        {
          repository: item.repository,
          path: item.path,
          skillSha256: report.skillSha256,
        },
        finding,
      );
    const evidence = effectiveScan(item, report, covered, allowances);
    const screen = pauseScreen(item, report, covered, allowances);
    if (!screen) return { report, evidence };
    const remember = await askAboutFlags(screen);
    if (remember) return { report, evidence: "passed", remember };
    const { forAgent, complete } = flagReasons(screen);
    const next = !complete
      ? "It can't be allowed, because one question can't show everything that was found."
      : screen.choices.includes("allow-once")
        ? "Only the user can allow it."
        : "It can't be allowed without a complete check.";
    return {
      report,
      evidence,
      refused: `is paused by the security scan and was not loaded. It found: ${forAgent}. Tell the user. ${next}`,
    };
  }

  const scanNote = (report: ScanReport) =>
    report.evidence === "disabled"
      ? "Not scanned."
      : report.evidence === "failed"
        ? "The scan flagged it, and the user allowed it."
        : "";
  const showSkill = (shown: string, notes: readonly string[]) => {
    const said = notes.filter(Boolean);
    return `${plainLine(shown, 600)}${said.length ? ` (${said.join(" ")})` : ""}`;
  };

  const parts: SkillParts = {
    scannerNames: deps.scanners.names,
    maySearch,
    searchAllowed: alreadyAllowed,
    decide: (id, commit, scan, grant) =>
      decide("load", id, commit, scan, grant),
    async prepare(id, identity, grant) {
      let note = "";
      let refused: string | undefined;
      let remember: (() => Promise<void>) | undefined;
      const result = await prepareSkill(
        {
          kind: "skill",
          name: id,
          repo: identity.repository,
          path: identity.folder,
          commit: identity.commit,
        },
        {
          decide: async (operation, item, scan) =>
            decide(operation, id, item.commit, scan, grant),
          download: () => deps.download(identity),
          async scan(folder) {
            const checked = await check(id, folder);
            refused = checked.refused;
            remember = checked.remember;
            note = scanNote(checked.report);
            return { ...checked.report, evidence: checked.evidence };
          },
          reader,
          isLoaded: (name) => inMemory.has(name),
        },
      );
      return {
        ...result,
        ready: result.ready.map((item) => ({
          ...item,
          shown: showSkill(item.shown, [note]),
        })),
        failed: result.failed.map((failure) =>
          refused === undefined ? failure : { ...failure, reason: refused },
        ),
        async keep() {
          await remember?.();
          await deps.origins.set(id, identity);
          loadedIdentity.set(id, identity);
          inMemory.add(id);
        },
      };
    },
  };

  async function deliver(id: string, folder: CachedSkillFolder) {
    const skill = await describeSkill(id, folder);
    reader.add(skill);
    inMemory.add(id);
    return skill;
  }

  return {
    parts,

    async search(args) {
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

    async load(wanted) {
      const known = listed.get(wanted);
      const before = known ? undefined : await deps.origins.get(wanted);
      if (!known && !before)
        return {
          status: "refused",
          message: `${plainLine(wanted, 200)} is not a search result from this session. Search first, then load a name from the results.`,
        };
      const identity = await deps.locate(
        known ?? { repo: before!.repository, path: before!.folder },
      );
      const name = skillId(identity);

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
      const { report, evidence, refused, remember } = await check(name, folder);
      if (refused !== undefined)
        return { status: "refused", message: `${name} ${refused}` };
      let decision = decide("load", name, identity.commit, evidence, grant);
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
        decision = decide("load", name, identity.commit, evidence, answer);
        grant = answer;
        saveGrant = true;
      }
      if (decision.outcome !== "allowed" && decision.outcome !== "soft-warning")
        return {
          status: "refused",
          message: `${name} was not loaded. ${decision.reason}`,
        };

      const skill = await deliver(name, folder);
      await remember?.();
      await deps.origins.set(name, identity);
      // The search name keeps working in a later process of this session.
      if (wanted !== name) await deps.origins.set(wanted, identity);
      loadedIdentity.set(name, identity);
      if (saveGrant && grant) await deps.grants.save(grant, name);
      const updated =
        decision.outcome === "soft-warning"
          ? "Changed since the user approved it."
          : "";
      return {
        status: "loaded",
        items: [
          {
            kind: "skill",
            name,
            shown: showSkill(skill.shown, [updated, scanNote(report)]),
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
