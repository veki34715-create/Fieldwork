import { setTimeout as sleep } from 'node:timers/promises';

const endpoint = 'https://api.search.brave.com/res/v1/web/search';
const unavailable = () => failure(502, 'SEARCH_UNAVAILABLE', 'Search is unavailable. Check your Brave Search API plan and key, then try again.');
const timedOut = () => failure(504, 'SEARCH_TIMEOUT', 'Search took too long. Try again in a moment.');
function failure(status, code, message) {
  return Object.assign(new Error(message), { status, statusCode: status, code });
}

// Only an audience, a region and optional business keywords belong in a search.
// Do not forward the owner’s full brief, visitor data or arbitrary search operators.
function plain(value, limit = 180) {
  if (typeof value !== 'string') return '';
  return value.slice(0, 2048).replace(/<[^>]*>/g, ' ')
    .replace(/&(?:amp|quot|apos|nbsp|#39);/gi, x => ({'&amp;':'&','&quot;':'"','&apos;':"'",'&#39;':"'"}[x] || ' '))
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\S+@\S+|(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/\+?\d(?:[\s()./-]*\d){6,}/g, ' ').replace(/\s+/g,' ').trim().slice(0, limit);
}

function terms(value, limit) {
  return (plain(value, 400).replace(/\b(?:site|filetype|inurl|intitle|inbody):\S+/gi, ' ')
    .match(/[\p{L}\p{M}\d]+/gu) || []).slice(0, 15).join(' ').slice(0, limit).trim();
}

function criteria(profile) {
  const offer = plain(profile.offer, 400);
  const extracted = offer.match(/\b(?:for|za)\s+([^.;!?]+)/i)?.[1] ||
    offer.match(/\b(?:help|helping|work with)\s+([^.;!?]+?)\s+(?:to|get|grow|find|attract|win|book|reach|build|sell|increase|improve|manage|save|automate|with)\b/i)?.[1] || '';
  const [target, inferredArea] = (terms(profile.audience, 180) || extracted).split(/\s+(?:in|across|around|u)\s+/i);
  const keywords = Array.isArray(profile.keywords) ? terms(profile.keywords.slice(0, 5).join(' '), 90) : '';
  const audience = terms(target, 110) || keywords;
  const region = terms(profile.region, 70) || terms(inferredArea, 70);
  if (!tokens(audience).length) {
    throw failure(400, 'SEARCH_NEEDS_AUDIENCE', 'Add a specific business audience, such as independent hotels, to this campaign before searching.');
  }
  const base = [audience, region].filter(Boolean).join(' ');
  const croatia = /\b(?:croatia|hrvatska|zagreb|rijeka|osijek|dubrovnik|zadar|split|slatina)\b/i.test(region);
  const local = croatia ? ['usluge kontakt', 'o nama lokacije'] : ['about our team', 'locations contact'];
  const alternate = croatia ? base.replace(/\bcroatia\b/gi, 'Hrvatska')
    .replace(/\b(?:dentists?|dental clinics?)\b/gi, 'stomatološke ordinacije')
    .replace(/\brestaurants?\b/gi, 'restorani').replace(/\bhotels?\b/gi, 'hoteli')
    .replace(/\bhair salons?\b/gi, 'frizerski saloni') : base;
  const queries = [base, base + ' official website', base + ' ' + (keywords || 'services') + ' booking',
    ...local.map(suffix => alternate + ' ' + suffix)];
  return { audience, region, keywords, queries, croatia };
}

// These are illustrations for the seeded studio, intentionally not live results.
function demo() {
  const samples = [
    ['Harbour & Finch', 'Independent hospitality group in Bristol, UK. Our team runs a harbourside restaurant and a guesthouse. Book a stay or reserve a table.'],
    ['Rowan House Hotel', 'Our independent hotel in York, UK offers twelve rooms, a garden restaurant and private dining. Book directly with the hotel.'],
    ['The Willow Table', 'An independent neighbourhood restaurant in Leeds, UK, with a seasonal dinner menu and weekend events.'],
    ['Saltwick Inn', 'A family inn on the UK coast. Our team hosts weddings, Sunday lunches and overnight stays.'],
    ['Moss Lane Bakery', 'Independent bakery and café in Brighton. Order bread, coffee and celebration cakes directly from our team.'],
    ['Juniper Rooms', 'A guesthouse with six rooms above a restaurant. Explore our rooms and the local walking trails.'],
  ];
  const spec = criteria({ audience: 'Independent hospitality businesses', region: 'UK' });
  const prospects = samples.map(([name, description]) => {
    const host = name.toLowerCase().replace(/[^a-z]/g, '') + '.example';
    const website = 'https://' + host;
    return { name, website, sourceUrl: website + '/about', sourceTitle: name + ' | Fictional example',
      evidence: description, ...fit(name, description, spec) };
  });
  return { mode: 'demo', queries: spec.queries, prospects: prospects.sort(byFit) };
}

const stop = new Set(('the in of for or and us our to with near an from who are your business businesses company companies ' +
  'across based looking new local customers clients owners their small medium large independent nearby ukbased i za u na').split(' '));
function tokens(value) {
  const words = value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/\bunited kingdom\b/g, 'uk').match(/[\p{L}\d]{2,}/gu) || [];
  return [...new Set(words.filter(word => !stop.has(word)).map(word => word.replace(/ies$/, 'y').replace(/(?<!s)s$/, '')))];
}
const related = {
  hospitality: ['hotel','restaurant','guesthouse','inn','cafe','bakery','hostel','resort'],
  dentist: ['dental','dentistry','stomatolog','stomatoloska','stomatoloske'],
  dental: ['dentist','dentistry','stomatolog','stomatoloska','stomatoloske'],
  clinic: ['ordinacija','ordinacije','klinika'], hair: ['frizerski'], salon: ['saloni'],
  roofer: ['roofing'], roofing: ['roofer'], restaurant: ['restoran','restorani'], hotel: ['hoteli'],
  croatia: ['hrvatska'], hrvatska: ['croatia'], uk: ['britain','england','wales','scotland'],
};
function matches(needles, words) {
  return needles.flatMap(needle => [needle, ...(related[needle] || [])].find(word => words.includes(word)) || []);
}

// A text-overlap rubric, not a conversion model. Every reason comes from the
// title or the same short excerpt displayed to the operator.
function fit(title, description, spec) {
  const words = tokens(title + ' ' + description);
  const topic = tokens(spec.audience);
  const found = matches(topic, words);
  if (!found.length) return null;
  const region = tokens(spec.region);
  const area = matches(region, words);
  const extra = matches(tokens(spec.keywords), words);
  const reasons = ['Audience match: ' + found.slice(0, 3).join(', ')];
  const unknowns = ['No evidence of buying intent.', 'Budget and timing unknown.'];
  let points = 35 + 25 * (found.length / topic.length);
  let available = 80;
  if (matches(topic, tokens(title)).length) {
    points += 10;
    reasons.push('Audience appears in the page title.');
  }
  if (region.length) {
    available += 20;
    if (area.length) {
      points += 20 * (area.length / region.length);
      reasons.push('Location mentioned: ' + area.slice(0, 3).join(', '));
    } else unknowns.push('Location not confirmed in the excerpt.');
  }
  if (extra.length) {
    points += 10;
    reasons.push('Keyword match: ' + extra.slice(0, 3).join(', '));
  } else if (words.some(w => /^(?:booking|book|service|appointment|team|contact|menu|usluge|kontakt|rezervacija)$/.test(w))) {
    points += 10;
    reasons.push('Mentions a service, team or contact option.');
  }
  return { score: Math.round(100 * points / available), reasons, unknowns };
}

const excluded = /(?:^|\.)(?:linkedin|facebook|instagram|tiktok|twitter|x|youtube|reddit|pinterest|threads|yelp|yellowpages|tripadvisor|google|bing|trustpilot|booking|expedia|airbnb|indeed|glassdoor|crunchbase|zoominfo|apollo|clutch|opencorporates|wikipedia|wikidata|medium|quora|foursquare|manta|signalhire|mapquest|bitly|t\.co|bit\.ly|tinyurl|linktr|nip\.io|sslip\.io|localtest\.me|lvh\.me)(?:\.|$)/;
const listing = /\b(?:top\s+\d+|\d+\s+best|list of|directory|rankings?|compare prices|business listings?|reviews? of|near me|jobs?|careers?|person profile|linkedin|resume|curriculum vitae|biography|imenik|najboljih)\b/i;
const personal = /\b(?:personal (?:profile|site|website|blog|portfolio|phone|address)|home address|private residence|people search|find a person|date of birth|lives at|age \d+|street address|contact details for)\b/i;
const profilePath = /\/(?:people|person|bio|profiles?|staff|team|author|users?|members?|employees?|jobs?|careers?|news|blog|directories|search|redir(?:ect)?|out|go)(?:\/|$)/i;
function publicSource(raw) {
  if (typeof raw !== 'string' || raw.length > 700 || !/^https:\/\//i.test(raw) || /[\s\\<>]/.test(raw)) return;
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^www\d*\./, '');
    if (url.port || url.username || url.password || !/^[a-z0-9.-]+\.[a-z]{2,24}$/.test(host)
        || host.split('.').some(p => !p || p.length > 63 || /^-|-$|^xn--/.test(p))
        || /\.(?:local|localhost|test|invalid|private|internal|lan|home|corp|onion|example|arpa)$/.test(host)
        || excluded.test(host)) return;
    const path = decodeURIComponent(url.pathname);
    if (/[\\@\p{Cc}\p{Cf}]|https?:|\d{9,}/u.test(path) || profilePath.test(path) || /\.(pdf|exe|docx?|zip|xlsx?)$/i.test(path)) return;
    url.search = '';
    url.hash = '';
    return { host, website: url.origin, sourceUrl: url.href };
  } catch { return; }
}

