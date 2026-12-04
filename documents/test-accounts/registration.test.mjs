import test from 'node:test';
import assert from 'node:assert/strict';
import {buildRegistration,registerAccount,resendRegistration,registrationErrorMessage,CONFIRMATION_MESSAGE} from '../../src/lib/registration.js';
const origin='http://localhost:5173';
const pid='11111111-1111-4111-8111-111111111111';
const sid='22222222-2222-4222-8222-222222222222';
const password='A synthetic passphrase';
const photo={role:'photographer',firstName:' Jane ',lastName:' Doe ',businessName:' Studio ',email:' JANE@example.invalid ',password,confirm:password};
const client={...photo,role:'client',photographerId:pid,serviceId:sid};
test('photographer request allowlists metadata and normalizes details',()=>{
 const r=buildRegistration({...photo,plan:'paid',user_id:pid},origin);
 assert.deepEqual(r.credentials.options.data,{signup_type:'photographer',first_name:'Jane',last_name:'Doe',business_name:'Studio'});
 assert.equal(r.credentials.email,'jane@example.invalid');
 assert.equal(r.credentials.password,password);
 assert.equal(r.credentials.options.emailRedirectTo,origin+'/photographer');
});
test('client request retains booking context without extra metadata',()=>{
 const r=buildRegistration(client,origin);
 assert.deepEqual(r.credentials.options.data,{signup_type:'client',first_name:'Jane',last_name:'Doe',photographer_id:pid});
 assert.equal(r.destination,'/client/bookings/new?photographer='+pid+'&service='+sid);
});
test('unsafe service value omitted',()=>assert.equal(buildRegistration({...client,serviceId:'https://evil.invalid'},origin).destination,'/client/bookings/new?photographer='+pid));
for(const [label,patch] of [
 ['role',{role:'admin'}],['first name',{firstName:' '}],['last name',{lastName:'a'.repeat(101)}],
 ['control character',{firstName:'a\nb'}],['business',{businessName:''}],['email',{email:'invalid'}],
 ['short password',{password:'short',confirm:'short'}],['oversize password',{password:'é'.repeat(37),confirm:'é'.repeat(37)}],
 ['mismatch',{confirm:'different'}],['photographer',{role:'client',photographerId:'invalid'}]
])test('invalid '+label+' rejected before Auth call',async()=>{
 let called=false;
 await assert.rejects(registerAccount({signUp(){called=true;}},{...photo,...patch},origin));
 assert.equal(called,false);
});
test('session-free signup uses confirmation flow',async()=>{
 const r=await registerAccount({signUp:async()=>({data:{session:null},error:null})},photo,origin);
 assert.equal(r.confirmationRequired,true);
 assert.equal(r.email,'jane@example.invalid');
});
test('session response uses internal destination',async()=>{
 const r=await registerAccount({signUp:async()=>({data:{session:{}},error:null})},photo,origin);
 assert.equal(r.confirmationRequired,false);
 assert.equal(r.destination,'/photographer');
});
test('duplicate account gives same confirmation result',async()=>{
 const a=await registerAccount({signUp:async()=>({data:{session:null},error:null})},photo,origin);
 const b=await registerAccount({signUp:async()=>({error:{code:'user_already_exists',message:'private'}})},photo,origin);
 assert.deepEqual(a,b);
});
test('provider error sanitized',async()=>{
 await assert.rejects(registerAccount({signUp:async()=>({error:{code:'unexpected',message:'PRIVATE'}})},photo,origin),e=>!e.message.includes('PRIVATE'));
});
test('transport failure sanitized',async()=>{
 await assert.rejects(registerAccount({signUp:async()=>{throw Error('PRIVATE');}},photo,origin),e=>!e.message.includes('PRIVATE'));
});
test('weak password and rate limit messages',()=>{
 assert.match(registrationErrorMessage({code:'weak_password'}),/stronger/);
 assert.match(registrationErrorMessage({code:'over_email_send_rate_limit'}),/Too many/);
});
test('resend uses captured signup destination',async()=>{
 const auth={resend:async request=>{
  assert.deepEqual(request,{type:'signup',email:'jane@example.invalid',options:{emailRedirectTo:origin+'/photographer'}});
  return {error:null};
 }};
 assert.equal(await resendRegistration(auth,photo.email,origin,'photographer'),CONFIRMATION_MESSAGE);
});
test('resend missing account has generic response',async()=>{
 assert.equal(await resendRegistration({resend:async()=>({error:{code:'user_not_found'}})},photo.email,origin,'photographer'),CONFIRMATION_MESSAGE);
});
test('resend rate limit handled safely',async()=>{
 await assert.rejects(resendRegistration({resend:async()=>({error:{code:'over_email_send_rate_limit'}})},photo.email,origin,'photographer'),/Too many/);
});
test('resend rejects invalid role before network',async()=>{
 await assert.rejects(resendRegistration({resend:()=>assert.fail('Unexpected call')},photo.email,origin,'https://evil.invalid'));
});
