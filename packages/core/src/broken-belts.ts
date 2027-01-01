import type { Belt } from "./belt-reader.ts";
import type { CommitMembership } from "./commit-membership.ts";

export type BrokenItem = {
  name: string;
  repo: string;
  path: string;
  commit: string;
  reason: "not-found" | "moved" | "not-member";
};

export type BeltHealth = {
  belt: string;
  broken: BrokenItem[];
  unchecked: number;
};

export type PlannedBeltReport = {
  belt: string;
  broken: BrokenItem[];
  unchecked: number;
  title: string;
  body: string;
};

export type BrokenBeltReportPlan = {
  reports: PlannedBeltReport[];
  unchecked: Array<{ belt: string; unchecked: number }>;
};

const API = "https://api.github.com";
const BOT_LOGIN = "github-actions[bot]";
const MARKER_LINE = /^<!-- broken-belt:(.+) -->$/;

function parseRepository(value: string): string {
  if (typeof value !== "string") throw new TypeError("Invalid repository");
  const normalized = value.replace(/^github\.com\//i, "").toLowerCase();
  if (
    !/^[a-z\d](?:[a-z\d-]*[a-z\d])?\/[a-z\d._-]+$/i.test(normalized) ||
    /\/(?:\.|\.\.)$/.test(normalized)
  ) {
    throw new TypeError("Repository must be owner/name");
  }
  return normalized;
}

function isGitHubApiUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.host === "api.github.com" &&
    url.hostname === "api.github.com" &&
    url.port === "" &&
    url.username === "" &&
    url.password === ""
  );
}

function apiHeaders(
  token: string,
  url: string,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...extra,
  };
  if (token.length > 0 && isGitHubApiUrl(url)) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function parseNextLink(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(",")) {
    const match = /^\s*<([^>]+)>(.*)$/.exec(part);
    if (!match) continue;
    const [, rawUrl, params] = match;
    if (params && /(?:^|;)\s*rel=(?:"next"|next)(?:\s*;|\s*$)/i.test(params)) {
      if (!rawUrl || !isGitHubApiUrl(rawUrl)) {
        throw new Error(
          "Refusing pagination link outside https://api.github.com",
        );
      }
      return rawUrl;
    }
  }
  return null;
}

function extractExistingBelts(issues: unknown[], target: Set<string>): void {
  for (const entry of issues) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      continue;
    }
    const issue = entry as Record<string, unknown>;
    if (issue.pull_request !== undefined && issue.pull_request !== null) {
      continue;
    }
    const user = issue.user;
    if (
      typeof user !== "object" ||
      user === null ||
      Array.isArray(user) ||
      (user as Record<string, unknown>).login !== BOT_LOGIN
    ) {
      continue;
    }
    if (typeof issue.body !== "string") continue;
    for (const line of issue.body.split(/\r?\n/)) {
      const match = MARKER_LINE.exec(line);
      if (match && match[1]) target.add(match[1]);
    }
  }
}

function brokenItemKey(item: BrokenItem): string {
  return JSON.stringify([
    item.name,
    item.repo,
    item.path,
    item.commit,
    item.reason,
  ]);
}

function formatIssueBody(belt: BeltHealth): string {
  const lines = [
    `<!-- broken-belt:${belt.belt} -->`,
    "",
    `The daily check found ${belt.broken.length} broken skill item(s) in \`${belt.belt}\`:`,
    "",
  ];
  for (const item of belt.broken) {
    lines.push(
      `- **${item.name}** (\`${item.repo}\`, path \`${item.path}\`, commit \`${item.commit}\`): \`${item.reason}\``,
    );
  }
  if (belt.unchecked > 0) {
    lines.push("");
    lines.push(
      `Additionally, ${belt.unchecked} skill item(s) were unchecked and are not counted as broken.`,
    );
  }
  lines.push("");
  lines.push(
    "Update the belt or remove the broken skill(s) in a pull request.",
  );
  return lines.join("\n");
}

