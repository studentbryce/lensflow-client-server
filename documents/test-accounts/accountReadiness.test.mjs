import test from 'node:test';
import assert from 'node:assert/strict';
import {createReadinessCoordinator} from '../../src/context/accountReadiness.js';
const session=(id,sid='s1',version=1)=>({user:{id},access_token:'header.'+Buffer.from(JSON.stringify({session_id:sid,v:version})).toString('base64url')+'.signature'});
const A=session('a'), B=session('b','s2'), REFRESH=session('a','s1',2), NEW=session('a','s3');
const profile=(s,role='client')=>({user_id:s.user.id,role});
function harness(){
 let state,seq=0;
 const jobs=new Map(),calls=[];
 const coordinator=createReadinessCoordinator({
  publish:next=>{state=next;},
  schedule:fn=>{jobs.set(++seq,fn);return seq;},
  cancel:id=>jobs.delete(id),
  provision:(s,signal)=>new Promise((resolve,reject)=>calls.push({s,signal,resolve,reject})),
 });
 return {coordinator,calls,jobs,get state(){return state;},start(event='INITIAL_SESSION',s=A){coordinator.accept(event,s);},run(){const [id,fn]=jobs.entries().next().value;jobs.delete(id);return fn();}};
}
async function ready(h,s=A){h.start('INITIAL_SESSION',s);const done=h.run();h.calls.at(-1).resolve(profile(s));await done;}
test('initial signed-out state does not provision',()=>{const h=harness();h.start('INITIAL_SESSION',null);assert.equal(h.state.status,'signed_out');assert.equal(h.jobs.size,0);});
test('initial session waits for verified account',async()=>{const h=harness();h.start();assert.equal(h.state.status,'provisioning');assert.equal(h.state.profile,null);const done=h.run();h.calls[0].resolve(profile(A));await done;assert.equal(h.state.status,'ready');});
test('duplicate initial and signed-in events queue one request',async()=>{const h=harness();h.start();h.start('SIGNED_IN');assert.equal(h.jobs.size,1);const done=h.run();h.start('SIGNED_IN');assert.equal(h.jobs.size,0);h.calls[0].resolve(profile(A));await done;assert.equal(h.calls.length,1);});
test('ready token refresh preserves profile without provisioning',async()=>{const h=harness();await ready(h);h.start('TOKEN_REFRESHED',REFRESH);assert.equal(h.state.status,'ready');assert.equal(h.state.session,REFRESH);assert.equal(h.jobs.size,0);});
test('same user new session requires verification',async()=>{const h=harness();await ready(h);h.start('SIGNED_IN',NEW);assert.equal(h.state.status,'provisioning');assert.equal(h.state.profile,null);assert.equal(h.jobs.size,1);});
test('refresh during pending provisioning cancels old request',async()=>{const h=harness();h.start();const first=h.run();h.start('TOKEN_REFRESHED',REFRESH);assert.equal(h.calls[0].signal.aborted,true);const next=h.run();h.calls[0].resolve(profile(A));await first;assert.equal(h.state.status,'provisioning');h.calls[1].resolve(profile(REFRESH));await next;assert.equal(h.state.status,'ready');assert.equal(h.state.session,REFRESH);});
test('logout cancels queued work',()=>{const h=harness();h.start();h.start('SIGNED_OUT',null);assert.equal(h.jobs.size,0);assert.equal(h.state.profile,null);assert.equal(h.state.status,'signed_out');});
test('logout invalidates late successful response',async()=>{const h=harness();h.start();const done=h.run();h.start('SIGNED_OUT',null);assert.ok(h.calls[0].signal.aborted);h.calls[0].resolve(profile(A));await done;assert.equal(h.state.status,'signed_out');assert.equal(h.state.profile,null);});
test('account switch invalidates late response',async()=>{const h=harness();h.start();const first=h.run();h.start('SIGNED_IN',B);const second=h.run();h.calls[1].resolve(profile(B,'photographer'));await second;h.calls[0].resolve(profile(A));await first;assert.equal(h.state.profile.user_id,'b');});
test('account switch ignores stale failure',async()=>{const h=harness();h.start();const first=h.run();h.start('SIGNED_IN',B);const second=h.run();h.calls[1].resolve(profile(B));await second;h.calls[0].reject(Error('late'));await first;assert.equal(h.state.status,'ready');assert.equal(h.state.profile.user_id,'b');});
test('foreign profile fails closed',async()=>{const h=harness();h.start();const done=h.run();h.calls[0].resolve(profile(B));await done;assert.equal(h.state.status,'unavailable');assert.equal(h.state.profile,null);});
test('invalid role fails closed',async()=>{const h=harness();h.start();const done=h.run();h.calls[0].resolve(profile(A,'admin'));await done;assert.equal(h.state.status,'unavailable');});
for(const [error,status] of [[{code:'ACCOUNT_SETUP_REQUIRED'},'setup_required'],[{code:'PHOTOGRAPHER_UNAVAILABLE'},'setup_required'],[{code:'ACCOUNT_VERIFICATION_REQUIRED'},'verification_required'],[{status:401},'session_invalid'],[{status:503},'unavailable']]){
 test('structured failure '+(error.code??error.status),async()=>{const h=harness();h.start();const done=h.run();h.calls[0].reject(error);await done;assert.equal(h.state.status,status);assert.equal(h.state.profile,null);});
}
test('explicit retry succeeds after outage',async()=>{const h=harness();h.start();const first=h.run();h.calls[0].reject(Error('offline'));await first;h.coordinator.retry();const next=h.run();h.calls[1].resolve(profile(A));await next;assert.equal(h.state.status,'ready');});
test('invalid session retries with refreshed access token',async()=>{const h=harness();h.start();const first=h.run();h.calls[0].reject({status:401});await first;h.start('TOKEN_REFRESHED',REFRESH);const next=h.run();h.calls[1].resolve(profile(A));await next;assert.equal(h.state.status,'ready');});
test('recovery event never provisions and survives same-user refresh',()=>{const h=harness();h.start('PASSWORD_RECOVERY');h.start('TOKEN_REFRESHED',REFRESH);assert.equal(h.state.status,'recovery');assert.equal(h.jobs.size,0);assert.equal(h.state.profile,null);});
test('recovery cancels pending provisioning',async()=>{const h=harness();h.start();const done=h.run();h.start('PASSWORD_RECOVERY',A);h.calls[0].resolve(profile(A));await done;assert.equal(h.state.status,'recovery');assert.equal(h.state.profile,null);});
test('disposed coordinator ignores old result and future events',async()=>{const h=harness();h.start();const done=h.run();h.coordinator.dispose();h.calls[0].resolve(profile(A));await done;h.start('SIGNED_IN',B);assert.equal(h.state.status,'provisioning');assert.equal(h.jobs.size,0);assert.ok(h.calls[0].signal.aborted);});
