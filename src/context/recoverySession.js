// UI-only recovery marker. Not an authorization credential. Never store tokens.
const KEY = 'lensflow.recovery.v2';
export function sessionId(session) {
  try {
    const part=session.access_token.split('.')[1];
    if(!part)return null;
    const payload=JSON.parse(atob(part.replace(/-/g,'+').replace(/_/g,'/')));
    return typeof payload.session_id==='string'&&payload.session_id?payload.session_id:null;
  }catch{return null;}
}
export function createRecoveryStore(storage) {
  return {
    remember(session) {
      const id=sessionId(session);
      if(!id||!session?.user?.id)return;
      try {storage.setItem(KEY,JSON.stringify({sessionId:id,userId:session.user.id}));}catch{/* storage unavailable */}
    },
    matches(session) {
      const id=sessionId(session);
      if(!id||!session?.user?.id)return false;
      try {
        const marker=JSON.parse(storage.getItem(KEY));
        return marker?.sessionId===id&&marker?.userId===session.user.id;
      }catch{return false;}
    },
    clear(session) {
      // Do not clear another tab's current recovery marker.
      if(!this.matches(session))return;
      try {storage.removeItem(KEY);}catch{/* storage unavailable */}
    }
  };
}
