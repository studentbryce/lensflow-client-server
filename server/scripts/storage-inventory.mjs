// Operator-only, read-only inventory report. Output contains private object keys.
import {readFile} from 'node:fs/promises';
import {classifyStorageInventory} from '../src/storage/storageInventory.js';
import {loadR2Config} from '../src/config/storageConfig.js';

async function readJson(path){return JSON.parse(await readFile(path,'utf8'));}
async function collectR2(){
 const {endpoint,region,credentials,privateBucket,publicBucket}=loadR2Config();
 const {S3Client,ListObjectsV2Command,HeadObjectCommand}=await import('@aws-sdk/client-s3');
 const client=new S3Client({endpoint,region,credentials,forcePathStyle:true,maxAttempts:1});
 try{
  const listings=[];
  for(const bucket of [privateBucket,publicBucket]){
   let token;
   const objects=[],tokens=new Set(),keys=new Set();
   do{
    const page=await client.send(new ListObjectsV2Command({Bucket:bucket,MaxKeys:1000,...(token?{ContinuationToken:token}:{})}));
    if(typeof page.IsTruncated!=='boolean'||page.CommonPrefixes?.length)throw Error('INCOMPLETE_LIST');
    for(const item of page.Contents??[]){
     if(typeof item.Key!=='string'||keys.has(item.Key)||!Number.isSafeInteger(item.Size)||!item.ETag)throw Error('INVALID_LIST');
     keys.add(item.Key);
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
 if(!snapshotPath||!listingPath||extra.length||process.env.VERCEL==='1'||process.env.NODE_ENV==='production')throw Error('INVALID_ARGUMENTS');
 const raw=await readJson(snapshotPath);
 const snapshot=Array.isArray(raw)&&raw.length===1?raw[0].snapshot:raw.snapshot??raw;
 if(snapshot?.project_ref!=='dlkgkjhshybzhydfarhg')throw Error('INVALID_PROJECT');
 const listings=listingPath==='--r2'?await collectR2():await readJson(listingPath);
 const report=classifyStorageInventory(snapshot,listings);
 console.log(JSON.stringify(report,null,2));
}catch{
 console.error('Storage inventory failed. Check local inputs, project and read-only provider access.');
 process.exitCode=1;
}
