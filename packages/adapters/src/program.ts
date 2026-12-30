import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createAgentskillShConnector } from "../../connectors/src/agentskill-sh.ts";
import type {
  Connector,
  SearchInput,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";
import { createGitHubSnapshotReader } from "../../connectors/src/github-snapshot.ts";
import { createHeadReader } from "../../connectors/src/git-protocol.ts";
import { createSkillsmpConnector } from "../../connectors/src/skillsmp.ts";
import type { ApprovalEvidence } from "../../core/src/approval-decisions.ts";
import { libraryRoot } from "../../core/src/belt-library.ts";
import { openLockFile, type LockFileHandle } from "../../core/src/lock-file.ts";
import { searchAllSources } from "../../core/src/parallel-search.ts";
import {
  runScanners,
  type RunProgram,
  type ScanReport,
  type SkillScanner,
} from "../../core/src/scan-runner.ts";
import {
  BUILT_IN_SCANNERS,
  defaultScannerChoice,
  type ScannerChoice,
} from "../../core/src/scanner-choice.ts";
import { runProgram } from "../../core/src/scanner-process.ts";
import {
  addOverrides,
  checkOverrides,
  isMalwareType,
  type ScanOverride,
} from "../../core/src/scan-overrides.ts";
import { skillSpector } from "../../core/src/scanners.ts";
import { ciscoSkillScanner } from "../../core/src/scanners/cisco-skill-scanner.ts";
import { razin } from "../../core/src/scanners/razin.ts";
import {
  cacheSkillFolder,
  type CacheSkillFolderOptions,
  type SkillFolderIdentity,
} from "../../core/src/skill-folder-cache.ts";
import { createServer } from "../../server/src/mcp-server.ts";
import {
  createSkillBackend,
  type GrantStore,
  type OriginStore,
} from "../../server/src/skill-backend.ts";
import {
  createToolBackend,
  readServers,
  withTools,
  type ServerEntry,
} from "../../server/src/tool-backend.ts";
import type { AgentId } from "./adapter-contract.ts";
import { runCommand } from "./command.ts";
import { createPersonQuestions } from "./person-questions.ts";
import {
  codexThread,
  createSessionRouter,
  sessionFromMeta,
  type MessageHandler,
} from "./session-router.ts";

export type ProgramDeps = {
  version: string;
  nodeVersion: string;
  platform: string;
  env: Record<string, string | undefined>;
  home: string;
  input: AsyncIterable<string>;
  output: { write(data: string): unknown };
  errors: { write(data: string): unknown };
  fetch: typeof fetch;
  run?: RunProgram;
  scanners?: readonly SkillScanner[];
  readSnapshot?: CacheSkillFolderOptions["readSnapshot"];
  answerTimeoutMs?: number;
  serverTimeoutMs?: number;
  /** How long the newest commit of a repository is remembered. */
  keepCommitMs?: number;
};

const connectedScanners: readonly SkillScanner[] = [
  ciscoSkillScanner,
  skillSpector,
  razin,
];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

async function readJson(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${path} is damaged. Fix or delete it, then try again.`);
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Approvals live in a file of their own. No tool the agent has can change them. */
const STALE_LOCK_MS = 10_000;
const grantWrites = new Map<string, Promise<void>>();
async function withGrantFileLock<T>(
  path: string,
  operation: (stillMine: () => Promise<void>) => Promise<T>,
): Promise<T> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const lock = `${path}.lock`;
  const handle = await openLockFile(lock, {
    async onExist() {
      // A save takes milliseconds. An old lock was left by a program that stopped.
      const age = await stat(lock).then(
        ({ mtimeMs }) => Date.now() - mtimeMs,
        () => 0,
      );
      if (age > STALE_LOCK_MS) {
        // Only one process may remove a stale lock. Without this guard, two
        // readers can both observe the old mtime and the slower one can remove
        // the fresh lock created by the faster one.
        let recovery: LockFileHandle | undefined;
        try {
          recovery = await openLockFile(`${lock}.recovery`, { maxAttempts: 0 });
        } catch (recoveryError) {
          if ((recoveryError as NodeJS.ErrnoException).code !== "EEXIST")
            throw recoveryError;
        }
        if (recovery) {
          try {
            const currentAge = await stat(lock).then(
              ({ mtimeMs }) => Date.now() - mtimeMs,
              () => 0,
            );
            if (currentAge > STALE_LOCK_MS) await rm(lock, { force: true });
          } finally {
            await recovery.close();
            await rm(`${lock}.recovery`, { force: true });
          }
        } else {
          // A stopped process may have left the recovery claim behind too.
          // Recheck its age after observing EEXIST so a live claim is not
          // removed merely because another process previously saw it stale.
          const recoveryPath = `${lock}.recovery`;
          const recoveryAge = await stat(recoveryPath).then(
            ({ mtimeMs }) => Date.now() - mtimeMs,
            () => 0,
          );
          if (recoveryAge > STALE_LOCK_MS) {
            const currentRecoveryAge = await stat(recoveryPath).then(
              ({ mtimeMs }) => Date.now() - mtimeMs,
              () => 0,
            );
            if (currentRecoveryAge > STALE_LOCK_MS)
              await rm(recoveryPath, { force: true });
          }
        }
      }
    },
  });
  const mark = randomUUID();
  const isMine = async () =>
    (await readFile(lock, "utf8").catch(() => "")) === mark;
  try {
    await handle.close();
    // "r+" never creates the file, so a lock that was taken over stays theirs.
    await writeFile(lock, mark, { flag: "r+" });
    return await operation(async () => {
      // After a very slow save, another program may have taken over.
      if (!(await isMine()))
        throw new Error("Saving took too long. Nothing was saved. Try again.");
    });
  } finally {
    if (await isMine()) await rm(lock, { force: true });
  }
}

export function openGrants(path: string, now: () => Date): GrantStore {
  type Saved = { grant: ApprovalEvidence; label: string; savedAt: string };
  const read = async (): Promise<{
    grants: Saved[];
    organizations: unknown[];
  }> => {
    const value = await readJson(path);
    if (value === undefined) return { grants: [], organizations: [] };
    if (
      !isRecord(value) ||
      !Array.isArray(value.grants) ||
      !Array.isArray(value.organizations) ||
      !value.grants.every((entry) => isRecord(entry) && isRecord(entry.grant))
    )
      throw new Error(`${path} is damaged. Fix or delete it, then try again.`);
    return {
      grants: value.grants as Saved[],
      organizations: value.organizations,
    };
  };
  return {
    async find(scope, scopeId) {
      return (await read()).grants.find(
        ({ grant }) => grant.scope === scope && grant.scopeId === scopeId,
      )?.grant;
    },
    async save(grant, label) {
      const previous = grantWrites.get(path) ?? Promise.resolve();
      const write = previous.then(async () => {
        await withGrantFileLock(path, async (stillMine) => {
          const saved = await read();
          const others = saved.grants.filter(
            (entry) =>
              entry.grant.scope !== grant.scope ||
              entry.grant.scopeId !== grant.scopeId,
          );
          const next = {
            ...saved,
            grants: [...others, { grant, label, savedAt: now().toISOString() }],
          };
          await stillMine();
          await writeJson(path, next);
        });
      });
      grantWrites.set(
        path,
        write.catch(() => {}),
      );
      await write;
    },
  };
}

function openOrigins(path: string): OriginStore {
  const read = async () => {
    const value = await readJson(path);
    return isRecord(value) ? value : {};
  };
  return {
    async get(name) {
      const saved = await read();
      const value = Object.hasOwn(saved, name) ? saved[name] : undefined;
      return isRecord(value) &&
        typeof value.repository === "string" &&
        typeof value.folder === "string" &&
        typeof value.commit === "string"
        ? {
            repository: value.repository,
            folder: value.folder,
            commit: value.commit,
          }
        : undefined;
    },
    async set(name, identity) {
      const entries = Object.entries(await read()).filter(
        ([key]) => key !== name,
      );
      await writeJson(path, Object.fromEntries([...entries, [name, identity]]));
    },
  };
}

function openOverrides(path: string) {
  const list = async () => {
    const value = await readJson(path);
    if (value === undefined) return [];
    // A type that is allowed finding by finding by now does not count for the
    // whole type any more. Leaving it out only means asking again.
    const outdated = (entry: unknown) =>
      isRecord(entry) &&
      entry.kind === "type" &&
      typeof entry.type === "string" &&
      isMalwareType(entry.type);
    return checkOverrides(
      Array.isArray(value) ? value.filter((entry) => !outdated(entry)) : value,
    );
  };
  return {
    list,
    add: (added: readonly ScanOverride[]) =>
      withGrantFileLock(path, async (stillMine) => {
        const all = addOverrides(await list(), added);
        await stillMine();
        await writeJson(path, all);
      }),
  };
}

function openFingerprints(path: string) {
  const read = async () => {
    const value = await readJson(path);
    return isRecord(value) ? value : {};
  };
  return {
    async get(name: string) {
      const saved = await read();
      const value = Object.hasOwn(saved, name) ? saved[name] : undefined;
      return typeof value === "string" ? value : undefined;
    },
    async set(name: string, fingerprint: string) {
      const entries = Object.entries(await read()).filter(
        ([key]) => key !== name,
      );
      await writeJson(
        path,
        Object.fromEntries([...entries, [name, fingerprint]]),
      );
    },
  };
}

async function readScannerChoice(path: string): Promise<ScannerChoice> {
  const value = await readJson(path);
  if (value === undefined) return defaultScannerChoice;
  const known = new Set(BUILT_IN_SCANNERS.map((scanner) => scanner.id));
  if (
    !isRecord(value) ||
    !Array.isArray(value.enabled) ||
    !value.enabled.every((id) => typeof id === "string" && known.has(id)) ||
    // Turning every scanner off only counts when a person confirmed it.
    (value.enabled.length === 0 &&
      (typeof value.allOffConfirmedAt !== "string" ||
        !Number.isFinite(Date.parse(value.allOffConfirmedAt))))
  )
    throw new Error(`${path} is not a valid scanner choice.`);
  return {
    enabled: value.enabled as string[],
    allOffConfirmedAt:
      typeof value.allOffConfirmedAt === "string"
        ? value.allOffConfirmedAt
        : null,
  };
}

/** Finds a listed folder at the newest commit of the default branch. */
export function createLocator(
  readHead: (repo: string) => Promise<{
    commit: string;
    branch: string | null;
  }>,
) {
  return async (place: {
    repo: string;
    path?: string;
    refAndPath?: string;
  }): Promise<SkillFolderIdentity> => {
    if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/i.test(place.repo))
      throw new Error("The listing does not name a GitHub repository.");
    const { commit, branch } = await readHead(place.repo);
    let folder = place.path;
    if (folder === undefined) {
      if (
        !branch ||
        (place.refAndPath !== branch &&
          !place.refAndPath?.startsWith(`${branch}/`))
      )
        throw new Error(
          "The listing does not point to the repository's default branch.",
        );
      folder =
        place.refAndPath === branch
          ? "."
          : place.refAndPath.slice(branch.length + 1);
    }
    return { repository: place.repo.toLowerCase(), folder, commit };
  };
}

const siteNames: Record<string, string> = {
  skillsmp: "SkillsMP",
  "agentskill.sh": "agentskill.sh",
};

export async function runProgramCommand(
  args: readonly string[],
  o: ProgramDeps,
): Promise<number> {
  const now = () => new Date();
  const questions = createPersonQuestions({
    write: (data) => o.output.write(data),
    timeoutMs: o.answerTimeoutMs ?? 10 * 60 * 1000,
  });

  const closers: (() => Promise<void>)[] = [];
  const createHandler = async ({
    agent,
    session,
  }: {
    agent: AgentId;
    session: string | null;
  }): Promise<MessageHandler> => {
    const root = dirname(libraryRoot(o.platform, o.env, o.home));
    const connectors: Connector[] = [
      createSkillsmpConnector({ fetch: o.fetch, now: Date.now }),
      createAgentskillShConnector({ fetch: o.fetch, now: Date.now }),
    ];
    const grants = openGrants(join(root, "trust.json"), now);
    const readSnapshot =
      o.readSnapshot ?? createGitHubSnapshotReader({ fetch: o.fetch });
    const locate = createLocator(
      createHeadReader({
        fetch: o.fetch,
        now: Date.now,
        ...(o.keepCommitMs === undefined ? {} : { keepMs: o.keepCommitMs }),
      }),
    );
    let servers = new Map<string, ServerEntry>();
    let serverProblem: string | undefined;
    try {
      servers = readServers(await readJson(join(root, "servers.json")));
    } catch (error) {
      // Skills still work, and a search for tools says what is wrong.
      serverProblem = `servers.json was not used. ${error instanceof Error ? error.message : ""}`;
    }
    const available = o.scanners ?? connectedScanners;
    const choice = await readScannerChoice(join(root, "scanners.json"));
    const infos = choice.enabled.map((id) =>
      BUILT_IN_SCANNERS.find((scanner) => scanner.id === id)!,
    );

    const open = async (sessionKey: string): Promise<MessageHandler> => {
      const file = createHash("sha256").update(sessionKey).digest("hex");
      const skills = createSkillBackend({
        siteNames: connectors.map(({ source }) => siteNames[source] ?? source),
        async search(text) {
          const result = await searchAllSources<SearchInput, SourceListing>(
            connectors,
            { text, limit: 10 },
            { timeLimitMs: 8_000 },
          );
          return {
            found: result.found.flatMap((entry) => entry.results),
            skipped: result.skipped.map(({ source, message }) => ({
              source: siteNames[source] ?? source,
              message,
            })),
          };
        },
        locate,
        download: (identity) =>
          cacheSkillFolder({
            ...identity,
            cacheRoot: join(root, "skills"),
            readSnapshot,
          }),
        scanners: {
          names: infos.map((info) => info.name),
          sendDataOut: infos.some((info) => info.sendsDataOut),
        },
        async scan(folder): Promise<ScanReport> {
          const missing = infos.filter(
            (info) => !available.some((scanner) => scanner.id === info.id),
          );
          const report = await runScanners(
            folder,
            available.filter((scanner) => choice.enabled.includes(scanner.id)),
            o.run ?? runProgram,
          );
          if (missing.length === 0) return report;
          return {
            ...report,
            evidence: "failed",
            summary: "scan failed",
            failures: [
              ...report.failures,
              ...missing.map((info) => ({
                scanner: info.name,
                reason: "Tool Belts cannot run this scanner yet.",
              })),
            ],
          };
        },
        ask: questions.ask,
        grants,
        origins: openOrigins(join(root, "origins", `${file}.json`)),
        overrides: openOverrides(join(root, "overrides.json")),
        contextWindow: async () => null,
      });
      const tools = createToolBackend({
        servers,
        ...(serverProblem === undefined ? {} : { problem: serverProblem }),
        surroundings: o.env,
        ask: questions.ask,
        grants,
        fingerprints: openFingerprints(join(root, "tools", `${file}.json`)),
        timeoutMs: o.serverTimeoutMs ?? 60_000,
      });
      closers.push(tools.close);
      return createServer({
        backend: withTools(skills, tools),
        root: join(root, "sessions"),
        sessionId: sessionKey,
      });
    };

    if (session !== null) return open(JSON.stringify([agent, session]));
    return createSessionRouter({
      agent,
      sessionOf:
        agent === "codex"
          ? codexThread
          : sessionFromMeta("antigravity.google/conversation_id"),
      // Only answers questions that belong to no session, such as tools/list.
      base: await open(JSON.stringify([agent, "no session"])),
      open,
    });
  };

  try {
    return await runCommand(args, {
      version: o.version,
      nodeVersion: o.nodeVersion,
      newSessionId: randomUUID,
      input: questions.messages(o.input),
      output: o.output,
      errors: o.errors,
      createHandler,
    });
  } finally {
    // The servers this program started stop with it.
    await Promise.all(closers.map((close) => close()));
  }
}
