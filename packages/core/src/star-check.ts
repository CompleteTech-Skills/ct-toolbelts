export type StarPermission = "not-asked" | "granted" | "denied";
export type StarAnswer = "starred" | "not-starred" | "unknown";

const repoPartPattern = /^[A-Za-z0-9._-]+$/;

function parseRepo(repo: string): readonly [owner: string, name: string] {
  if (typeof repo !== "string") {
    throw new TypeError("Repository must be in owner/name format");
  }
  const parts = repo.split("/");
  if (
    parts.length !== 2 ||
    parts.some(
      (part) =>
        part.length === 0 ||
        part === "." ||
        part === ".." ||
        !repoPartPattern.test(part),
    )
  ) {
    throw new TypeError("Repository must be a valid owner/name");
  }
  return [parts[0], parts[1]];
}

/** Ask for permission only when the user has not been asked yet. */
export function shouldAskPermission(permission: StarPermission): boolean {
  return permission === "not-asked";
}

/** Check whether the signed-in user has starred a repository, read-only. */
export async function checkStar(o: {
  repo: string;
  permission: StarPermission;
  getToken(): Promise<string | null>;
  fetch: typeof fetch;
  timeoutMs: number;
}): Promise<StarAnswer> {
  const [owner, name] = parseRepo(o.repo);
  if (o.permission !== "granted") return "unknown";

  let token: string | null;
  try {
    token = await o.getToken();
  } catch {
    return "unknown";
  }

  if (typeof token !== "string" || token.trim().length === 0) {
    return "unknown";
  }
  if (/[\r\n]/.test(token)) {
    return "unknown";
  }

  if (!Number.isFinite(o.timeoutMs) || o.timeoutMs <= 0) {
    return "unknown";
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, o.timeoutMs);

  try {
    const response = await o.fetch(
      `https://api.github.com/user/starred/${owner}/${name}`,
      {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
        },
      },
    );
    if (response.status === 204) return "starred";
    if (response.status === 404) return "not-starred";
    return "unknown";
  } catch {
    return "unknown";
  } finally {
    clearTimeout(timer);
  }
}

/** Decide whether the star requirement is satisfied. */
export function countsAsStarred(answer: StarAnswer, clicked: boolean): boolean {
  if (answer === "starred") return true;
  if (answer === "not-starred") return false;
  return clicked;
}

/** Format the star request text based on the check result. */
export function requestText(
  answer: StarAnswer,
  request: string,
): string | null {
  if (answer === "starred") return null;
  if (answer === "not-starred") return request;
  if (request.length === 0) return "If you haven't already, ";
  return `If you haven't already, ${request[0].toLowerCase()}${request.slice(1)}`;
}
