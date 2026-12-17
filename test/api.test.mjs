import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { clientFor, rawRequest, startFixture } from './fixture.mjs';

let fixture;
beforeEach(async () => { fixture = await startFixture({ intake: true }); });
afterEach(async () => { await fixture?.close(); });

const business = 'Northline Heat Pumps';
const campaignInput = {
  business,
  offer: 'Install and service residential heat pumps in Bristol.',
  audience: 'Homeowners replacing electric heating',
  region: 'Bristol',
};
const requestBody = (method, body = {}) => ({ method, body });

function status(result, expected, label) {
  const allowed = Array.isArray(expected) ? expected : [expected];
  assert.ok(
    allowed.includes(result.status),
    `${label}: expected ${allowed.join('/')} but received ${result.status} (${result.value?.code || result.value?.error || 'no diagnostic'})`
  );
  return result.value;
}

async function workspace(client) {
  const started = await client('/api/session');
  const { user, mode, intakeOrigin } = status(started, 200, 'local session');
  assert.equal(mode, 'local');
  assert.equal(intakeOrigin, fixture.intakeBase);
  assert.equal(user.demo, false);
  assert.equal(typeof user.id, 'string');
  assert.match(started.headers.get('set-cookie') || '', /\bHttpOnly\b/i);
  assert.match(started.headers.get('set-cookie') || '', /\bSameSite=(?:Lax|Strict)\b/i);
  return user;
}

test('direct access boots the persistent workspace without signup, login or a subscription', async () => {
  const client = clientFor(fixture.base);
  const home = await client('/');
  assert.equal(home.status, 200);
  assert.match(home.value, /<title>[^<]*Fieldwork/i);
  assert.match(home.headers.get('content-security-policy') || '', /default-src/i);
  assert.doesNotMatch(home.headers.get('content-security-policy') || '', /script-src[^;]*unsafe-inline/i);
  status(await client('/app'), 200, 'workspace shell');
  for (const route of ['/api/campaigns', '/api/leads', '/api/leads.csv', '/api/gmail']) {
    status(await client(route), 401, 'no local session: ' + route);
  }
  for (const route of ['/api/signup', '/api/login']) {
    status(await client(route, requestBody('POST')), 404, 'removed login endpoint: ' + route);
  }
  const user = await workspace(client);
  status(await client('/api/logout', requestBody('POST')), 200, 'end session');
  status(await client('/api/campaigns'), 401, 'session cleared');
  assert.equal((await workspace(client)).id, user.id);
  assert.equal((await workspace(clientFor(fixture.base))).id, user.id, 'same install, new browser');
});

test('owner API rejects foreign, untrusted and stale requests before workspace changes', async () => {
  const client = clientFor(fixture.base);
  const started = await client('/api/session');
  const cookie = started.headers.get('set-cookie').split(';')[0];
  const submit = requestBody('POST', campaignInput);
  for (const origin of [null, 'null', 'https://other.example.test', fixture.intakeBase]) {
    status(await client('/api/campaigns', { ...submit, origin }), 403, 'untrusted write origin: ' + origin);
  }
  for (const headers of [
    { Host: 'outside.example.test' },
    { 'X-Forwarded-Host': 'outside.example.test' },
    { Forwarded: 'for=192.0.2.1' },
    { 'X-Real-IP': '127.0.0.1' },
    { 'Sec-Fetch-Site': 'same-site' },
    { 'Sec-Fetch-Site': 'cross-site' },
    { Origin: fixture.intakeBase },
  ]) {
    const probe = await rawRequest(fixture.base, '/api/session', { headers: { cookie, ...headers } });
    status(probe, 403, 'untrusted session request: ' + JSON.stringify(headers));
    assert.equal(probe.headers['set-cookie'], undefined);
  }
  const stale = await rawRequest(fixture.base, '/api/campaigns', {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json', Origin: fixture.base,
      'X-Fieldwork-Workspace': 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
    body: JSON.stringify(campaignInput),
  });
  assert.equal(JSON.parse(status(stale, 409, 'changed workspace')).code, 'WORKSPACE_CHANGED');
  assert.deepEqual(status(await client('/api/campaigns'), 200, 'no blocked writes landed').campaigns, []);
});

