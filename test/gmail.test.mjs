import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createStore} from '../server/store.mjs';
import {createGmail} from '../server/gmail.mjs';
import {gmailSendFixture} from './gmail-send-fixture.mjs';
import {clientFor} from './fixture.mjs';

test('Gmail connection uses one-time owner-bound OAuth, drafts matching labeled replies only, never sends',async()=>{
  const store=createStore();
  try{
    const owner=store.newAccount({email:'owner@example.test'}), other=store.newAccount({email:'other@example.test'});
    store.newSession('first-session',owner.id,Date.now()+1e6);
    store.newSession('second-session',other.id,Date.now()+1e6);
    const camp=store.newCampaign(owner.id,{slug:'home-design'});
    store.newLead(camp.id,{email:'visitor@example.test',name:'Avery',service:'Website design',createdAt:new Date(Date.now()-100000).toISOString()});
    const env={FIELDWORK_GMAIL_CLIENT_ID:'fixture-client',FIELDWORK_GMAIL_CLIENT_SECRET:'fixture-secret',
      FIELDWORK_GMAIL_ENCRYPTION_KEY:'ff'.repeat(32)};
    const scope='https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose';
    let writes=0,stale=false,readMessages=0;
    const calls=[];
    const create=(sender,id='msg1',labels=['INBOX','Label_42'])=>({id,labelIds:labels,internalDate:String(Date.now()),
      payload:{headers:[{name:'From',value:sender},{name:'Subject',value:'Website design availability'},{name:'Message-ID',value:'<example@fixture.test>'}]}});
    const aws=createGmail({store,env,transport:async(url,init)=>{
      const u=new URL(url); calls.push([u.hostname,u.pathname,init.method||'GET']);
      if(u.pathname==='/token'){
        assert.equal(init.body.get('client_secret'),'fixture-secret');
        if(init.body.get('grant_type')==='authorization_code'){
          assert.match(init.body.get('code_verifier'),/^[a-zA-Z0-9_-]+$/);
          assert.equal(init.body.get('redirect_uri'),'http://127.0.0.1:4173/api/gmail/callback');
          return Response.json({access_token:'access',refresh_token:'never-stored-plaintext',scope});
        }
        assert.equal(init.body.get('refresh_token'),'never-stored-plaintext');
        return Response.json({access_token:'access'});
      }
      if(u.pathname==='/revoke') return new Response(null,{status:200});
      assert.equal(init.headers.authorization,'Bearer access');
      if(u.pathname.endsWith('/profile'))return Response.json({emailAddress:'owner-gmail@example.test'});
      if(u.pathname.endsWith('/labels'))return Response.json({labels:[{id:'Label_42',name:'Fieldwork',type:'user'}]});
      if(u.pathname.endsWith('/threads')){
        assert.deepEqual(u.searchParams.getAll('labelIds'),['INBOX','Label_42']);
        return Response.json({threads:['good','unrelated','uncategorized'].map(id=>({id}))});
      }
      if(u.pathname.includes('/threads/')){
        assert.ok(u.searchParams.getAll('metadataHeaders').includes('Reply-To'));
        const id=u.pathname.split('/').pop();
        return Response.json({messages:[id==='unrelated'?create('unknown@example.test','msg2'):
          id==='uncategorized'?create('visitor@example.test','msg3',['INBOX']):
          stale?create('owner-gmail@example.test','another',['SENT']):create('Avery <visitor@example.test>')]});
      }
      if(u.pathname.endsWith('/messages/msg1')){
        readMessages++;
        return Response.json({snippet:'<b>Could we discuss website design?</b>'});
      }
      if(u.pathname.endsWith('/drafts')){
        writes++;
        const body=JSON.parse(init.body);
        const mime=Buffer.from(body.message.raw,'base64url').toString('utf8');
        assert.equal(body.message.threadId,'good');
        assert.match(mime,/To: visitor@example\.test\r\n/);
        assert.match(mime,/In-Reply-To: <example@fixture\.test>/);
        assert.doesNotMatch(mime,/\r\n(?:Cc|Bcc):/i);
        return Response.json({id:'draft1'});
      }
      assert.fail('Unexpected Google API '+u.pathname);
    }});
    const go=new URL(aws.authorization(owner.id,'first-session','http://127.0.0.1:4173'));
    assert.equal(go.origin,'https://accounts.google.com');
    assert.equal(go.searchParams.get('code_challenge_method'),'S256');
    const q={state:go.searchParams.get('state'),code:'fixture'};
    await assert.rejects(aws.callback(other.id,'second-session',q),/expired/);
    await aws.callback(owner.id,'first-session',q);
    await assert.rejects(aws.callback(owner.id,'first-session',q),/expired/);
    assert.equal(aws.summary(owner.id).account,'owner-gmail@example.test');
    assert.equal(aws.summary(owner.id).auto,false);
    assert.ok(!store.gmailAccount(owner.id).secret.includes('never-stored-plaintext'));
    assert.throws(()=>aws.settings(owner.id,{label:'INBOX',auto:true}),/custom/);
    aws.settings(owner.id,{label:'Fieldwork',auto:true});
    await aws.tick();
    const [item]=aws.list(owner.id);
    assert.equal(readMessages,1);
    assert.equal(item.summary,'Could we discuss website design?');
    assert.match(item.draft,/Hi Avery/);
    assert.deepEqual(aws.list(other.id),[]);
    assert.equal(writes,0,'automatic scans must not write drafts externally');
    stale=true;await assert.rejects(aws.saveDraft(owner.id,item.message,'Hello, when would you like to talk?'),/changed/);
    stale=false;
    await aws.saveDraft(owner.id,item.message,'Hello, when would you like to talk?');
    assert.equal(writes,1);
    assert.equal(aws.list(owner.id)[0].state,'saved');
    await assert.rejects(aws.saveDraft(owner.id,item.message,'again'),/no longer editable/);
    assert.ok(calls.every(([,uri])=>!uri.endsWith('/send')));
    const {revoked}=await aws.disconnect(owner.id);
    assert.equal(revoked,true);
    assert.deepEqual(aws.list(owner.id),[]);
    assert.equal(aws.summary(owner.id).auto,false);
  }finally{store.close();}
});

