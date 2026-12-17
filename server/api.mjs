import { createOutreach } from './outreach.mjs';
import express from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { draftCampaign } from './assist.mjs';
import { scoreLead } from './score.mjs';
import { discover } from './discovery.mjs';
import { StoreConflict } from './store.mjs';

const DAY = 24 * 60 * 60 * 1000;
const DEMO_MS = 30 * 60 * 1000;
const SESSION_MS = 7 * DAY;
const STAGES = ['new', 'contacted', 'qualified', 'won', 'archived'];
const TIMELINES = ['this-week', 'this-month', 'later', 'unsure'];
// Cookies are not scoped by port. Keep separate local installations and the
// temporary demo preview from overwriting one another's session identifiers.
const cookieName = req => `fieldwork_session_${req.socket.localPort}`;
const tokenPattern = /^[a-f0-9]{64}$/u;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const slugPattern = /^(?=.{3,64}$)[a-z0-9]+(?:-[a-z0-9]+)*$/u;

class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
function invalid(message) {
  throw new ApiError(400, 'VALIDATION', message);
}
function missing(message) {
  throw new ApiError(404, 'NOT_FOUND', message);
}
function object(value, label) {
  if (!value || Array.isArray(value) || typeof value !== 'object') invalid(`Check ${label}.`);
  return value;
}
function keys(value, allowed, label) {
  object(value, label);
  if (Object.keys(value).some((key) => !allowed.includes(key))) invalid(`Check the fields in ${label}.`);
  return value;
}
function plain(value, length, label, { required = false } = {}) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string') invalid(`Enter a valid ${label}.`);
  const result = value.replace(/\r\n?/gu, '\n').trim();
  if (result.length > length || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(result)) {
    invalid(`Keep ${label} to ${length} characters of plain text.`);
  }
  if (required && !result) invalid(`Enter ${label}.`);
  return result;
}
function emailField(value) {
  const pattern = /^[^@\s]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
  const email = plain(value, 254, 'an email address', { required: true }).toLowerCase();
  if (!pattern.test(email) || email.split('@')[0].length > 64) invalid('Enter a valid email address.');
  return email;
}
function hashToken(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
function readCookie(req) {
  const name = cookieName(req);
  const cookie = (req.get('cookie') || '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  const value = cookie?.slice(name.length + 1);
  return value && tokenPattern.test(value) ? hashToken(value) : null;
}

function slugFrom(value) {
  const base = value.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/gu, '-').slice(0, 42).replace(/^-|-$/gu, '');
  return `${base || 'campaign'}-${randomBytes(6).toString('hex')}`;
}

function servicesField(value) {
  if (!Array.isArray(value) || value.length > 5) invalid('Use up to five services.');
  const result = value.map((item) => plain(item, 60, 'a service', { required: true }));
  if (new Set(result.map((item) => item.toLowerCase())).size !== result.length) invalid('Give each service a distinct name.');
  return result;
}

function questionsField(value) {
  if (!Array.isArray(value) || value.length > 2) invalid('Use up to two optional questions.');
  const result = value.map((item) => {
    keys(item, ['id', 'label', 'options'], 'the question');
    if (typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]{1,48}$/u.test(item.id) ||
        ['__proto__', 'constructor', 'prototype'].includes(item.id)) invalid('Use a valid question ID.');
    if (!Array.isArray(item.options) || item.options.length < 2 || item.options.length > 5) {
      invalid('Give each question two to five choices.');
    }
    const options = item.options.map((option) => plain(option, 60, 'a choice', { required: true }));
    if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) {
      invalid('Give each choice a distinct label.');
    }
    return { id: item.id, label: plain(item.label, 140, 'a question', { required: true }), options };
  });
  if (new Set(result.map(({ id }) => id)).size !== result.length) invalid('Use distinct question IDs.');
  return result;
}

const fieldLengths = { business: 100, offer: 800, audience: 200, region: 120, brief: 800, headline: 120, description: 420, cta: 45 };
const profileFields = ['business', 'offer', 'audience', 'region', 'brief'];

function profile(body) {
  keys(body, profileFields, 'the campaign brief');
  const clean = Object.fromEntries(profileFields.map((field) => [field, plain(body[field], fieldLengths[field], field)]));
  if (!clean.offer && !clean.brief) invalid('Describe the service you offer.');
  return clean;
}

