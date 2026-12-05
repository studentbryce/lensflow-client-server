import {useCallback,useEffect,useId,useRef,useState} from 'react';
import {useLocation} from 'react-router-dom';
import {BiCheckCircle,BiErrorCircle,BiTrash} from 'react-icons/bi';
import {ConfirmationContext} from '../context/confirmationStore';
import './ConfirmationDialog.css';

function ConfirmationDialog({request,onResolve}){
 const dialog=useRef(null);
 const cancel=useRef(null);
 const titleId=useId(),descriptionId=useId();
 useEffect(()=>{
  const node=dialog.current;
  if(node&&!node.open){node.showModal();cancel.current?.focus();}
  return ()=>{if(node?.open)node.close();};
 },[]);
 const destructive=request.variant==='danger';
 const Symbol=destructive?BiTrash:request.variant==='warning'?BiErrorCircle:BiCheckCircle;
 return <dialog ref={dialog} className={`lf-confirm-dialog lf-confirm-dialog--${request.variant}`}
  aria-labelledby={titleId} aria-describedby={descriptionId}
  onCancel={event=>{event.preventDefault();onResolve(false);}}>
  <div className="lf-confirm-icon" aria-hidden="true"><Symbol/></div>
  <h2 id={titleId}>{request.title}</h2>
  <p id={descriptionId}>{request.message}</p>
  <div className="lf-confirm-actions">
   <button ref={cancel} type="button" className="lf-confirm-cancel" onClick={()=>onResolve(false)}>{request.cancelLabel}</button>
   <button type="button" className="lf-confirm-accept" onClick={()=>onResolve(true)}>{request.confirmLabel}</button>
  </div>
 </dialog>;
}

export default function ConfirmationProvider({children}){
 const {key:routeKey}=useLocation();
 const [request,setRequest]=useState(null);
 const pending=useRef(null);
 const confirm=useCallback((message,{title='Confirm action',confirmLabel='Confirm',cancelLabel='Cancel',variant='default'}={})=>{
  // Only one decision may be active. A second request is cancelled, not queued.
  if(pending.current)return Promise.resolve(false);
  return new Promise(resolve=>{
   const next={message:String(message),title,confirmLabel,cancelLabel,variant,routeKey,resolve};
   pending.current=next;
   setRequest(next);
  });
 },[routeKey]);
 const finish=useCallback((active,accepted)=>{
  if(pending.current!==active)return;
  pending.current=null;
  setRequest(null);
  active.resolve(accepted);
 },[]);
 // Browser navigation or unmount cancels the pending operation.
 useEffect(()=>()=>{
  const active=pending.current;
  if(active?.routeKey===routeKey){pending.current=null;active.resolve(false);setRequest(null);}
 },[routeKey]);
 return <ConfirmationContext.Provider value={confirm}>
  {children}
  {request&&request.routeKey===routeKey&&<ConfirmationDialog request={request} onResolve={value=>finish(request,value)}/>}
 </ConfirmationContext.Provider>;
}
