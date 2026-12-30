export type OpenPageDeps = {
  platform: string;
  run(
    program: string,
    args: readonly string[],
  ): Promise<{ exitCode: number | null }>;
  showLink(url: string): void;
  hasDesktop: boolean;
};

const controlCharacters = /[\u0000-\u001f\u007f-\u009f]/u;

export function checkLocalPageUrl(url: string): URL {
  if (typeof url !== "string" || controlCharacters.test(url)) {
    throw new TypeError("Invalid local page URL");
  }

  const match = /^http:\/\/([^/?#]*)(?:[/?#]|$)/iu.exec(url);
  if (!match) throw new TypeError("Invalid local page URL");

  const authority = match[1];
  if (authority.includes("@")) throw new TypeError("Invalid local page URL");

  const authorityMatch = /^(\[[^\]]+\]|[^:]+):([0-9]+)$/u.exec(authority);
  if (!authorityMatch) throw new TypeError("Invalid local page URL");

  const [, rawHost, rawPort] = authorityMatch;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new TypeError("Invalid local page URL");
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new TypeError("Invalid local page URL");
  }

  const host = rawHost.toLowerCase();
  if (
    parsed.protocol !== "http:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(host) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname.toLowerCase())
  ) {
    throw new TypeError("Invalid local page URL");
  }

  return parsed;
}

export async function openPage(
  url: string,
  deps: OpenPageDeps,
): Promise<"opened" | "link-shown"> {
  const checkedUrl = checkLocalPageUrl(url);
  try {
    deps.showLink(checkedUrl.href);
  } catch {
    return "link-shown";
  }

  if (!deps.hasDesktop) return "link-shown";

  let program: string;
  let args: readonly string[];
  switch (deps.platform) {
    case "darwin":
      program = "open";
      args = [checkedUrl.href];
      break;
    case "linux":
      program = "xdg-open";
      args = [checkedUrl.href];
      break;
    case "win32":
      program = "rundll32";
      args = ["url.dll,FileProtocolHandler", checkedUrl.href];
      break;
    default:
      return "link-shown";
  }

  try {
    const result = await deps.run(program, args);
    return result.exitCode === 0 ? "opened" : "link-shown";
  } catch {
    return "link-shown";
  }
}
