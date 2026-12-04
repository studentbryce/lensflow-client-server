import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequireAuth } from '../src/middleware/applicationSessionAuth.js';

const user={id:'user-a'};
const valid={data:{user},error:null};
async function run({header='Bearer token-a',auth=valid,session={data:true,error:null}}={}){
 const req={get:()=>header};
 const calls=[];
 const res={statusCode:null,body:null,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}};
 const middleware=createRequireAuth({
  getUser:async token=>{calls.push(['auth',token]);if(auth instanceof Error)throw auth;return auth;},
  checkSession:async token=>{calls.push(['rpc',token]);if(session instanceof Error)throw session;return session;},
 });
 await middleware(req,res,()=>calls.push(['next']));
 return {req,res,calls};
}
function reject(result,status,code){
 assert.equal(result.res.statusCode,status);
 assert.equal(result.res.body.success,false);
 assert.equal(result.res.body.error.code,code);
 assert.equal(result.req.user,undefined);
 assert.equal(result.req.accessToken,undefined);
 assert.ok(!result.calls.some(c=>c[0]==='next'));
 assert.ok(!JSON.stringify(result.res.body).includes('private-detail'));
}
for(const header of ['', 'Basic abc','Bearer','Bearer two tokens']){
 test('rejects header '+JSON.stringify(header),async()=>{const r=await run({header});reject(r,401,'UNAUTHORIZED');assert.equal(r.calls.length,0);});
}
test('valid session passes both checks with identical token',async()=>{const r=await run();assert.deepEqual(r.calls,[['auth','token-a'],['rpc','token-a'],['next']]);assert.equal(r.req.user,user);assert.equal(r.req.accessToken,'token-a');});
for(const status of [400,401,403,429,500,503,0]){
 test('Auth error '+status,async()=>{const r=await run({auth:{error:{status,message:'private-detail'}}});const invalid=[400,401,403].includes(status);reject(r,invalid?401:503,invalid?'UNAUTHORIZED':'AUTH_SERVICE_UNAVAILABLE');assert.equal(r.calls.length,1);});
}
test('missing user denied',async()=>{const r=await run({auth:{data:{user:null}}});reject(r,401,'UNAUTHORIZED');assert.equal(r.calls.length,1);});
test('Auth exception fails closed',async()=>reject(await run({auth:new Error('private-detail')}),503,'AUTH_SERVICE_UNAVAILABLE'));
test('false session denied',async()=>reject(await run({session:{data:false,error:null}}),403,'APPLICATION_SESSION_REQUIRED'));
test('RPC expired JWT denied',async()=>reject(await run({session:{status:401,error:{message:'private-detail'}}}),401,'UNAUTHORIZED'));
for(const status of [403,404,429,500,503,0]){
 test('RPC failure '+status,async()=>reject(await run({session:{status,error:{message:'private-detail'}}}),503,'AUTH_SERVICE_UNAVAILABLE'));
}
for(const data of [null,undefined,'true',1,[],{}]){
 test('unexpected RPC data '+JSON.stringify(data),async()=>reject(await run({session:{data,error:null}}),503,'AUTH_SERVICE_UNAVAILABLE'));
}
test('RPC exception fails closed',async()=>reject(await run({session:new Error('private-detail')}),503,'AUTH_SERVICE_UNAVAILABLE'));
test('RPC error takes precedence over true data',async()=>reject(await run({session:{data:true,error:{message:'private-detail'},status:500}}),503,'AUTH_SERVICE_UNAVAILABLE'));
test('concurrent requests preserve token identity',async()=>{
 const [a,b]=await Promise.all([run({header:'Bearer a',auth:{data:{user:{id:'a'}}}}),run({header:'Bearer b',auth:{data:{user:{id:'b'}}}})]);
 assert.equal(a.req.user.id,'a');assert.equal(b.req.user.id,'b');assert.deepEqual(a.calls,[['auth','a'],['rpc','a'],['next']]);assert.deepEqual(b.calls,[['auth','b'],['rpc','b'],['next']]);
});
