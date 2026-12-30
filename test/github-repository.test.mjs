import test from "node:test";
import assert from "node:assert/strict";
import { createRepositoryLookup } from "../packages/core/src/github-repository.ts";

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

test("found organization preserves GitHub spelling and sends unauthenticated manual-redirect request", async () => {
  const calls = [];
  const lookup = createRepositoryLookup({
    fetch: async (url, options) => {
      calls.push({ url: String(url), options });
      return jsonResponse(200, {
        full_name: "Anthropic/Skills-Kit",
        owner: { login: "Anthropic", id: 76263028, type: "Organization" },
      });
    },
  });

  const result = await lookup("github.com/anthropic/skills-kit");
  assert.deepEqual(result, {
    status: "found",
    fullName: "Anthropic/Skills-Kit",
    owner: "Anthropic",
    ownerId: 76263028,
    ownerKind: "organization",
  });
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    "https://api.github.com/repos/anthropic/skills-kit",
  );
  assert.equal(calls[0].options.redirect, "manual");
  assert.equal(calls[0].options.headers.Accept, "application/vnd.github+json");
  assert.ok(
    !Object.keys(calls[0].options.headers).some(
      (key) => key.toLowerCase() === "authorization",
    ),
  );
});

test("found user accepts owner/name and matches owner login case-insensitively", async () => {
  const calls = [];
  const lookup = createRepositoryLookup({
    fetch: async (url) => {
      calls.push(String(url));
      return jsonResponse(200, {
        full_name: "Alice/My-Skill",
        owner: { login: "alice", id: 42, type: "User" },
      });
    },
  });

  const result = await lookup("alice/my-skill");
  assert.deepEqual(result, {
    status: "found",
    fullName: "Alice/My-Skill",
    owner: "alice",
    ownerId: 42,
    ownerKind: "user",
  });
  assert.deepEqual(calls, ["https://api.github.com/repos/alice/my-skill"]);
});

test("does not cache responses across calls", async () => {
  let count = 0;
  const lookup = createRepositoryLookup({
    fetch: async () => {
      count++;
      return jsonResponse(200, {
        full_name: "Org/Repo",
        owner: { login: "Org", id: count, type: "Organization" },
      });
    },
  });

  const first = await lookup("org/repo");
  const second = await lookup("org/repo");
  assert.equal(count, 2);
  assert.equal(first.status, "found");
  assert.equal(second.status, "found");
  assert.equal(first.ownerId, 1);
  assert.equal(second.ownerId, 2);
});

