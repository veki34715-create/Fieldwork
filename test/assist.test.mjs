import {test} from 'node:test';
import assert from 'node:assert/strict';
import {draftCampaign,templateDraft} from '../server/assist.mjs';
import {scoreLead} from '../server/score.mjs';

test('drafts usable English copy offline with an honest mode label', () => {
  const d=templateDraft({business:'Studio Line',offer:'Website design and care plans',region:'Croatia'});
  assert.equal(d.aiMode,'template');
  assert.match(d.headline,/Studio Line/);
  assert.deepEqual(d.services,['Website design','care plans']);
  assert.deepEqual(templateDraft({offer:'We install and service residential heat pumps in Bristol for homeowners.'}).services,['install and service residential heat pumps']);
});
test('uses structured local model output when configured; falls back on invalid output', async () => {
  const prev=[process.env.FIELDWORK_AI_MODEL,process.env.FIELDWORK_AI_URL];
  process.env.FIELDWORK_AI_MODEL='fixture';
  process.env.FIELDWORK_AI_URL='http://127.0.0.1:11434';
  try {
    let calls=0;
    const d=await draftCampaign({business:'Studio',offer:'Website design'}, {fetchImpl: async (u,opts)=>{
      calls++;
      assert.equal(String(u),'http://127.0.0.1:11434/api/chat');
      assert.ok(JSON.parse(opts.body).format.properties.questions);
      return Response.json({message:{content:JSON.stringify({headline:'A better site starts here',description:'Ask us about building a new website.',cta:'Ask us',services:['Website design'],questions:[{label:'Do you have a website?',options:['Yes','No']}]})}});
    }});
    assert.equal(calls,1);
    assert.equal(d.aiMode,'local-ai');
    assert.equal(d.questions[0].id,'q1');
    assert.equal((await draftCampaign({offer:'Design'}, {fetchImpl: async()=>Response.json({message:{content:'{}'}})})).aiMode,'template');
    process.env.FIELDWORK_AI_URL='https://invalid.example';
    assert.equal((await draftCampaign({offer:'Design'}, {fetchImpl: async()=>{calls++;}})).aiMode,'template');
    assert.equal(calls,1);
  } finally {
    for(const [k,v] of [['FIELDWORK_AI_MODEL',prev[0]],['FIELDWORK_AI_URL',prev[1]]]) v===undefined ? delete process.env[k] : process.env[k]=v;
  }
});
test('priority is explainable and does not change with personal details',()=>{
  const campaign={services:['Design'],questions:[{id:'q1',options:['Yes','No']}]};
  const lead={service:'Design',timeline:'this-week',budget:'€300',message:'We need a new booking page and a service gallery for the site.',answers:{q1:'Yes'}};
  const rated=scoreLead(lead,campaign);
  assert.equal(rated.score,100);
  assert.equal(rated.reasons.length,5);
  assert.deepEqual(scoreLead({...lead,name:'Another person',email:'fake@example.com'},campaign),rated);
});