test('intake listener allows only form assets and public routes, even with owner cookies', async () => {
  const local = clientFor(fixture.base);
  const cookie = (await local('/api/session')).headers.get('set-cookie').split(';')[0];
  const publicBase = fixture.intakeBase;
  const visitor = clientFor(publicBase);
  for (const route of ['/base.css', '/capture.css', '/capture.js', '/assets/mark.svg']) {
    const asset = await visitor(route);
    status(asset, 200, route);
    assert.equal(asset.headers.get('set-cookie'), null);
  }
  const untrustedHost = await rawRequest(publicBase, '/capture.css', { headers: { Host: new URL(fixture.base).host } });
  status(untrustedHost, 403, 'intake rejects owner Host');
  const blocked = [
    '/', '/app', '/app.js', '/app.html', '/home.js', '/index.html', '/capture.html',
    '/api', '/api/session', '/api/campaigns', '/api/leads', '/api/leads.csv', '/api/gmail',
    '/api/gmail/callback', '/api/discover', '/api/public/forms/test/leads',
    '/api/public/forms/../session', '/api/public/forms/%2e%2e/session', '/api%2fsession',
    '/api/%73ession', '/f/../app', '/f/%2E%2E%2Fapp', '/f/test/../../app.js',
    '/assets/../app.js', '//api/session', '/api/SESSION?anything', '/api/public/forms/a/b',
  ];
  for (const route of blocked) {
    const response = await rawRequest(publicBase, route, { headers: { cookie } });
    status(response, 404, 'non-public request: ' + route);
    assert.equal(response.headers['set-cookie'], undefined);
    assert.ok(!response.value.includes('fieldwork_session'));
  }
  for (const route of ['/api/demo', '/api/gmail/send/msg-1', '/api/campaigns', '/api/public/forms/test', '/f/test', '/capture.js']) {
    status(await visitor(route, requestBody('POST')), 404, 'intake rejects POST to ' + route);
  }
});

