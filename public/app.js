const $ = id => document.getElementById(id);
const main = $('workspace');
const nav = $('primary');
const account = $('account');
const toast = $('toast');
const modal = $('modal');
const path = encodeURIComponent;
const query = new URLSearchParams(location.search);
const stages = ['new', 'contacted', 'qualified', 'won', 'archived'];
const timing = { 'this-week': 'This week', 'this-month': 'This month', later: 'Later', unsure: 'Not sure' };
let owner, campaign, campaigns = [], page, dirty = false, writing = false, toastTimer;
let previewMode = false, intakeOrigin = null;
let brief = '';
try { brief = (sessionStorage.getItem('fwBrief') || '').trim().slice(0, 800); } catch { /* Optional handoff. */ }

function node(tag, attrs, ...items) {
  const el = document.createElement(tag);
  for (const [k,v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'on') for (const [type,fn] of Object.entries(v)) el.addEventListener(type, fn);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const item of items.flat()) {
    if (item !== null && item !== false && item !== undefined) el.append(item);
  }
  return el;
}
const block = (kind,...contents) => node('div',{class:kind},...contents);
const word = (kind,...contents) => node('span',{class:kind},...contents);
const label = text => word('label',text);
const line = (text,kind='muted') => node('p',{class:kind},text);
const sub = text => node('h2',{},text);
const action = (text,fn,kind='outline',attrs={}) =>
  node('button',{type:'button',class:kind,on:{click:fn},...attrs},text);
const submit = (text,kind='fw-button') => node('button',{type:'submit',class:kind},text);
const go = (text,target,kind) => action(text,()=>navigate(target),kind);
const link = (text,href,kind='text-link',external=false) =>
  node('a',{class:kind,href,...(external ? {target:'_blank', rel:'noopener noreferrer'} : {})},text);
const heading = (title,details,...actions) =>
  block('heading', block('',node('h1',{},title),details && line(details)),block('actions',...actions));
const loading = text => node('p',{class:'loading',role:'status'},text);
const warning = () => node('p',{class:'problem',role:'alert',tabindex:'-1',hidden:true});
const field = (title,control,hint) => block('field',node('label',{for:control.id},title),control,hint && line(hint,'hint'));
const cap = text => text[0].toUpperCase()+text.slice(1);
function input(name,value,max,options={}) {
  const el = node(options.rows ? 'textarea' : 'input',{id:name,name,maxlength:max,...options});
  el.value = value || '';
  return el;
}
function choices(id,items,value,title) {
  const el = node('select',{id,name:id,'aria-label':title},items.map(item => {
    const [key,text] = typeof item === 'string' ? [item,cap(item)] : item;
    return node('option',{value:key},text);
  }));
  el.value = value;
  return el;
}
function notice(text) {
  clearTimeout(toastTimer);
  toast.textContent = text;
  toastTimer = setTimeout(()=>toast.textContent='',3600);
}
function report(box,error) {
  box.hidden = false;
  box.replaceChildren(error.message || 'An unexpected error occurred. Please try again.');
  if ((error.status === 401 && error.code !== 'GMAIL') || error.code === 'WORKSPACE_CHANGED') {
    box.append(' ',link('Reopen workspace','/app'));
  }
  box.focus();
}
async function request(route,data,method=data ? 'POST' : 'GET') {
  let response;
  try {
    response = await fetch('/api/'+route,{
      method,credentials:'same-origin',cache:'no-store',
      headers:{...(owner?.id ? {'X-Fieldwork-Workspace':owner.id} : {}),...(data ? {'Content-Type':'application/json'} : {})},
      ...(data ? {body:JSON.stringify(data)} : {})
    });
  } catch { throw new Error('Can’t reach Fieldwork. Check your connection and try again.'); }
  const result = await response.json().catch(()=>null);
  if (!response.ok || !result) {
    throw Object.assign(new Error(result?.error || 'Fieldwork couldn’t complete that request. Please try again.'),
      {status:response.status,code:result?.code});
  }
  return result;
}
async function write(box,button,text,task) {
  if (writing) return;
  writing = true;
  box.hidden = true;
  const caption = button.textContent;
  button.textContent = text;
  const selector='button:enabled,input:enabled,textarea:enabled,select:enabled';
  const controls = [...main.querySelectorAll(selector),...(modal.open?modal.querySelectorAll(selector):[])];
  controls.forEach(el=>el.disabled=true);
  try { await task(); } catch(error) { report(box,error); }
  finally {
    button.textContent = caption;
    controls.forEach(el=>el.disabled=false);
    writing = false;
  }
}
function changed() { dirty = true; }
function canLeave() {
  return !writing && (!dirty || confirm('Leave without saving your changes?'));
}
window.addEventListener('beforeunload',event=>{
  if (dirty || writing) { event.preventDefault(); event.returnValue = true; }
});
function view(title,...content) {
  document.title = title+' · Fieldwork';
  main.replaceChildren(...content.filter(Boolean));
  window.scrollTo(0,0);
  main.focus({preventScroll:true});
}
function panel(title,...content) {
  modal.replaceChildren(block('between',node('h2',{id:'modal-heading'},title),
    action('×',()=>modal.close(),'close',{'aria-label':'Close'})),...content);
  modal.showModal();
}
modal.addEventListener('cancel',e=>{if(writing)e.preventDefault();});
async function copy(value,title) {
  try { await navigator.clipboard.writeText(value); notice(title+' copied.'); }
  catch {
    const text = input('copy-value',value,undefined,{readonly:true});
    panel(title,field('Select and copy',text));
    text.select();
  }
}
const formPath = () => '/f/'+path(campaign.slug);
const shareOrigin = () => !owner.demo && intakeOrigin?.startsWith('https://') ? intakeOrigin : null;
const pageUrl = () => (!owner.demo && intakeOrigin || location.origin)+formPath();
const copyLink = () => action(shareOrigin() ? 'Copy link' : 'Copy local link',()=>
  copy(pageUrl(),shareOrigin() ? 'Page link' : 'Local link (this computer only)'));
