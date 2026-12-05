import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import worker,{createScheduledHandler} from '../workers/storage-reconciliation.js';
const config=JSON.parse(readFileSync(new URL('../wrangler.reconciliation.jsonc',import.meta.url),'utf8'));
const expectedRow={role:'lensflow_v2_reconciliation_worker',database:'postgres',can_claim:true,can_finish:true,can_status:true};
function fixture(row=expectedRow){
 const events=[],logs=[];
 const client={connect:async()=>events.push('connect'),query:async(sql)=>{assert.match(sql,/^select current_user/);events.push('identity query');return {rows:[row]};},end:async()=>events.push('close')};
 const bucket=name=>({head:async()=>{events.push(name+' head');return null;},delete:async()=>assert.fail('diagnostic must not delete')});
 const env={...config.vars,RECONCILIATION_DB:{connectionString:'postgresql://test:test@invalid/test'},PRIVATE_MEDIA:bucket('private'),PUBLIC_MEDIA:bucket('public')};
 return {env,events,logs,run:createScheduledHandler({createClient:()=>client,log:v=>logs.push(v)})};
}
test('deployment configuration is scheduled-only and cleanup disabled',()=>{
 assert.equal(worker.fetch,undefined);
 assert.equal(config.workers_dev,false);
 assert.equal(config.preview_urls,false);
 assert.deepEqual(config.routes,[]);
 assert.deepEqual(config.triggers.crons,[]);
 assert.equal(config.vars.RECONCILIATION_ENABLED,'false');
 assert.equal(config.vars.RECONCILIATION_DIAGNOSTIC,'true');
});
test('diagnostic checks database identity and both R2 bindings without mutation',async()=>{
 const f=fixture();
 await f.run(null,f.env);
 assert.deepEqual(f.events,['connect','identity query','private head','public head','close']);
 assert.deepEqual(f.logs,[{reconciliation_diagnostic:{database:'ok',role:'ok',private_media:'ok',public_media:'ok',cleanup_enabled:false}}]);
});
test('wrong database role and conflicting modes fail closed',async()=>{
 const f=fixture({...expectedRow,role:'postgres'});
 await assert.rejects(f.run(null,f.env),/DIAGNOSTIC_DATABASE_MISMATCH/);
 assert.deepEqual(f.events,['connect','identity query','close']);
 const g=fixture();g.env.RECONCILIATION_ENABLED='true';
 await assert.rejects(g.run(null,g.env),/CONFLICTING_RECONCILIATION_MODES/);
 assert.deepEqual(g.events,[]);
});

test('database close failure is sanitized and fails the invocation',async()=>{
 const f=fixture();
 const logs=[];
 const run=createScheduledHandler({createClient:()=>({
  connect:async()=>{},
  query:async()=>({rows:[expectedRow]}),
  end:async()=>{throw Error('private driver detail');}
 }),log:value=>logs.push(value)});
 await assert.rejects(run(null,f.env),error=>error.message==='DATABASE_CONNECTION_CLOSE_FAILED'&&error.cause===undefined);
 assert.equal(logs.at(-1).reconciliation_error,'DATABASE_CONNECTION_CLOSE_FAILED');
 assert.ok(!JSON.stringify(logs).includes('private driver detail'));
});
test('primary sanitized failure survives a simultaneous database close failure',async()=>{
 const f=fixture(),logs=[];
 let closed=false;
 const run=createScheduledHandler({createClient:()=>({
  connect:async()=>{throw Error('private connection detail');},
  end:async()=>{closed=true;throw Error('private close detail');}
 }),log:value=>logs.push(value)});
 await assert.rejects(run(null,f.env),error=>error.message==='RECONCILIATION_DIAGNOSTIC_FAILED'&&error.cause===undefined);
 assert.equal(closed,true);
 assert.deepEqual(logs,[{reconciliation_error:'RECONCILIATION_DIAGNOSTIC_FAILED'},{reconciliation_error:'DATABASE_CONNECTION_CLOSE_FAILED'}]);
});
