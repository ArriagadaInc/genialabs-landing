import test from 'node:test';
import assert from 'node:assert/strict';
import { handleSession, SYSTEM_INSTRUCTION } from '../netlify/functions/voice-session.mjs';
import { CONSENT_VERSION } from '../netlify/lib/voice-store.mjs';
import { encodePCM16, decodePCM16 } from '../public/assets/js/voice-audio.mjs';
const env = { VOICE_ENABLED:'true', GEMINI_API_KEY:'test-private-key', SUPABASE_URL:'https://exampleproject.supabase.co', SUPABASE_SECRET_KEY:'test-server-secret' };
const request = (body = {consent:true,saveTranscript:true,consentVersion:CONSENT_VERSION}, origin = 'https://genialabs.cl') => new Request('https://genialabs.cl/.netlify/functions/voice-session',{ method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body) });
test('availability exposes no credentials and disabled mode makes no provider call',async()=>{
 const result = await handleSession(new Request('https://genialabs.cl/api'),{env});
 assert.deepEqual(await result.json(),{enabled:true,maxSeconds:180,storageAvailable:true,consentVersion:CONSENT_VERSION});
 assert.equal(result.headers.get('cache-control'),'no-store');
 assert.equal((await handleSession(request(),{env:{},fetchImpl:()=>assert.fail('called')})).status,503);
});
test('rejects foreign origins, missing consent and oversized payloads before provisioning',async()=>{
 const opts={env,fetchImpl:()=>assert.fail('called')};
 assert.equal((await handleSession(request({},'https://evil.example'),opts)).status,403);
 assert.equal((await handleSession(request({consent:false}),opts)).status,400);
 assert.equal((await handleSession(request({consent:true,padding:'x'.repeat(300)}),opts)).status,413);
});
test('issues single-use token with locked instructions and bounded lifetime',async()=>{
 const now=Date.parse('2026-10-09T12:00:00Z');
 const result=await handleSession(request(),{env,now:()=>now,fetchImpl:async(url,options)=>{
  if (url.startsWith(env.SUPABASE_URL)) return Response.json([{id:'test'}]);
  assert.equal(url,'https://generativelanguage.googleapis.com/v1beta/auth_tokens');
  assert.equal(options.headers['x-goog-api-key'],env.GEMINI_API_KEY);
  const body=JSON.parse(options.body);
  assert.equal(body.uses,1);
  assert.equal(Date.parse(body.expireTime)-now,180000);
  assert.equal(Date.parse(body.newSessionExpireTime)-now,60000);
  assert.equal(body.bidiGenerateContentSetup.systemInstruction.parts[0].text,SYSTEM_INSTRUCTION);
  assert.deepEqual(body.bidiGenerateContentSetup.generationConfig.responseModalities,['AUDIO']);
  assert.equal(body.bidiGenerateContentSetup.model,'models/gemini-3.8-live');
  return Response.json({name:'auth_tokens/test'});
 }});
 const data=await result.json(); assert.equal(data.token,'auth_tokens/test');
 assert.ok(!JSON.stringify(data).includes(env.GEMINI_API_KEY));
});
test('provider failures are sanitized and invalid tokens never reach client',async()=>{
 for(const fetchImpl of [async()=>new Response('secret',{status:500}),async()=>{throw Error('secret')},async()=>Response.json({name:'bad'})]){
  const result=await handleSession(request(),{env,fetchImpl}); assert.equal(result.status,503); assert.ok(!(await result.text()).includes('secret'));
 }
 assert.equal((await handleSession(request(),{env,fetchImpl:async()=>new Response('',{status:429})})).status,429);
});
test('GPT-Live requires its own consent context and creates a WebRTC session after storage', async () => {
 const liveEnv = { ...env, VOICE_PROVIDER: 'openai', OPENAI_API_KEY: 'live-server-secret' };
 const availability = await handleSession(new Request('https://genialabs.cl/api'), { env: liveEnv });
 assert.equal((await availability.json()).provider, 'openai');
 assert.equal((await handleSession(request(), { env: liveEnv, fetchImpl: () => assert.fail('called') })).status, 400);
 const seen = [];
 const result = await handleSession(request({
  consent: true, saveTranscript: true, consentVersion: CONSENT_VERSION, provider: 'openai', sdp: 'v=0\r\n',
 }), { env: liveEnv, fetchImpl: async (url, options) => {
  seen.push(url);
  if (url.startsWith(env.SUPABASE_URL)) return Response.json([{ id: 'test' }]);
  assert.equal(options.headers.Authorization, 'Bearer live-server-secret');
  const body = JSON.parse(options.body);
  assert.equal(body.session.model, 'gpt-live-1.1');
  assert.equal(body.session.audio.output.voice, 'marin');
  assert.equal(body.session.store, false);
  assert.ok(body.session.instructions.startsWith(SYSTEM_INSTRUCTION));
  assert.deepEqual(body.transport, { type: 'webrtc', sdp: 'v=0\r\n' });
  return Response.json({ transport: { type: 'webrtc', sdp: 'v=0\r\n' } }, { status: 201 });
 } });
 assert.equal(result.status, 200);
 assert.ok(seen[0].startsWith(env.SUPABASE_URL));
 assert.equal(seen[1], 'https://api.openai.com/v1/live/sessions');
 const session = await result.json();
 assert.equal(session.provider, 'openai');
 assert.ok(session.log.token);
 assert.ok(!JSON.stringify(session).includes(liveEnv.OPENAI_API_KEY));
});
test('private OpenAI preview is password protected and leaves the public provider unchanged', async () => {
 const privateEnv = { ...env, OPENAI_API_KEY: 'server-secret', DASHBOARD_PASSWORD: 'a-private-password-at-least-20' };
 const visit = headers => new Request('https://genialabs.cl/api?preview=openai', { headers });
 assert.equal((await handleSession(visit(), { env: privateEnv })).status, 401);
 assert.equal((await handleSession(visit({ Authorization: 'Bearer incorrect' }), { env: privateEnv })).status, 401);
 const status = await handleSession(visit({ Authorization: 'Bearer ' + privateEnv.DASHBOARD_PASSWORD }), { env: privateEnv });
 assert.equal((await status.json()).provider, 'openai');
 const publicStatus = await handleSession(new Request('https://genialabs.cl/api'), { env: privateEnv });
 assert.equal((await publicStatus.json()).provider, undefined);
});
test('PCM conversion clips and uses little endian signed 16-bit samples',()=>{
 const bytes=encodePCM16(new Float32Array([-2,-1,0,0.5,1,2]));
 const view=new DataView(bytes.buffer); assert.equal(view.getInt16(0,true),-32768); assert.equal(view.getInt16(8,true),32767);
 const result=decodePCM16(bytes); assert.equal(result[0],-1); assert.ok(Math.abs(result[3]-.5)<.0001); assert.ok(result[5]<=1);
});
