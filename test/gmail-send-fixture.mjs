import { once } from 'node:events';
import assert from 'node:assert/strict';
import { createApp } from '../server/index.mjs';
import { createStore } from '../server/store.mjs';
import { createGmail } from '../server/gmail.mjs';
import { clientFor } from './fixture.mjs';

export async function gmailSendFixture() {
  const store=createStore();
  const remote={sent:[],changed:false,uncertain:false};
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
  const server=createApp({store,gmail}).listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const owner=clientFor(base);
  const close=async()=>{await new Promise(resolve=>server.close(resolve));store.close();};
  try {
    const post=(path,body)=>owner(path,{method:'POST',body});
    const made=await owner('/api/session');
    assert.equal(made.status,200);
    assert.equal(made.value.user.demo,false);
    const camp=store.newCampaign(made.value.user.id,{slug:'test-workspace'});
    store.newLead(camp.id,{email:'client@example.test',name:'Client',service:'Consultation',
      createdAt:new Date(Date.now()-10000).toISOString()});
    const connect=await post('/api/gmail/connect',{});
    const state=new URL(connect.value.url).searchParams.get('state');
    const callback=await owner('/api/gmail/callback?code=fixture&state='+encodeURIComponent(state));
    assert.equal(callback.headers.get('location'),'/app?gmail=connected');
    assert.equal((await post('/api/gmail/scan',{})).value.found,1);
    return {base,post,owner,close,remote};
  } catch(e){await close();throw e;}
}
