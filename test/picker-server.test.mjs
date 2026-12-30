import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { startPicker } from "../packages/picker/src/picker-server.ts";

const handlers = (overrides = {}) => ({
  page: async () => "<main>picker</main>",
  script: "console.log('picker')",
  style: "main { color: black }",
  actions: {
    save: async (values) => ({
      title: "Saved",
      main: JSON.stringify(values),
      announcement: null,
    }),
    ...overrides.actions,
  },
  ...overrides,
});

const launch = async (t, customHandlers = handlers(), options = {}) => {
  const ended = new AbortController();
  let tokenNumber = 0;
  const running = await startPicker(customHandlers, {
    sessionEnded: ended.signal,
    randomToken: () => `secret-${++tokenNumber}`,
    ...options,
  });
  t.after(() => running.close());
  const address = new URL(running.url);
  const request = (path, { method = "GET", headers = {}, body } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: address.hostname,
          port: address.port,
          path,
          method,
          headers,
        },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: Buffer.concat(chunks).toString(),
            }),
          );
        },
      );
      req.on("error", reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  const origin = `http://${address.host}`;
  const launchToken = options.launchToken ?? "secret-1";
  const redeem = async () => {
    const response = await request(
      `/?token=${encodeURIComponent(launchToken)}`,
      {
        headers: { host: address.host },
      },
    );
    return {
      response,
      cookie: response.headers["set-cookie"]?.[0]?.split(";", 1)[0],
    };
  };
  return { address, request, origin, redeem, running, ended };
};

