import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { startFixture } from './fixture.mjs';
import { gmailSendFixture } from './gmail-send-fixture.mjs';

const require = process.env.FIELDWORK_BROWSER_PREFIX
  ? createRequire(resolve(process.env.FIELDWORK_BROWSER_PREFIX, 'fieldwork-browser.cjs'))
  : createRequire(import.meta.url);
const desktop = { width: 1440, height: 980 };
const mobile = { width: 390, height: 844 };
const screenshotDir = process.env.FIELDWORK_SCREENSHOT_DIR;
const issues = [];

async function browserOptions() {
  const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
  if (executablePath) return { executablePath, headless: true };
  if (!process.env.FIELDWORK_BROWSER_PREFIX) return { headless: true };
  try {
    const { default: portable } = require('@sparticuz/chromium');
    return { executablePath: await portable.executablePath(), headless: true };
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    return { headless: true };
  }
}

async function newPage(browser, base, viewport) {
  const context = await browser.newContext({
    viewport,
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    acceptDownloads: true,
  });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === base) return route.continue();
    issues.push(`External request attempted from the test page: ${url.origin}`);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => issues.push(error.message));
  const assertAssets = ['script', 'stylesheet', 'image', 'font'];
  page.on('response', response => {
    if (response.status() >= 400 && assertAssets.includes(response.request().resourceType())) {
      issues.push(`Failed ${response.request().resourceType()} asset ${new URL(response.url()).pathname}: HTTP ${response.status()}`);
    }
  });
  page.on('requestfailed', request => {
    if (assertAssets.includes(request.resourceType())) {
      issues.push(`Blocked or missing ${request.resourceType()} asset ${new URL(request.url()).pathname}: ${request.failure()?.errorText || 'request did not finish'}`);
    }
  });
  return page;
}

async function step(name, work) {
  process.stdout.write(`• ${name} … `);
  try {
    const result = await work();
    console.log('passed');
    return result;
  } catch (error) {
    console.error('failed');
    throw error;
  }
}

async function snap(page, name) {
  if (!screenshotDir) return;
  await mkdir(screenshotDir, { recursive: true });
  await page.screenshot({ path: join(screenshotDir, `${name}.png`), fullPage: true });
}

async function fits(page, label) {
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  assert.ok(scroll <= client + 1, `${label} should fit without horizontal document scrolling (${scroll}px / ${client}px)`);
}

async function focused(locator, label) {
  assert.ok(await locator.evaluate(el => el === el.ownerDocument.activeElement), label);
}

function useTab(page, label) {
  return page.getByRole('navigation', { name: 'Workspace' }).getByText(label, { exact: true }).click();
}

function apiResult(page, path, method, button) {
  const pending = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === method &&
      (typeof path === 'string' ? url.pathname === path : path.test(url.pathname));
  });
  return Promise.all([pending, button.click()]).then(async ([response]) => {
    const result = await response.json();
    assert.ok(response.ok(), `${method} ${new URL(response.url()).pathname} returned ${response.status()}: ${result.code || result.error || 'no diagnostic'}`);
    return result;
  });
}

