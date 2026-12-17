const { call } = require('./examples.cjs');
const assert = require('node:assert/strict');
const { w, b, a, route } = JSON.parse(require('node:fs').readFileSync(process.env.PROOF));
async function test() {
  const owner = (
    await call('', '/login', { email: process.env.EMAIL, password: process.env.PASSWORD })
  ).token;
  if (process.argv[2] === 'create') {
    console.log((await call(owner, '/workspaces', { name: 'Portable' })).id);
    return;
  }
  const id = process.argv[2] || w;
  const base = '/workspaces/' + id;
  const path = base + '/memory/history?scope=fleet&key=' + route;
  const rows = await call(owner, path);
  assert.deepEqual(
    rows.map((r) => r.content),
    ['blocked', 'clear'],
  );
  assert.equal(rows[0].evidence[0].frame.x, 2);
  assert.equal(rows[0].validTo, rows[1].validFrom);
  assert.equal((await call(owner, base + '/settings')).branches[0].parent, 'fleet');
  assert.equal((await call(owner, path.replace('fleet', 'sandbox'))).length, 2);
  await call(a, path, null, 401);
  if (id === w) assert.deepEqual(await call(b, path), rows);
  else await call(b, path, null, 401);
  console.log('Verified revisions, source, branch and access', id);
}
test().catch((e) => {
  console.error(e.message.slice(0, 200));
  process.exitCode = 1;
});
