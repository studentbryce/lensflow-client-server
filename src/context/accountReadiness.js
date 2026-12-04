// Framework-independent account readiness coordinator. Only the current session
// may publish a result. Auth event callbacks schedule work outside the Auth lock.
export const initialReadiness = {session:null,profile:null,status:'initializing',error:null};
// Session ID is only a correlation hint, never proof of identity or authorization.
function sessionId(session) {
 try {
  const part=session.access_token.split('.')[1];
  if(!part)return null;
  const base64=part.replace(/-/g,'+').replace(/_/g,'/');
  const payload=JSON.parse(atob(base64));
  return typeof payload.session_id==='string'&&payload.session_id?payload.session_id:null;
 }catch{return null;}
}
export function createReadinessCoordinator({publish,provision,schedule=(fn)=>setTimeout(fn,0),cancel=clearTimeout}){
 let state={...initialReadiness}, generation=0, timer=null, controller=null, disposed=false;
 const emit=next=>{state=next;if(!disposed)publish(next);};
 function invalidate(){generation++;if(timer!==null){cancel(timer);timer=null;}controller?.abort();controller=null;}
 function start(session){
  invalidate();
  const current=generation;
  emit({session,profile:null,status:'provisioning',error:null});
  timer=schedule(async()=>{
   timer=null;
   if(disposed||current!==generation)return;
   const abort=new AbortController();controller=abort;
   try{
    const profile=await provision(session,abort.signal);
    if(disposed||current!==generation)return;
    if(profile?.user_id!==session.user.id||!['client','photographer'].includes(profile?.role))throw new Error('Invalid account response');
    emit({...state,profile,status:'ready',error:null});
   }catch(error){
    if(disposed||current!==generation)return;
    const code=error?.code;
    const status=code==='ACCOUNT_VERIFICATION_REQUIRED'?'verification_required':
      code==='ACCOUNT_SETUP_REQUIRED'||code==='PHOTOGRAPHER_UNAVAILABLE'?'setup_required':
      error?.status===401?'session_invalid':'unavailable';
    emit({...state,profile:null,status,error:code==='PHOTOGRAPHER_UNAVAILABLE'?'PHOTOGRAPHER_UNAVAILABLE':null});
   }finally{if(current===generation)controller=null;}
  });
 }
 return {
  accept(event,session){
   if(disposed)return;
   if(!session?.user?.id||!session.access_token){invalidate();emit({session:null,profile:null,status:'signed_out',error:null});return;}
   const sameUser=state.session?.user?.id===session.user.id;
   const oldId=state.session?sessionId(state.session):null;
   const newId=sessionId(session);
   const same=sameUser&&(state.session.access_token===session.access_token||
     (oldId!==null&&oldId===newId));
   if(event==='PASSWORD_RECOVERY'||(sameUser&&state.status==='recovery')){
    invalidate();emit({session,profile:null,status:'recovery',error:null});return;
   }
   if(same&&['ready','provisioning','setup_required','verification_required','unavailable','session_invalid'].includes(state.status)){
    // A token refresh during provisioning replaces the obsolete request.
    if((state.status==='provisioning'||state.status==='session_invalid')&&state.session.access_token!==session.access_token){start(session);return;}
    if(event==='USER_UPDATED'&&state.status==='verification_required'){start(session);return;}
    emit({...state,session});return;
   }
   start(session);
  },
  retry(){if(!disposed&&state.session&&['setup_required','verification_required','unavailable','session_invalid'].includes(state.status))start(state.session);},
  dispose(){disposed=true;invalidate();}
 };
}