test("one-time token grants a strict cookie and only same-origin requests work", async (t) => {
  const { address, request, origin, redeem } = await launch(t);
  const { response, cookie } = await redeem();
  assert.equal(response.status, 303);
  assert.equal(response.headers.location, "/");
  assert.match(
    response.headers["set-cookie"][0],
    /^picker_[0-9a-f]{16}=secret-2;/,
  );
  assert.match(response.headers["set-cookie"][0], /HttpOnly/);
  assert.match(response.headers["set-cookie"][0], /SameSite=Strict/);
  assert.match(response.headers["set-cookie"][0], /Path=\//);
  for (const [path, type] of [
    ["/", "text/html"],
    ["/picker.js", "application/javascript"],
    ["/picker.css", "text/css"],
  ]) {
    const result = await request(path, {
      headers: { host: address.host, cookie, origin },
    });
    assert.equal(result.status, 200);
    assert.match(result.headers["content-type"], new RegExp(type));
    for (const header of [
      "cache-control",
      "x-content-type-options",
      "referrer-policy",
      "content-security-policy",
    ]) {
      assert.ok(result.headers[header], header);
    }
    assert.equal(result.headers["access-control-allow-origin"], undefined);
  }
});

test("separate picker launches redeem with cookies from another instance", async (t) => {
  for (const closeFirst of [false, true]) {
    const first = await launch(t, handlers(), {
      launchToken: "first-launch",
      randomToken: (() => {
        let tokenNumber = 0;
        return () => ["first-launch", "first-session"][tokenNumber++];
      })(),
    });
    const firstRedeemed = await first.redeem();
    assert.equal(firstRedeemed.response.status, 303);

    const second = await launch(t, handlers(), {
      launchToken: "second-launch",
      randomToken: (() => {
        let tokenNumber = 0;
        return () => ["second-launch", "second-session"][tokenNumber++];
      })(),
    });
    if (closeFirst) await first.running.close();
    const response = await second.request(`/?token=second-launch`, {
      headers: {
        host: second.address.host,
        cookie: firstRedeemed.cookie,
      },
    });
    assert.equal(response.status, 303);
    assert.match(
      response.headers["set-cookie"][0],
      /^picker_[0-9a-f]{16}=second-session;/,
    );
  }
});

test("wrong token is refused without consuming the right token; used token fails", async (t) => {
  const { address, request, redeem } = await launch(t);
  assert.equal(
    (await request("/?token=wrong", { headers: { host: address.host } }))
      .status,
    403,
  );
  assert.equal((await redeem()).response.status, 303);
  assert.equal(
    (await request("/?token=secret-1", { headers: { host: address.host } }))
      .status,
    403,
  );
});

test("host, fetch site, and origin are checked before token access", async (t) => {
  const { address, request, origin } = await launch(t);
  for (const headers of [
    { host: `localhost:${address.port}`, origin },
    { host: address.host, "sec-fetch-site": "cross-site" },
    { host: address.host, origin: "https://elsewhere.invalid" },
  ]) {
    assert.equal((await request("/?token=secret-1", { headers })).status, 403);
  }
  assert.equal(
    (
      await request("/?token=secret-1", {
        headers: { host: address.host, "sec-fetch-site": "none" },
      })
    ).status,
    303,
  );
});

test("missing cookie, unsupported methods, and unknown paths are refused", async (t) => {
  const { address, request, redeem, origin } = await launch(t);
  assert.equal(
    (await request("/", { headers: { host: address.host } })).status,
    403,
  );
  const { cookie } = await redeem();
  const headers = { host: address.host, cookie, origin };
  assert.equal((await request("/missing", { headers })).status, 404);
  assert.equal((await request("/", { method: "POST", headers })).status, 405);
  assert.equal(
    (await request("/picker.js", { method: "POST", headers })).status,
    405,
  );
  assert.equal((await request("/action", { headers })).status, 405);
});

test("actions receive repeated fields in a null-prototype object", async (t) => {
  let received;
  const { address, request, redeem, origin } = await launch(
    t,
    handlers({
      actions: {
        save: async (values) => {
          received = values;
          return { title: "Saved", main: "ok", announcement: "Done" };
        },
      },
    }),
  );
  const { cookie } = await redeem();
  const response = await request("/action", {
    method: "POST",
    headers: {
      host: address.host,
      cookie,
      origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "action=save&tag=one&tag=two",
  });
  assert.equal(response.status, 200);
  assert.equal(Object.getPrototypeOf(received), null);
  assert.deepEqual(received.tag, ["one", "two"]);
  assert.match(response.body, /Done/);
});

test("every action refusal has no handler side effect", async (t) => {
  let calls = 0;
  const { address, request, redeem, origin } = await launch(
    t,
    handlers({
      actions: {
        save: async () => {
          calls++;
          throw Error("private detail");
        },
      },
    }),
  );
  const { cookie } = await redeem();
  const post = (body, extra = {}) => {
    const headers = {
      host: address.host,
      cookie,
      origin,
      "content-type": "application/x-www-form-urlencoded",
      ...extra,
    };
    for (const [key, value] of Object.entries(headers)) {
      if (value === undefined) delete headers[key];
    }
    return request("/action", { method: "POST", headers, body });
  };
  assert.equal((await post("action=__proto__")).status, 400);
  assert.equal((await post("action=save", { origin: undefined })).status, 403);
  assert.equal(
    (await post("action=save", { "content-type": "application/json" })).status,
    415,
  );
  assert.equal((await post(`action=save&x=${"a".repeat(65540)}`)).status, 413);
  assert.equal(calls, 0);
  const thrown = await post("action=save");
  assert.equal(thrown.status, 500);
  assert.doesNotMatch(thrown.body, /private detail/);
  assert.equal(calls, 1);
});

test("already ended sessions refuse to start, and ending a session closes the listener", async (t) => {
  const ended = new AbortController();
  ended.abort();
  await assert.rejects(startPicker(handlers(), { sessionEnded: ended.signal }));
  const server = await launch(t);
  const url = server.running.url;
  server.ended.abort();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await assert.rejects(
    new Promise((resolve, reject) => {
      http.get(url, resolve).on("error", reject);
    }),
  );
});
