import {randomBytes,createHash,createHmac,createCipheriv,createDecipheriv} from 'node:crypto';

const scopes=['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/gmail.compose'];
const authHost='https://accounts.google.com/o/oauth2/v2/auth';
const oauthHost='https://oauth2.googleapis.com';
const apiHost='https://gmail.googleapis.com/gmail/v1/users/me/';
const minute=60000, day=1440*minute;
const idOk=s=>typeof s==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(s);
const error=(status,message)=>Object.assign(new Error(message),{status,code:'GMAIL'});
const clean=(s,max=250)=>typeof s==='string'?s.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
const email=s=>{
  const v=clean(s,254).toLowerCase();
  const match=/<([^<>]+)>\s*$/.exec(v);
  const x=match?.[1]||v;
  return /^[a-z0-9._%+!-]+@[a-z0-9.-]+\.[a-z]{2,24}$/.test(x)?x:'';
};
const msgId=s=>typeof s==='string' && /^<[A-Za-z0-9.!#$%&'*+\-/=?^_`{|}~@]+>$/.test(s) && s.length<=250?s:'';
const labelOk=s=> typeof s==='string' && /^[\p{L}\p{N} _\-/]{1,50}$/u.test(s) && !['inbox','sent','draft','all','spam','trash'].includes(s.toLowerCase());
const hideHtml=s=>clean(s,1200).replace(/<[^>]*>/g,'').replace(/&(?:amp|lt|gt|quot|#39);/g,x=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&#39;':"'"}[x]));

function seal(key,owner,value) {
  const iv=randomBytes(12), c=createCipheriv('aes-256-gcm',key,iv);
  c.setAAD(Buffer.from(owner));
  return Buffer.concat([iv,c.update(JSON.stringify(value)),c.final(),c.getAuthTag()]).toString('base64url');
}
function open(key,owner,value) {
  const b=Buffer.from(value,'base64url'), c=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
  c.setAAD(Buffer.from(owner));c.setAuthTag(b.subarray(-16));
  return JSON.parse(Buffer.concat([c.update(b.subarray(12,-16)),c.final()]).toString());
}

export function buildReply(lead) {
  const name=clean(lead.name,65).split(/\s+/)[0];
  const service=clean(lead.service,60);
  return `Hi${name?' '+name:''},\n\nThanks for following up${service?' about '+service:''}. I’d be happy to discuss your request. Is there anything else about the project or your timing that would be helpful to know before we talk?\n\nBest,`;
}
const replySubject=subject=>/^re:/i.test(subject)?subject:'Re: '+subject;
export function encodeReply({from,to,subject,id,body}) {
  if (!msgId(id)) throw error(400,'Gmail could not verify the reply thread.');
  return encodeMessage({from,to,subject:replySubject(subject),id,body});
}
function encodeMessage({from,to,subject,id,body}) {
  if (!to || email(to)!==to || (from && email(from)!==from)) throw error(400,'Gmail could not verify the address.');
  const pieces=[];let chunk='';
  for(const char of subject){
    if(Buffer.byteLength(chunk+char)>39){pieces.push(chunk);chunk='';}
    chunk+=char;
  }
  if(chunk)pieces.push(chunk);
  const encoded=pieces.map(p=>'=?UTF-8?B?'+Buffer.from(p).toString('base64')+'?=').join('\r\n ');
  const b64=Buffer.from(body).toString('base64').match(/.{1,76}/g).join('\r\n');
  const headers=[...(from?['From: '+from]:[]),'To: '+to,'Subject: '+encoded,
    ...(id?['In-Reply-To: '+id,'References: '+id]:[]),'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64'];
  return Buffer.from(headers.join('\r\n')+'\r\n\r\n'+b64+'\r\n').toString('base64url');
}

export function createGmail({store,env=process.env,transport=fetch,compose=buildReply}={}) {
  const key=/^[0-9a-f]{64}$/i.test(env.FIELDWORK_GMAIL_ENCRYPTION_KEY||'')?Buffer.from(env.FIELDWORK_GMAIL_ENCRYPTION_KEY,'hex'):null;
  const client=env.FIELDWORK_GMAIL_CLIENT_ID?.trim(), secret=env.FIELDWORK_GMAIL_CLIENT_SECRET?.trim();
  const configured=Boolean(key&&client&&secret);
  const outreachApprovals=new Map();
  const oauthState=new Map(), approvals=new Map(), busy=new Set(), saving=new Set(), sending=new Set();
  let tickBusy=false;
  async function json(url, options={}, cap=262144) {
    let v;
    try{v=await transport(url,{redirect:'error',signal:AbortSignal.timeout(8000),...options});}
    catch {throw error(502,'Google did not respond. Try again later.');}
    if(!v.ok){
      await v.body?.cancel().catch(()=>{});
      const status=v.status===401||v.status===403?401:v.status===429?429:502;
      throw error(status,status===401?'Google access has expired or was denied. Disconnect and reconnect Gmail.':status===429?'Google is rate limiting inbox checks. Try again later.':'Google could not complete the request.');
    }
    const chunks=[];let size=0;
    for await(const b of v.body){size+=b.length;if(size>cap)throw error(502,'Google returned more data than Fieldwork can process.');chunks.push(Buffer.from(b));}
    try{return JSON.parse(Buffer.concat(chunks).toString());}catch{throw error(502,'Google returned an invalid response.');}
  }
  const redirectFor=origin=>new URL('/api/gmail/callback',origin).href;
  const token=(params)=>json(oauthHost+'/token',{method:'POST',body:new URLSearchParams({client_id:client,client_secret:secret,...params})});
  const gmail=(access,fragment,opts={})=>json(apiHost+fragment,{...opts,headers:{authorization:'Bearer '+access,...opts.headers}});
  const header=(m,name)=>m.payload?.headers?.find(h=>h.name?.toLowerCase()===name.toLowerCase())?.value;
  const ownerInfo=(owner)=>{
    const row=store.gmailAccount(owner);
    if(!row||!key) throw error(400,'Connect Gmail first.');
    try{return [row,open(key,owner,row.secret)];}catch{throw error(400,'Gmail credentials could not be opened. Disconnect and reconnect.');}
  };
  async function accessFor(c){
    const t=await token({grant_type:'refresh_token',refresh_token:c.refresh});
    if(typeof t.access_token!=='string')throw error(401,'Reconnect your Gmail account.');
    return t.access_token;
  }
  const getCurrent=(access,thread)=>{
    const params=new URLSearchParams({format:'metadata',fields:'id,messages(id,threadId,labelIds,internalDate,snippet,payload(headers))'});
    for(const name of ['From','Reply-To','Subject','Message-ID','Auto-Submitted','List-Id'])params.append('metadataHeaders',name);
    return gmail(access,'threads/'+encodeURIComponent(thread)+'?'+params)
      .then(t=>Array.isArray(t.messages)?[...t.messages].sort((a,b)=>Number(b.internalDate)-Number(a.internalDate))[0]:null);
  };
  function activeLead(lead){
    return lead&&!lead.demo&&!['won','archived'].includes(lead.stage);
  }
  function getSuggestion(owner,message) {
    const row=store.gmailGet(owner,message);
    if(!row||!activeLead(store.findLead(owner,row.lead)))throw error(404,'This inquiry is no longer available.');
    return row;
  }
  function validBody(body) {
    if(typeof body!=='string'||!body.trim()||body.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body))
      throw error(400,'Enter a plain-text reply of 1–4,000 characters.');
    return body.trim().replace(/\r\n?/g,'\n');
  }
  function currentMatches(newest,message,x) {
    const reply=header(newest||{},'Reply-To');
    return newest?.id===message && newest.labelIds?.includes(x.labelId) && newest.labelIds.includes('INBOX')
      && !newest.labelIds.some(label=>['DRAFT','SENT','SPAM','TRASH'].includes(label))
      && email(header(newest,'From'))===x.to && (!reply||email(reply)===x.to)
      && msgId(header(newest,'Message-ID'))===x.id
      && (clean(header(newest,'Subject'),210)||'(no subject)')===x.subject
      && (!header(newest,'Auto-Submitted')||/^no$/i.test(header(newest,'Auto-Submitted')))
      && !header(newest,'List-Id');
  }

  return {
    configured,
    summary(owner) {
      let row=store.gmailAccount(owner), account='';
      if(key&&row){try{account=open(key,owner,row.secret).address;}catch{/* Disconnect remains possible. */}}
      return {configured,connected:Boolean(row),account,label:row?.label||'Fieldwork',auto:Boolean(row?.auto),checked:row?.checked||0,status:row?.status||''};
    },
    authorization(owner,session,origin) {
      if(!configured)throw error(503,'Gmail isn’t configured on this server.');
      if(store.gmailAccount(owner))throw error(409,'Disconnect Gmail before connecting another mailbox.');
      for(const [key,state] of oauthState) if(state.until<Date.now()||state.owner===owner)oauthState.delete(key);
      if(oauthState.size>=100)throw error(429,'Too many connections are pending. Try again later.');
      const state=randomBytes(32).toString('base64url'), pkce=randomBytes(40).toString('base64url');
      oauthState.set(state,{owner,session,pkce,redirect:redirectFor(origin),until:Date.now()+10*minute});
      return authHost+'?'+new URLSearchParams({client_id:client,redirect_uri:redirectFor(origin),response_type:'code',
        scope:scopes.join(' '),access_type:'offline',prompt:'consent',state,code_challenge_method:'S256',
        code_challenge:createHash('sha256').update(pkce).digest('base64url')});
    },
    async callback(owner,session,query) {
      const expected=typeof query.state==='string'?oauthState.get(query.state):null;
      if(!expected||expected.owner!==owner||expected.session!==session||expected.until<Date.now())throw error(400,'Your Gmail connection expired. Start again from Fieldwork.');
      oauthState.delete(query.state);
      if(query.error||typeof query.code!=='string'||query.code.length>2048)throw error(400,'Gmail access was not approved.');
      const t=await token({grant_type:'authorization_code',code:query.code,code_verifier:expected.pkce,redirect_uri:expected.redirect});
      const approved=new Set(String(t.scope||'').split(/\s+/));
      if(!t.refresh_token||!t.access_token||!scopes.every(s=>approved.has(s)))throw error(400,'Approve both Gmail permissions to enable reading and drafts.');
      const profile=await gmail(t.access_token,'profile?fields=emailAddress');
      const address=email(profile.emailAddress);
      if(!address)throw error(400,'Could not verify the Gmail mailbox.');
      if(!store.findSession(session)||store.gmailAccount(owner))throw error(400,'This connection is no longer active. Start again.');
      store.gmailConnect(owner,seal(key,owner,{refresh:t.refresh_token,address}));
    },
    async disconnect(owner){
      for(const [id,p] of outreachApprovals)if(p.owner===owner)outreachApprovals.delete(id);
      for(const [id,draft] of approvals)if(draft.owner===owner)approvals.delete(id);
      let refresh;try{ [, {refresh}]=ownerInfo(owner); }catch{/* Always clear local state. */}
      store.gmailDisconnect(owner);
      if(!refresh)return {revoked:false};
      try{
        const r=await transport(oauthHost+'/revoke',{method:'POST',body:new URLSearchParams({token:refresh}),redirect:'error',signal:AbortSignal.timeout(8000)});
        await r.body?.cancel().catch(()=>{});return {revoked:r.ok};
      }catch{return {revoked:false};}
    },
    settings(owner,{label,auto}){
      if(!configured||!store.gmailAccount(owner))throw error(400,'Connect Gmail first.');
      if(!labelOk(label)||typeof auto!=='boolean')throw error(400,'Use a custom Gmail label and choose whether to enable automatic checks.');
      store.gmailSettings(owner,label,auto);
      return this.summary(owner);
    },
    list(owner){
      if(!key)return [];
      return store.gmailList(owner).flatMap(r=>{
        if(!activeLead(store.findLead(owner,r.lead)))return [];
        try{const x=open(key,owner,r.data);return [{...x,message:r.message,state:r.state,date:r.created}];}
        catch{return [];}
      });
    },
    async scan(owner) {
      if(busy.has(owner)||busy.size>=4)throw error(429,'An inbox check is already running. Try again shortly.');
      const [row,c]=ownerInfo(owner);
      if(Date.now()-row.checked<minute)throw error(429,'Wait one minute between inbox checks.');
      busy.add(owner);store.gmailChecked(owner,'Checking Gmail…');
      try{
        const access=await accessFor(c);
        const lab=(await gmail(access,'labels?fields=labels(id,name,type)')).labels?.find(l=>l.type==='user'&&l.name===row.label&&idOk(l.id));
        if(!lab)throw error(400,`Create the “${row.label}” label in Gmail first, then label the threads you want Fieldwork to check.`);
        const leadMap=new Map();
        for(const lead of store.listLeads(owner).reverse())if(activeLead(lead))leadMap.set(lead.email,lead);
        const params=new URLSearchParams({q:'newer_than:7d',maxResults:'12',fields:'threads(id)'});
        params.append('labelIds','INBOX');params.append('labelIds',lab.id);
        const refs=(await gmail(access,'threads?'+params)).threads||[];
        let found=0;
        for(const t of refs.slice(0,12)){
          if(!idOk(t.id))continue;
          const m=await getCurrent(access,t.id);
          const sender=email(header(m||{},'From')), lead=leadMap.get(sender);
          const reply=header(m||{},'Reply-To');const rfcId=msgId(header(m||{},'Message-ID'));
          if(!m||!idOk(m.id)||!lead||sender===c.address||!rfcId||
            (reply&&email(reply)!==sender)||!m.labelIds?.includes(lab.id)||!m.labelIds?.includes('INBOX')||
            m.labelIds?.some(x=>['DRAFT','SENT','SPAM','TRASH'].includes(x))||
            (header(m,'Auto-Submitted')&&!/^no$/i.test(header(m,'Auto-Submitted')))||header(m,'List-Id')||
            Number(m.internalDate)<Math.max(Date.now()-7*day,Date.parse(lead.createdAt))) continue;
          if(store.gmailAccount(owner)?.secret!==row.secret||!activeLead(store.findLead(owner,lead.id)))break;
          if(store.gmailGet(owner,m.id))continue;
          const excerpt=m.snippet|| (await gmail(access,'messages/'+encodeURIComponent(m.id)+'?format=full&fields=snippet')).snippet || '';
          if(store.gmailAccount(owner)?.secret!==row.secret||!activeLead(store.findLead(owner,lead.id)))break;
          const summary=hideHtml(excerpt);
          const details={thread:t.id,labelId:lab.id,to:sender,subject:clean(header(m,'Subject'),210)||'(no subject)',id:rfcId,
            summary,draft:await compose(lead,summary)};
          found+=store.gmailAdd(owner,m.id,lead.id,seal(key,owner,details),Date.now());
        }
        store.gmailPrune(owner,Date.now()-30*day);
        store.gmailChecked(owner,found?`${found} new reply draft${found===1?'':'s'} prepared for review.`:'No new matching replies in the latest 12 labeled conversations.');
        return {found};
      }catch(e){store.gmailChecked(owner,e.code==='GMAIL'?e.message:'Could not check Gmail.');throw e;}
      finally{busy.delete(owner);}
    },
    async saveDraft(owner,message,body) {
      if(!idOk(message))throw error(400,'This reply is invalid.');
      body=validBody(body);
      const keyId=owner+':'+message;
      if(saving.has(keyId))throw error(409,'Draft is already being saved.');
      const row=getSuggestion(owner,message);
      if(row.state!=='suggested')throw error(409,'This reply is no longer editable in Fieldwork. Check Gmail Drafts or Sent.');
      const [connection,credentials]=ownerInfo(owner);
      const x=open(key,owner,row.data);
      saving.add(keyId);let reserved=false;
      try{
        const access=await accessFor(credentials);
        const newest=await getCurrent(access,x.thread);
        if(!currentMatches(newest,message,x))
          throw error(409,'The conversation changed. Open Gmail to review the latest reply.');
        if(store.gmailAccount(owner)?.secret!==connection.secret||!activeLead(store.findLead(owner,row.lead)))
          throw error(409,'The mailbox or inquiry changed. Check the workspace again.');
        const raw=encodeReply({...x,body});
        reserved=Boolean(store.gmailState(owner,message,'suggested','uncertain'));
        if(!reserved)throw error(409,'The draft is already being saved.');
        const saved=await gmail(access,'drafts',{method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({message:{threadId:x.thread,raw}})});
        if(!idOk(saved.id))throw error(502,'Draft confirmation was unavailable. Check Gmail Drafts before trying again.');
        store.gmailState(owner,message,'uncertain','saved');
        return {saved:true};
      }catch(e){
        if(reserved)throw error(502,'The draft result is uncertain. Check Gmail Drafts; Fieldwork won’t create another copy.');
        throw e;
      }finally{saving.delete(keyId);}
    },
    prepareSend(owner,session,message,body){
      if(!configured||!idOk(message)||store.findSession(session)?.id!==owner)throw error(400,'Sign in and open the reply again.');
      body=validBody(body);
      const row=getSuggestion(owner,message);
      if(row.state!=='suggested')throw error(409,'This reply is no longer available to send from Fieldwork.');
      const [connection,credentials]=ownerInfo(owner);
      const x=open(key,owner,row.data);
      if(store.findLead(owner,row.lead).email!==x.to)throw error(409,'The inquiry address changed. Review it in Gmail.');
      const preview={from:credentials.address,to:x.to,subject:replySubject(x.subject),body};
      const now=Date.now();
      for(const [id,p] of approvals)if(p.until<=now||(p.owner===owner&&p.message===message))approvals.delete(id);
      if(approvals.size>=200)throw error(429,'Too many previews are open. Try again shortly.');
      const approval=randomBytes(32).toString('base64url');
      approvals.set(approval,{owner,session,message,rowData:row.data,secret:connection.secret,label:connection.label,body,until:now+5*minute});
      return {approval,preview};
    },
    async sendApproved(owner,session,message,approval){
      const p=typeof approval==='string'?approvals.get(approval):null;
      if(!configured||!p||p.owner!==owner||p.session!==session||p.message!==message||p.until<=Date.now())
        throw error(409,'Open Review & send and approve this exact reply again.');
      approvals.delete(approval);
      const row=getSuggestion(owner,message);
      const [connection,credentials]=ownerInfo(owner);
      if(row.state!=='suggested'||row.data!==p.rowData||connection.secret!==p.secret||connection.label!==p.label)
        throw error(409,'The reply or connection changed. Review it again before sending.');
      if(sending.has(owner)||sending.size>=4)throw error(429,'A send is in progress. Review the reply again in a moment.');
      sending.add(owner);
      let reserved=false;
      try{
        const x=open(key,owner,row.data);
        const access=await accessFor(credentials);
        const lab=(await gmail(access,'labels?fields=labels(id,name,type)')).labels?.find(l=>l.type==='user'&&l.name===p.label&&l.id===x.labelId);
        const newest=lab?await getCurrent(access,x.thread):null;
        if(!currentMatches(newest,message,x))throw error(409,'The conversation or its label changed. Review the latest message in Gmail before replying.');
        const lead=store.findLead(owner,row.lead), account=store.gmailAccount(owner);
        if(p.until<=Date.now()||store.findSession(session)?.id!==owner||account?.secret!==p.secret||account.label!==p.label
          ||!activeLead(lead)||lead.email!==x.to||store.gmailGet(owner,message)?.data!==p.rowData)
          throw error(409,'Approval expired or the workspace changed. Review the reply again.');
        const raw=encodeReply({...x,from:credentials.address,body:p.body});
        reserved=Boolean(store.gmailState(owner,message,'suggested','send_uncertain'));
        if(!reserved)throw error(409,'This reply is already being handled. Check Gmail before sending another.');
        const sent=await gmail(access,'messages/send',{method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({threadId:x.thread,raw})});
        if(!idOk(sent.id)||sent.threadId!==x.thread)throw error(502,'Gmail did not confirm the reply in the original conversation.');
        store.gmailState(owner,message,'send_uncertain','sent');
        return {sent:true};
      }catch(e){
        if(reserved)throw error(502,'Gmail did not confirm the send. Check Gmail Sent before taking any action. Fieldwork will not retry.');
        throw e;
      }finally{sending.delete(owner);}
    },
    prepareOutreach(owner,session,{to,subject,body,permission},prospect){
      if(!configured||store.findSession(session)?.id!==owner)throw error(400,'Reopen Fieldwork and connect Gmail first.');
      if(permission!==true)throw error(400,'Confirm you verified the address and are permitted to contact this recipient.');
      if(typeof to!=='string'||to.length>254||email(to)!==to||!to)throw error(400,'Enter one verified business email address.');
      if(typeof subject!=='string'||!subject.trim()||subject.length>140||/[\u0000-\u001f\u007f]/u.test(subject))throw error(400,'Enter a one-line subject under 140 characters.');
      const [connection,credentials]=ownerInfo(owner);
      if(to===credentials.address)throw error(400,'Choose an address other than your connected Gmail mailbox.');
      const domain=new URL(prospect.website).hostname.replace(/^www\d*\./,'');
      if(to.split('@')[1]!==domain)throw error(400,'Use a verified address on this company’s website domain.');
      const digest=createHmac('sha256',key).update('fieldwork-outreach:').update(to).digest('hex');
      if(store.getOutreachAttempt(owner,digest))throw error(409,'This recipient was already contacted or a send could not be confirmed. Check Gmail Sent before acting.');
      const preview={from:credentials.address,to,subject:subject.trim(),body:validBody(body)};
      const now=Date.now();
      for(const [id,p] of outreachApprovals)if(p.until<=now||p.session===session)outreachApprovals.delete(id);
      if(outreachApprovals.size>=48)throw error(429,'Too many previews are open. Try again shortly.');
      const approval=randomBytes(32).toString('base64url');
      outreachApprovals.set(approval,{owner,session,connection:connection.secret,digest,preview,until:now+5*minute});
      return {approval,preview,company:prospect.name};
    },
    async sendOutreach(owner,session,approval){
      const p=typeof approval==='string'?outreachApprovals.get(approval):null;
      if(!configured||!p||p.owner!==owner||p.session!==session||p.until<=Date.now())
        throw error(409,'Review and approve this exact email again.');
      outreachApprovals.delete(approval);
      const [connection,credentials]=ownerInfo(owner);
      if(connection.secret!==p.connection)throw error(409,'The connected mailbox changed. Review the email again.');
      if(sending.has(owner)||sending.size>=4)throw error(429,'A send is in progress. Review again later.');
      sending.add(owner);
      let reserved=false;
      try{
        const access=await accessFor(credentials);
        if(p.until<=Date.now()||store.findSession(session)?.id!==owner||store.gmailAccount(owner)?.secret!==p.connection)
          throw error(409,'Approval expired or the mailbox changed. Review the email again.');
        const raw=encodeMessage(p.preview);
        const reserve=store.reserveOutreachAttempt(owner,p.digest);
        if(reserve==='limit')throw error(429,'The workspace has reached its daily limit for new outreach.');
        if(reserve!=='reserved')throw error(409,'This recipient already has an outreach attempt. Check Gmail Sent.');
        reserved=true;
        const sent=await gmail(access,'messages/send',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({raw})});
        if(!idOk(sent.id))throw error(502,'Gmail did not confirm the send.');
        store.confirmOutreachAttempt(owner,p.digest);
        return {sent:true};
      }catch(e){
        if(reserved)throw error(502,'Gmail did not confirm the send. Check Gmail Sent; Fieldwork won’t retry.');
        throw e;
      }finally{sending.delete(owner);}
    },
    async tick(){
      for(const [id,p] of approvals)if(p.until<=Date.now())approvals.delete(id);
      for(const [id,p] of outreachApprovals)if(p.until<=Date.now())outreachApprovals.delete(id);
      if(!configured||tickBusy)return;
      tickBusy=true;
      try{await Promise.all(store.gmailDue(Date.now()-5*minute).map(({owner})=>this.scan(owner).catch(()=>{})));}
      finally{tickBusy=false;}
    },
  };
}