const viewPage = () => link('View page',formPath(),'outline',true);
function openProviderSettings() {
  if(modal.open)modal.close();
  const content=block('stack',loading('Opening private API settings…'));
  panel('Research API keys',content);
  request('research/settings').then(settings=>{
    if(!modal.open||!content.isConnected)return;
    const searchKey=input('brave-key','',512,{type:'password',autocomplete:'new-password',spellcheck:'false'});
    const aiKey=input('claude-key','',512,{type:'password',autocomplete:'new-password',spellcheck:'false'});
    const model=input('claude-model',settings.model,96,{autocomplete:'off',spellcheck:'false',placeholder:'Exact Claude model ID'});
    const save=submit('Save for this session'), box=warning();
    const status=line('Brave: '+(settings.search?'key set':'not set')+' · Claude: '+(settings.ai?'key set':'not set'),'hint');
    const clear=action('Clear keys',()=>write(box,clear,'Clearing…',async()=>{
      await request('research/disconnect',{});
      results=null;
      modal.close();
      if(page==='discover')discover();
      notice('Research keys cleared.');
    }),'plain');
    const form=node('form',{on:{submit:e=>{
      e.preventDefault();
      const data={};
      if(searchKey.value.trim())data.searchKey=searchKey.value.trim();
      if(aiKey.value.trim())data.aiKey=aiKey.value.trim();
      if(model.value.trim())data.model=model.value.trim();
      write(box,save,'Saving…',async()=>{
        await request('research/settings',data);
        searchKey.value='';aiKey.value='';
        modal.close();notice('API settings saved for this browser session.');
        if(page==='discover')discover();
      });
    }}},status,field('Brave Search API key',searchKey,'Leave blank to keep the current key.'),
       field('Claude API key',aiKey,'Leave blank to keep the current key.'),field('Claude model ID',model),box,
       block('actions',save,clear));
    content.replaceChildren(line('Keys stay in local server memory for up to eight hours. They are never shown again or saved to disk. Provider charges may apply.'),form);
  }).catch(e=>{if(content.isConnected){const box=warning();content.replaceChildren(box);report(box,e);}});
}

function setupGuide() {
  panel('Workspace setup',block('stack',
    block('setup-note',label('Local workspace'),
      line('Fieldwork runs without an account or subscription. Anyone who can access this server can use the workspace. Keep its port private.')),
    block('setup-note',label('Inquiry links'),
      line(shareOrigin() ? 'Public forms are configured at '+intakeOrigin+'. Test your link from another device before sharing it.' :
        'Forms currently work on this computer only. To share them, configure FIELDWORK_INTAKE_PORT and FIELDWORK_INTAKE_ORIGIN in .env and follow the HTTPS instructions in docs/INTAKE.md. Never expose the workspace port.')),
    block('setup-note',label('Optional integrations'),
      line('Set your own Brave and Claude keys for research and email drafts. Connect Gmail from the workspace before sending.'),
      action('Research API keys',openProviderSettings,'outline')),
    link('Explore the demo →','/app?demo=1')));
}

function header() {
  nav.replaceChildren();
  account.replaceChildren();
  $('sample').replaceChildren();
  if (!owner) return;
  if (campaign || !owner.demo) {
    for (const target of [...(campaign ? ['discover','campaign','inbox'] : ['create']), ...(!owner.demo ? ['gmail'] : [])]) {
      const current = page === target;
      const title = target === 'gmail' ? 'Gmail' : target === 'create' ? 'New campaign' : cap(target);
      nav.append(action(title,()=>{ if (!current) navigate(target); },'nav-item',
        {'aria-current':current ? 'page' : null}));
    }
  }
  if (owner.demo) {
    $('sample').append(block('sample-strip',block('frame between',
      block('sample-text',word('sample-title','Demo workspace'),word('','Fictional data · 30-minute session')),
      word('',previewMode ? 'Temporary preview' : 'Your local data stays separate'))));
    account.append(action('Exit demo',exitDemo,'plain'));
  } else {
    account.append(action('Local setup',setupGuide,'plain setup-link',{'aria-haspopup':'dialog'}));
  }
}
function campaignName(item) {
  return item.business || item.headline || item.offer || 'Untitled campaign';
}
function switcher() {
  const select = choices('active-campaign',campaigns.map(c=>[c.id,campaignName(c)]),campaign.id,'Active campaign');
  select.addEventListener('change',()=>{
    if (!canLeave()) { select.value=campaign.id; return; }
    campaign = campaigns.find(c=>c.id === select.value);
    dirty = false;
    results = null;
    navigate(page === 'create' ? 'campaign' : page,true);
  });
  return block('switcher between',block('scope',node('label',{class:'label',for:select.id},'Campaign'),select),
    go('New campaign','create','add'));
}
function navigate(target,force=false) {
  if (!force && !canLeave()) return;
  dirty = false;
  page = target;
  header();
  if (target === 'gmail' && !owner.demo) openGmail();
  else if (target === 'create' || !campaign) create();
  else if (target === 'campaign') editor();
  else if (target === 'discover') discover();
  else inbox();
}
async function exitDemo() {
  if (!owner.demo || !canLeave() || !confirm('Exit the demo and discard its sample data? Your local workspace won’t be changed.')) return;
  writing = true;
  try {
    await request('logout',{});
    dirty = false;
    writing = false;
    location.replace(previewMode ? '/' : '/app');
  } catch(error) { notice(error.message); }
  finally { writing = false; }
}

