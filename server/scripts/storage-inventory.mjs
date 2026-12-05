// Operator-only, read-only inventory report. Output contains private object keys.
import {readFile,writeFile} from 'node:fs/promises';
import {classifyStorageInventory} from '../src/storage/storageInventory.js';
import {loadR2Config} from '../src/config/storageConfig.js';

async function readJson(path){return JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,''));}
let stage='arguments';
async function collectR2(){
 stage='r2_configuration';
 const {endpoint,region,credentials,privateBucket,publicBucket}=loadR2Config();
 stage='r2_sdk';
 const {S3Client,ListObjectsV2Command,HeadObjectCommand}=await import('@aws-sdk/client-s3');
 const client=new S3Client({endpoint,region,credentials,forcePathStyle:true,maxAttempts:1});
 try{
  const listings=[];
  for(const bucket of [privateBucket,publicBucket]){
   let token;
   const objects=[],tokens=new Set(),keys=new Set();
   do{
    stage='r2_list';
    const page=await client.send(new ListObjectsV2Command({Bucket:bucket,MaxKeys:1000,...(token?{ContinuationToken:token}:{})}));
    if(typeof page.IsTruncated!=='boolean'||page.CommonPrefixes?.length)throw Error('INCOMPLETE_LIST');
    for(const item of page.Contents??[]){
     if(typeof item.Key!=='string'||keys.has(item.Key)||!Number.isSafeInteger(item.Size)||!item.ETag)throw Error('INVALID_LIST');
     keys.add(item.Key);
     stage='r2_head';
     const head=await client.send(new HeadObjectCommand({Bucket:bucket,Key:item.Key}));
     if(head.ContentLength!==item.Size||head.ETag!==item.ETag)throw Error('INVENTORY_CHANGED');
     objects.push({key:item.Key,bytes:item.Size,etag:item.ETag,content_type:head.ContentType??null});
    }
    token=page.IsTruncated?page.NextContinuationToken:undefined;
    if(page.IsTruncated&&(!token||tokens.has(token)))throw Error('INCOMPLETE_LIST');
    if(token)tokens.add(token);
   }while(token);
   listings.push({provider:'r2',bucket,complete:true,objects});
  }
  return listings;
 }finally{client.destroy();}
}
try{
 const [snapshotPath,listingPath,...extra]=process.argv.slice(2);
 const outputPath=extra.length===2&&extra[0]==='--output'?extra[1]:null;
 if(!snapshotPath||!listingPath||(extra.length&&!outputPath)||process.env.VERCEL==='1'||process.env.NODE_ENV==='production')throw Error('INVALID_ARGUMENTS');
 stage='snapshot_read';
 const raw=await readJson(snapshotPath);
 stage='snapshot_format';
 let snapshot=Array.isArray(raw)&&raw.length===1?raw[0]?.snapshot:raw?.snapshot??raw;
 if(typeof snapshot==='string')snapshot=JSON.parse(snapshot);
 if(snapshot?.project_ref!=='dlkgkjhshybzhydfarhg')throw Error('INVALID_PROJECT');
 stage='listing_read';
 const listings=listingPath==='--r2'?await collectR2():await readJson(listingPath);
 stage='classification';
 const report=classifyStorageInventory(snapshot,listings);
 const json=JSON.stringify(report,null,2)+'\n';
 if(outputPath){
  // Never overwrite an existing report or input file. Keep private evidence local.
  stage='output_write';
  await writeFile(outputPath,json,{encoding:'utf8',flag:'wx',mode:0o600});
  console.log('Storage inventory report saved.');
 }else{stage='stdout';process.stdout.write(json);}
}catch(error){
 // Report only known codes, never arbitrary messages, paths, request data or credentials.
 const known=['INVALID_ARGUMENTS','INVALID_PROJECT','INVALID_STORAGE_CONFIG','INVALID_INVENTORY_INPUT','INCOMPLETE_LIST','INVALID_LIST','INVENTORY_CHANGED','ENOENT','EEXIST','EACCES','EPERM','ENOSPC','ERR_MODULE_NOT_FOUND','AccessDenied','InvalidAccessKeyId','SignatureDoesNotMatch','NoSuchBucket','NotFound','TimeoutError','NetworkingError'];
 const code=[error?.code,error?.name,error?.message].find(value=>known.includes(value))??(error instanceof SyntaxError?'INVALID_JSON':'UNCLASSIFIED_ERROR');
 const status=error?.$metadata?.httpStatusCode;
 console.error('Storage inventory failed: '+stage+' / '+code+(Number.isInteger(status)&&status>=100&&status<=599?' (HTTP '+status+')':''));
 process.exitCode=1;
}