test("renamed repo followed through /repositories/ID for 301, 302, 307, and 308", async () => {
  for (const status of [301, 302, 307, 308]) {
    const calls = [];
    const lookup = createRepositoryLookup({
      fetch: async (url, options) => {
        calls.push({ url: String(url), options });
        if (calls.length === 1) {
          return new Response(null, {
            status,
            headers: { Location: "https://api.github.com/repositories/123456" },
          });
        }
        return jsonResponse(200, {
          full_name: "NewOrg/NewRepo",
          owner: { login: "NewOrg", id: 99, type: "Organization" },
        });
      },
    });

    const result = await lookup("oldorg/oldrepo");
    assert.deepEqual(result, {
      status: "found",
      fullName: "NewOrg/NewRepo",
      owner: "NewOrg",
      ownerId: 99,
      ownerKind: "organization",
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://api.github.com/repos/oldorg/oldrepo");
    assert.equal(calls[1].url, "https://api.github.com/repositories/123456");
    assert.equal(calls[1].options.redirect, "manual");
  }
});

test("follows relative /repos/OWNER/NAME redirect resolved against first URL", async () => {
  const calls = [];
  const lookup = createRepositoryLookup({
    fetch: async (url) => {
      calls.push(String(url));
      if (calls.length === 1) {
        return new Response(null, {
          status: 301,
          headers: { Location: "/repos/New-Org/New.Repo" },
        });
      }
      return jsonResponse(200, {
        full_name: "New-Org/New.Repo",
        owner: { login: "New-Org", id: 7, type: "Organization" },
      });
    },
  });

  const result = await lookup("old-org/old-repo");
  assert.equal(result.status, "found");
  assert.deepEqual(calls, [
    "https://api.github.com/repos/old-org/old-repo",
    "https://api.github.com/repos/New-Org/New.Repo",
  ]);
});

test("redirect to another host or disallowed location is refused", async () => {
  const badLocations = [
    null,
    "",
    "https://evil.example/repositories/123",
    "http://api.github.com/repositories/123",
    "https://api.github.com:8443/repositories/123",
    "https://api.github.com:443/repositories/123",
    "https://user:pass@api.github.com/repositories/123",
    "https://api.github.com/repositories/123?foo=bar",
    "https://api.github.com/repositories/123?",
    "https://api.github.com/repositories/123#frag",
    "https://api.github.com/repositories/abc",
    "https://api.github.com/repositories/123/extra",
    "https://api.github.com/repos/owner/name/extra",
    "https://api.github.com/repos/owner/.",
    "https://api.github.com/repos/owner/..",
    "https://api.github.com/users/alice",
    "https://sub.api.github.com/repositories/123",
  ];

  for (const location of badLocations) {
    let calls = 0;
    const headers = location === null ? {} : { Location: location };
    const lookup = createRepositoryLookup({
      fetch: async () => {
        calls++;
        return new Response(null, { status: 301, headers });
      },
    });

    const result = await lookup("owner/name");
    assert.deepEqual(
      result,
      { status: "unavailable" },
      `expected unavailable for location=${String(location)}`,
    );
    assert.equal(calls, 1, `must not follow location=${String(location)}`);
  }
});

test("non-followable 3xx status is unavailable without following", async () => {
  for (const status of [303, 304]) {
    let calls = 0;
    const lookup = createRepositoryLookup({
      fetch: async () => {
        calls++;
        return new Response(null, {
          status,
          headers: { Location: "https://api.github.com/repositories/123" },
        });
      },
    });
    assert.deepEqual(await lookup("owner/name"), { status: "unavailable" });
    assert.equal(calls, 1);
  }
});

test("second redirect is refused", async () => {
  let calls = 0;
  const lookup = createRepositoryLookup({
    fetch: async () => {
      calls++;
      return new Response(null, {
        status: 301,
        headers: {
          Location:
            calls === 1
              ? "https://api.github.com/repositories/1"
              : "https://api.github.com/repositories/2",
        },
      });
    },
  });

  assert.deepEqual(await lookup("owner/name"), { status: "unavailable" });
  assert.equal(calls, 2);
});

test("404 is not-found on first response and after redirect", async () => {
  const first = createRepositoryLookup({
    fetch: async () => jsonResponse(404, { message: "Not Found" }),
  });
  assert.deepEqual(await first("owner/missing"), { status: "not-found" });

  let calls = 0;
  const redirected = createRepositoryLookup({
    fetch: async () => {
      calls++;
      if (calls === 1) {
        return new Response(null, {
          status: 301,
          headers: { Location: "https://api.github.com/repositories/999" },
        });
      }
      return jsonResponse(404, { message: "Not Found" });
    },
  });
  assert.deepEqual(await redirected("owner/moved-missing"), {
    status: "not-found",
  });
  assert.equal(calls, 2);
});

test("rate limits, other statuses, invalid JSON, and network errors are unavailable", async () => {
  const cases = [
    async () => jsonResponse(429, {}, { "retry-after": "30" }),
    async () =>
      jsonResponse(
        403,
        {},
        { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "99999" },
      ),
    async () => jsonResponse(403, {}, { "retry-after": "10" }),
    async () => jsonResponse(403, { message: "Forbidden" }),
    async () => jsonResponse(500, { message: "Server Error" }),
    async () => new Response("not json", { status: 200 }),
    async () => {
      throw new TypeError("network down");
    },
  ];

  for (const fetcher of cases) {
    const lookup = createRepositoryLookup({ fetch: fetcher });
    assert.deepEqual(await lookup("owner/name"), { status: "unavailable" });
  }
});

test("bad body shapes are unavailable", async () => {
  const bodies = [
    null,
    [],
    "text",
    {},
    {
      full_name: "owner/.",
      owner: { login: "owner", id: 1, type: "Organization" },
    },
    {
      full_name: "owner/name/extra",
      owner: { login: "owner", id: 1, type: "Organization" },
    },
    {
      full_name: "no-slash",
      owner: { login: "no-slash", id: 1, type: "Organization" },
    },
    {
      full_name: "owner/name",
      owner: null,
    },
    {
      full_name: "owner/name",
      owner: { login: "owner", id: 0, type: "Organization" },
    },
    {
      full_name: "owner/name",
      owner: { login: "owner", id: -5, type: "Organization" },
    },
    {
      full_name: "owner/name",
      owner: { login: "owner", id: 1.5, type: "Organization" },
    },
    {
      full_name: "owner/name",
      owner: { login: "owner", id: "1", type: "Organization" },
    },
    {
      full_name: "owner/name",
      owner: {
        login: "owner",
        id: Number.MAX_SAFE_INTEGER + 1,
        type: "Organization",
      },
    },
    {
      full_name: "owner/name",
      owner: { login: "owner", id: 1, type: "Bot" },
    },
    {
      full_name: "owner/name",
      owner: { login: "owner", id: 1, type: "organization" },
    },
  ];

  for (const body of bodies) {
    const lookup = createRepositoryLookup({
      fetch: async () => jsonResponse(200, body),
    });
    assert.deepEqual(
      await lookup("owner/name"),
      { status: "unavailable" },
      `expected unavailable for body=${JSON.stringify(body)}`,
    );
  }
});

test("mismatched owner login is unavailable", async () => {
  const lookup = createRepositoryLookup({
    fetch: async () =>
      jsonResponse(200, {
        full_name: "RealOrg/Repo",
        owner: { login: "OtherOrg", id: 123, type: "Organization" },
      }),
  });
  assert.deepEqual(await lookup("RealOrg/Repo"), { status: "unavailable" });
});

test("timeout with a small timeoutMs returns unavailable and aborts request", async () => {
  let aborted = false;
  const lookup = createRepositoryLookup({
    timeoutMs: 10,
    fetch: async (_url, options) => {
      options.signal.addEventListener("abort", () => {
        aborted = true;
      });
      return new Promise(() => {});
    },
  });

  assert.deepEqual(await lookup("owner/name"), { status: "unavailable" });
  assert.equal(aborted, true);
});

test("body read timeout returns unavailable", async () => {
  const lookup = createRepositoryLookup({
    timeoutMs: 10,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: () => new Promise(() => {}),
    }),
  });

  assert.deepEqual(await lookup("owner/name"), { status: "unavailable" });
});

test("bad input throws TypeError before sending any request", async () => {
  let calls = 0;
  const lookup = createRepositoryLookup({
    fetch: async () => {
      calls++;
      return jsonResponse(404, {});
    },
  });

  const badInputs = [
    "",
    "owner",
    "owner/",
    "/name",
    "owner/name/extra",
    "https://github.com/owner/name",
    "http://github.com/owner/name",
    "owner/.",
    "owner/..",
    "github.com/owner/.",
    "github.com/owner/..",
    "github.com/owner/name/extra",
    "owner/name?ref=main",
    "owner/name#readme",
    "-owner/name",
    "owner-/name",
    null,
    123,
  ];

  for (const input of badInputs) {
    await assert.rejects(() => lookup(input), TypeError);
  }
  assert.equal(calls, 0);
});