function campaignChanges(body, current) {
  keys(body, [...profileFields, 'headline', 'description', 'cta', 'services', 'questions', 'slug', 'state'], 'the campaign');
  const { id, createdAt, updatedAt, ...out } = current;
  for (const [name, length] of Object.entries(fieldLengths)) {
    if (Object.hasOwn(body, name)) out[name] = plain(body[name], length, name);
  }
  if (!out.offer && !out.brief) invalid('Describe the service you offer.');
  if (Object.hasOwn(body, 'services')) out.services = servicesField(body.services);
  if (Object.hasOwn(body, 'questions')) out.questions = questionsField(body.questions);
  if (Object.hasOwn(body, 'slug')) {
    if (typeof body.slug !== 'string' || !slugPattern.test(body.slug)) {
      invalid('Use a link slug with 3 to 64 lowercase letters or numbers separated by single hyphens.');
    }
    out.slug = body.slug;
  }
  if (Object.hasOwn(body, 'state')) {
    if (!['draft', 'published'].includes(body.state)) invalid('Choose draft or published.');
    out.state = body.state;
  }
  if (out.state === 'published' && (!out.business || !out.headline || !out.description || !out.cta)) {
    invalid('Add a business name, headline, description and button label before publishing.');
  }
  return out;
}

function getForm(campaign, demo) {
  const { slug, business, headline, description, cta, services, questions } = campaign;
  return { slug, business, headline, description, cta, services, questions, demo };
}

function leadData(body, campaign) {
  const clean = keys(body, ['name','email','service','timeline','budget','message','answers','consent','website','tracking'], 'the inquiry');
  const name = plain(clean.name, 100, 'your name', { required: true });
  const email = emailField(clean.email);
  const service = plain(clean.service, 60, 'a service', { required: campaign.services.length > 0 });
  if ((campaign.services.length && !campaign.services.includes(service)) || (!campaign.services.length && service)) {
    invalid('Choose a service from this form.');
  }
  if (!TIMELINES.includes(clean.timeline)) invalid('Choose a timeline.');
  if (clean.consent !== true) invalid('Confirm that the business may respond to your inquiry.');
  const budget = plain(clean.budget, 80, 'the budget');
  const message = plain(clean.message, 1000, 'the message');
  const answers = keys(clean.answers === undefined ? {} : clean.answers, campaign.questions.map(({ id }) => id), 'the optional answers');
  for (const field of campaign.questions) {
    if (Object.hasOwn(answers, field.id) && !field.options.includes(answers[field.id])) invalid('Check the optional answers.');
  }
  const supplied = keys(clean.tracking === undefined ? {} : clean.tracking, ['source', 'medium', 'campaign'], 'the campaign source');
  const tracking = {};
  for (const [key, value] of Object.entries(supplied)) {
    const tag = plain(value, 100, 'the campaign source');
    // Keep attribution tags, not email addresses, URLs, or arbitrary query strings.
    if (/^[\p{Letter}\p{Number} ._\-]{1,100}$/u.test(tag)) tracking[key] = tag;
  }
  return { name, email, service, timeline: clean.timeline, budget, message, answers, tracking };
}

