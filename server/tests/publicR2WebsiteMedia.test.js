import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {publicMediaEnabled,checkedPublicDerivative,loadPublicMediaIndex,overlayPublicMedia,createPublicByteCache,readPublicWebsiteImage} from '../src/services/publicR2WebsiteMedia.js';

const pid='11111111-1111-4111-8111-111111111111',entity='22222222-2222-4222-8222-222222222222',pub='33333333-3333-4333-8333-333333333333',other='44444444-4444-4444-8444-444444444444';
const slug='test-website',bytes=Buffer.from('synthetic derivative'),hash=createHash('sha256').update(bytes).digest('hex');
const row={photographer_id:pid,entity_id:entity,publication_id:pub,slot:'hero',public_key:pid+'/published/hero/'+entity+'/'+pub+'.webp',byte_size:bytes.length,content_sha256:hash,etag:'verified'};
const env={ENABLE_R2_PUBLIC_DELIVERY:'true',ENABLE_R2_WEBSITE_MEDIA:'true',R2_WEBSITE_MEDIA_PHOTOGRAPHER_ID:pid,MEDIA_STORAGE_PROVIDER:'supabase'};
const url='/api/public/websites/'+slug+'/media/'+pub;
const result=rows=>({rows:[{result:rows}]});
test('public delivery requires the explicit scoped local gate and exact derivative metadata',()=>{
 assert.equal(publicMediaEnabled(pid,env),true);
 for(const change of [{ENABLE_R2_PUBLIC_DELIVERY:'false'},{ENABLE_R2_WEBSITE_MEDIA:'false'},{VERCEL:'1'},{NODE_ENV:'production'},{ENABLE_R2_GALLERY_PILOT:'true'}])assert.equal(publicMediaEnabled(pid,{...env,...change}),false);
 assert.equal(publicMediaEnabled(other,env),false);
 assert.deepEqual(checkedPublicDerivative(row,pid).ref,{category:'website',key:row.public_key});
 for(const change of [{public_key:pid+'/drafts/hero/'+pub+'.webp'},{photographer_id:other},{slot:'service'},{byte_size:5242881},{content_sha256:'invalid'},{etag:''}])assert.equal(checkedPublicDerivative({...row,...change},pid),null);
});
test('public index projects only valid version URLs, not storage keys or signatures',async()=>{
 let calls=0;
 const query=async(sql,values)=>{calls++;assert.deepEqual(values,[pid,slug,null]);assert.match(sql,/public_website_media_runtime/);return result([row,{...row,public_key:'wrong'}]);};
 assert.deepEqual(await loadPublicMediaIndex(pid,slug,{env,query}),[{slot:'hero',entityId:entity,url}]);
 assert.deepEqual(await loadPublicMediaIndex(other,slug,{env,query}),[]);
 assert.equal(calls,1);
});
test('website overlay keeps legacy images, adds approved R2 records in display order, excludes unapproved portfolio items',()=>{
 const site={profile:{photographer_id:pid},settings:{hero_image_url:'legacy'},about:[{content_id:entity,image_url:'old'}],services:[{service_id:entity,image_url:'legacy-service'}],portfolio:[{portfolio_id:other,media_url:'legacy',display_order:2}],reviews:[]};
 const index=[{slot:'hero',entityId:entity,url},{slot:'portfolio',entityId:entity,url},{slot:'logo',entityId:pid,url}];
 const r2=[{portfolio_id:entity,storage_provider:'r2',display_order:1},{portfolio_id:pub,storage_provider:'r2',display_order:0}];
 const view=overlayPublicMedia(site,index,r2);
 assert.equal(view.settings.hero_image_url,url);
 assert.equal(view.profile.logo_url,url);
 assert.equal(view.services[0].image_url,'legacy-service');
 assert.deepEqual(view.portfolio,[{portfolio_id:entity,media_url:url,thumbnail_url:url},{portfolio_id:other,media_url:'legacy'}]);
 assert.equal(site.settings.hero_image_url,'legacy');
});
test('byte cache expires, evicts least-recent entries and coalesces simultaneous reads',async()=>{
 let clock=0,loads=0;
 const cache=createPublicByteCache({maxBytes:4,maxEntries:2,ttlMs:10,now:()=>clock});
 const load=async()=>{loads++;return Buffer.from('aa');};
 await Promise.all([cache.get('a',load),cache.get('a',load)]);
 assert.equal(loads,1);
 await cache.get('b',load);await cache.get('a',load);await cache.get('c',load);
 assert.equal((await cache.get('b',load)).hit,false);
 assert.equal(loads,4);
 clock=11;assert.equal((await cache.get('b',load)).hit,false);assert.equal(loads,5);
});
function fixture({corrupt=false}={}){
 let eligible=true,reads=0,lookups=0,closes=0,withdrawOnRead=false;
 const args={env,byteCache:createPublicByteCache(),query:async(sql,values)=>{lookups++;assert.deepEqual(values,[pid,slug,pub]);return result(eligible?[row]:[]);},openStorage:async()=>({read:async(ref,opts)=>{reads++;assert.deepEqual(ref,{category:'website',key:row.public_key});assert.equal(opts.ifMatch,row.etag);const body=Buffer.from(bytes);if(corrupt)body[0]^=1;if(withdrawOnRead)eligible=false;return {size:body.length,contentType:'image/webp',etag:row.etag,body:Readable.from([body])};},close:()=>{closes++;}})};
 return {args,withdraw:()=>{eligible=false;},withdrawDuringRead:()=>{withdrawOnRead=true;},counts:()=>({reads,lookups,closes})};
}
test('every cache hit rechecks live visibility; withdrawn version is denied without a further provider read',async()=>{
 const f=fixture();
 assert.deepEqual((await readPublicWebsiteImage(slug,pub,f.args)).bytes,bytes);
 assert.equal((await readPublicWebsiteImage(slug,pub,f.args)).hit,true);
 f.withdraw();assert.equal(await readPublicWebsiteImage(slug,pub,f.args),null);
 assert.deepEqual(f.counts(),{reads:1,lookups:5,closes:1});
});
test('corrupt bytes are rejected and withdrawal during origin read prevents response',async()=>{
 const bad=fixture({corrupt:true});
 await assert.rejects(readPublicWebsiteImage(slug,pub,bad.args),{code:'PUBLIC_IMAGE_UNAVAILABLE'});
 assert.equal(bad.counts().closes,1);
 const f=fixture();f.withdrawDuringRead();
 assert.equal(await readPublicWebsiteImage(slug,pub,f.args),null);
 assert.deepEqual(f.counts(),{reads:1,lookups:2,closes:1});
});