function candidate(row, spec) {
  const link = publicSource(row?.url);
  const sourceTitle = plain(row?.title, 140);
  const evidence = plain(row?.description, 280);
  if (!link || !sourceTitle || !evidence || listing.test(sourceTitle) || row.family_friendly === false ||
      personal.test(sourceTitle + ' ' + evidence) || row.person || row.subtype === 'person') return;
  const signals = fit(sourceTitle, evidence, spec);
  if (!signals) return;
  const name = sourceTitle.split(/\s+[|—–·-]\s+|\|/).map(x => x.trim())
    .find(x => x.length >= 2 && !/^(?:welcome|home|contact|about us|our services|services)$/i.test(x)) || link.host;
  const publishedInbox = (String(row.description).slice(0,1500).match(/(?<![a-z0-9._%+!@-])(?:info|hello|contact|office|sales|enquiries|support)@[a-z0-9.-]+\.[a-z]{2,24}\b/gi)||[])
    .map(x=>x.toLowerCase()).find(x=>x.split('@')[1]===link.host) || null;
  return { name: name.slice(0, 80), website: link.website, sourceUrl: link.sourceUrl, sourceTitle, evidence, publishedInbox, ...signals };
}
const byFit = (a,b) => b.score - a.score || a.name.localeCompare(b.name, 'en');