async function start(demo=false) {
  try {
    const session = await request('session');
    previewMode = session.mode === 'preview';
    intakeOrigin = session.intakeOrigin || null;
    owner = session.user;
    if ((demo || previewMode) && !owner?.demo) owner = (await request('demo',{})).user;
    if (!owner || ((demo || previewMode) && !owner.demo)) throw new Error('Couldn’t open this workspace. Check that cookies are enabled and try again.');
    history.replaceState(null,'','/app');
    const data = await request('campaigns');
    campaigns = data.campaigns;
    campaign = campaigns[0];
    navigate(query.has('gmail') && !owner.demo ? 'gmail' : !campaign || (brief && !owner.demo) ? 'create' : owner.demo ? 'discover' : 'inbox',true);
    if (brief && owner.demo && !previewMode) notice('Exit the demo to continue with your brief in the local workspace.');
  } catch(error) {
    const box = warning();
    view('Connection problem',block('empty',sub('Couldn’t open the workspace'),box,
      action('Try again',()=>location.reload())));
    report(box,error);
  }
}
function profileFields(values) {
  return block('stack',
    field('Business name',input('business',values.business,100,{placeholder:'e.g. Studio Birch',autocomplete:'organization'}),
      'Required to publish an inquiry page.'),
    field('What do you offer?',input('offer',values.offer,800,{required:true,rows:4,
      placeholder:'I design websites and booking systems for independent cafés in London.'})),
    block('pair',
      field('Ideal customer',input('audience',values.audience,200,{placeholder:'Independent cafés'})),
      field('Service area',input('region',values.region,120,{placeholder:'London, UK'}))));
}
function profileData(form) {
  const data = {};
  for (const name of ['business','offer','audience','region']) data[name] = form.elements.namedItem(name).value.trim();
  return data;
}
function create() {
  const box = warning();
  const run = submit('Generate draft');
  const form = node('form',{class:'paper stack',on:{input:changed}},
    profileFields({offer:owner.demo ? '' : brief}),box,
    block('actions',run,campaign && go('Cancel','campaign','plain')),
    line(owner.demo ? 'The demo uses a template. Enter sample details only.' :
      'Saved on this computer. Drafts use local AI when available or an editable template. Nothing is published or sent.','hint'));
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const data = profileData(form);
    if (!data.offer) return report(box,new Error('Describe the service you offer.'));
    write(box,run,'Preparing your draft…',async()=>{
      const response = await request('campaigns',data);
      if (!owner.demo) {
        brief = '';
        try { sessionStorage.removeItem('fwBrief'); } catch { /* optional */ }
      }
      campaign = response.campaign;
      campaigns.unshift(campaign);
      results = null;
      navigate('campaign',true);
      notice('Draft created. Review it before publishing.');
    });
  });
  view('New campaign',block('new-layout',
    block('intro', label('New campaign'),node('h1',{},'Tell us about your work.'),
      line('Write a few sentences about your service. A specific customer and location will make your search more useful.'),
      block('steps',
        block('step',label('01'),block('',sub('Find companies'),line('Connect Brave Search to research companies that fit your brief.'))),
        block('step',label('02'),block('',sub('Collect inquiries'),line('Test your form here. Set up a separate public link when you’re ready to share it.'))))),
    form));
}

const lines = text => text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
function saveCampaign(next) {
  campaigns = campaigns.map(c=> c.id === next.id ? next : c);
  campaign = next;
  results = null;
  navigate('campaign',true);
}