test('owner draft, publication, validated capture, lead score, pipeline, CSV, persistence and deletion', async () => {
  const owner = clientFor(fixture.base);
  const visitor = clientFor(fixture.intakeBase);
  const otherOwner = clientFor(fixture.base);
  const originalOwner = await workspace(owner);
  status(await otherOwner('/api/demo', requestBody('POST')), [200, 201], 'separate workspace');
  assert.deepEqual(status(await owner('/api/campaigns'), 200, 'empty workspace').campaigns, []);
  status(await owner('/api/campaigns', requestBody('POST', { business })), [400, 422], 'empty offer');
  const { campaign } = status(
    await owner('/api/campaigns', requestBody('POST', campaignInput)),
    [200, 201], 'generate draft'
  );
  assert.equal(campaign.state, 'draft');
  assert.equal(campaign.aiMode, 'template');
  assert.equal(campaign.business, business);
  assert.ok(campaign.headline.length > 0);
  assert.ok(campaign.description.length > 0);
  assert.ok(campaign.cta.length > 0);
  const { id, slug } = campaign;
  const route = `/api/campaigns/${id}`;
  const formPath = `/api/public/forms/${slug}`;
  const target = `${formPath}/leads`;
  assert.equal(typeof id, 'string');
  assert.equal(typeof slug, 'string');
  status(await visitor(formPath), 404, 'draft form is private');
  status(await otherOwner(route, requestBody('PATCH', { headline: 'Unrelated tenant' })), [403, 404], 'unrelated owner cannot edit');
  status(await owner(route, { ...requestBody('PATCH', { state: 'published' }), origin: 'https://unrelated.example.test' }), 403, 'foreign origin is rejected');
  const edited = {
    headline: 'Plan your heat pump installation',
    description: 'Our Bristol team can help you choose and install a residential heat pump.',
    cta: 'Request an installation estimate',
    services: ['Installation', 'Maintenance'],
    questions: [{ id: 'property_type', label: 'What sort of property?', options: ['House', 'Flat'] }],
    state: 'published',
  };
  const republished = status(await owner(route, requestBody('PATCH', edited)), 200, 'edit and publish').campaign;
  assert.equal(republished.slug, slug);
  assert.equal(republished.headline, edited.headline);
  assert.equal(republished.state, 'published');

  status(await visitor(`/f/${slug}`), 200, 'public intake shell');
  const { form } = status(await visitor(formPath), 200, 'published intake');
  assert.equal(form.demo, false);
  assert.equal(form.headline, edited.headline);
  assert.deepEqual(form.services, edited.services);
  assert.deepEqual(form.questions, edited.questions);
  assert.equal(form.email, undefined);
  assert.equal(form.userId, undefined);

  const capture = {
    name: 'Taylor Visitor',
    email: 'visitor-capture@example.test',
    service: 'Installation',
    timeline: 'this-week',
    budget: '£4,000 – £6,000',
    message: 'A new system for a two-bedroom house.',
    answers: { property_type: 'House' },
    consent: true,
    website: '',
    tracking: { source: 'newsletter', medium: 'email', campaign: 'spring' },
  };
  status(await visitor(target, requestBody('POST', { ...capture, consent: false })), [400, 422], 'missing contact consent');
  status(await visitor(target, requestBody('POST', { ...capture, service: 'Unlisted service' })), [400, 422], 'unknown service');
  status(await visitor(target, requestBody('POST', { ...capture, message: 'x'.repeat(6500) })), [400, 413, 422], 'field length limit');
  status(await visitor(target, requestBody('POST', { ...capture, message: 'x'.repeat(17_000) })), 413, 'request body size limit');
  const automated = status(await visitor(target, requestBody('POST', { ...capture, website: 'fixture' })), 200, 'honeypot acknowledgement');
  assert.equal(automated.ok, true);
  assert.deepEqual(status(await owner('/api/leads'), 200, 'validation and honeypot store nothing').leads, []);

  const result = status(await visitor(target, requestBody('POST', capture)), [200, 201], 'visitor submits');
  assert.equal(result.ok, true);
  assert.ok(!JSON.stringify(result).includes(capture.email), 'receipt must not echo the email address');
  const repeated = status(await visitor(target, requestBody('POST', capture)), [200, 201], 'duplicate submission');
  assert.equal(repeated.ok, true);
  assert.ok(status(await otherOwner('/api/leads'), 200, 'demo inbox').leads.every(item => item.demo && item.email !== capture.email));

  const { leads } = status(await owner(`/api/leads?campaignId=${encodeURIComponent(id)}`), 200, 'owner inbox');
  assert.equal(leads.length, 1, 'issuing the same form twice should not inflate the inbox');
  const [lead] = leads;
  assert.equal(lead.campaignId, id);
  assert.equal(lead.demo, false);
  assert.equal(lead.stage, 'new');
  assert.equal(lead.service, capture.service);
  assert.equal(lead.email, capture.email);
  assert.deepEqual(lead.answers, capture.answers);
  assert.equal(lead.tracking.source, 'newsletter');
  assert.ok(Number.isFinite(lead.score) && lead.score >= 0 && lead.score <= 100);
  assert.ok(Array.isArray(lead.reasons) && lead.reasons.length > 0);
  const leadPath = `/api/leads/${lead.id}`;
  const exportPath = `/api/leads.csv?campaignId=${encodeURIComponent(id)}`;
  status(await otherOwner(leadPath, requestBody('PATCH', { stage: 'qualified' })), [403, 404], 'unrelated owner cannot qualify lead');
  status(await owner(leadPath, requestBody('PATCH', { stage: 'closed' })), [400, 422], 'reject invalid pipeline stage');
  const notes = 'Asked about "Saturday", flexible.';
  const updated = status(await owner(leadPath, requestBody('PATCH', { stage: 'qualified', notes })), 200, 'qualify lead').lead;
  assert.equal(updated.stage, 'qualified');
  assert.equal(updated.notes, notes);

  const csv = await owner(exportPath);
  status(csv, 200, 'export CSV');
  assert.match(csv.headers.get('content-type') || '', /text\/csv/i);
  assert.match(csv.headers.get('content-disposition') || '', /attachment/i);
  assert.ok(csv.value.includes(capture.email));
  assert.ok(csv.value.includes('qualified'));
  assert.ok(csv.value.includes('"Asked about ""Saturday"", flexible."'), 'CSV safely preserves quotes and commas');
  assert.ok(!csv.value.includes('meadow-house.example'));

  await fixture.restart();
  const reopened = clientFor(fixture.base);
  assert.equal((await workspace(reopened)).id, originalOwner.id);
  const persisted = status(await reopened('/api/leads'), 200, 'workspace survives restart').leads.find(item => item.id === lead.id);
  assert.equal(persisted?.notes, notes);
  assert.equal(persisted?.stage, 'qualified');
  status(await owner(leadPath, { method: 'DELETE' }), 200, 'delete lead');
  assert.deepEqual(status(await owner('/api/leads'), 200, 'deleted lead removed').leads, []);
  assert.ok(!status(await owner(exportPath), 200, 'retention reflected in CSV').includes(capture.email));
  status(await owner(route, requestBody('PATCH', { state: 'draft' })), 200, 'unpublish');
  status(await visitor(formPath), 404, 'unpublished form closed');
  status(await visitor(target, requestBody('POST', capture)), 404, 'unpublished page rejects new lead');
});

