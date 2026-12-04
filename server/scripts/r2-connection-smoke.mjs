import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

// Opt-in local diagnostic. curl performs SigV4; credentials travel via stdin,
// never command arguments, logs, frontend code or a committed configuration.
const buckets=['lensflow-v2-private-media','lensflow-v2-public-media'];
function required(name){
  const value=process.env[name]?.trim();
  if(!value)throw new Error('Missing '+name);
  return value;
}
function quote(value){return '"'+value.replaceAll('\\','\\\\').replaceAll('"','\\"')+'"';}
// R2 can report a missing Authorization header as HTTP 400 rather than 403.
// Accept only the specific XML error, never an arbitrary Bad Request.
function unsignedReadDenied(response){
  const code=response.body.match(/<Code>\s*([A-Za-z][A-Za-z0-9]{0,79})\s*<\/Code>/)?.[1];
  const authorizationOnly=/<Message>\s*Authorization\s*<\/Message>/.test(response.body);
  const denied=(response.status===400&&code==='InvalidArgument'&&authorizationOnly)
    ||(response.status===401&&code==='Unauthorized')
    ||(response.status===403&&['AccessDenied','Unauthorized'].includes(code));
  return {denied,code:code??'unrecognised',authorizationOnly};
}
async function main(){
  if(process.env.LENSFLOW_ENABLE_R2_SMOKE!=='1')throw new Error('Set LENSFLOW_ENABLE_R2_SMOKE=1 to enable this development-only test.');
  const account=required('R2_ACCOUNT_ID');
  assert.match(account,/^[a-f0-9]{32}$/i,'Invalid R2 account ID');
  const endpoint=required('R2_ENDPOINT');
  assert.equal(endpoint,'https://'+account+'.r2.cloudflarestorage.com','Unexpected R2 endpoint');
  assert.equal(required('R2_REGION'),'auto','Unexpected region');
  assert.equal(required('R2_PRIVATE_BUCKET'),buckets[0],'Unexpected private bucket');
  assert.equal(required('R2_PUBLIC_BUCKET'),buckets[1],'Unexpected public bucket');
  assert.equal(required('MEDIA_STORAGE_PROVIDER'),'supabase','Keep legacy provider active during this checkpoint');
  const access=required('R2_ACCESS_KEY_ID'),secret=required('R2_SECRET_ACCESS_KEY');
  if(!/^[a-zA-Z0-9]+$/.test(access))throw new Error('Invalid access key format');
  if(!/^[a-zA-Z0-9]+$/.test(secret))throw new Error('Invalid secret key format');
  const version=spawnSync('curl',['--version'],{encoding:'utf8',windowsHide:true});
  if(version.error||version.status!==0)throw new Error('curl is required');
  const help=spawnSync('curl',['--help','all'],{encoding:'utf8',windowsHide:true});
  if(!help.stdout?.includes('--aws-sigv4'))throw new Error('curl must support --aws-sigv4 (7.75+).');
  function request(method,bucket,key,body,authenticated=true){
    const config=[
      'silent','show-error','connect-timeout = 10','max-time = 30',
      'request = '+quote(method),
      'url = '+quote(endpoint+'/'+bucket+'/'+key),
      'write-out = '+quote('\\n%{http_code}'),
      ...(authenticated?['aws-sigv4 = "aws:amz:auto:s3"','user = '+quote(access+':'+secret)]:[]),
      ...(body===undefined?[]:['header = "Content-Type: text/plain"','data-binary = '+quote(body)])
    ].join('\n')+'\n';
    const response=spawnSync('curl',['-q','--config','-'],{input:config,encoding:'utf8',maxBuffer:1024*1024,windowsHide:true});
    if(response.error||response.status!==0)throw new Error(method+' transport failure (curl exit '+(response.status??'unavailable')+')');
    const match=response.stdout.match(/\n(\d{3})$/);
    if(!match)throw new Error(method+' missing HTTP status');
    return {status:Number(match[1]),body:response.stdout.slice(0,match.index)};
  }
  function expect(response,status,stage){if(response.status!==status)throw new Error(stage+' returned HTTP '+response.status+' (expected '+status+')');}
  let failed=false;
  for(const bucket of buckets){
    const key='__lensflow_v2_smoke__/'+randomUUID()+'.txt';
    const body='LensFlow V2 R2 smoke '+randomUUID();
    let attempted=false;
    try{
      attempted=true;
      expect(request('PUT',bucket,key,body),200,'Upload');
      console.log('PASS: '+bucket+' upload');
      const read=request('GET',bucket,key);
      expect(read,200,'Read');
      if(read.body!==body)throw new Error('Read-back content mismatch');
      console.log('PASS: '+bucket+' read-back');
      const anonymous=request('GET',bucket,key,undefined,false);
      const rejection=unsignedReadDenied(anonymous);
      if(!rejection.denied)throw new Error('Unexpected anonymous response HTTP '+anonymous.status+' / '+rejection.code);
      console.log('PASS: '+bucket+' unsigned read denied (HTTP '+anonymous.status+' / '+rejection.code+(rejection.authorizationOnly?' / Authorization':'')+')');
    }catch(error){
      failed=true;console.error('FAIL: '+bucket+' — '+error.message);
    }
    if(attempted){
      try{
        expect(request('DELETE',bucket,key),204,'Delete');
        expect(request('GET',bucket,key),404,'Deleted object verification');
        console.log('PASS: '+bucket+' deletion verified');
      }catch(error){
        failed=true;
        console.error('CLEANUP REQUIRED: '+bucket+'/'+key+' — '+error.message);
      }
    }
  }
  if(failed)process.exitCode=1;
  else console.log('R2 application connection verified; both test objects removed.');
}
main().catch(error=>{console.error('R2 smoke stopped: '+error.message);process.exitCode=1;});