function csvCell(value) {
  let printed = value === undefined || value === null ? '' : String(value);
  if (/^[\s\p{Cf}]*[=+\-@＝＋－＠]/u.test(printed) || /^[\t\r\n]/u.test(printed)) printed = "'" + printed;
  return '"' + printed.replace(/"/gu, '""') + '"';
}

function csvText(leads) {
  const fields = ['id','campaignId','name','email','service','timeline','budget','message','answers','tracking','score','reasons','stage','notes','createdAt','demo'];
  const list = [fields.map(csvCell).join(',')];
  for (const lead of leads) {
    list.push(fields.map((key) => {
      const value = lead[key];
      return csvCell(value !== null && typeof value === 'object' ? JSON.stringify(value) : value);
    }).join(','));
  }
  return list.join('\r\n') + '\r\n';
}

function rateLimits() {
  const buckets = new Map();
  let nextPurge = 0;
  return (key, max, windowMs) => {
    const now = Date.now();
    if (now >= nextPurge) {
      for (const [id, item] of buckets) if (now >= item.expiry) buckets.delete(id);
      nextPurge = now + 60_000;
    }
    let item = buckets.get(key);
    if (!item || now >= item.expiry) {
      if (buckets.size >= 4096 && !item) return 60;
      item = { expiry: now + windowMs, count: 0 };
      buckets.set(key, item);
    }
    if (item.count >= max) return Math.max(1, Math.ceil((item.expiry - now) / 1000));
    item.count += 1;
    return 0;
  };
}

function sampleWorkspace() {
  const campaign = {
    slug: slugFrom('pine-and-plaster'), state: 'published',
    business: 'Pine & Plaster Studio', offer: 'Brand identity and websites for independent hospitality businesses.',
    audience: 'Independent cafés, restaurants, and boutique stays', region: 'United Kingdom', brief: '',
    headline: 'Make your hospitality brand feel like you.',
    description: 'Tell us about your independent café, restaurant, or boutique stay. We’ll use your brief to see whether a new identity or website is right for you.',
    cta: 'Send an inquiry', services: ['Brand identity', 'Website design', 'Brand and website'],
    questions: [{ id: 'existing', label: 'Where are you in the process?', options: ['Starting fresh', 'Refreshing an existing brand'] }],
    aiMode: 'template',
  };
  const entries = [
    ['Jules Carter', 'jules@meadow-house.example', 'Brand and website', 'this-week', '£4,000–£6,000', 'A new guesthouse in Bath. We’d like to launch before spring.', 'new', ''],
    ['Mina Shah', 'mina@lowtide-cafe.example', 'Brand identity', 'this-month', '£2,000', 'A new identity for our independent coffee shop.', 'qualified', 'Shared sample timeline.'],
    ['Theo Jones', 'theo@salt-and-sill.example', 'Website design', 'later', '', 'A simple website for a pop-up restaurant.', 'contacted', ''],
    ['Ava Lewis', 'ava@cornermarket.example', 'Website design', 'unsure', '', 'Exploring options for our bakery.', 'new', ''],
  ];
  const leads = entries.map(([name, email, service, timeline, budget, message, stage, notes], i) => {
    const data = {
      name, email, service, timeline, budget, message, stage, notes,
      answers: i % 2 ? {} : { existing: 'Starting fresh' },
      tracking: i === 1 ? { source: 'newsletter' } : {},
      createdAt: new Date(Date.now() - i * DAY).toISOString(),
    };
    return { ...data, ...scoreLead(data, campaign) };
  });
  return { campaign, leads };
}

export function createApi({
  store, publicOrigin, secureCookies = false, liveDailyLimit = 20, gmail, mode = 'local', intakeOrigin = null, researchOptions,
}) {
  if (!['local', 'intake', 'preview'].includes(mode)) throw new Error('Unrecognized Fieldwork listener mode.');
  // Intake must reject legacy data too: an old published form is not consent
  // to share that form on the new server. Preview has no private workspace.
  const workspace = mode === 'preview' ? null : store.localWorkspace();
  const router = express.Router();
  const take = rateLimits();
  let aiBusy = 0;
  let searchBusy = 0;
  const research=mode==='local'?createOutreach(researchOptions):null;
  const searchTransport=researchOptions?.searchTransport;
  let outreachDraftBusy=false;
  const cookies = { httpOnly: true, sameSite: 'lax', secure: secureCookies, path: '/' };
  function limit(req, res, scope, max, windowMs, identity) {
    const retry = take(`${scope}:${identity || req.socket.remoteAddress || 'local'}`, max, windowMs);
    if (retry) {
      res.set('Retry-After', String(retry));
      throw new ApiError(429, 'RATE_LIMITED', 'Too many requests. Try again shortly.');
    }
  }
  function ensureOrigin(req, requireOrigin) {
    const origin = req.get('origin');
    const site = req.get('sec-fetch-site');
    if ((site && !['same-origin', 'none'].includes(site)) ||
        ((requireOrigin || origin !== undefined) && origin !== requestOrigin(req, publicOrigin))) {
      throw new ApiError(403, 'ORIGIN', 'Open Fieldwork directly and try again.');
    }
  }

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const write = !['GET', 'HEAD'].includes(req.method);
    // Google's top-level OAuth redirect is cross-site. The callback validates
    // an existing session, one-time state and PKCE; it never creates a session.
    if (!(req.method === 'GET' && req.path === '/gmail/callback')) {
      ensureOrigin(req, write && mode === 'local');
    }
    if (write) {
      const hasBody = Boolean(req.get('transfer-encoding') || Number(req.get('content-length')));
      if ((req.method !== 'DELETE' || hasBody) && !req.is('application/json')) {
        throw new ApiError(415, 'CONTENT_TYPE', 'Use an application/json request.');
      }
    }
    next();
  });
  router.use(express.json({ limit: '16kb', strict: true, inflate: false }));
  if (mode !== 'intake') {
    router.use((req, _res, next) => {
      req.tokenHash = readCookie(req);
      const user = req.tokenHash ? store.findSession(req.tokenHash) : null;
      req.user = user && (user.demo || user.id === workspace?.id) ? user : null;
      next();
    });
  }

  function publishedForm(req) {
    const found = slugPattern.test(req.params.slug) && store.findForm(req.params.slug, req.user?.id);
    if (!found || (mode === 'preview' && !found.demo)) missing('This form isn’t available.');
    return found;
  }

  router.get('/public/forms/:slug', (req, res) => {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    limit(req, res, 'forms', 120, 60_000);
    const found = publishedForm(req);
    res.json({ form: getForm(found.campaign, found.demo) });
  });

  router.post('/public/forms/:slug/leads', (req, res) => {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    limit(req, res, 'inquiry', 20, 60_000);
    const found = publishedForm(req);
    if (typeof req.body?.website === 'string' && req.body.website.trim()) return res.json({ ok: true });
    const data = leadData(req.body, found.campaign);
    store.newLead(found.campaign.id, { ...data, ...scoreLead(data, found.campaign) });
    return res.json({ ok: true });
  });

  function finish() {
    router.use((_req, _res) => missing('This endpoint isn’t available.'));
    router.use(apiErrorHandler);
    return router;
  }
  // Do not register any workspace endpoints or session middleware on intake.
  if (mode === 'intake') return finish();

  function endSession(req) {
    if (!req.user) return;
    research?.clear(req.tokenHash);
    store.deleteSession(req.tokenHash);
    if (req.user.demo) store.deleteDemo(req.user.id);
  }

  function startDemo(req, res) {
    if (req.user?.demo) return req.user;
    limit(req, res, 'demo', 10, 30 * 60_000);
    const { campaign, leads } = sampleWorkspace();
    const token = randomBytes(32).toString('hex');
    const user = store.newDemo({
      email: `demo+${randomBytes(12).toString('hex')}@fieldwork.invalid`,
      tokenHash: hashToken(token), expiresAt: Date.now() + DEMO_MS, campaignData: campaign, leadData: leads,
    });
    endSession(req);
    res.cookie(cookieName(req), token, { ...cookies, maxAge: DEMO_MS });
    return user;
  }

  function sessionInfo(user) {
    return {
      user: { id: user.id, email: null, demo: user.demo },
      mode,
      intakeOrigin: mode === 'local' ? intakeOrigin : null,
    };
  }

  router.get('/session', (req, res) => {
    if (req.user) return res.json(sessionInfo(req.user));
    if (mode === 'preview') return res.json(sessionInfo(startDemo(req, res)));
    limit(req, res, 'workspace', 60, 60_000);
    const token = randomBytes(32).toString('hex');
    store.newSession(hashToken(token), workspace.id, Date.now() + SESSION_MS);
    res.cookie(cookieName(req), token, { ...cookies, maxAge: SESSION_MS });
    return res.json(sessionInfo(workspace));
  });

  // One browser cookie can move between demo and local. Reject stale actions
  // from a different tab, rather than applying a demo edit to real data.
  router.use((req, _res, next) => {
    const expected = req.get('x-fieldwork-workspace');
    if (expected !== undefined && expected !== req.user?.id) {
      throw new ApiError(409, 'WORKSPACE_CHANGED', 'The workspace changed in another tab. Reload this page.');
    }
    next();
  });

  router.post('/demo', (req, res) => {
    keys(req.body, [], 'the demo request');
    res.status(req.user?.demo ? 200 : 201).json(sessionInfo(startDemo(req, res)));
  });

  router.post('/logout', (req, res) => {
    endSession(req);
    res.clearCookie(cookieName(req), cookies);
    res.json({ ok: true });
  });

  function authenticated(req, _res, next) {
    if (!req.user) throw new ApiError(401, 'SESSION_ENDED', 'Reopen Fieldwork to resume your workspace.');
    next();
  }

  function campaignFor(req, id) {
    const campaign = typeof id === 'string' && idPattern.test(id) && store.findCampaign(req.user.id, id);
    if (!campaign) missing('This campaign isn’t available.');
    return campaign;
  }

  function leadFor(req) {
    const lead = idPattern.test(req.params.id) && store.findLead(req.user.id, req.params.id);
    if (!lead) missing('This inquiry isn’t available.');
    return lead;
  }

  router.get('/campaigns', authenticated, (req, res) => {
    res.json({ campaigns: store.listCampaigns(req.user.id) });
  });

  router.post('/campaigns', authenticated, async (req, res) => {
    limit(req, res, 'draft', 8, 60_000, req.user.id);
    const input = profile(req.body);
    if (aiBusy >= 3) throw new ApiError(503, 'DRAFT_BUSY', 'Draft generation is busy. Try again shortly.');
    aiBusy += 1;
    let draft;
    try { draft = await draftCampaign(input, { allowLocalAI: !req.user.demo }); } finally { aiBusy -= 1; }
    if (req.user.demo && !store.findSession(req.tokenHash)) throw new ApiError(401, 'SESSION_ENDED', 'This demo has ended.');
    const campaign = store.newCampaign(req.user.id, {
      ...input, slug: slugFrom(input.business || input.offer || input.brief),
      headline: plain(draft.headline, 120, 'a headline', { required: true }),
      description: plain(draft.description, 420, 'a description', { required: true }),
      cta: plain(draft.cta, 45, 'a button label', { required: true }), services: servicesField(draft.services),
      questions: questionsField(draft.questions), aiMode: draft.aiMode === 'local-ai' ? 'local-ai' : 'template',
    });
    res.status(201).json({ campaign });
  });

  router.patch('/campaigns/:id', authenticated, (req, res) => {
    const previous = campaignFor(req, req.params.id);
    const next = campaignChanges(req.body, previous);
    const campaign = store.updateCampaign(req.user.id, previous.id, next);
    res.json({ campaign });
  });

  router.post('/discover', authenticated, async (req, res) => {
    const data = keys(req.body, ['campaignId'], 'the discovery request');
    const campaign = campaignFor(req, data.campaignId);
    limit(req, res, 'discover', 3, 60_000, req.user.id);
    const mode = req.user.demo ? 'demo' : 'live';
    const sessionKey=mode==='live'?research?.key(req.tokenHash):undefined;
    const paidSearch=mode==='live'&&Boolean(sessionKey||process.env.BRAVE_SEARCH_API_KEY?.trim());
    if (paidSearch && searchBusy) {
      res.set('Retry-After', '5');
      throw new ApiError(503, 'SEARCH_BUSY', 'Discovery is busy. Try again shortly.');
    }
    const { business, offer, audience, region, brief } = campaign;
    if (paidSearch) searchBusy += 1;
    let results;
    try {
      if (paidSearch) {
        limit(req, res, 'live-discover-ip', 3, 60_000);
        limit(req, res, 'live-discover-global', 10, 60_000, 'instance');
        const now = Date.now();
        if (!store.reserveLiveDiscovery(liveDailyLimit, now)) {
          res.set('Retry-After', String(Math.ceil((Math.floor(now / DAY + 1) * DAY - now) / 1000)));
          throw new ApiError(429, 'SEARCH_DAILY_LIMIT', 'This server has reached its daily web search allowance.');
        }
      }
      results = await discover({ business, offer: offer || brief, audience, region }, {mode,searchKey:sessionKey,expanded:Boolean(sessionKey), ...(searchTransport&&{fetchImpl:searchTransport})});
      if(mode==='live'&&research)Object.assign(results,await research.rank(req.tokenHash,campaign,results.prospects));
    } catch (error) {
      if (typeof error?.code === 'string' && /^[A-Z_]{1,48}$/u.test(error.code)) {
        const status = error.statusCode || error.status;
        if ([400, 403, 429, 502, 503, 504].includes(status)) {
          throw new ApiError(status, error.code, error.message);
        }
      }
      throw error;
    } finally { if (paidSearch) searchBusy -= 1; }
    if(mode==='live'&&research&&store.findSession(req.tokenHash)?.id===req.user.id){
      results.searchId=research.cache(req.tokenHash,campaign.id,results.prospects);
    }
    res.json(results);
  });

  function list(req) {
    const id = req.query.campaignId;
    if (id !== undefined) campaignFor(req, id);
    return store.listLeads(req.user.id, id);
  }

  router.get('/leads', authenticated, (req, res) => res.json({ leads: list(req) }));
  router.get('/leads.csv', authenticated, (req, res) => {
    res.attachment('fieldwork-inquiries.csv').type('text/csv').send(csvText(list(req)));
  });
  router.patch('/leads/:id', authenticated, (req, res) => {
    const previous = leadFor(req);
    const body = keys(req.body, ['stage', 'notes'], 'the inquiry update');
    const stage = Object.hasOwn(body, 'stage') ? body.stage : previous.stage;
    if (!STAGES.includes(stage)) invalid('Choose a valid inquiry stage.');
    const notes = Object.hasOwn(body, 'notes') ? plain(body.notes, 2000, 'the notes') : previous.notes;
    res.json({ lead: store.updateLead(req.user.id, previous.id, { stage, notes }) });
  });
  router.delete('/leads/:id', authenticated, (req, res) => {
    const previous = leadFor(req);
    store.deleteLead(req.user.id, previous.id);
    res.json({ ok: true });
  });

  function gmailOwner(req,_res,next) {
    if(!req.user)throw new ApiError(401,'SESSION_ENDED','Reopen Fieldwork to resume your workspace.');
    if(req.user.demo)throw new ApiError(403,'DEMO','Gmail is not available in a demo.');
    next();
  }
  const gm=fn=>async(req,res)=>{
    try { await fn(req,res); }
    catch(e){if(e.code==='GMAIL')throw new ApiError(e.status,'GMAIL',e.message);throw e;}
  };
  if(research){
    const ownerOnly=(req,_res,next)=>{
      if(!req.user)throw new ApiError(401,'SESSION_ENDED','Reopen the workspace.');
      if(req.user.demo)throw new ApiError(403,'DEMO','Live providers are disabled in demo mode.');
      next();
    };
    const protect=work=>async(req,res)=>{
      try{await work(req,res);}catch(e){
        if(['OUTREACH','GMAIL'].includes(e.code))throw new ApiError(e.status,e.code,e.message);
        throw e;
      }
    };
    const selection=(req,data)=>{
      const campaign=campaignFor(req,data.campaignId);
      return {campaign,prospect:research.select(req.tokenHash,campaign.id,data.searchId,data.index)};
    };
    router.get('/research/settings',ownerOnly,(req,res)=>res.json(research.settings(req.tokenHash)));
    router.post('/research/settings',ownerOnly,protect((req,res)=>{
      limit(req,res,'provider-config',15,60_000,req.user.id);
      res.json(research.configure(req.tokenHash,keys(req.body,['searchKey','aiKey','model'],'provider settings')));
    }));
    router.post('/research/disconnect',ownerOnly,(req,res)=>{
      keys(req.body,[],'the clear request');
      research.clear(req.tokenHash);res.json({cleared:true});
    });
    router.post('/research/draft',ownerOnly,protect(async(req,res)=>{
      const data=keys(req.body,['campaignId','searchId','index'],'draft request');
      const {campaign,prospect}=selection(req,data);
      if(!research.canDraft(req.tokenHash))throw new ApiError(400,'OUTREACH','Add a Claude API key and model in Local setup first.');
      limit(req,res,'outreach-draft',12,60*60_000,req.user.id);
      if(outreachDraftBusy)throw new ApiError(429,'OUTREACH','A draft is already being generated.');
      outreachDraftBusy=true;
      try{
        const draft=await research.draft(req.tokenHash,campaign,prospect);
        if(store.findSession(req.tokenHash)?.id!==req.user.id)throw new ApiError(401,'SESSION_ENDED','Reopen the workspace.');
        res.json({draft});
      }finally{outreachDraftBusy=false;}
    }));
    if(gmail){
      router.post('/research/review',ownerOnly,protect((req,res)=>{
        const data=keys(req.body,['campaignId','searchId','index','to','subject','body','permission'],'outreach review');
        const {prospect}=selection(req,data);
        limit(req,res,'outreach-review',16,60*60_000,req.user.id);
        res.json(gmail.prepareOutreach(req.user.id,req.tokenHash,data,prospect));
      }));
      router.post('/research/send',ownerOnly,protect(async(req,res)=>{
        const {approval}=keys(req.body,['approval'],'outreach approval');
        limit(req,res,'outreach-send',10,60*60_000,req.user.id);
        res.json(await gmail.sendOutreach(req.user.id,req.tokenHash,approval));
      }));
    }
  }
  if(gmail && mode === 'local'){
    router.get('/gmail',gmailOwner,gm((req,res)=>res.json({mail:gmail.summary(req.user.id),drafts:gmail.list(req.user.id)})));
    router.post('/gmail/connect',gmailOwner,gm((req,res)=>res.json({url:gmail.authorization(req.user.id,req.tokenHash,requestOrigin(req,publicOrigin))})));
    router.get('/gmail/callback',(req,res)=>{
      if(!req.user||req.user.demo)return res.redirect(303,'/app?gmail=signin');
      return gmail.callback(req.user.id,req.tokenHash,req.query)
        .then(()=>res.redirect(303,'/app?gmail=connected'),()=>res.redirect(303,'/app?gmail=failed'));
    });
    router.post('/gmail/disconnect',gmailOwner,gm(async(req,res)=>res.json(await gmail.disconnect(req.user.id))));
    router.post('/gmail/settings',gmailOwner,gm((req,res)=>res.json({mail:gmail.settings(req.user.id,req.body||{})})));
    router.post('/gmail/scan',gmailOwner,gm(async(req,res)=>res.json(await gmail.scan(req.user.id))));
    router.post('/gmail/draft/:id',gmailOwner,gm(async(req,res)=>res.json(await gmail.saveDraft(req.user.id,req.params.id,req.body?.body))));
    router.post('/gmail/review/:id',gmailOwner,gm((req,res)=>{
      if(req.get('origin')!==requestOrigin(req,publicOrigin))throw new ApiError(403,'ORIGIN','Open Fieldwork directly and try again.');
      limit(req,res,'gmail-review',30,60*60_000,req.user.id);
      const {body}=keys(req.body,['body'],'the reply');
      res.json(gmail.prepareSend(req.user.id,req.tokenHash,req.params.id,body));
    }));
    router.post('/gmail/send/:id',gmailOwner,gm(async(req,res)=>{
      if(req.get('origin')!==requestOrigin(req,publicOrigin))throw new ApiError(403,'ORIGIN','Open Fieldwork directly and try again.');
      limit(req,res,'gmail-send',10,60*60_000,req.user.id);
      const {approval}=keys(req.body,['approval'],'the approval');
      res.json(await gmail.sendApproved(req.user.id,req.tokenHash,req.params.id,approval));
    }));
  }
  return finish();
}

