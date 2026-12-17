import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discover } from '../server/discovery.mjs';

const profile = {
  business: 'Fixture consulting company',
  offer: 'Provide operations planning. Private account note: do-not-send.',
  audience: 'Independent roofing businesses qa-owner@example.test',
  region: 'Madrid https://company.example.test',
};
const dummyKey = 'synthetic-only-fieldwork-search-key';

async function withFakeKey(key, callback) {
  const prior = process.env.BRAVE_SEARCH_API_KEY;
  if (key === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
  else process.env.BRAVE_SEARCH_API_KEY = key;
  try { return await callback(); }
  finally {
    if (prior === undefined) delete process.env.BRAVE_SEARCH_API_KEY;
    else process.env.BRAVE_SEARCH_API_KEY = prior;
  }
}

function providerResults(rows) {
  return new Response(JSON.stringify({ web: { results: rows } }), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
}

test('discovery sends five bounded, sanitized queries to an injected transport and explains deduplicated business matches', async () => {
  await withFakeKey(dummyKey, async () => {
    const calls = [];
    const fixtureFetch = async (target, options) => {
      const url = new URL(target);
      calls.push({ url, options });
      return providerResults([
        {
          url: 'https://north-roof.example.org/roofing?preview=remove#discard',
          title: 'North Roof | Roofing team',
          description: '<strong>Roofing</strong> services in Madrid. Ask our team. personal@example.test',
        },
        {
          url: 'https://www.north-roof.example.org/about',
          title: 'North Roof | About',
          description: 'Our roofing business in Madrid.',
        },
        {
          url: 'https://south-roof.example.org/about',
          title: 'South Roof',
          description: 'Roofing service and team.',
        },
        {
          url: 'https://directory.example.org/local',
          title: 'Top 10 roofing companies',
          description: 'A directory of the best roofing companies in Madrid.',
        },
        {
          url: 'https://north-roof.example.org/team/fixture',
          title: 'Roofing team member',
          description: 'A personal profile for a roofing contractor in Madrid.',
        },
        {
          url: 'https://unknown.example.org/about',
          title: 'A coffee shop',
          description: 'Espresso drinks in Madrid.',
        },
      ]);
    };
    const result = await discover(profile, { fetchImpl: fixtureFetch });
    assert.equal(result.mode, 'live');
    assert.equal(result.queries.length, 5);
    assert.equal(calls.length, 5);
    assert.deepEqual(result.prospects.map(item => item.name), ['North Roof', 'South Roof']);
    const [north, south] = result.prospects;
    assert.equal(north.sourceUrl, 'https://north-roof.example.org/roofing');
    assert.ok(north.score > south.score);
    assert.ok(north.reasons.some(reason => /Madrid/i.test(reason)));
    assert.ok(south.unknowns.some(reason => /location not confirmed/i.test(reason)));
    assert.ok(result.prospects.every(item => item.unknowns.some(reason => /no evidence of buying intent/i.test(reason))));
    assert.doesNotMatch(JSON.stringify(result), /synthetic-only-fieldwork-search-key|@example|do-not-send|preview=remove|<strong>/i);
    for (const { url, options } of calls) {
      assert.equal(url.origin + url.pathname, 'https://api.search.brave.com/res/v1/web/search');
      assert.match(url.searchParams.get('q'), /roofing.*Madrid/i);
      assert.doesNotMatch(url.searchParams.get('q'), /private|@|https?:|example\./i);
      assert.equal(url.searchParams.get('count'), '20');
      assert.equal(url.searchParams.get('safesearch'), 'strict');
      assert.equal(options.headers['X-Subscription-Token'], dummyKey);
      assert.equal(options.redirect, 'error');
      assert.ok(options.signal instanceof AbortSignal);
    }
  });
});

test('demo and missing-key modes never contact a provider; provider errors stay clean', async () => {
  let calls = 0;
  const shouldNotRun = async () => { calls++; throw new Error('Unexpected provider request'); };
  await withFakeKey(undefined, async () => {
    const demo = await discover(profile, { mode: 'demo', fetchImpl: shouldNotRun });
    assert.equal(demo.mode, 'demo');
    assert.ok(demo.prospects.every(item => new URL(item.website).hostname.endsWith('.example')));
    await assert.rejects(discover(profile, { fetchImpl: shouldNotRun }), { status: 503, code: 'SEARCH_NOT_CONFIGURED' });
  });
  assert.equal(calls, 0);
  await withFakeKey(dummyKey, async () => {
    await assert.rejects(
      discover(profile, { fetchImpl: async () => new Response('private provider body', { status: 429 }) }),
      error => error.status === 429 && error.code === 'SEARCH_RATE_LIMITED' && !error.message.includes('private provider body')
    );
    await assert.rejects(
      discover(profile, { fetchImpl: async () => new Response('{not valid JSON', { status: 200 }) }),
      { status: 502, code: 'SEARCH_UNAVAILABLE' }
    );
    const result = await discover(profile, { fetchImpl: async () => providerResults([]) });
    assert.deepEqual(result.prospects, [], 'an empty real-search result must not turn into demo data');
  });
});