export function planBrokenBeltReports(
  health: readonly BeltHealth[],
): BrokenBeltReportPlan {
  const byBelt = new Map<
    string,
    {
      belt: string;
      broken: BrokenItem[];
      seen: Set<string>;
      unchecked: number;
    }
  >();

  for (const entry of health) {
    let group = byBelt.get(entry.belt);
    if (!group) {
      group = {
        belt: entry.belt,
        broken: [],
        seen: new Set<string>(),
        unchecked: 0,
      };
      byBelt.set(entry.belt, group);
    }
    group.unchecked += entry.unchecked;
    for (const item of entry.broken) {
      const key = brokenItemKey(item);
      if (group.seen.has(key)) continue;
      group.seen.add(key);
      group.broken.push({
        name: item.name,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
        reason: item.reason,
      });
    }
  }

  const reports: PlannedBeltReport[] = [];
  const unchecked: Array<{ belt: string; unchecked: number }> = [];

  for (const group of byBelt.values()) {
    if (group.broken.length === 0) {
      if (group.unchecked > 0) {
        unchecked.push({ belt: group.belt, unchecked: group.unchecked });
      }
      continue;
    }
    const consolidated: BeltHealth = {
      belt: group.belt,
      broken: group.broken,
      unchecked: group.unchecked,
    };
    reports.push({
      belt: consolidated.belt,
      broken: consolidated.broken,
      unchecked: consolidated.unchecked,
      title: `Broken belt: ${consolidated.belt}`,
      body: formatIssueBody(consolidated),
    });
  }

  return { reports, unchecked };
}

export async function checkBeltHealth(
  belt: Belt,
  check: (repo: string, commit: string) => Promise<CommitMembership>,
): Promise<BeltHealth> {
  const broken: BrokenItem[] = [];
  let unchecked = 0;

  for (const item of belt.items) {
    if (item.kind !== "skill") continue;
    let result: CommitMembership;
    try {
      result = await check(item.repo, item.commit);
    } catch {
      unchecked += 1;
      continue;
    }
    if (result.status === "member") {
      continue;
    }
    if (result.status === "not-member") {
      broken.push({
        name: item.name,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
        reason: "not-member",
      });
      continue;
    }
    if (result.reason === "not-found" || result.reason === "moved") {
      broken.push({
        name: item.name,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
        reason: result.reason,
      });
      continue;
    }
    unchecked += 1;
  }

  return { belt: belt.name, broken, unchecked };
}

export async function openBrokenBeltIssues(o: {
  repository: string;
  health: readonly BeltHealth[];
  fetch: typeof fetch;
  token: string;
}): Promise<{ opened: string[]; existing: string[] }> {
  const repository = parseRepository(o.repository);
  const plan = planBrokenBeltReports(o.health);
  if (plan.reports.length === 0) return { opened: [], existing: [] };

  const existingBelts = new Set<string>();
  const seenUrls = new Set<string>();
  let nextUrl: string | null =
    `${API}/repos/${repository}/issues?state=open&per_page=100&page=1`;

  while (nextUrl !== null) {
    if (seenUrls.has(nextUrl)) {
      throw new Error("Repeated pagination link while listing open issues");
    }
    seenUrls.add(nextUrl);

    let response: Response;
    try {
      response = await o.fetch(nextUrl, {
        method: "GET",
        headers: apiHeaders(o.token, nextUrl),
        redirect: "manual",
      });
    } catch {
      throw new Error("Failed to list open issues");
    }
    if (response.status >= 300 && response.status < 400) {
      throw new Error("Refusing redirect while listing open issues");
    }
    if (!response.ok) {
      throw new Error(`Failed to list open issues (HTTP ${response.status})`);
    }
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      throw new Error("Invalid JSON response while listing open issues");
    }
    if (!Array.isArray(data)) {
      throw new Error("Invalid response while listing open issues");
    }
    extractExistingBelts(data, existingBelts);
    nextUrl = parseNextLink(response.headers.get("link"));
  }

  const opened: string[] = [];
  const existing: string[] = [];
  const createUrl = `${API}/repos/${repository}/issues`;

  for (const report of plan.reports) {
    if (existingBelts.has(report.belt)) {
      existing.push(report.belt);
      continue;
    }

    let response: Response;
    try {
      response = await o.fetch(createUrl, {
        method: "POST",
        headers: apiHeaders(o.token, createUrl, {
          "Content-Type": "application/json",
        }),
        redirect: "manual",
        body: JSON.stringify({
          title: report.title,
          body: report.body,
        }),
      });
    } catch {
      throw new Error(`Failed to open issue for belt ${report.belt}`);
    }
    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        `Refusing redirect while opening issue for belt ${report.belt}`,
      );
    }
    if (!response.ok) {
      throw new Error(
        `Failed to open issue for belt ${report.belt} (HTTP ${response.status})`,
      );
    }
    existingBelts.add(report.belt);
    opened.push(report.belt);
  }

  return { opened, existing };
}
