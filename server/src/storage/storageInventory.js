// Read-only snapshot classification. Never grants migration or deletion authority.
export function classifyStorageInventory(snapshot, listings) {
  const fail=()=>{throw Error('INVALID_INVENTORY_INPUT');};
  if(snapshot?.schema_version!==1||snapshot.project_ref!=='dlkgkjhshybzhydfarhg'||
    !['references','registry','legacy_metadata','buckets'].every(k=>Array.isArray(snapshot[k]))||!Array.isArray(listings))fail();
  const bucketId=x=>JSON.stringify([x.provider,x.bucket]);
  const allowed=new Set([...snapshot.buckets.map(bucket=>bucketId({provider:'supabase',bucket})),
    bucketId({provider:'r2',bucket:'lensflow-v2-private-media'}),bucketId({provider:'r2',bucket:'lensflow-v2-public-media'})]);
  const validKey=k=>typeof k==='string'&&k.length>0&&!k.includes('\\')&&k.split('/').every(s=>s&&s!=='.'&&s!=='..')&&![...k].some(c=>c.charCodeAt(0)<32);
  const validBytes=n=>Number.isSafeInteger(n)&&n>=0;
  const etag=e=>typeof e==='string'?e.replace(/^"|"$/g,''):null;
  const map=new Map(),complete=new Map(),unresolved=[];
  function add(x,field){
    if(!allowed.has(bucketId(x))||!validKey(x.key))fail();
    const id=JSON.stringify([x.provider,x.bucket,x.key]);
    if(!map.has(id))map.set(id,{provider:x.provider,bucket:x.bucket,key:x.key,references:[],registry:[],metadata:[],physical:[]});
    map.get(id)[field].push(x);
  }
  for(const l of listings){
    const id=bucketId(l);
    if(!allowed.has(id)||complete.has(id)||typeof l.complete!=='boolean'||!Array.isArray(l.objects))fail();
    complete.set(id,l.complete);
    for(const o of l.objects)add({...o,provider:l.provider,bucket:l.bucket},'physical');
  }
  for(const x of snapshot.legacy_metadata)add(x,'metadata');
  for(const x of snapshot.registry)add(x,'registry');
  for(const r of snapshot.references){
    let x={...r};
    if(r.url!=null){
      const prefix='https://'+snapshot.project_ref+'.supabase.co/storage/v1/object/public/';
      try{
        if(typeof r.url!=='string'||!r.url.startsWith(prefix)||/[?#\\]/.test(r.url))throw Error();
        const segments=r.url.slice(prefix.length).split('/'),bucket=segments.shift();
        if(r.bucket&&r.bucket!==bucket)throw Error();
        const parts=segments.map(s=>decodeURIComponent(s));
        if(parts.some(s=>s.includes('/')||s.includes('\\')||s.includes('%')))throw Error();
        x={...r,bucket,key:parts.join('/')};
      }catch{
        unresolved.push({kind:r.kind,reference_id:r.reference_id,tenant:r.tenant,classification:r.kind==='avatar'?'excluded':'unresolved_reference'});
        continue;
      }
    }
    delete x.url;
    if(!validKey(x.key)||!allowed.has(bucketId(x))){
      unresolved.push({kind:r.kind,reference_id:r.reference_id,tenant:r.tenant,classification:r.kind==='avatar'?'excluded':'unresolved_reference'});
      continue;
    }
    add(x,'references');
  }
  const objects=[...map.values()].map(o=>{
    const refs=o.references,reg=o.registry,meta=o.metadata,phys=o.physical,p=phys[0];
    const owners=new Set([...refs,...reg].map(x=>x.tenant).filter(Boolean)),tenant=owners.size===1?[...owners][0]:null;
    const live=refs.some(x=>x.state==='live'),excluded=refs.length>0&&refs.every(x=>x.kind==='avatar');
    const transient=refs.length>0&&refs.every(x=>x.state!=='live'&&x.kind!=='avatar');
    const mismatch=p&&(!validBytes(p.bytes)||[...refs,...reg,...meta].some(x=>
      (x.bytes!=null&&(!validBytes(x.bytes)||x.bytes!==p.bytes))||
      (x.content_type&&p.content_type&&x.content_type!==p.content_type)||
      (x.etag&&(!p.etag||etag(x.etag)!==etag(p.etag)))));
    const registryConflict=reg.some(x=>refs.some(r=>r.state==='live'&&
      (x.state!=='retained'||(r.entity_id&&x.entity_id!==r.entity_id)||
       (r.kind==='gallery_original'&&x.purpose!=='original')||
       (r.kind==='draft'&&x.purpose!=='draft')||
       (r.kind==='gallery_preview'&&x.purpose!=='preview'))));
    const conflict=owners.size>1||reg.length>1||meta.length>1||phys.length>1||mismatch||registryConflict||
      (refs.some(x=>x.kind==='avatar')&&!excluded)||(excluded&&reg.length>0)||
      (tenant&&!o.key.startsWith(tenant+'/'))||(refs.some(x=>x.kind!=='avatar')&&owners.size!==1);
    let classification;
    if(conflict)classification='ambiguous';
    else if(excluded)classification='excluded';
    else if(!p)classification=complete.get(bucketId(o))===true?
      (live||reg.length||meta.length?'missing_object':'transient_absent'):'provider_unverified';
    else if(!refs.length)classification=reg.length?'registry_only':'orphan_candidate';
    else if(transient)classification='transient';
    else if(o.provider==='r2'&&!reg.length)classification='ambiguous';
    else if(o.provider==='supabase'&&!meta.length)classification='ambiguous';
    else if(live)classification='matched_live';
    else classification='ambiguous';
    return {provider:o.provider,bucket:o.bucket,key:o.key,tenant,classification,
      bytes:p&&validBytes(p.bytes)?p.bytes:null,content_type:p?.content_type??null,etag:p?.etag??null,
      reference_ids:refs.map(r=>({kind:r.kind,id:r.reference_id,state:r.state,entity_id:r.entity_id??null,recorded_sha256:r.sha256??null})),registry_ids:reg.map(r=>r.object_id),registry_evidence:reg.map(r=>({id:r.object_id,state:r.state,purpose:r.purpose,entity_id:r.entity_id,bytes:r.bytes,etag:r.etag})),metadata_present:meta.length>0,physical_observed:phys.length>0};
  }).sort((a,b)=>JSON.stringify([a.provider,a.bucket,a.key]).localeCompare(JSON.stringify([b.provider,b.bucket,b.key])));
  const counts={};
  for(const x of [...objects,...unresolved])counts[x.classification]=(counts[x.classification]??0)+1;
  return {schema_version:1,project_ref:snapshot.project_ref,captured_at:snapshot.captured_at,classification_counts:counts,
    all_provider_listings_complete:[...allowed].every(id=>complete.get(id)===true),
    bucket_coverage:[...allowed].map(id=>{const [provider,bucket]=JSON.parse(id);return {provider,bucket,complete:complete.get(id)===true};}),
    observed_physical_bytes:objects.reduce((sum,x)=>sum+(x.bytes??0),0),
    cutover_authorized:false,objects,unresolved};
}