function editor() {
  const c = campaign;
  const published = c.state === 'published';
  const box = warning();
  const preview = node('aside',{class:'preview',id:'preview','aria-label':'Inquiry page preview',tabindex:'-1'});
  const headline = input('headline',c.headline,120,{rows:2});
  const description = input('description',c.description,420,{rows:4});
  const cta = input('cta',c.cta,45);
  const slug = input('slug',c.slug,64,{required:true,minlength:3,pattern:'[a-z0-9]+(?:-[a-z0-9]+)*',
    title:'Use lowercase letters, numbers and single hyphens.'});
  const services = input('services',c.services.join('\n'),310,{rows:3});
  const questions = block('stack');
  const add = action('Add question',()=>{makeQuestion({},true);changed();refresh();},'add');
  const save = submit('Save changes',published ? 'fw-button' : 'outline');
  const publish = submit('Publish page');
  const pause = action('Unpublish',()=>{
    if (!canLeave() || !confirm('Turn off the page? The form will stop accepting inquiries. Existing leads will stay in your inbox.')) return;
    write(box,pause,'Unpublishing…',async()=>{
      const next = await request('campaigns/'+path(c.id),{state:'draft'},'PATCH');
      saveCampaign(next.campaign);
      notice('Page unpublished.');
    });
  },'plain danger');
  function makeQuestion(q,focus=false) {
    const id = q.id || 'q'+crypto.getRandomValues(new Uint32Array(2)).join('');
    const title = input('label-'+id,q.label,140,{required:true});
    const options = input('options-'+id,q.options?.join('\n'),310,{rows:3,required:true});
    const remove = action('Remove question',()=>{
      row.remove(); add.disabled = false; changed(); refresh(); add.focus();
    },'plain danger');
    const row = node('fieldset',{'data-id':id,class:'question stack'},
      field('Question',title),field('Choices',options,'2–5 choices, one per line. Up to 60 characters each.'),remove);
    questions.append(row);
    add.disabled = questions.children.length >= 2;
    if (focus) title.focus();
  }
  c.questions.forEach(q=>makeQuestion(q));
  function editedQuestions() {
    return Array.from(questions.children,row=>({
      id:row.dataset.id,label:row.querySelector('input').value.trim(),options:lines(row.querySelector('textarea').value)
    }));
  }
  const form = node('form',{id:'editor',class:'paper stack editor',on:{input:()=>{ changed(); refresh(); }}},
    block('sec',label('01 / Business profile'),sub('Search criteria'),line('Edit the details used to find companies. Page text is edited separately.'),
      profileFields(c)),
    block('sec',label('02 / Inquiry page'),sub('What visitors see'),
      field('Headline',headline),field('Description',description),field('Button text',cta),
      field('Page address',slug,'/f/ followed by 3–64 lowercase letters, numbers or single hyphens.'+
        (published ? ' Changing this breaks the current link.' : ''))),
    block('sec',label('03 / Intake'),sub('Questions for visitors'),
      field('Services',services,'Up to 5, one per line. Up to 60 characters each. Leave blank to skip.'),
      line('Visitors can share timing, budget and project details. Add up to two optional questions.'),
      questions,add),
    box,block('save-row',block('actions',save,published ? pause : publish),
      line(published ? 'Saving changes updates your form immediately.' : shareOrigin() ? 'Publish only when you’re ready to accept inquiries.' : 'Publishing here enables this form for local testing only.','hint')));
  function refresh() {
    const names = lines(services.value);
    const business = form.elements.namedItem('business').value.trim();
    const faux = (text,...values) => block('faux',word('',text),word('muted',values.filter(Boolean).join(' · ')));
    preview.replaceChildren(block('between',label('Page preview'),word('hint','Read-only')),
      block('sheet',block('mini-id',word('seal',(business || 'F').slice(0,1).toUpperCase()),word('',business || 'Your business')),
        sub(headline.value.trim() || 'Your headline'),line(description.value.trim() || 'Describe what you do.'),
        block('mini-form',label('01 / Project details'),
          names.length ? faux('Service',...names) : null,
          faux('Timing','This week','This month','Later','Not sure'),
          ...editedQuestions().map(q=>faux(q.label || 'Your question',...q.options)),
          line('Budget · Project details','hint'),label('02 / Contact details'),
          line('Name · Email · Permission to reply','hint'),
          word('faux-send',cta.value.trim() || 'Send an inquiry'))),
      link('Back to editor ↑','#editor','mobile-link'));
  }
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const button = event.submitter || save;
    const state = button === publish ? 'published' : c.state;
    const data = {...profileData(form),state,slug:slug.value,headline:headline.value.trim(),
      description:description.value.trim(),cta:cta.value.trim(),services:lines(services.value),questions:editedQuestions()};
    if (state==='published') {
      for (const [name,text] of [['business','business name'],['headline','headline'],['description','description'],['cta','button text']]) {
        if (!data[name]) {
          report(box,new Error('Add '+text+' before publishing.'));
          form.elements.namedItem(name).focus();
          return;
        }
      }
    }
    if (published && c.slug !== data.slug && !confirm('Change the page address? Visitors using the previous link will no longer reach your form.')) return;
    write(box,button,button===publish ? 'Publishing…' : 'Saving…',async()=>{
      const next = await request('campaigns/'+path(c.id),data,'PATCH');
      saveCampaign(next.campaign);
      notice(button===publish ? (owner.demo ? 'Demo page ready to test.' : shareOrigin() ? 'Page published. Copy your link to share it.' : 'Form enabled on this computer only.') : 'Campaign saved.');
    });
  });
  const url = input('published-link',pageUrl(),undefined,{readonly:true,'aria-label':'Page link'});
  url.addEventListener('click',()=>url.select());
  refresh();
  view('Campaign',switcher(),
    heading('Campaign',c.aiMode==='local-ai' ? 'Drafted with local AI. Check the copy before sharing.' :
      'Template draft. Review the copy and questions to make them your own.',
      word('stamp'+(published?' on':''),published ? (owner.demo ? 'Demo page' : shareOrigin() ? 'Published' : 'Published locally') : 'Draft'),
      go('Discover companies','discover','outline')),
    published && block('share',block('grow',label(owner.demo ? 'Only visible in this demo session' : shareOrigin() ? 'Public inquiry page' : 'Local form · this computer only'),url,
      !owner.demo && !shareOrigin() && block('share-help',line('Clients can’t open this local link.','hint'),action('Set up public forms',setupGuide,'plain'))),
      block('actions',copyLink(),viewPage())),
    block('mobile-tools',link('Jump to preview ↓','#preview','mobile-link')),
    block('edit-layout',form,preview));
}

