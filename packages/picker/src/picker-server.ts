import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";

export type PickerHandlers = {
  page(): Promise<string>;
  script: string;
  style: string;
  actions: Readonly<
    Record<
      string,
      (
        values: Readonly<Record<string, readonly string[]>>,
      ) => Promise<{ title: string; main: string; announcement: string | null }>
    >
  >;
};

export type RunningPicker = { url: string; close(): Promise<void> };

const maxBodyBytes = 64 * 1024;
const failureText = "The picker could not complete that action.";

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function setHeaders(response: ServerResponse): void {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  );
}

function answer(
  response: ServerResponse,
  status: number,
  body = "",
  contentType = "text/plain; charset=utf-8",
): void {
  setHeaders(response);
  response.statusCode = status;
  response.setHeader("Content-Type", contentType);
  response.end(body);
}

function cookieValue(
  request: IncomingMessage,
  cookieName: string,
): string | undefined {
  const cookie = request.headers.cookie;
  if (typeof cookie !== "string") return undefined;
  for (const part of cookie.split(";")) {
    const item = part.trim();
    if (item.startsWith(`${cookieName}=`))
      return item.slice(cookieName.length + 1);
  }
  return undefined;
}

async function readForm(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBodyBytes) throw new RangeError("body too large");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

function parseValues(form: URLSearchParams): {
  action: string | undefined;
  values: Readonly<Record<string, readonly string[]>>;
} {
  const values: Record<string, string[]> = Object.create(null) as Record<
    string,
    string[]
  >;
  for (const [key, value] of form) (values[key] ??= []).push(value);
  return { action: form.get("action") ?? undefined, values };
}

export async function startPicker(
  handlers: PickerHandlers,
  options: { sessionEnded: AbortSignal; randomToken?: () => string },
): Promise<RunningPicker> {
  if (options.sessionEnded.aborted) throw new Error("Picker session has ended");
  const makeToken =
    options.randomToken ?? (() => randomBytes(32).toString("base64url"));
  const launchToken = makeToken();
  const launchDigest = digest(launchToken);
  const cookieName = `picker_${launchDigest.toString("hex").slice(0, 16)}`;
  let used = false;
  let sessionCookie = "";
  let stopping: Promise<void> | undefined;
  let server: Server;

  const stop = (): Promise<void> => {
    if (stopping) return stopping;
    stopping = new Promise((resolve, reject) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close((error) => (error ? reject(error) : resolve()));
      server.closeAllConnections();
    });
    return stopping;
  };

  server = createServer((request, response) => {
    void (async () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        answer(response, 500);
        return;
      }
      const origin = `http://127.0.0.1:${address.port}`;
      const path = new URL(request.url ?? "/", origin).pathname;
      const host = request.headers.host;
      const fetchSite = request.headers["sec-fetch-site"];
      const requestOrigin = request.headers.origin;

      if (
        host !== `127.0.0.1:${address.port}` ||
        (fetchSite !== undefined &&
          fetchSite !== "same-origin" &&
          fetchSite !== "none") ||
        (requestOrigin !== undefined && requestOrigin !== origin) ||
        (request.method === "POST" && requestOrigin === undefined)
      ) {
        answer(response, 403);
        return;
      }

      const supplied =
        request.method === "GET" && path === "/"
          ? new URL(request.url ?? "/", origin).searchParams.get("token")
          : null;
      if (supplied !== null) {
        if (used || !timingSafeEqual(digest(supplied), launchDigest)) {
          answer(response, 403);
          return;
        }
        used = true;
        sessionCookie = makeToken();
        while (timingSafeEqual(digest(sessionCookie), launchDigest))
          sessionCookie = makeToken();
        setHeaders(response);
        response.statusCode = 303;
        response.setHeader("Location", "/");
        response.setHeader(
          "Set-Cookie",
          `${cookieName}=${sessionCookie}; HttpOnly; SameSite=Strict; Path=/`,
        );
        response.end();
        return;
      }

      const suppliedCookie = cookieValue(request, cookieName);
      if (
        !suppliedCookie ||
        !sessionCookie ||
        !timingSafeEqual(digest(suppliedCookie), digest(sessionCookie))
      ) {
        answer(response, 403);
        return;
      }

      if (path === "/" || path === "/picker.js" || path === "/picker.css") {
        if (request.method !== "GET") {
          answer(response, 405);
          return;
        }
        if (path === "/") {
          answer(
            response,
            200,
            await handlers.page(),
            "text/html; charset=utf-8",
          );
        } else if (path === "/picker.js") {
          answer(
            response,
            200,
            handlers.script,
            "application/javascript; charset=utf-8",
          );
        } else {
          answer(response, 200, handlers.style, "text/css; charset=utf-8");
        }
        return;
      }
      if (path !== "/action") {
        answer(response, 404);
        return;
      }
      if (request.method !== "POST") {
        answer(response, 405);
        return;
      }
      if (
        !/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(
          request.headers["content-type"] ?? "",
        )
      ) {
        answer(response, 415);
        return;
      }
      let bytes: Buffer;
      try {
        bytes = await readForm(request);
      } catch (error) {
        answer(response, error instanceof RangeError ? 413 : 400);
        return;
      }
      const form = new URLSearchParams(bytes.toString("utf8"));
      const { action, values } = parseValues(form);
      if (action === undefined || !Object.hasOwn(handlers.actions, action)) {
        answer(response, 400);
        return;
      }
      try {
        const result = await handlers.actions[action](values);
        answer(
          response,
          200,
          JSON.stringify(result),
          "application/json; charset=utf-8",
        );
      } catch {
        answer(response, 500, failureText);
      }
    })().catch(() => {
      if (!response.headersSent) answer(response, 500);
      else response.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  if (options.sessionEnded.aborted) {
    await stop();
    throw new Error("Picker session has ended");
  }
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Picker failed to bind");
  options.sessionEnded.addEventListener("abort", () => void stop(), {
    once: true,
  });
  return {
    url: `http://127.0.0.1:${address.port}/?token=${encodeURIComponent(launchToken)}`,
    close: stop,
  };
}
