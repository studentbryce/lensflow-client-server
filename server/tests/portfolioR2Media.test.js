import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePortfolioSource,portfolioSourceOptions,presentR2Portfolio} from '../src/services/portfolioR2MediaService.js';

const pid='11111111-1111-4111-8111-111111111111',gid='22222222-2222-4222-8222-222222222222',mid='33333333-3333-4333-8333-333333333333',other='44444444-4444-4444-8444-444444444444';
const row={photographer_id:pid,gallery_id:gid,media_id:mid,storage_path:pid+'/'+gid+'/source.png',storage_provider:'supabase',mime_type:'image/png',file_size:500,media_type:'image',file_name:'source.png'};
test('accepts bounded owned Supabase and verified R2 source records',()=>{
 assert.equal(validatePortfolioSource(row,pid,mid),row);
 const r2={...row,storage_provider:'r2',etag:'verified'};
 assert.equal(validatePortfolioSource(r2,pid,mid),r2);
});
test('rejects wrong tenant, source, provider, or nonoriginal paths',()=>{
 for(const changed of [{photographer_id:other},{media_id:other},{storage_provider:'external'},{storage_path:other+'/'+gid+'/source.png'},{storage_path:pid+'/'+gid+'/previews/source.webp'}])
  assert.throws(()=>validatePortfolioSource({...row,...changed},pid,mid),{code:'INVALID_SOURCE'});
});
test('rejects unsupported input type, invalid size and missing R2 verification',()=>{
 for(const changed of [{mime_type:'image/gif'},{file_size:0},{file_size:26214401},{file_size:'x'},{storage_provider:'r2'}])
  assert.throws(()=>validatePortfolioSource({...row,...changed},pid,mid),{code:'INVALID_SOURCE'});
});
test('source picker signs only owned eligible photos and returns no private object key',async()=>{
 const calls=[];
 const db={storage:{from:bucket=>({createSignedUrl:async(key,ttl)=>{calls.push({bucket,key,ttl});return {data:{signedUrl:'https://example.invalid/preview'}};}})}};
 const media=[row,{...row,gallery_id:other},{...row,mime_type:'image/gif'},{...row,file_size:26214401}];
 const result=await portfolioSourceOptions(db,pid,[{gallery_id:gid}],media);
 assert.equal(result.length,1);
 assert.equal(result[0].preview_url,'https://example.invalid/preview');
 assert.equal(Object.hasOwn(result[0],'storage_path'),false);
 assert.deepEqual(calls,[{bucket:'client-media',key:row.storage_path,ttl:300}]);
});
test('legacy and paused portfolio listing preserves rows without opening a provider connection',async()=>{
 const items=[{portfolio_id:mid,storage_provider:'supabase',media_url:'https://example.invalid/legacy.png'}];
 assert.equal(await presentR2Portfolio(pid,other,items,'legacy'),items);
 assert.equal(await presentR2Portfolio(pid,other,items,'paused'),items);
});
