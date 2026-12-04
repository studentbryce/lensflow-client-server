import test from 'node:test';
import assert from 'node:assert/strict';
import {createRecoveryStore,sessionId} from '../../src/context/recoverySession.js';
import {createReadinessCoordinator} from '../../src/context/accountReadiness.js';
import {passwordValidationError} from '../../src/lib/passwordPolicy.js';

const session=(userId,id,version=1)=>({user:{id:userId},access_token:'header.'+Buffer.from(JSON.stringify({session_id:id,v:version})).toString('base64url')+'.signature'});
const A=session('a','session-a');
const REFRESH=session('a','session-a',2);
const NEW=session('a','session-new');
const B=session('b','session-b');
function memory(){
 const values=new Map();
 return {values,getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
}
function harness(storage){
 let state,seq=0;
 const jobs=new Map();
 const coordinator=createReadinessCoordinator({
  recoveryStore:createRecoveryStore(storage),
  publish:next=>{state=next;},
  schedule:fn=>{jobs.set(++seq,fn);return seq;},
  cancel:id=>jobs.delete(id),
  provision:async s=>({user_id:s.user.id,role:'client'}),
 });
 return {coordinator,jobs,get state(){return state;},accept:(event,s)=>coordinator.accept(event,s),
  async run(){const [id,fn]=jobs.entries().next().value;jobs.delete(id);await fn();}};
}

test('session identifier correlates refreshed tokens',()=>{assert.equal(sessionId(A),'session-a');assert.equal(sessionId(REFRESH),sessionId(A));});
test('missing and malformed session claims are rejected',()=>{for(const s of [null,{}, {access_token:'bad'},session('a',null),session('a',12),session('a','')])assert.equal(sessionId(s),null);});
test('marker stores only session and user identifiers',()=>{const storage=memory();createRecoveryStore(storage).remember(A);assert.deepEqual(JSON.parse([...storage.values.values()][0]),{sessionId:'session-a',userId:'a'});});
test('marker survives store recreation and token refresh',()=>{const storage=memory();createRecoveryStore(storage).remember(A);assert.equal(createRecoveryStore(storage).matches(REFRESH),true);});
test('marker does not authorize another user or session',()=>{const store=createRecoveryStore(memory());store.remember(A);assert.equal(store.matches(NEW),false);assert.equal(store.matches(B),false);assert.equal(store.matches(session('b','session-a')),false);});
test('clearing an unrelated session preserves the marker',()=>{const store=createRecoveryStore(memory());store.remember(A);store.clear(B);store.clear(NEW);assert.ok(store.matches(A));});
test('clearing a matching refreshed session removes the marker',()=>{const store=createRecoveryStore(memory());store.remember(A);store.clear(REFRESH);assert.equal(store.matches(A),false);});
test('malformed storage is not interpreted as recovery evidence',()=>{const store=createRecoveryStore({getItem:()=>'{bad json'});assert.equal(store.matches(A),false);});
test('storage exceptions do not crash authentication',()=>{const fail=()=>{throw Error('blocked');};const store=createRecoveryStore({getItem:fail,setItem:fail,removeItem:fail});assert.doesNotThrow(()=>store.remember(A));assert.equal(store.matches(A),false);assert.doesNotThrow(()=>store.clear(A));});
test('recovery event suppresses normal provisioning',()=>{const h=harness(memory());h.accept('PASSWORD_RECOVERY',A);assert.equal(h.state.status,'recovery');assert.equal(h.state.profile,null);assert.equal(h.jobs.size,0);});
test('refresh restores recovery before scheduling provisioning',()=>{const storage=memory();const first=harness(storage);first.accept('PASSWORD_RECOVERY',A);first.coordinator.dispose();const next=harness(storage);next.accept('INITIAL_SESSION',REFRESH);assert.equal(next.state.status,'recovery');assert.equal(next.jobs.size,0);});
test('ordinary initial session does not inherit another recovery marker',async()=>{const storage=memory();createRecoveryStore(storage).remember(A);const h=harness(storage);h.accept('INITIAL_SESSION',B);await h.run();assert.equal(h.state.status,'ready');assert.equal(h.state.profile.user_id,'b');});
test('same-user new session is independently provisioned',async()=>{const h=harness(memory());h.accept('PASSWORD_RECOVERY',A);h.accept('SIGNED_IN',NEW);assert.equal(h.state.status,'provisioning');await h.run();assert.equal(h.state.status,'ready');});
test('recovery restriction survives USER_UPDATED and TOKEN_REFRESHED',()=>{const h=harness(memory());h.accept('PASSWORD_RECOVERY',A);h.accept('USER_UPDATED',A);h.accept('TOKEN_REFRESHED',REFRESH);assert.equal(h.state.status,'recovery');assert.equal(h.jobs.size,0);});
test('account setup retry cannot bypass recovery restriction',()=>{const h=harness(memory());h.accept('PASSWORD_RECOVERY',A);h.coordinator.retry();assert.equal(h.state.status,'recovery');assert.equal(h.jobs.size,0);});
test('successful sign-out event clears matching recovery marker',()=>{const storage=memory();const h=harness(storage);h.accept('PASSWORD_RECOVERY',A);h.accept('SIGNED_OUT',null);assert.equal(h.state.status,'signed_out');assert.equal(createRecoveryStore(storage).matches(A),false);});
test('recovery remains restricted in memory when storage is unavailable',()=>{const fail=()=>{throw Error('blocked');};const h=harness({getItem:fail,setItem:fail,removeItem:fail});h.accept('PASSWORD_RECOVERY',A);h.accept('TOKEN_REFRESHED',REFRESH);assert.equal(h.state.status,'recovery');assert.equal(h.jobs.size,0);});
test('password minimum uses Unicode characters',()=>{assert.match(passwordValidationError('a'.repeat(11)),/12/);assert.equal(passwordValidationError('a'.repeat(12)),null);assert.equal(passwordValidationError('😀'.repeat(12)),null);});
test('password maximum enforces UTF-8 byte boundary',()=>{assert.equal(passwordValidationError('😀'.repeat(18)),null);assert.match(passwordValidationError('😀'.repeat(19)),/72/);assert.equal(passwordValidationError('a'.repeat(72)),null);assert.match(passwordValidationError('a'.repeat(73)),/72/);});
test('password comparison preserves whitespace and rejects mismatches',()=>{const p='  abcdefghijkl  ';assert.equal(passwordValidationError(p,p),null);assert.match(passwordValidationError(p,p.trim()),/match/);});
