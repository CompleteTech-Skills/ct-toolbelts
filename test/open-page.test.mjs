import assert from "node:assert/strict";
import test from "node:test";
import {
  checkLocalPageUrl,
  openPage,
} from "../packages/adapters/src/open-page.ts";

const address = "http://127.0.0.1:4317/pick?token=private";

function deps(overrides = {}) {
  const calls = { links: [], programs: [] };
  return {
    calls,
    value: {
      platform: "linux",
      hasDesktop: true,
      showLink(url) {
        calls.links.push(url);
      },
      async run(program, args) {
        calls.programs.push({ program, args });
        return { exitCode: 0 };
      },
      ...overrides,
    },
  };
}

test("opens with an argument array on each platform", async () => {
  for (const [platform, program, args] of [
    ["darwin", "open", [address]],
    ["linux", "xdg-open", [address]],
    ["win32", "rundll32", ["url.dll,FileProtocolHandler", address]],
  ]) {
    const setup = deps({ platform });
    assert.equal(await openPage(address, setup.value), "opened");
    assert.deepEqual(setup.calls.programs, [{ program, args }]);
  }
});

test("always shows the link once before starting a program", async () => {
  const events = [];
  const setup = deps({
    showLink(url) {
      events.push(["link", url]);
    },
    async run(program, args) {
      events.push(["run", program, args]);
      return { exitCode: 0 };
    },
  });
  await openPage(address, setup.value);
  assert.equal(events.filter(([event]) => event === "link").length, 1);
  assert.deepEqual(events[0], ["link", address]);
  assert.equal(events[1][0], "run");
});

test("no desktop or an unknown platform starts nothing", async () => {
  for (const overrides of [{ hasDesktop: false }, { platform: "freebsd" }]) {
    const setup = deps(overrides);
    assert.equal(await openPage(address, setup.value), "link-shown");
    assert.deepEqual(setup.calls.links, [address]);
    assert.deepEqual(setup.calls.programs, []);
  }
});

test("a failed or throwing opener falls back to the link", async () => {
  const failed = deps({ run: async () => ({ exitCode: 1 }) });
  assert.equal(await openPage(address, failed.value), "link-shown");
  assert.deepEqual(failed.calls.links, [address]);

  const throwing = deps({
    run: async () => {
      throw new Error("opener failed");
    },
  });
  assert.equal(await openPage(address, throwing.value), "link-shown");
  assert.deepEqual(throwing.calls.links, [address]);

  const linkThrowing = deps({
    showLink() {
      throw new Error("display failed");
    },
  });
  assert.equal(await openPage(address, linkThrowing.value), "link-shown");
  assert.deepEqual(linkThrowing.calls.programs, []);
});

test("refuses every address that is not this machine", async (t) => {
  const rejected = [
    "https://127.0.0.1:4317/?token=private",
    "http://127.0.0.1/ pick?token=private",
    "http://127.0.0.1.evil.example:4317/?token=private",
    "http://localhost.:4317/?token=private",
    "http://example.com:4317/?token=private",
    "http://user@localhost:4317/?token=private",
    "http://localhost:0/?token=private",
    "http://localhost:65536/?token=private",
    "http://localhost/?token=private",
    "http://[::1]:4317/\n?token=private",
    "http://localhost:4317/?token=private\u0085",
  ];
  for (const candidate of rejected) {
    await t.test(candidate, async () => {
      const setup = deps();
      assert.throws(() => checkLocalPageUrl(candidate), TypeError);
      await assert.rejects(openPage(candidate, setup.value), TypeError);
      assert.deepEqual(setup.calls.links, []);
      assert.deepEqual(setup.calls.programs, []);
    });
  }
});

test("requires and validates the textual port, including port 80", () => {
  assert.equal(checkLocalPageUrl("http://localhost:80/path").port, "");
  assert.equal(checkLocalPageUrl("http://[::1]:65535/").hostname, "[::1]");
});

test("errors never contain the token", () => {
  const token = "secret-once-token";
  const candidate = `http://not-local.example:4317/?token=${token}`;
  assert.throws(
    () => checkLocalPageUrl(candidate),
    (error) => {
      assert.equal(error instanceof TypeError, true);
      assert.equal(error.message.includes(token), false);
      return true;
    },
  );
});
