import {test} from 'node:test';
import assert from 'node:assert/strict';
import {gmailSendFixture} from './gmail-send-fixture.mjs';
import {clientFor} from './fixture.mjs';

const providers={searchKey:'fixture-brave-only-secret',aiKey:'fixture-claude-only-secret',model:'claude-fixture-model'};

async function prepare(f){
  const settings=await f.post('/api/research/settings',providers);
  assert.deepEqual(settings.value,{search:true,ai:true,model:'claude-fixture-model'});
  const another=clientFor(f.base);
  await another('/api/session');
  assert.deepEqual((await another('/api/research/settings')).value,{search:false,ai:false,model:''});
  const found=await f.post('/api/discover',{campaignId:f.campaignId});
  assert.equal(found.status,200);
  assert.doesNotMatch(JSON.stringify(found.value),/fixture-brave-only-secret|fixture-claude-only-secret/);
  const {searchId,prospects}=found.value;
  assert.equal(found.value.ranking,'ai');
  assert.equal(prospects.length,2);
  assert.equal(prospects[0].publishedInbox,'info@north-roof.example.org');
  assert.equal(f.remote.searches.length,10);
  assert.equal(f.remote.searches.filter(p=>p==='1').length,5);
  const select={campaignId:f.campaignId,searchId,index:0};
  assert.equal((await another('/api/research/draft',{method:'POST',body:select})).status,409);
  assert.equal((await f.post('/api/research/draft',{...select,index:200})).status,409);
  const result=await f.post('/api/research/draft',select);
  assert.equal(result.status,200);
  assert.equal(f.remote.drafts.length,1);
  assert.match(result.value.draft.body,/Madrid/);
  return {...select,...result.value.draft,to:prospects[0].publishedInbox,permission:true};
}

test('BYOK research pages across the public index, drafts with evidence and sends only the approved message',async()=>{
  const f=await gmailSendFixture();
  try{
    const data=await prepare(f);
    assert.equal(f.remote.sent.length,0);
    assert.equal((await f.post('/api/research/review',{...data,permission:false})).status,400);
    assert.equal((await f.post('/api/research/review',{...data,to:'unrelated@example.com'})).status,400);
    const edited={...data,subject:'A site idea for North Roof',body:'Hi, I saw you offer roofing installation in Madrid.'};
    const prepared=await f.post('/api/research/review',edited);
    assert.equal(prepared.status,200);
    const {approval,preview}=prepared.value;
    assert.deepEqual(preview,{from:'inquiries@example.test',to:edited.to,subject:edited.subject,body:edited.body});
    assert.equal(f.remote.sent.length,0);
    assert.equal((await f.post('/api/research/send',{approval,body:'Overwrite body'})).status,400);
    assert.equal((await f.owner('/api/research/send',{method:'POST',origin:'https://unsafe.example.com',body:{approval}})).status,403);
    const replay=await Promise.all([f.post('/api/research/send',{approval}),f.post('/api/research/send',{approval})]);
    assert.deepEqual(replay.map(x=>x.status).sort(),[200,409]);
    assert.equal(f.remote.sent.length,1);
    assert.equal(f.remote.sent[0].threadId,undefined);
    const [heads,body]=Buffer.from(f.remote.sent[0].raw,'base64url').toString('utf8').split('\r\n\r\n');
    assert.match(heads,/To: info@north-roof\.example\.org/);
    assert.doesNotMatch(heads,/\r\n(?:Cc|Bcc|In-Reply-To):/i);
    assert.equal(Buffer.from(body,'base64').toString(),edited.body);
    assert.equal((await f.post('/api/research/review',data)).status,409);
    assert.equal((await f.post('/api/research/disconnect',{})).status,200);
    assert.equal((await f.owner('/api/research/settings')).value.ai,false);
  }finally{await f.close();}
});

test('Ambiguous outreach is not retried or approved again',async()=>{
  const f=await gmailSendFixture();
  try{
    const data=await prepare(f);
    const {approval}=(await f.post('/api/research/review',data)).value;
    f.remote.uncertain=true;
    const run=await f.post('/api/research/send',{approval});
    assert.equal(run.status,502);
    assert.match(run.value.error,/Check Gmail Sent/);
    assert.equal((await f.post('/api/research/review',data)).status,409);
    assert.equal(f.remote.sent.length,1);
  }finally{await f.close();}
});
