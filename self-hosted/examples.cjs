// Integration example. Use against a disposable instance with synthetic data.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const {
  StreamableHTTPClientTransport,
} = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const origin = process.env.AXONIO_URL;
const url = origin + '/api/v1';
async function call(token, path, body, status, method = body ? 'POST' : 'GET') {
  const res = await fetch(url + path, {
    method,
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (status) {
    assert.equal(res.status, status, path + ' ' + res.status);
    return;
  }
  if (!res.ok) throw Error(path + ' ' + res.status + ' ' + (await res.json()).message);
  return res.json();
}
function fact(scope, key, content, expectedRevision = 0) {
  const now = new Date(Date.now() - 150).toISOString();
  return {
    scope,
    key,
    kind: 'preference',
    content,
    expectedRevision,
    validFrom: now,
    evidence: [{ source: 'synthetic visit', observedAt: now }],
  };
}
async function agent(token, name, input, deny = false) {
  const client = new Client({ name: 'example', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }),
  );
  try {
    const r = await client.callTool({ name: 'axonio_memory_' + name, arguments: { input } });
    if (deny) {
      assert(r.isError);
      return;
    }
    if (r.isError) throw Error(r.content[0].text);
    return JSON.parse(r.content[0].text);
  } finally {
    await client.close();
  }
}
async function main() {
  const owner = (
    await call('', '/login', { email: process.env.EMAIL, password: process.env.PASSWORD })
  ).token;
  const w = (await call(owner, '/workspaces', { name: 'Lab ' + Date.now() })).id;
  const base = '/workspaces/' + w;
  const mem = base + '/memory/';
  const key = (type, name, scope) =>
    call(owner, base + '/keys', { type, name, scope, action: 'create' });
  const a = await key('Robot', 'A', 'fleet'),
    b = await key('Robot', 'B', 'fleet');
  const agentKey = await key('Agent', 'Planner', 'fleet');
  const app = await key('Application', 'Support', 'customer-01'),
    other = await key('Application', 'Support 2', 'customer-02');
  const item = await agent(agentKey.token, 'write', fact('fleet', 'shift', 'midnight'));
  const q = { scope: 'fleet', query: 'midnight' };
  assert.equal((await agent(agentKey.token, 'retrieve', q)).hits[0].id, item.id);
  await agent(app.token, 'retrieve', q, true);
  await call(app.token, mem + 'retrieve', q, 403);
  await call(app.token, mem + 'records/' + item.id + '?scope=fleet', null, 403);
  await call(app.token, mem + 'records/' + item.id + '?scope=customer-01', null, 404);
  await call(app.token, base + '/settings', null, 403);
  await call(app.token, '/workspaces', null, 403);
  await call(app.token, mem + 'scopes', null, 403);
  await call(app.token, mem + 'scope?scope=customer-01', null, 403, 'DELETE');
  assert.equal(
    (await call(b.token, mem + 'records/' + item.id + '?scope=fleet')).record.id,
    item.id,
  );
  const second = (await call(owner, '/workspaces', { name: 'Isolated' })).id;
  await call(a.token, '/workspaces/' + second + '/memory/retrieve', q, 403);
  const preference = fact('customer-01', 'contact', 'email');
  await call(app.token, mem + 'records', preference);
  const visit = { scope: preference.scope, query: 'email' };
  assert.equal((await call(app.token, mem + 'retrieve', visit)).hits[0].content, 'email');
  await call(other.token, mem + 'retrieve', visit, 403);
  assert.equal(
    (await call(other.token, mem + 'retrieve', { ...visit, scope: 'customer-02' })).hits.length,
    0,
  );
  function robot(client, phase) {
    return execFileSync('python3', ['robots.py', phase], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        PYTHONPATH: process.env.PYTHONPATH,
        WORKSPACE: w,
        AXONIO_URL: origin,
        AXONIO_KEY: client.token,
      },
    }).trim();
  }
  const route = robot(a, 'observe');
  robot(b, 'blocked');
  await call(owner, base + '/branch', { scope: 'sandbox', parent: 'fleet' });
  await call(owner, mem + 'records', fact('sandbox', route, 'clear', 1));
  robot(b, 'blocked');
  await call(owner, mem + 'records', { ...fact('fleet', route, 'clear', 1), kind: 'spatial' });
  robot(a, 'clear');
  robot(b, 'clear');
  const replacement = await call(owner, base + '/keys', { id: a.id, action: 'rotate' });
  await call(a.token, mem + 'retrieve', q, 401);
  await call(replacement.token, mem + 'retrieve', q);
  await call(owner, base + '/keys', { id: replacement.id, action: 'revoke' });
  await call(replacement.token, mem + 'retrieve', q, 401);
  const history = mem + 'history?scope=customer-01&key=contact';
  await call(app.token, mem + 'records', fact('customer-01', 'contact', 'phone', 1));
  assert.equal((await call(app.token, history)).length, 2);
  await call(owner, base + '/record?scope=customer-01&key=contact', null, null, 'DELETE');
  assert.deepEqual(await call(app.token, history), []);
  assert.equal((await call(app.token, mem + 'retrieve', visit)).hits.length, 0);
  console.log('Passed MCP, ROS bridge, app, isolation, branches, rotation and deletion', w);
  if (process.env.PROOF)
    require('fs').writeFileSync(
      process.env.PROOF,
      JSON.stringify({ w, b: b.token, a: a.token, route }),
      { mode: 0o600 },
    );
}
if (require.main === module)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
module.exports = { call };