test('demo workspaces and fixtures are isolated from real and anonymous visitors', async () => {
  const demo = clientFor(fixture.base);
  const otherDemo = clientFor(fixture.base);
  const realOwner = clientFor(fixture.base);
  const anonymous = clientFor(fixture.intakeBase);

  const demoUser = status(await demo('/api/demo', requestBody('POST')), [200, 201], 'start demo').user;
  const otherUser = status(await otherDemo('/api/demo', requestBody('POST')), [200, 201], 'start unrelated demo').user;
  assert.equal(demoUser.demo, true);
  assert.notEqual(demoUser.id, otherUser.id);
  const demoCampaigns = status(await demo('/api/campaigns'), 200, 'demo campaigns').campaigns;
  const demoLeads = status(await demo('/api/leads'), 200, 'sample inquiries').leads;
  assert.ok(demoCampaigns.length >= 1);
  assert.ok(demoLeads.length >= 1);
  assert.ok(demoLeads.every(lead => lead.demo));
  assert.ok(!status(await otherDemo('/api/leads'), 200, 'other demo leads').leads.some(lead => lead.id === demoLeads[0].id));
  const demoCampaign = demoCampaigns[0];
  const discovery = status(await demo('/api/discover', requestBody('POST', { campaignId: demoCampaign.id })), 200, 'synthetic-only discovery');
  assert.equal(discovery.mode, 'demo');
  assert.ok(discovery.prospects.length > 0);

  const realUser = await workspace(realOwner);
  const switched = status(await realOwner('/api/demo', requestBody('POST')), [200, 201], 'try demo from a real session').user;
  assert.equal(switched.demo, true);
  assert.notEqual(switched.id, realUser.id);
  status(await realOwner('/api/logout', requestBody('POST')), 200, 'exit example');
  assert.equal((await workspace(realOwner)).id, realUser.id);
  assert.deepEqual(status(await realOwner('/api/leads'), 200, 'real account has no samples').leads, []);
  assert.deepEqual(status(await realOwner('/api/campaigns'), 200, 'real campaign list has no samples').campaigns, []);
  const { campaign } = status(await realOwner('/api/campaigns', requestBody('POST', campaignInput)), [200, 201], 'real campaign');
  const noKey = status(await realOwner('/api/discover', requestBody('POST', { campaignId: campaign.id })), 503, 'no search key provides a clear setup result, not synthetic data');
  assert.equal(noKey.code, 'SEARCH_NOT_CONFIGURED');

  status(await demo(`/api/campaigns/${demoCampaign.id}`, requestBody('PATCH', { state: 'published' })), 200, 'publish a private demo form');
  const formPath = `/api/public/forms/${demoCampaign.slug}`;
  assert.equal(status(await demo(formPath), 200, 'demo owner can view form').form.demo, true);
  status(await anonymous(formPath), 404, 'demo form remains private');
  status(await realOwner(formPath), 404, 'real owner cannot see demo form');
  status(await otherDemo(formPath), 404, 'other demo cannot see demo form');
});

test('the public submit endpoint rate-limits bounded local validation traffic', async () => {
  const visitor = clientFor(fixture.intakeBase);
  const responses = [];
  // The paths intentionally do not correspond to any form; nothing can be stored.
  // Stop as soon as the limiter fires so this is not a load test.
  for (let attempt = 0; attempt < 21; attempt++) {
    const result = await visitor('/api/public/forms/local-fixture-only/leads', requestBody('POST'));
    responses.push(result);
    if (result.status === 429) break;
    status(result, 404, 'missing local fixture form');
  }
  const last = responses.at(-1);
  const limited = status(last, 429, 'bounded submissions per loopback client');
  assert.equal(limited.code, 'RATE_LIMITED');
  assert.ok(Number(last.headers.get('retry-after')) > 0);
});