// Search evidence stays in this tab only. It never becomes an inbox entry.
let results = null, pendingSearch = null;
const score = (value,title) => word('score',word('number',String(value)),word('score-label',title));
const bullets = values => node('ul',{class:'reasons'},values.map(text=>node('li',{},text)));
const stamp = text => word('stamp',text);
function external(title,value) {
  try {
    const url = new URL(value);
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password) return title;
    return link(title+' ↗',url.href,'text-link',true);
  } catch { return title; }
}
function empty(title,details,...actions) {
  return block('empty',sub(title),line(details),block('actions',...actions));
}
function audienceSummary(c) {
  return block('criteria',
    block('',label('Looking for'),node('strong',{},c.audience || 'Based on your offer')),
    block('',label('Location'),node('strong',{},c.region || 'Any location')),
    block('',label('Your offer'),node('strong',{},c.offer || c.brief)),
    go('Edit criteria','campaign','plain'));
}
function masterDetail(container,items,{drawRow,drawDetail,initial=0,kind,canSelect=()=>true}) {
  const list = block('records');
  list.id = 'records';
  const detail = node('article',{class:'detail',tabindex:'-1','aria-label':kind+' details'});
  const buttons = [];
  function select(index,focus) {
    if (focus && !canSelect()) return;
    buttons.forEach((button,i)=>button.setAttribute('aria-pressed',String(i===index)));
    detail.replaceChildren(
      action('↑ Back to list',()=>{
        buttons[index].focus({preventScroll:true});
        buttons[index].scrollIntoView({block:'center'});
      },'plain mobile-link'),
      ...drawDetail(items[index],index).filter(Boolean));
    if (focus && matchMedia('(max-width: 760px)').matches) {
      detail.focus({preventScroll:true}); detail.scrollIntoView({block:'start'});
    }
  }
  items.forEach((item,i)=>{
    const button = action('',()=>select(i,true),'record');
    button.append(...drawRow(item,i));
    buttons.push(button);
    list.append(button);
  });
  container.replaceChildren(block('split',list,detail));
  select(Math.max(0,initial),false);
}
function researchCard(p,i,fiction) {
  const source = p.sourceTitle || p.sourceUrl || 'View source';
  return [
    block('between',label('Company / '+String(i+1).padStart(2,'0')),score(p.score,'Fit / 100')),
    sub(p.name),
    block('site',fiction ? word('muted',p.website+' · Fictional') : external(p.website,p.website)),
    block('evidence',label(fiction ? 'Illustrative excerpt' : 'Search excerpt'),
      node('blockquote',{},p.evidence),fiction ? line(source,'hint') : external(source,p.sourceUrl)),
    block('two-notes',block('',label('Why it fits'),bullets(p.reasons)),block('',label('Still unknown'),bullets(p.unknowns))),
    line('Fit is a keyword match, not a buying signal or permission to contact this company.','disclaimer')
  ];
}
function outreachCard(prospect,index,data,campaignId) {
  const box=warning(), result=line('','hint');
  const to=input('outreach-email',prospect.publishedInbox,254,{type:'email',required:true,autocomplete:'off'});
  const subject=input('outreach-subject','',140,{required:true});
  const message=input('outreach-body','',3000,{rows:7,required:true});
  const consent=node('input',{id:'outreach-permission',type:'checkbox',required:true});
  const selection={campaignId,searchId:data.searchId,index};
  const draft=action('Write personalized draft',()=>write(box,draft,'Writing…',async()=>{
    const response=await request('research/draft',selection);
    subject.value=response.draft.subject;
    message.value=response.draft.body;
    result.textContent='Draft ready. Check each claim against the source before sending.';
    dirty=true;
    subject.focus();
  }),'outline');
  const review=submit('Review & send');
  const form=node('form',{class:'stack',on:{input:changed,submit:e=>{
    e.preventDefault();
    write(box,review,'Opening review…',async()=>{
      const proposal=await request('research/review',{...selection,to:to.value.trim().toLowerCase(),
        subject:subject.value,body:message.value,permission:consent.checked});
      approveGmailSend(null,proposal,{
        route:'research/send',title:'Approve this email',done:()=>{
          dirty=false;
          review.remove();draft.remove();
          result.textContent='Email sent through Gmail. Fieldwork blocks repeat outreach to this address.';
        }
      });
    });
  }}},field('Business email',to,prospect.publishedInbox?'Found in a public search excerpt. Verify it and your permission to contact this recipient.' :
    'Enter a verified company-domain email address only if you’re permitted to contact it.'),
    block('actions',draft),field('Subject',subject),field('Message',message),
    block('gmail-toggle',consent,node('label',{for:'outreach-permission'},'I verified this address and I’m permitted to contact this recipient.')),box,result,review);
  return block('outreach-card stack',sub('Personalized outreach'),
    line('Claude sees your offer and the public evidence shown above, not the recipient field. You decide what to send.'),
    form);
}

