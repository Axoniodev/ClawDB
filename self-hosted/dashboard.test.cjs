const { chromium } = require('@playwright/test');
const assert = require('node:assert/strict');
async function test() {
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(5000);
    const origin = process.env.AXONIO_URL;
    const external = [];
    await p.route('**/*', (r) => {
      if (new URL(r.request().url()).origin === origin) return r.continue();
      external.push(r.request().resourceType());
      return r.abort();
    });
    p.on('pageerror', (e) => console.log(e.name));
    p.on('response', (r) => {
      if (r.status() >= 400) console.log(new URL(r.url()).pathname, r.status());
    });
    await p.goto(origin);
    const fill = (field, value) => p.getByPlaceholder(field, { exact: true }).fill(value);
    const click = (name) => p.getByText(name, { exact: true }).first().click();
    await fill('Email', process.env.EMAIL);
    await fill('Password', process.env.PASSWORD);
    await click('Sign in');
    await fill('Workspace name', 'Browser ' + Date.now());
    const created = p.waitForResponse(
      (r) => r.url().endsWith('/workspaces') && r.request().method() === 'GET',
    );
    await click('Create workspace');
    await created;
    await fill('Client name', 'Browser agent');
    await fill('Namespace', 'default');
    await click('Issue key');
    await click('Dismiss');
    await click('Save a fact or observation');
    await p.getByLabel('Fact key').fill('locker');
    await p.getByLabel('What happened?').fill('blue locker');
    await p.getByLabel('Source').fill('inspection');
    await click('Save revision');
    await p.getByText('Saved revision 1.').waitFor();
    await click('Branches');
    await fill('Source namespace', 'default');
    await fill('New branch namespace', 'experiment');
    await click('Fork records');
    await p.waitForFunction(() => document.querySelector('[list]').value === 'experiment');
    async function search() {
      await p.getByLabel('Search evidence').fill('locker');
      await click('Search');
    }
    await search();
    await click('Correct');
    await p.getByLabel('What happened?').fill('red locker');
    await p.getByLabel('Source').fill('second inspection');
    await click('Save revision');
    await p.getByText('Saved revision 2.').waitFor();
    await click('View history');
    await p.locator('article').nth(1).waitFor();
    await p.getByLabel('Memory scope').fill('default');
    await search();
    await p.locator('article').filter({ hasText: 'blue locker' }).waitFor();
    assert.equal(await p.locator('article').count(), 1);
    await click('Settings & activity');
    await p
      .getByText(/create key/)
      .first()
      .waitFor();
    assert.deepEqual(external, []);
    console.log('Dashboard passed');
  } finally {
    await browser.close();
  }
}
test().catch((e) => {
  console.error(e.message.slice(0, 300));
  process.exitCode = 1;
});