test('Gmail HTTP send requires the exact preview, original owner session, and a fresh matching thread',async()=>{
  const f=await gmailSendFixture();
  try{
    const review='/api/gmail/review/msg-1', send='/api/gmail/send/msg-1';
    const body='Hello, I’m free on Friday.\n\nThank you!';
    const p=(await f.post(review,{body})).value;
    assert.deepEqual(p.preview,{from:'inquiries@example.test',to:'client@example.test',subject:'Re: Consultation',body});
    assert.equal(f.remote.sent.length,0);
    assert.equal((await f.post(send,{})).status,409);
    assert.equal((await f.post(send,{approval:p.approval,body:'Replacement body'})).status,400);
    assert.equal((await f.owner(send,{method:'POST',body:{approval:p.approval},origin:null})).status,403);
    assert.equal((await f.owner(send,{method:'POST',body:{approval:p.approval},origin:'https://other.example.test'})).status,403);
    const separateSession=clientFor(f.base);
    assert.equal((await separateSession('/api/session')).status,200);
    assert.equal((await separateSession(send,{method:'POST',body:{approval:p.approval}})).status,409);
    assert.equal((await f.post('/api/gmail/send/not-the-message',{approval:p.approval})).status,409);
    f.remote.changed=true;
    assert.equal((await f.post(send,{approval:p.approval})).status,409);
    assert.equal(f.remote.sent.length,0);
    f.remote.changed=false;
    const fresh=(await f.post(review,{body})).value.approval;
    const attempts=await Promise.all([f.post(send,{approval:fresh}),f.post(send,{approval:fresh})]);
    assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
    assert.equal(f.remote.sent.length,1);
    const {raw,threadId}=f.remote.sent[0];
    assert.equal(threadId,'test-thread');
    const [headers,encoding]=Buffer.from(raw,'base64url').toString('utf8').split('\r\n\r\n');
    assert.match(headers,/^From: inquiries@example\.test\r\nTo: client@example\.test\r\n/);
    assert.match(headers,/\r\nIn-Reply-To: <original@example\.test>/);
    assert.doesNotMatch(headers,/\r\n(?:Cc|Bcc):/i);
    assert.equal(Buffer.from(encoding,'base64').toString('utf8'),body);
    assert.equal((await f.owner('/api/gmail')).value.drafts[0].state,'sent');
    assert.equal((await f.post(review,{body})).status,409,'cannot obtain a new approval for a sent reply');
  }finally{await f.close();}
});

test('An ambiguous Gmail response never triggers an automatic resend or a fresh approval',async()=>{
  const f=await gmailSendFixture();
  try{
    const review='/api/gmail/review/msg-1',send='/api/gmail/send/msg-1';
    const {approval}=(await f.post(review,{body:'Hello'})).value;
    f.remote.uncertain=true;
    const uncertain=await f.post(send,{approval});
    assert.equal(uncertain.status,502);
    assert.match(uncertain.value.error,/Check Gmail Sent/);
    assert.equal((await f.post(send,{approval})).status,409);
    assert.equal((await f.post(review,{body:'Hello'})).status,409);
    assert.equal((await f.owner('/api/gmail')).value.drafts[0].state,'send_uncertain');
    assert.equal(f.remote.sent.length,1);
  }finally{await f.close();}
});

test('An expired Gmail preview cannot authorize a send',async t=>{
  const f=await gmailSendFixture();
  try{
    t.mock.timers.enable({apis:['Date'],now:Date.now()});
    const {approval}=(await f.post('/api/gmail/review/msg-1',{body:'Hello'})).value;
    t.mock.timers.tick(5*60_000+1);
    assert.equal((await f.post('/api/gmail/send/msg-1',{approval})).status,409);
    assert.equal(f.remote.sent.length,0);
  }finally{t.mock.timers.reset();await f.close();}
});
