import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,open,rm} from 'node:fs/promises';
import {createWriteStream} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {Readable,Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {fail} from './storageContract.js';

const LIMIT=250*1024*1024;
const TYPES=new Set(['video/mp4','video/quicktime','video/webm']);
const MP4_BRANDS=new Set(['isom','iso2','iso4','iso5','iso6','mp41','mp42','avc1','dash','M4V ','MSNV','hvc1']);
const run=promisify(execFile);
let busy=false;
function vint(buffer,offset,keepMarker=false){
  const first=buffer[offset];
  if(!first)return null;
  let width=1,mask=128;
  while(!(first&mask)){width++;mask>>=1;}
  if(width>8||(keepMarker&&width>4)||offset+width>buffer.length)return null;
  let value=BigInt(keepMarker?first:first&(mask-1));
  for(let i=1;i<width;i++)value=value*256n+BigInt(buffer[offset+i]);
  if(value>BigInt(Number.MAX_SAFE_INTEGER)||(!keepMarker&&value===(1n<<BigInt(7*width))-1n))return null;
  return {value:Number(value),next:offset+width};
}
export function videoContainerMatches(buffer,type){
  if(!Buffer.isBuffer(buffer)||buffer.length<12||!TYPES.has(type))return false;
  if(type!=='video/webm'){
    const length=buffer.readUInt32BE(0);
    if(length<16||length>buffer.length||buffer.toString('ascii',4,8)!=='ftyp')return false;
    const brand=buffer.toString('ascii',8,12);
    return type==='video/quicktime'?brand==='qt  ':MP4_BRANDS.has(brand);
  }
  if(buffer.readUInt32BE(0)!==0x1a45dfa3)return false;
  const header=vint(buffer,4);
  if(!header||header.next+header.value>buffer.length)return false;
  const end=header.next+header.value;
  let at=header.next;
  while(at<end){
    const id=vint(buffer,at,true),size=id&&vint(buffer,id.next);
    if(!size||size.next+size.value>end)return false;
    if(id.value===0x4282)return size.value===4&&buffer.toString('ascii',size.next,size.next+4)==='webm';
    at=size.next+size.value;
  }
  return false;
}
export function videoProbeMatches(result,type){
  const formats=String(result?.format?.format_name??'').split(',');
  const formatOk=type==='video/webm'?formats.includes('webm'):formats.includes('mov')||formats.includes('mp4');
  const duration=Number(result?.format?.duration);
  const codecs=type==='video/webm'?['vp8','vp9','av1']:['h264','hevc','av1','vp9','prores'];
  return TYPES.has(type)&&formatOk&&Number.isFinite(duration)&&duration>0&&Array.isArray(result?.streams)&&
    result.streams.some(s=>s.codec_type==='video'&&s.disposition?.attached_pic!==1&&codecs.includes(s.codec_name)&&
      Number.isInteger(s.width)&&Number.isInteger(s.height)&&s.width>0&&s.height>0&&s.width<=8192&&s.height<=8192&&s.width*s.height<=40000000);
}
export function r2GalleryVideosEnabled(env=process.env){
  // Development-only until a managed, resource-bounded video worker or
  // verified Vercel binary packaging is available. No automatic fallback.
  return env.ENABLE_R2_GALLERY_VIDEOS==='true'&&env.VERCEL!=='1'&&typeof env.FFPROBE_PATH==='string'&&isAbsolute(env.FFPROBE_PATH);
}
async function probeFile(path,type,executable){
  const format=type==='video/webm'?'matroska':'mov';
  const options=['-v','error','-protocol_whitelist','file','-f',format,
    ...(format==='mov'?['-enable_drefs','0','-use_absolute_path','0']:[]),
    '-show_entries','format=format_name,duration:stream=codec_type,codec_name,width,height:stream_disposition=attached_pic',
    '-of','json','-i',path];
  const {stdout}=await run(executable,options,{timeout:30000,maxBuffer:128*1024,windowsHide:true,shell:false});
  return JSON.parse(stdout);
}
export async function verifyGalleryVideo({storage,ref,size,type,etag,env=process.env,probe=probeFile}){
  if(!r2GalleryVideosEnabled(env))fail('VIDEO_VALIDATION_UNAVAILABLE','Video validation is not configured.');
  if(!Number.isSafeInteger(size)||size<1||size>LIMIT||!TYPES.has(type)||typeof etag!=='string'||!etag)
    fail('INVALID_UPLOAD_RESERVATION','Invalid video reservation.');
  if(busy)fail('VIDEO_VALIDATION_BUSY','Another video is being validated. Retry shortly.');
  busy=true;
  let dir,source;
  try{
    dir=await mkdtemp(join(tmpdir(),'lensflow-video-'));
    const path=join(dir,'source.media');
    source=await storage.read(ref,{ifMatch:etag});
    if(source.size!==size||source.contentType!==type||source.etag!==etag||!source.body)
      fail('UPLOAD_METADATA_MISMATCH','Stored video does not match the reservation.');
    let total=0;
    const limit=new Transform({transform(chunk,_encoding,callback){
      total+=chunk.length;
      if(total>size||total>LIMIT){callback(Object.assign(new Error('Video length changed.'),{code:'UPLOAD_METADATA_MISMATCH'}));return;}
      callback(null,chunk);
    }});
    await pipeline(Readable.from(source.body),limit,createWriteStream(path,{flags:'wx',mode:0o600}),{signal:AbortSignal.timeout(120000)});
    if(total!==size)fail('UPLOAD_METADATA_MISMATCH','Stored video length differs from reservation.');
    const handle=await open(path,'r');
    let prefix;
    try{
      prefix=Buffer.alloc(Math.min(size,65536));
      const {bytesRead}=await handle.read(prefix,0,prefix.length,0);
      prefix=prefix.subarray(0,bytesRead);
    }finally{await handle.close();}
    if(!videoContainerMatches(prefix,type))fail('UPLOAD_CONTENT_INVALID','Video container does not match its type.');
    const info=await probe(path,type,env.FFPROBE_PATH);
    if(!videoProbeMatches(info,type))fail('UPLOAD_CONTENT_INVALID','Unsupported or invalid video stream.');
    return true;
  }catch(error){
    if(['UPLOAD_METADATA_MISMATCH','UPLOAD_CONTENT_INVALID'].includes(error?.code))throw error;
    fail('VIDEO_VALIDATION_UNAVAILABLE','Video could not be validated.');
  }finally{
    source?.body?.destroy?.();
    try{if(dir)await rm(dir,{recursive:true,force:true});}finally{busy=false;}
  }
}
