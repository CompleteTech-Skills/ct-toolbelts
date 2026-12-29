import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';

const serverPath = 'experiments/stdio-list-probe.ts';

function startProbe() {
  const child = spawn(process.execPath, ['--experimental-strip-types', serverPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const lines = createInterface({ input: child.stdout });
  const messages = [];
  const waiters = [];
  let stderr = '';

  lines.on('line', (line) => {
    const message = JSON.parse(line);
    const waiterIndex = waiters.findIndex((waiter) => waiter.predicate(message));
    if (waiterIndex >= 0) waiters.splice(waiterIndex, 1)[0].resolve(message);
    else messages.push(message);
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  function take(predicate, description) {
    const index = messages.findIndex(predicate);
    if (index >= 0) return Promise.resolve(messages.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = waiters.findIndex((waiter) => waiter.resolve === resolve);
        if (index >= 0) waiters.splice(index, 1);
        reject(new Error(`Timed out waiting for ${description}; stderr: ${stderr}`));
      }, 2000);
      waiters.push({
        predicate,
        resolve: (message) => { clearTimeout(timer); resolve(message); },
      });
    });
  }

  let nextId = 1;
  async function request(method, params = {}) {
    const id = nextId++;
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    const response = await take((message) => message.id === id, `${method} response ${id}`);
    assert.equal(response.jsonrpc, '2.0');
    assert.equal(response.id, id);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.result;
  }

  async function notification(method, params = {}) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async function changed(method) {
    return take((message) => message.method === method, `${method} notification`);
  }

  function pending(method) {
    return messages.some((message) => message.method === method);
  }

  return { child, changed, get stderr() { return stderr; }, notification, pending, request, take };
}

async function initialize(client) {
  const result = await client.request('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'offline-probe-test', version: '1.0.0' },
  });
  assert.equal(result.serverInfo.name, 'stdio-list-probe');
  await client.notification('notifications/initialized');
}

async function callTool(client, name) {
  return client.request('tools/call', { name, arguments: {} });
}

async function close(client) {
  await client.request('shutdown');
  await client.notification('exit');
  client.child.stdin.end();
  const [code] = await once(client.child, 'close');
  assert.equal(code, 0);
  return client.stderr;
}

test('refresh sequence reports independent tool and skill list changes', async () => {
  const client = startProbe();
  await initialize(client);

  let result = await client.request('tools/list');
  assert.deepEqual(result.tools.map((tool) => tool.name), [
    'add_dummy_tool', 'remove_dummy_tool', 'add_dummy_skill', 'remove_dummy_skill',
  ]);
  result = await client.request('resources/list');
  assert.deepEqual(result.resources, []);

  result = await callTool(client, 'add_dummy_tool');
  assert.equal(result.content[0].text, 'dummy tool added');
  await client.changed('notifications/tools/list_changed');
  result = await client.request('tools/list');
  assert.deepEqual(result.tools.map((tool) => tool.name), [
    'add_dummy_tool', 'remove_dummy_tool', 'add_dummy_skill', 'remove_dummy_skill', 'dummy_tool',
  ]);
  result = await callTool(client, 'add_dummy_tool');
  assert.equal(result.content[0].text, 'dummy tool already present');
  assert.equal(client.pending('notifications/tools/list_changed'), false);

  result = await callTool(client, 'add_dummy_skill');
  assert.equal(result.content[0].text, 'dummy skill added');
  await client.changed('notifications/resources/list_changed');
  result = await client.request('resources/list');
  assert.deepEqual(result.resources.map((resource) => resource.uri), ['skill://dummy/SKILL.md']);
  assert.match(result.resources[0].description, /SKILL\.md/);
  result = await client.request('resources/read', { uri: 'skill://dummy/SKILL.md' });
  assert.match(result.contents[0].text, /synthetic resource represents a skill/);
  result = await callTool(client, 'add_dummy_skill');
  assert.equal(result.content[0].text, 'dummy skill already present');
  assert.equal(client.pending('notifications/resources/list_changed'), false);

  result = await callTool(client, 'remove_dummy_tool');
  assert.equal(result.content[0].text, 'dummy tool removed');
  await client.changed('notifications/tools/list_changed');
  result = await callTool(client, 'remove_dummy_tool');
  assert.equal(result.content[0].text, 'dummy tool already absent');

  result = await callTool(client, 'remove_dummy_skill');
  assert.equal(result.content[0].text, 'dummy skill removed');
  await client.changed('notifications/resources/list_changed');
  result = await callTool(client, 'remove_dummy_skill');
  assert.equal(result.content[0].text, 'dummy skill already absent');

  assert.deepEqual((await client.request('tools/list')).tools.map((tool) => tool.name), [
    'add_dummy_tool', 'remove_dummy_tool', 'add_dummy_skill', 'remove_dummy_skill',
  ]);
  assert.deepEqual((await client.request('resources/list')).resources, []);
  const stderr = await close(client);
  assert.match(stderr, /tools\/list/);
  assert.match(stderr, /resources\/list/);
  assert.match(stderr, /tools\/call/);
  assert.match(stderr, /notifications\/initialized/);
  assert.match(stderr, /shutdown/);
  assert.match(stderr, /exit/);
  assert.match(stderr, /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
});

test('no-refresh sequence leaves the changed list unrequested until shutdown', async () => {
  const client = startProbe();
  await initialize(client);
  await callTool(client, 'add_dummy_tool');
  await client.changed('notifications/tools/list_changed');
  const stderr = await close(client);

  const entries = stderr.split('\n').filter(Boolean);
  const addIndex = entries.findIndex((entry) => entry.includes('tools/call') && entry.includes('add_dummy_tool'));
  const shutdownIndex = entries.findIndex((entry) => entry.includes('shutdown'));
  assert.ok(addIndex >= 0 && shutdownIndex > addIndex);
  assert.equal(entries.slice(addIndex + 1, shutdownIndex).some((entry) => /method=tools\/list(?:\s|$)/.test(entry)), false);
  assert.match(stderr, /notifications\/tools\/list_changed/);
});