export function requestOrigin(req, publicOrigin) {
  return publicOrigin || `http://${req.get('host')}`;
}

export function apiErrorHandler(error, _req, res, next) {
  if (res.headersSent) return next(error);
  if (error instanceof ApiError) return res.status(error.status).json({ error: error.message, code: error.code });
  if (error instanceof StoreConflict) {
    const conflicts = {
      EMAIL_EXISTS: [409, 'The workspace could not be initialized. Try again.'],
      SLUG_EXISTS: [409, 'That form link is already in use. Try a different slug.'],
      LEAD_LIMIT: [503, 'This form can’t receive new inquiries right now. Contact the business directly.'],
      CAMPAIGN_LIMIT: [409, 'This workspace has reached its limit of 40 campaigns.'],
    };
    const [status, message] = conflicts[error.code] || [409, 'This change conflicts with the current workspace.'];
    return res.status(status).json({ error: message, code: error.code });
  }
  const parsing = {
    'entity.too.large': [413, 'REQUEST_TOO_LARGE', 'This request is too large.'],
    'entity.parse.failed': [400, 'INVALID_JSON', 'Send a valid JSON request.'],
    'encoding.unsupported': [415, 'CONTENT_TYPE', 'Send uncompressed JSON.'],
    'charset.unsupported': [415, 'CONTENT_TYPE', 'Send JSON using UTF-8.'],
  };
  const item = parsing[error?.type];
  if (item) return res.status(item[0]).json({ error: item[2], code: item[1] });
  if (error instanceof URIError) return res.status(400).json({ error: 'This URL isn’t valid.', code: 'INVALID_URL' });
  return res.status(500).json({ error: 'Fieldwork couldn’t finish the request. Try again shortly.', code: 'INTERNAL' });
}
