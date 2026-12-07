export const $ = id => document.getElementById(id);
export const app = {role:null,project:null,versions:[],annotations:[],draft:null,dirty:false};
export const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
export function time(ms) {
  const n = Math.max(0,Math.round(ms || 0));
  return String(Math.floor(n/60000)).padStart(2,'0')+':'+String(Math.floor(n/1000)%60).padStart(2,'0')+'.'+String(n%1000).padStart(3,'0');
}
export function notify(message,bad=false) {
  $('noticeMessage').textContent=message;
  $('notice').hidden=!message;
  $('notice').classList.toggle('bad',bad);
}
export async function api(path,method='GET',body) {
  const res=await fetch('/api'+path,{method,cache:'no-store',headers:body ? {'Content-Type':'application/json'} : {},body:body ? JSON.stringify(body) : undefined});
  if(res.status===204) return null;
  const result=await res.json().catch(()=>({}));
  if(!res.ok){
    if(res.status===401 && app.role)location.replace('/login?next='+encodeURIComponent(location.pathname+location.search));
    const error=new Error(result.error?.message || '服务请求失败（'+res.status+'）');
    error.code=result.error?.code;
    error.status=res.status;
    error.details=result.error?.details || {};
    throw error;
  }
  return result;
}
export function bind(id,fn,event='click') {
  $(id).addEventListener(event,async e=>{
    if(event==='submit') e.preventDefault();
    const control=event==='submit' ? e.submitter : $(id);
    if(control?.dataset.pending) return;
    if(control) control.dataset.pending='1';
    try { await fn(e); } catch(error) {notify(error.message,true);}
    finally {if(control) delete control.dataset.pending;}
  });
}
export const pp = suffix => '/projects/'+encodeURIComponent(app.project.id)+suffix;
export function projectUrl(id,pane='source',version=''){
  const q=new URLSearchParams({p:id,tab:pane});
  if(version) q.set('v',version);
  return '/?'+q;
}
export async function uploadAsset(blob,fields,onProgress=()=>{},key=''){
  const memo=key && sessionStorage.getItem(key);
  let up;
  if(memo) {
    try {up=await api('/uploads/'+memo);} catch(error){if(error.status!==404) throw error;}
  }
  if(!up){
    up=await api(pp('/uploads'),'POST',{filename:blob.name,byteLength:blob.size,mimeType:blob.type,...fields});
    if(key) sessionStorage.setItem(key,up.id);
  }
  const path='/uploads/'+encodeURIComponent(up.id);
  let offset=up.offset || 0;
  while(offset<blob.size) {
    const chunk=blob.slice(offset,offset+4*1024*1024);
    const res=await fetch('/api'+path,{method:'PUT',headers:{'Upload-Offset':String(offset),'Content-Type':'application/octet-stream'},body:chunk});
    const out=await res.json();
    if(!res.ok) throw new Error(out.error?.message || '上传中断，请重试');
    if(out.offset<=offset) throw new Error('服务未确认本次上传，请重试');
    offset=out.offset;
    if(offset<blob.size) onProgress(Math.floor(offset/blob.size*100));
  }
  onProgress(100);
  const asset=await api(path+'/complete','POST',{});
  if(key) sessionStorage.removeItem(key);
  return asset;
}
export function safeLink(value){
  if(!value) return '';
  const url=new URL(value,location.origin);
  return url.origin===location.origin && url.pathname.startsWith('/api/media/') ? url.href : '';
}
export function media(el,url){
  const src=safeLink(url);
  if(el.getAttribute('src')!==(src || null)){
    if(src) el.src=src; else el.removeAttribute('src');
    el.load();
  }
  el.hidden=!src;
}
export function link(el,url){
  const src=safeLink(url);
  if(src) el.href=src; else el.removeAttribute('href');
  el.hidden=!src;
}
export function mayLeave(){
  return !app.dirty || window.confirm('这条批注尚未保存，离开并放弃修改？');
}
window.addEventListener('beforeunload',e=>{if(app.dirty || app.cardDirty){e.preventDefault();e.returnValue='';}});


export function bindTabKeys(list){
  list.addEventListener('keydown',e=>{
    const tabs=Array.from(list.querySelectorAll('[role=tab]')),index=tabs.indexOf(e.target);
    if(index<0 || !['ArrowRight','ArrowLeft','Home','End'].includes(e.key))return;
    e.preventDefault();
    const next=e.key==='Home'?0:e.key==='End'?tabs.length-1:(index+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
    tabs[next].focus();if(next!==index)tabs[next].click();
  });
}
