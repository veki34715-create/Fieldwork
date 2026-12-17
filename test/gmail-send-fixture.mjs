import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createApp } from '../server/index.mjs';
import { createStore } from '../server/store.mjs';
import { createGmail } from '../server/gmail.mjs';
import { clientFor } from './fixture.mjs';

export async function gmailSendFixture() {
  const store=createStore();
  const remote={sent:[],searches:[],drafts:[],changed:false,uncertain:false};
  const gmail=createGmail({
    store,
    env:{FIELDWORK_GMAIL_CLIENT_ID:'test-id',FIELDWORK_GMAIL_CLIENT_SECRET:'fixture',
      FIELDWORK_GMAIL_ENCRYPTION_KEY:'a1'.repeat(32)},
    transport:async (url,options)=>{
      const u=new URL(url);
      if(u.pathname==='/token')return Response.json({access_token:'test-access',refresh_token:'test-refresh',
        scope:'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose'});
      if(u.pathname.endsWith('/profile'))return Response.json({emailAddress:'inquiries@example.test'});
      if(u.pathname.endsWith('/labels'))return Response.json({labels:[{id:'Label_1',name:'Fieldwork',type:'user'}]});
      if(u.pathname.endsWith('/threads'))return Response.json({threads:[{id:'test-thread'}]});
      if(u.pathname.endsWith('/threads/test-thread'))return Response.json({messages:[{
        id:'msg-1',internalDate:String(Date.now()),labelIds:['INBOX','Label_1'],snippet:'Can we schedule?',
        payload:{headers:[{name:'From',value:'Client <client@example.test>'},
          {name:'Subject',value:'Consultation'},{name:'Message-ID',value:'<original@example.test>'},
          ...(remote.changed?[{name:'Reply-To',value:'unrelated@example.test'}]:[])]},
      }]});
      if(u.pathname.endsWith('/messages/send')){
        assert.equal(options.method,'POST');
        assert.equal(options.headers.authorization,'Bearer test-access');
        remote.sent.push(JSON.parse(options.body));
        if(remote.uncertain)throw new Error('test network interruption');
        return Response.json({id:'sent-1',threadId:'test-thread',labelIds:['SENT']});
      }
      assert.fail('Unexpected provider request: '+u.pathname);
    },
  });
  const researchOptions={
    searchTransport:async(url,init)=>{
      const u=new URL(url);
      assert.equal(u.origin,'https://api.search.brave.com');
      assert.equal(init.headers['X-Subscription-Token'],'fixture-brave-only-secret');
      remote.searches.push(u.searchParams.get('offset'));
      const id=u.searchParams.get('offset')?'south':'north';
      return Response.json({query:{more_results_available:!u.searchParams.get('offset')},web:{results:[{
        url:'https://'+id+'-roof.example.org/services',title:(id==='north'?'North':'South')+' Roof | Roofing',
        description:'Roofing services in Madrid. Ask about installation. info@'+id+'-roof.example.org.',
      }]}});
    },
    transport:async(url,init)=>{
      assert.equal(url,'https://api.anthropic.com/v1/messages');
      assert.equal(init.headers['x-api-key'],'fixture-claude-only-secret');
      const body=JSON.parse(init.body);
      assert.equal(body.model,'claude-fixture-model');
      assert.doesNotMatch(JSON.stringify(body),/fixture-brave-only-secret|@north-roof|@south-roof/);
      const data=JSON.parse(body.messages[0].content);
      if(data.kind==='ranking')return Response.json({stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({order:[0,1]})}]});
      remote.drafts.push(data);
      return Response.json({stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify({
        subject:'Website for your roofing business',body:'Hi, I noticed you offer roofing installation in Madrid. Would a new website be useful?',
      })}]});
    },
  };
  const server=createApp({store,gmail,researchOptions}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const owner=clientFor(base);
  const close=async()=>{await new Promise(resolve=>server.close(resolve));store.close();};
  try {
    const post=(path,body)=>owner(path,{method:'POST',body});
    const made=await owner('/api/session');
    assert.equal(made.status,200);
    assert.equal(made.value.user.demo,false);
    const camp=store.newCampaign(made.value.user.id,{slug:'test-workspace',business:'Design Studio',offer:'Website design',audience:'Roofing companies',region:'Madrid',headline:'Website design',description:'We design sites for service businesses.',cta:'Ask us',services:['Consultation'],questions:[]});
    store.newLead(camp.id,{email:'client@example.test',name:'Client',service:'Consultation',reasons:['Fixture score'],score:50,
      createdAt:new Date(Date.now()-10000).toISOString()});
    const connect=await post('/api/gmail/connect',{});
    const state=new URL(connect.value.url).searchParams.get('state');
    const callback=await owner('/api/gmail/callback?code=fixture&state='+encodeURIComponent(state));
    assert.equal(callback.headers.get('location'),'/app?gmail=connected');
    assert.equal((await post('/api/gmail/scan',{})).value.found,1);
    return {base,post,owner,close,remote,campaignId:camp.id};
  } catch(e){await close();throw e;}
}
