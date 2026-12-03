/**
 * EF.07.6g.7f.5 - public Express read integration.
 * No sign-in, no writes, no publication changes.
 * Run with the original V2 seed and local Express on port 3001.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { before, after, describe, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';

const URL='https://dlkgkjhshybzhydfarhg.supabase.co';
const API='http://127.0.0.1:3001/api';
const key=process.env.SUPABASE_PUBLISHABLE_KEY;
const mode=process.env.LENSFLOW_PUBLIC_MODE??'unpublished';
assert.equal(process.env.SUPABASE_URL,URL,'Only LensFlow_V2 is permitted');
assert.ok(typeof key==='string' && /^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && key.trim()===key,'Modern publishable key required');
assert.ok(!process.env.SUPABASE_SECRET_KEY&&!process.env.SUPABASE_SERVICE_ROLE_KEY,'Privileged keys forbidden');
assert.ok(['unpublished','studio-a','studio-b'].includes(mode),'Invalid publication expectation');

const studios=[
  {label:'a',photographer:'c1175fd3-31cf-406e-9bf1-ac66d7c2fbcc',slug:'lensflow-test-studio-a',
    business:'LensFlow Test Studio A',displayName:'Sam W.',names:['Wedding photography','Portrait photography','Event photography'],prices:[600,180,300]},
  {label:'b',photographer:'14d412f6-f636-4d99-890b-17c039a2fde6',slug:'lensflow-test-studio-b',
    business:'LensFlow Test Studio B',displayName:'Jordan P.',names:['Family photography','Commercial photography','Product photography'],prices:[350,250,400]},
];
const published=studios.filter(s=>mode==='studio-'+s.label);
const db=createClient(URL,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
const unknown='/public/websites/lensflow-test-nonexistent-website';
const fields={
  directory:'photographer_id,business_name',
  website:'profile,settings,about,portfolio,reviews,allReviews,services',
  profile:'photographer_id,business_name,description,email,phone',
  settings:'primary_colour,secondary_colour,heading_font,body_font,navigation_font,hero_title,hero_description,hero_image_url,show_about,show_services,show_portfolio,show_reviews,show_contact',
  about:'content_id,title,content,image_url',
  service:'service_id,name,description,price,duration_minutes,image_url',
  review:'review_id,photographer_id,rating,comment,created_at,display_name',
};
function seedId(s,table,n) {
  const h=createHash('md5').update('lensflow-v2-seed-v1:'+s.label+':'+table+':'+n).digest('hex');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
function keys(value,allowed,label) {
  assert.ok(value!==null&&typeof value==='object'&&!Array.isArray(value),label+' expected object');
  assert.ok(JSON.stringify(Object.keys(value).sort())===JSON.stringify(allowed.split(',').sort()),label+' unexpected response fields');
}
function exact(rows,field,expected,label) {
  assert.ok(Array.isArray(rows),label+' expected array');
  assert.ok(JSON.stringify(rows.map(r=>r[field]).sort())===JSON.stringify([...expected].sort()),label+' exact IDs mismatch');
}
async function request(path,authorization) {
  const headers={Accept:'application/json'};
  if(authorization!==undefined) headers.Authorization=authorization;
  let response,body;
  try {
    response=await fetch(API+path,{method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(20000)});
    assert.ok(response.headers.get('content-type')?.includes('application/json'),'Expected JSON response');
    body=await response.json();
  } catch {
    assert.fail('Local API request failed: '+path+'; verify local V2 Express');
  }
  return {status:response.status,body};
}
function ok(result,label) {
  assert.equal(result.status,200,label+' HTTP status');
  keys(result.body,'success,data',label+' envelope');
  assert.equal(result.body.success,true,label+' success');
  return result.body.data;
}
function denied(result,status,code,label) {
  assert.equal(result.status,status,label+' HTTP status');
  keys(result.body,'success,error',label+' envelope');
  keys(result.body.error,'code,message',label+' error');
  assert.equal(result.body.success,false,label+' failure');
  assert.equal(result.body.error.code,code,label+' error code');
  assert.ok(typeof result.body.error.message==='string'&&result.body.error.message.length>0,label+' missing error message');
}
function same(a,b,label) {
  // Suppress private values in assertion output.
  assert.ok(JSON.stringify(a)===JSON.stringify(b),label+' response mismatch');
}
async function publicationPreflight() {
  const session=await db.auth.getSession();
  assert.ok(!session.error&&session.data.session===null,'Anonymous session required');
  const result=await db.from('photographer_profiles').select('photographer_id,slug,published',{count:'exact'});
  assert.ok(!result.error&&result.status===200,'V2 publication preflight failed');
  exact(result.data,'photographer_id',published.map(s=>s.photographer),'V2 publication');
  assert.equal(result.count,published.length,'V2 publication count');
  assert.ok(result.data.every(r=>published.some(s=>s.photographer===r.photographer_id&&s.slug===r.slug)&&r.published===true),'V2 publication metadata mismatch');
  validateDirectory(ok(await request('/public/photographers'),'Express directory preflight'));
}
function validateDirectory(data) {
  exact(data,'photographer_id',published.map(s=>s.photographer),'Directory');
  for(const row of data) {
    keys(row,fields.directory,'Directory row');
    assert.ok(published.some(s=>s.photographer===row.photographer_id&&s.business===row.business_name),'Directory business mismatch');
  }
}
function validateWebsite(data,s) {
  keys(data,fields.website,'Website');
  keys(data.profile,fields.profile,'Profile');
  assert.ok(data.profile.photographer_id===s.photographer&&data.profile.business_name===s.business,'Website owner mismatch');
  keys(data.settings,fields.settings,'Settings');
  assert.ok(data.settings.hero_title===s.business&&data.settings.hero_description==='Synthetic V2 website','Hero fixture mismatch');
  assert.ok(['show_about','show_services','show_portfolio','show_reviews','show_contact'].every(k=>typeof data.settings[k]==='boolean'),'Invalid visibility setting');
  exact(data.about,'content_id',[seedId(s,'website_content',1)],'About');
  keys(data.about[0],fields.about,'About row');
  assert.ok(data.about[0].title==='About our test studio'&&data.about[0].content==='Synthetic development content','About fixture mismatch');
  exact(data.services,'service_id',[1,2,3].map(n=>seedId(s,'services',n)),'Services');
  for(const service of data.services) {
    keys(service,fields.service,'Service row');
    const index=[1,2,3].findIndex(n=>seedId(s,'services',n)===service.service_id);
    assert.ok(index>=0&&service.name===s.names[index]&&Number(service.price)===s.prices[index]&&service.duration_minutes===[120,60,90][index],'Service fixture mismatch');
  }
  exact(data.portfolio,'portfolio_id',[],'Original seed portfolio');
  exact(data.reviews,'review_id',[],'Original seed featured reviews');
  exact(data.allReviews,'review_id',[seedId(s,'reviews',1)],'Public reviews');
  const review=data.allReviews[0];
  keys(review,fields.review,'Public review');
  assert.ok(review.photographer_id===s.photographer&&review.display_name===s.displayName&&review.rating===5&&review.comment==='Synthetic test review; not a real endorsement','Public review fixture mismatch');
  assert.ok(Number.isFinite(Date.parse(review.created_at)),'Review timestamp invalid');
}
before(async()=>{
  const health=await request('/health');
  assert.ok(health.status===200&&health.body?.success===true&&health.body.message==='LensFlow API is running','Expected local LensFlow API');
  await publicationPreflight();
},{timeout:60000});
after(async()=>{await publicationPreflight();},{timeout:60000});

describe('Public directory',()=>{
  test('anonymous directory exact published businesses and fields',async()=>{
    validateDirectory(ok(await request('/public/photographers'),'Directory'));
  });
  for(const [label,header] of [['invalid bearer','Bearer invalid-token'],['wrong scheme','Basic invalid'],['publishable bearer','Bearer '+key]]) {
    test('directory ignores '+label,async()=>{
      const base=await request('/public/photographers'),other=await request('/public/photographers',header);
      validateDirectory(ok(base,'Anonymous directory')); same(other,base,'Directory header invariance');
    });
  }
  test('directory ignores client supplied identity and publication filters',async()=>{
    const base=await request('/public/photographers');
    validateDirectory(ok(base,'Anonymous directory'));
    same(await request('/public/photographers?published=false&photographer_id='+studios[0].photographer),base,'Directory query invariance');
  });
});

describe('Public websites ('+mode+')',()=>{
  for(const s of studios) {
    const path='/public/websites/'+s.slug;
    const visible=published.includes(s);
    function validate(result) {
      if(visible) validateWebsite(ok(result,'Published website'),s);
      else denied(result,404,'WEBSITE_NOT_FOUND','Unpublished website');
    }
    test(s.label.toUpperCase()+': expected website visibility and exact public fields',async()=>validate(await request(path)));
    for(const [label,header] of [['invalid bearer','Bearer invalid-token'],['wrong scheme','Basic invalid'],['publishable bearer','Bearer '+key]]) {
      test(s.label.toUpperCase()+': website ignores '+label,async()=>{
        const base=await request(path);validate(base);same(await request(path,header),base,'Website header invariance');
      });
    }
    test(s.label.toUpperCase()+': query cannot override website owner or publication',async()=>{
      const other=studios.find(x=>x!==s);
      const base=await request(path);validate(base);
      same(await request(path+'?photographer_id='+other.photographer+'&published=true&select=*'),base,'Website query invariance');
    });
    test(s.label.toUpperCase()+': hidden website matches unknown website; published website is distinct',async()=>{
      const base=await request(path),absent=await request(unknown);
      validate(base);denied(absent,404,'WEBSITE_NOT_FOUND','Unknown website');
      if(!visible) same(base,absent,'Hidden versus unknown');
      else assert.notEqual(base.status,absent.status,'Published website must be distinguishable');
    });
  }
  test('unknown valid slug returns safe not found',async()=>denied(await request(unknown),404,'WEBSITE_NOT_FOUND','Unknown website'));
  for(const slug of ['UPPERCASE','leading--dash','-leading','trailing-','under_score','space slug','a'.repeat(101),"quote'probe"]) {
    test('invalid slug rejected: '+slug.slice(0,24),async()=>{
      denied(await request('/public/websites/'+encodeURIComponent(slug)),400,'INVALID_SLUG','Invalid slug');
    });
  }
  test('missing slug does not route to website service',async()=>{
    denied(await request('/public/websites'),404,'NOT_FOUND','Missing slug');
  });
  test('unknown public route returns safe not found',async()=>{
    denied(await request('/public/unknown-route'),404,'NOT_FOUND','Unknown route');
  });
});

describe('Anonymous public/private route separation',()=>{
  const routes=['/auth/me','/auth/profile','/bookings','/client/profile','/client/invoices','/client/galleries',
    '/photographer/clients','/photographer/invoices','/photographer/galleries','/photographer/settings',
    '/photographer/website','/photographer/messages','/client/messages','/messages/unread-count'];
  for(const path of routes) {
    test(path+': anonymous GET denied',async()=>denied(await request(path),401,'UNAUTHORIZED','Protected route'));
  }
});
