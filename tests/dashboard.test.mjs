import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleDashboard } from '../netlify/functions/dashboard.mjs';
const env = { DASHBOARD_PASSWORD: 'test-password-at-least-20-chars', SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_test' };
const request = (query='', password=env.DASHBOARD_PASSWORD) => new Request('https://genialabs.cl/.netlify/functions/dashboard'+query, {headers:{Authorization:`Bearer ${password}`}});
test('dashboard rejects unauthenticated access before querying Supabase', async()=>{
 const response=await handleDashboard(request('', 'wrong'),{env,fetchImpl:()=>{throw Error('must not fetch');}});
 assert.equal(response.status,401); assert.equal(response.headers.get('cache-control'),'no-store');
});
test('dashboard fails closed without a strong access password',async()=>{assert.equal((await handleDashboard(request(),{env:{...env,DASHBOARD_PASSWORD:''}})).status,503);});
test('dashboard limits query input and keeps transcripts out of list responses',async()=>{
 let queried; const response=await handleDashboard(request('?days=7&page=2'),{env,fetchImpl:async(url)=>{queried=new URL(url);return Response.json([]);}});
 assert.equal(response.status,200); assert.equal(queried.searchParams.get('offset'),'1000'); assert.equal(queried.searchParams.get('select').includes('transcript'),false);
 assert.equal((await handleDashboard(request('?id=invalid'),{env})).status,400);
 assert.equal((await handleDashboard(request('?days=0'),{env})).status,400);
});
test('dashboard loads a single full conversation and handles upstream failures',async()=>{
 const id='12345678-1234-1234-1234-123456789abc'; let queried;
 await handleDashboard(request('?id='+id),{env,fetchImpl:async(url)=>{queried=new URL(url);return Response.json([{id,transcript:[]}]);}});
 assert.equal(queried.searchParams.get('id'),'eq.'+id); assert.equal(queried.searchParams.get('select'),'*');
 const response=await handleDashboard(request(),{env,fetchImpl:async()=>new Response('secret detail',{status:500})});assert.equal(response.status,502);assert.equal((await response.text()).includes('secret detail'),false);
});