function discover() {
  const c = campaign;
  const demo = owner.demo;
  const area = block('results');
  const run = action(demo ? 'View sample results' : 'Find prospects',()=>search(),'fw-button');
  const intro = demo ? 'Explore six fictional UK hospitality companies. This fixed sample doesn’t change with your brief.' :
    'Find company websites that match your brief. Check the source before deciding whether there’s a fit.';
  view('Discover',switcher(),heading('Discover',intro,demo ? go('View inbox →','inbox','outline') : action('API keys',openProviderSettings),demo ? null : run),
    audienceSummary(c),
    !demo && line('Search uses Brave’s public index, not the entire internet. Don’t include private information. Results are temporary.','fine-print'),area);
  function paint(data) {
    const fiction = data.mode === 'demo';
    const items = data.prospects;
    const target = block('matches');
    const more = node('details',{class:'queries'},node('summary',{},'Search terms'),bullets(data.queries));
    area.replaceChildren(block('between results-head',
      label((fiction ? 'Sample companies' : 'Company matches')+' / '+String(items.length).padStart(2,'0')),
      data.queries.length ? more : null),
      !fiction&&data.ranking==='ai'?line('Claude ordered the top matches. Fit scores still reflect keyword evidence.','hint'):
        !fiction&&data.ranking==='keywords-fallback'?line('AI ranking was unavailable. Showing keyword-ranked results.','hint'):null,target);
    if (!items.length) return target.append(empty('No matching companies','Try a broader customer description or a nearby city.',go('Edit criteria','campaign')));
    masterDetail(target,items,{kind:'Company',
      drawRow:(p,i)=>[word('index',String(i+1).padStart(2,'0')),
        word('record-main',word('record-name',p.name),
          word('record-caption',p.website.replace(/^https?:\/\//,'').replace(/\/$/,''))),
        word('rank',String(p.score))],
      canSelect:canLeave,
      drawDetail:(p,i)=>{dirty=false;return [...researchCard(p,i,fiction),!fiction&&data.searchId?outreachCard(p,i,data,c.id):null];}
    });
  }
  async function search() {
    if(!canLeave())return;
    dirty=false;
    run.disabled = true;
    run.textContent = 'Searching…';
    area.replaceChildren(loading(demo ? 'Loading the sample companies…' : 'Checking public sources and ranking companies…'));
    if (!pendingSearch || pendingSearch.id !== c.id) {
      pendingSearch = {id:c.id,promise:request('discover',{campaignId:c.id})};
    }
    const task = pendingSearch;
    try {
      const data = await task.promise;
      if (campaign !== c || !owner) return;
      results = {id:c.id,data};
      if (area.isConnected) paint(data);
    } catch(error) {
      if (!area.isConnected) return;
      if (error.code === 'SEARCH_NOT_CONFIGURED') {
        area.replaceChildren(empty('Live search isn’t connected.',
          'Enter your Brave Search API key in this private workspace to search for companies.',
          action('Add API keys',openProviderSettings,'fw-button'),go('View inbox','inbox')));
      } else {
        const box = warning();
        area.replaceChildren(box,action('Try again',()=>search()));
        report(box,error);
      }
    } finally {
      if (pendingSearch === task) pendingSearch = null;
      run.disabled = false;
      run.textContent = 'Find prospects';
    }
  }
  if (results?.id === c.id) paint(results.data);
  else if (demo || pendingSearch?.id === c.id) search();
  else area.append(empty('Ready for a first search?',
    'You’ll see company websites, public search excerpts and the reasons each result matched. These are prospects, not inquiries.',
    go('Review campaign','campaign')));
}

const date = value => new Date(value).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'});
const property = (text,value) => block('prop',label(text),word('',value || 'Not specified'));
function leadCard(lead,update) {
  const box = warning();
  const stage = choices('stage',stages,lead.stage);
  const notes = input('notes',lead.notes,2000,{rows:3,placeholder:'Add context for your next conversation…'});
  const save = submit('Save lead');
  const remove = action('Delete lead',()=>{
    if (!confirm('Permanently delete this inquiry and its notes? This can’t be undone.')) return;
    write(box,remove,'Deleting…',async()=>{
      await request('leads/'+path(lead.id),{},'DELETE');
      update(lead.id,null);
      notice('Lead deleted.');
    });
  },'plain danger');
  const form = node('form',{class:'lead-edit stack',on:{input:changed}},
    field('Stage',stage),field('Private notes',notes),box,block('between',save,remove));
  form.addEventListener('submit',event=>{
    event.preventDefault();
    write(box,save,'Saving…',async()=>{
      const next = await request('leads/'+path(lead.id),{stage:stage.value,notes:notes.value},'PATCH');
      update(lead.id,next.lead);
      notice('Lead saved.');
    });
  });
  const answers = Object.entries(lead.answers || {}).map(([id,value])=>
    property(campaign.questions.find(q=>q.id===id)?.label || 'Earlier question',value));
  const tags = Object.entries(lead.tracking || {}).filter(([,v])=>v).map(([k,v])=>cap(k)+': '+v);
  return [
    block('between',label((lead.demo ? 'Sample · ' : '')+date(lead.createdAt)),score(lead.score,'Score / 100')),
    sub(lead.name),block('contact',word('',lead.email),action('Copy email',()=>copy(lead.email,'Email address'),'plain')),
    lead.message && node('blockquote',{class:'message'},lead.message),
    block('facts',property('Service',lead.service || 'General inquiry'),property('Timing',timing[lead.timeline]),
      property('Budget',lead.budget),...answers),
    tags.length ? line(tags.join(' · '),'hint') : null,
    node('details',{class:'breakdown',open:true},node('summary',{},'How this score works'),
      bullets(lead.reasons),line('Based on the original answers, not a prediction of a sale.','hint')),
    form
  ];
}
async function inbox() {
  const c = campaign;
  const suffix = '?campaignId='+path(c.id);
  const target = block('inquiries',loading('Opening your inbox…'));
  const published = c.state === 'published';
  const refresh = action('Refresh',()=>navigate('inbox'),'plain');
  const download = link('Export CSV','/api/leads.csv'+suffix,'outline');
  download.setAttribute('download','fieldwork-inquiries.csv');
  download.title = 'Download all inquiries for this campaign';
  const summary = line('','hint');
  view('Inbox',switcher(),heading('Inbox',
    owner.demo ? 'Sample inquiries and test submissions for this private demo.' : 'Requests submitted through your inquiry page.',
    refresh,download,published ? copyLink() : go('Open campaign','campaign','fw-button')),
    target);
  let leads;
  try {
    leads = (await request('leads'+suffix)).leads;
  } catch(error) {
    if (!target.isConnected) return;
    const box = warning();
    target.replaceChildren(box);
    report(box,error);
    return;
  }
  if (!target.isConnected) return;
  const search = input('lead-search','',200,{type:'search',placeholder:'Search name, email or project','aria-label':'Lead search'});
  const filter = choices('filter',[['all','All stages'],...stages],'all','Filter by stage');
  const order = choices('sort',[['newest','Newest first'],['oldest','Oldest first'],['score','Highest score']],'newest','Sort by');
  const rows = block('rows');
  const controls = block('filters',search,filter,order);
  target.replaceChildren(controls,summary,rows);
  const total = word('','');
  summary.setAttribute('role','status');
  summary.append(total,word('',' · CSV includes all stages'));
  let active;
  function update(id,next) {
    dirty = false;
    leads = next ? leads.map(l=>l.id === id ? next : l) : leads.filter(l=>l.id !== id);
    active = next?.id;
    paint();
    if (next && rows.querySelector('.detail')) rows.querySelector('.detail').focus({preventScroll:true});
    else refresh.focus();
  }
  function paint() {
    download.hidden = !leads.length;
    summary.hidden = controls.hidden = !leads.length;
    if (!leads.length) {
      rows.replaceChildren(published ? empty('No inquiries yet.',
        owner.demo ? 'Test the page, then refresh to see your submission.' : shareOrigin() ? 'Share your link on your website or social profile. Refresh to see new requests.' :
          'Use View page to test an inquiry on this computer, then refresh. Open Local setup to learn how to share your form with clients.',
        viewPage()) : empty('Open your page for inquiries.',
        'Publish the form to test it. Sharing it with clients requires a public form address.',go('Review campaign','campaign','fw-button')));
      return;
    }
    const term = search.value.trim().toLowerCase();
    const filtered = leads.filter(l=>(filter.value==='all' || filter.value===l.stage) &&
      [l.name,l.email,l.service,l.message,l.notes].some(text=>text?.toLowerCase().includes(term)));
    filtered.sort((a,b)=>{
      const difference = new Date(b.createdAt)-new Date(a.createdAt);
      return order.value==='score' ? b.score-a.score || difference : order.value==='oldest' ? -difference : difference;
    });
    total.textContent = filtered.length+' of '+leads.length+' · '+leads.filter(l=>l.stage==='new').length+' new';
    if (!filtered.length) {
      return rows.replaceChildren(empty('No matching inquiries.','Try another search or stage.',
        action('Clear filters',()=>{ search.value='';filter.value='all';paint();search.focus(); })));
    }
    masterDetail(rows,filtered,{
      kind:'Inquiry',initial:filtered.findIndex(l=>l.id===active),
      canSelect:()=>{ if (!canLeave()) return false;dirty=false;return true; },
      drawRow:lead=>[
        word('record-main',word('record-name',lead.name),word('record-caption',lead.service || 'General inquiry'),
          word('record-meta',word('stage '+lead.stage,cap(lead.stage)),date(lead.createdAt))),
        word('rank',String(lead.score))],
      drawDetail:lead=>{ active=lead.id; return leadCard(lead,update); }
    });
  }
  for (const control of [search,filter,order]) {
    let previous = control.value;
    control.addEventListener('input',()=>{
      if (!canLeave()) { control.value=previous;return; }
      dirty=false;previous=control.value;active=null;paint();
    });
  }
  paint();
}

start(query.get('demo')==='1');


let gmailCallbackRead=false;
function approveGmailSend(message,{approval,preview},{route='gmail/send/'+path(message),title='Approve this reply',done=openGmail}={}){
  const err=warning();
  const confirmSend=action('Approve & send',()=>write(err,confirmSend,'Sending…',async()=>{
    try { await request(route,{approval}); }
    catch(e){ confirmSend.remove(); throw e; }
    modal.close();
    notice('Email sent through Gmail.');
    done();
  }),'fw-button');
  panel(title,
    line('This sends one email now. Nothing is sent if you go back.'),
    node('dl',{class:'gmail-envelope'},
      node('dt',{},'From'),node('dd',{},preview.from),node('dt',{},'To'),node('dd',{},preview.to),
      node('dt',{},'Subject'),node('dd',{},preview.subject)),
    node('p',{class:'gmail-reply-preview'},preview.body),err,
    block('actions',action('Back to editing',()=>modal.close()),confirmSend));
}
function openGmail(){
  const target=block('gmail-section',loading('Opening Gmail settings…'));
  const box=warning();
  const callback=query.get('gmail');
  const response=(!gmailCallbackRead&&callback)?line(callback==='connected'?'Gmail is connected. Choose a label before enabling automatic checks.':callback==='signin'?'Your workspace session changed. Reconnect Gmail from this browser.':'The Gmail connection did not complete. Check the Google permissions and server setup, then try again.',callback==='connected'?'hint':'problem'):null;
  gmailCallbackRead=true;
  if(callback)history.replaceState(null,'','/app');
  view('Gmail',heading('Gmail',
    'Fieldwork drafts replies from labeled conversations. It sends only the individual reply you approve.'),response,target);
  request('gmail').then(({mail,drafts})=>{
    if(page!=='gmail')return;
    if(!mail.configured&&!mail.connected){
      target.replaceChildren(empty('Gmail integration is not configured.',
        'Follow docs/GMAIL.md to configure Google OAuth and an encryption key in .env, then restart Fieldwork. No mailbox is being read.'));
      return;
    }
    const card=block('field-sheet gmail-card',box);
    if(!mail.connected){
      const connect=action('Connect Gmail',()=>write(box,connect,'Opening Google…',async()=>{
        const {url}=await request('gmail/connect',{});
        const u=new URL(url);
        if(u.origin!=='https://accounts.google.com')throw new Error('The Google connection URL is unavailable.');
        location.assign(u.href);
      }),'fw-button');
      card.append(sub('Connect a mailbox'),line('Google will ask for read and compose access. Fieldwork checks only a custom Gmail label for matched opt-in inquiries. It never sends without your approval.'),
        line('Choose the Google account you use to answer customer inquiries.','hint'),connect);
      target.replaceChildren(card);return;
    }
    const name=input('gmail-label',mail.label,50,{required:true});
    const auto=node('input',{id:'gmail-auto',type:'checkbox'});
    auto.checked=mail.auto;
    const save=submit('Save settings');
    const config=node('form',{on:{submit:e=>{
      e.preventDefault();
      write(box,save,'Saving…',async()=>{await request('gmail/settings',{label:name.value.trim(),auto:auto.checked});notice('Gmail settings saved.');openGmail();});
    }}},field('Custom Gmail label',name,'Create it in Gmail and apply it to the conversations you want reviewed.'),
      block('gmail-toggle',auto,node('label',{for:'gmail-auto'},'Check automatically about every 5 minutes while Fieldwork is running')),
      save);
    const check=action('Check now',()=>write(box,check,'Checking…',async()=>{await request('gmail/scan',{});openGmail();}),'outline');
    const disconnect=action('Disconnect Gmail',()=>{
      if(!confirm('Stop Gmail checks and remove the saved connection and suggestions from Fieldwork? Drafts already saved to Gmail stay there.'))return;
      write(box,disconnect,'Disconnecting…',async()=>{
        const {revoked}=await request('gmail/disconnect',{});
        notice(revoked?'Gmail disconnected.':'Disconnected in Fieldwork. Revoke access in your Google account to make sure.');
        openGmail();
      });
    },'plain');
    card.append(sub(mail.account||'Connected mailbox'),line('Checks are limited to the latest labeled inbox conversations from existing opt-in leads. Unrelated mail is not added to your workspace.'),config,
      block('actions',check,disconnect),mail.status?line(mail.status,'hint'):null,
      mail.checked?line('Last checked: '+new Date(mail.checked).toLocaleString(),'hint'):null);
    const queue=block('gmail-queue',sub('Replies to review'));
    if(!drafts.length)queue.append(line('No suggestions yet. Label a reply from an opted-in lead, then check Gmail.'));
    for(const d of drafts){
      const ta=input('draft-'+d.message,d.draft,4000,{rows:6,required:true});
      const err=warning();
      const push=submit('Save as Gmail draft');
      const review=action('Review & send',()=>{
        if(!ta.reportValidity())return;
        write(err,review,'Preparing review…',async()=>{
          approveGmailSend(d.message,await request('gmail/review/'+path(d.message),{body:ta.value}));
        });
      },'fw-button');
      const status={
        saved:'Saved in Gmail Drafts. Review and send it there if appropriate.',
        uncertain:'Check Gmail Drafts. Fieldwork could not confirm the save and will not retry.',
        sent:'Reply sent through Gmail.',
        send_uncertain:'Send not confirmed. Check Gmail Sent before taking any action. Fieldwork will not retry.',
      }[d.state];
      const form=node('form',{on:{submit:e=>{
        e.preventDefault();
        write(err,push,'Saving draft…',async()=>{await request('gmail/draft/'+path(d.message),{body:ta.value});notice('Saved as an unsent Gmail draft.');openGmail();});
      }}},field('Reply draft',ta,'Edit the reply, then review it before sending, or save it as an unsent draft.'),err,block('actions',review,push));
      queue.append(block('field-sheet gmail-card',sub(d.subject),line('To: '+d.to,'hint'),
        d.summary?node('blockquote',{},d.summary):null,
        status?block('',line(status),link('Open Gmail','https://mail.google.com/','text-link',true)):form));
    }
    target.replaceChildren(card,queue);
  }).catch(e=>{if(page==='gmail'){target.replaceChildren(box);report(box,e);}});
}