async function body(response) {
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > 768 * 1024) throw unavailable();
    chunks.push(chunk);
  }
  const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!result.web && result.type === 'search' && result.query) return {rows:[],more:false};
  if (!Array.isArray(result.web?.results)) throw unavailable();
  return {rows:result.web.results.slice(0, 20),more:result.query?.more_results_available===true};
}

// The API admits one live search at a time and enforces run budgets. Space
// requests across runs. Only the next permitted start time is kept here.
let nextStart = 0;
async function search(spec, key, fetchImpl, expanded) {
  const deadline = AbortSignal.timeout(expanded ? 32000 : 22000);
  const unique = new Map();
  for (const [i, query] of spec.queries.entries()) {
    for(let page=0;page<(expanded?2:1);page++) {
      const signal = AbortSignal.any([deadline, AbortSignal.timeout(6500)]);
      const url = new URL(endpoint);
      url.search = new URLSearchParams({ q: query, count: '20', country: 'ALL', result_filter: 'web',
        search_lang: spec.croatia && i >= 3 ? 'hr' : 'en', safesearch: 'strict', text_decorations: 'false', operators: 'false' });
      if(page) url.searchParams.set('offset',String(page));
      try {
        if (fetchImpl === fetch) {
          if (nextStart > Date.now()) await sleep(nextStart - Date.now(), undefined, {signal});
          nextStart = Date.now() + 1050;
        }
        const response = await fetchImpl(url.href, { headers: { Accept: 'application/json', 'X-Subscription-Token': key },
          cache: 'no-store', redirect: 'error', signal });
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 429) throw failure(429, 'SEARCH_RATE_LIMITED', 'The search provider is at its limit. Try again later.');
          throw unavailable();
        }
        const {rows,more}=await body(response);
        for (const row of rows) {
          const match = candidate(row, spec);
          if (!match) continue;
          const host = new URL(match.website).hostname.replace(/^www\d*\./, '');
          if (!unique.has(host) || match.score > unique.get(host).score) unique.set(host, match);
        }
        if(!more)break;
      } catch (error) {
        if (signal.aborted || error?.name === 'TimeoutError') throw timedOut();
        if (error?.code === 'SEARCH_RATE_LIMITED') throw error;
        throw unavailable();
      }
    }
  }
  return { mode: 'live', queries: spec.queries, prospects: [...unique.values()].sort(byFit).slice(0, 30) };
}

export async function discover(profile = {}, { fetchImpl = fetch, mode = 'live', searchKey, expanded=false } = {}) {
  if (mode === 'demo') return demo();
  if (mode !== 'live') throw failure(400, 'SEARCH_INVALID_MODE', 'Unsupported search mode.');
  const key = searchKey || process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (!key) throw failure(503, 'SEARCH_NOT_CONFIGURED', 'Live search needs BRAVE_SEARCH_API_KEY on the server. Add it and restart, or try the demo.');
  return search(criteria(profile), key, fetchImpl, expanded);
}