let fixture;
let browser;
try {
  const { chromium } = require(process.env.FIELDWORK_BROWSER_PREFIX ? 'playwright-core' : 'playwright');
  fixture = await startFixture({ intake: true });
  const { base, intakeBase } = fixture;
  browser = await chromium.launch(await browserOptions());

  const owner = await newPage(browser, base, desktop);
  const demo = await newPage(browser, base, desktop);
  const visitor = await newPage(browser, intakeBase, mobile);

  await step('All entry-point stylesheets resolve with a CSS content type', async () => {
    for (const stylesheet of ['base.css', 'home.css', 'app.css', 'capture.css']) {
      const response = await owner.request.get(`${base}/${stylesheet}`);
      assert.equal(response.status(), 200, `${stylesheet} should be served`);
      assert.match(response.headers()['content-type'] || '', /text\/css/i, `${stylesheet} should be served as CSS`);
    }
  });

  await step('Home renders at desktop and mobile sizes, first Tab reaches the skip link', async () => {
    const response = await owner.goto(base);
    assert.equal(response.status(), 200);
    await owner.getByRole('heading', { name: /Find your next good lead/i, level: 1 }).waitFor();
    await owner.keyboard.press('Tab');
    await focused(owner.getByRole('link', { name: 'Skip to content' }), 'keyboard should reach the skip link first');
    await owner.keyboard.press('Enter');
    assert.equal(new URL(owner.url()).hash, '#main');
    await fits(owner, 'home at desktop size');
    await snap(owner, '01-home-desktop');
    await owner.setViewportSize(mobile);
    await fits(owner, 'home at mobile size');
    await snap(owner, '02-home-mobile');
    await owner.setViewportSize(desktop);
  });

  await step('Demo opens with sample data in its own browser session', async () => {
    await demo.goto(base);
    await demo.getByRole('link', { name: 'See the demo', exact: true }).click();
    await demo.waitForURL(/\/app(?:\?|$)/);
    await demo.getByText('Demo workspace', { exact: true }).waitFor();
    await useTab(demo, 'Inbox');
    const response = await demo.request.get(`${base}/api/leads`);
    const value = await response.json();
    assert.ok(value.leads.length > 0 && value.leads.every(lead => lead.demo));
    await demo.getByRole('button', { name: new RegExp(value.leads[0].name, 'i') }).waitFor();
    await fits(demo, 'demo inbox');
    await snap(demo, '03-demo-inbox');
  });

  const published = await step('Brief travels directly to a persistent local workspace without login and becomes an editable published campaign', async () => {
    await owner.getByLabel('What do you do?').fill('We install and service residential heat pumps in Bristol for homeowners.');
    await owner.getByRole('button', { name: 'Build my lead brief' }).click();
    await owner.waitForURL(/\/app$/);
    await owner.getByLabel('Business name', { exact: false }).fill('Northline Energy');
    assert.equal(await owner.locator('input[type=password]').count(), 0);
    assert.equal(await owner.getByRole('button', { name: /sign up|log in|subscribe/i }).count(), 0);
    const offer = owner.getByLabel('What do you offer?', { exact: false });
    assert.match(await offer.inputValue(), /heat pumps in Bristol/i, 'description should carry into the campaign offer');
    await owner.getByLabel('Ideal customer', { exact: false }).fill('Homeowners');
    await owner.getByLabel('Service area', { exact: false }).fill('Bristol');
    const generated = await apiResult(owner, '/api/campaigns', 'POST', owner.getByRole('button', { name: 'Generate draft', exact: true }));
    const headline = owner.getByLabel('Headline', { exact: true });
    await headline.waitFor();
    await headline.fill('Plan a better heating system');
    await owner.getByRole('button', { name: /Add question/ }).click();
    await owner.getByLabel('Question', { exact: true }).fill('What sort of property?');
    await owner.getByLabel('Choices', { exact: true }).fill('House\nFlat');
    await apiResult(owner, /^\/api\/campaigns\/[^/]+$/, 'PATCH', owner.getByRole('button', { name: 'Save changes', exact: true }));
    const { campaign } = await apiResult(owner, /^\/api\/campaigns\/[^/]+$/, 'PATCH', owner.getByRole('button', { name: 'Publish page', exact: true }));
    assert.equal(campaign.id, generated.campaign.id);
    assert.equal(campaign.state, 'published');
    assert.equal(campaign.headline, 'Plan a better heating system');
    const view = owner.getByRole('link', { name: 'View page', exact: true });
    await view.waitFor();
    const localLink = new URL(await view.getAttribute('href'), owner.url());
    assert.equal(localLink.origin, base);
    assert.equal(localLink.pathname, `/f/${campaign.slug}`);
    const publicLink = new URL(localLink.pathname, intakeBase);
    assert.equal(await owner.locator('#published-link').inputValue(), publicLink.href);
    await fits(owner, 'campaign editor');
    await snap(owner, '04-campaign-editor');
    return publicLink.href;
  });

  await step('A separate mobile visitor validates and sends a two-step inquiry using the keyboard', async () => {
    await visitor.goto(`${published}?utm_source=fixture&utm_medium=share&utm_campaign=spring`);
    await visitor.getByRole('heading', { name: 'Plan a better heating system' }).waitFor();
    await fits(visitor, 'intake project step');
    const next = visitor.getByRole('button', { name: 'Continue', exact: true });
    const service = visitor.getByLabel('Service', { exact: true });
    if (await service.count()) {
      await next.press('Enter');
      await visitor.locator('#field-service-error').waitFor();
      await service.selectOption({ index: 1 });
    }
    await visitor.getByLabel(/^Timing/).selectOption('this-week');
    await visitor.getByLabel(/^What sort of property\?/).selectOption('House');
    await next.press('Enter');
    await focused(visitor.getByRole('heading', { name: 'How can we reach you?' }), 'contact step heading should get focus after Continue');
    await fits(visitor, 'intake contact step');
    await snap(visitor, '05-capture-mobile');
    const send = visitor.locator('#request-submit');
    await send.press('Enter');
    await visitor.locator('#field-name-error').waitFor();
    await visitor.locator('#field-name').fill('Taylor Visitor');
    await visitor.locator('#field-email').fill('visitor-browser@example.test');
    await visitor.locator('#field-consent').focus();
    await visitor.keyboard.press('Space');
    assert.equal(await visitor.locator('#field-consent').isChecked(), true);
    await apiResult(visitor, /^\/api\/public\/forms\/[^/]+\/leads$/, 'POST', send);
    const receipt = visitor.locator('#request-receipt');
    await visitor.getByRole('heading', { name: 'Request received.', exact: true }).waitFor();
    await focused(receipt, 'the confirmation should receive focus');
    assert.ok(!(await receipt.innerText()).includes('visitor-browser@example.test'));
  });

  await step('Owner sees a scored inquiry, saves stage/notes, and downloads only real leads', async () => {
    await useTab(owner, 'Inbox');
    const row = owner.getByRole('button', { name: /Taylor Visitor/i });
    await row.click();
    const details = await owner.locator('#workspace').innerText();
    assert.match(details, /score|fit/i);
    assert.match(details, /House/, 'owner should see answers to optional qualifying questions');
    await owner.getByLabel('Stage', { exact: true }).selectOption('qualified');
    await owner.getByLabel('Private notes', { exact: true }).fill('Follow up with estimate.');
    await apiResult(owner, /^\/api\/leads\/[^/]+$/, 'PATCH', owner.getByRole('button', { name: 'Save lead', exact: true }));
    const [download] = await Promise.all([
      owner.waitForEvent('download'),
      owner.getByRole('link', { name: 'Export CSV', exact: true }).click(),
    ]);
    const csv = await readFile(await download.path(), 'utf8');
    assert.match(csv, /visitor-browser@example\.test/i);
    assert.match(csv, /qualified/i);
    const demoResponse = await demo.request.get(`${base}/api/leads`);
    assert.ok(!(await demoResponse.text()).includes('visitor-browser@example.test'));
    await owner.setViewportSize(mobile);
    await fits(owner, 'workspace inbox at mobile size');
    await snap(owner, '06-inbox-mobile');
  });

  await step('Gmail settings stay owner-only and explain setup without credentials', async () => {
    await useTab(owner, 'Gmail');
    await owner.getByRole('heading', { name: 'Gmail integration is not configured.' }).waitFor();
    assert.equal(await owner.getByRole('button', { name: 'Connect Gmail', exact: true }).count(),0);
    await fits(owner, 'Gmail settings at mobile size');
    assert.equal(await demo.getByRole('button', { name: 'Gmail', exact: true }).count(),0);
    const rejected = await demo.request.get(`${base}/api/gmail`);
    assert.equal(rejected.status(),403);
    assert.equal((await visitor.request.get(`${intakeBase}/api/gmail`)).status(),404);
  });

  await step('Default install explains local-only sharing, and leaving demo restores the same campaign', async () => {
    const local=await startFixture();
    const p=await newPage(browser,local.base,mobile);
    try {
      await p.goto(local.base+'/app');
      await p.getByLabel('Business name',{exact:false}).fill('Northline Studio');
      await p.getByLabel('What do you offer?',{exact:false}).fill('I provide graphic design.');
      await apiResult(p,'/api/campaigns','POST',p.getByRole('button',{name:'Generate draft'}));
      const { campaign }=await apiResult(p,/^\/api\/campaigns\/[^/]+$/,'PATCH',p.getByRole('button',{name:'Publish page'}));
      await p.getByText('Published locally',{exact:true}).waitFor();
      assert.equal(await p.locator('#published-link').inputValue(),local.base+'/f/'+campaign.slug);
      await p.getByRole('button',{name:'Set up public forms'}).click();
      const dialog=p.getByRole('dialog',{name:'Workspace setup'});
      assert.match(await dialog.innerText(),/FIELDWORK_INTAKE_PORT/);
      await fits(p,'default local setup guidance');
      await dialog.getByRole('link',{name:/Explore the demo/}).click();
      await p.getByText('Demo workspace',{exact:true}).waitFor();
      p.once('dialog',d=>d.accept());
      await p.getByRole('button',{name:'Exit demo',exact:true}).click();
      await p.getByRole('button',{name:'Local setup',exact:true}).waitFor();
      assert.equal(await p.locator('#active-campaign').inputValue(),campaign.id);
      await fits(p,'workspace after exiting demo');
    } finally { await p.context().close(); await local.close(); }
  });

  await step('On mobile, reviewing or cancelling sends nothing; approving sends the exact reply once', async () => {
    const f=await gmailSendFixture();
    const p=await newPage(browser,f.base,mobile);
    try {
      await p.goto(f.base+'/app?gmail=connected');
      const review=p.getByRole('button',{name:'Review & send',exact:true});
      const dialog=p.getByRole('dialog',{name:'Approve this reply'});
      const reply=p.getByLabel('Reply draft',{exact:true});
      await reply.fill('First version, not approved');
      await review.click();
      await dialog.getByText('First version, not approved',{exact:true}).waitFor();
      assert.match(await dialog.innerText(),/inquiries@example\.test[\s\S]*client@example\.test[\s\S]*Re: Consultation/);
      await fits(p,'Gmail approval at mobile size');
      assert.equal(f.remote.sent.length,0);
      await dialog.getByRole('button',{name:'Back to editing'}).click();
      assert.equal(f.remote.sent.length,0);
      await reply.fill('Hello, Friday works for me.');
      await review.click();
      await dialog.getByText('Hello, Friday works for me.',{exact:true}).waitFor();
      await apiResult(p,'/api/gmail/send/msg-1','POST',dialog.getByRole('button',{name:'Approve & send',exact:true}));
      await p.locator('.gmail-queue').getByText('Reply sent through Gmail.',{exact:true}).waitFor();
      assert.equal(await dialog.isVisible(),false);
      assert.equal(f.remote.sent.length,1);
      const mime=Buffer.from(f.remote.sent[0].raw,'base64url').toString('utf8');
      assert.equal(Buffer.from(mime.split('\r\n\r\n')[1],'base64').toString(),'Hello, Friday works for me.');
    } finally { await p.context().close(); await f.close(); }
  });

  await step('On mobile, private keys enable research and a personalized email requires one explicit Gmail approval', async () => {
    const f=await gmailSendFixture();
    const p=await newPage(browser,f.base,mobile);
    try {
      await p.goto(f.base+'/app');
      await useTab(p,'Discover');
      await p.getByRole('button',{name:'API keys',exact:true}).click();
      const keys=p.getByRole('dialog',{name:'Research API keys'});
      await keys.getByLabel('Brave Search API key').fill('fixture-brave-only-secret');
      await keys.getByLabel('Claude API key').fill('fixture-claude-only-secret');
      await keys.getByLabel('Claude model ID').fill('claude-fixture-model');
      await apiResult(p,'/api/research/settings','POST',keys.getByRole('button',{name:'Save for this session'}));
      await apiResult(p,'/api/discover','POST',p.getByRole('button',{name:'Find prospects',exact:true}));
      await p.getByRole('heading',{name:'North Roof',exact:true}).waitFor();
      assert.equal(await p.getByLabel('Business email').inputValue(),'info@north-roof.example.org');
      await apiResult(p,'/api/research/draft','POST',p.getByRole('button',{name:'Write personalized draft'}));
      assert.match(await p.getByLabel('Message',{exact:true}).inputValue(),/roofing installation in Madrid/);
      await p.getByLabel(/I verified this address/).check();
      const review=p.getByRole('button',{name:'Review & send',exact:true});
      const preview=p.getByRole('dialog',{name:'Approve this email'});
      await review.click();
      await preview.getByText('info@north-roof.example.org',{exact:true}).waitFor();
      await fits(p,'outreach approval at mobile size');
      assert.equal(f.remote.sent.length,0);
      await preview.getByRole('button',{name:'Back to editing'}).click();
      await p.getByLabel('Message',{exact:true}).fill('Hi North Roof, would you like to discuss website design?');
      await review.click();
      await preview.getByText('Hi North Roof, would you like to discuss website design?',{exact:true}).waitFor();
      assert.equal(f.remote.sent.length,0);
      await apiResult(p,'/api/research/send','POST',preview.getByRole('button',{name:'Approve & send',exact:true}));
      await p.getByText('Email sent through Gmail. Fieldwork blocks repeat outreach to this address.',{exact:true}).waitFor();
      assert.equal(f.remote.sent.length,1);
    } finally { await p.context().close(); await f.close(); }
  });

  assert.deepEqual(issues, [], 'Browser emitted no page errors, failed assets, or outside-origin requests');
  console.log(`Browser checks passed in Chromium ${browser.version()}. No external traffic or credentials were used.`);
} catch (error) {
  console.error(error);
  if (issues.length) console.error('Browser issues:', issues.join('\n'));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await fixture?.close();
}
