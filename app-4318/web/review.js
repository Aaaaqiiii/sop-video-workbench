import {$,app,api,bind,esc,time,notify,pp,projectUrl,media,link,mayLeave,bindTabKeys} from './common.js';
import {mp4Filename} from './video-files.mjs';
import {initSteps} from './steps.js';
let pendingExport,stepEditor,latestExport,latestExportJob,selectedExport;
const chapterChoices=new Map();
let refreshVersions,showPane,timer,epoch=0,readSerial=0,recheck,exportJob,draftJob;
const current=token=>token===epoch && !$('review').hidden;
const status={queued:'排队中',running:'处理中',succeeded:'成功',failed:'失败',review:'可预览',approved:'已批准',published:'已发布',working:'待修改',editing:'待修改',rendering:'渲染中',confirmed:'已确认',returned:'已退回',skipped:'已跳过'};
const name=value=>status[value] || value || '草稿';
const draftPath=()=>'/drafts/'+app.draft.id;
function message(error){return typeof error==='string'?error:error?.message || '';}
function jobText(j){
  if(!j)return '';
  const stages={probe:'读取素材',enhance:'本地处理定格放大区',render:'合成影片',done:'完成',queued:'排队',encode:'编码'};
  return name(j.status)+' · '+(stages[j.stage] || j.stage || '')+' · 第 '+j.attempt+' 次'+(j.error?' · '+message(j.error):'');
}
export async function createDraft(){
  if(app.cardDirty){notify('材料和工具清单还没保存，点一下“保存清单”再生成视频。',true);return;}
  if(!mayLeave())return;
  const result=await api(pp('/drafts'),'POST',{assetId:app.project.source.id,manualIds:(app.project.manuals || []).map(m=>m.id)});
  app.dirty=false;
  notify(result.job.status==='succeeded'?'草稿已就绪。':'正在生成「'+app.project.name+'」的草稿…');
  await showPane('dubbing',result.draft.id);
}
function reviewUrl(id){
  return projectUrl(app.project.id,'review',id);
}
function downloadLink(){
  const href=$('exportLink').getAttribute('href');
  $('downloadPanel').hidden=!href;
  if(!href)return;
  const name=mp4Filename($('exportName').value,app.project.name);
  const url=new URL(href,location.origin);
  url.searchParams.set('download','1');url.searchParams.set('name',name);
  $('downloadFilm').href=url.href;$('downloadFilm').download=name;
}
function versionList(selectedId){
  const list=$('versions'),focused=document.activeElement?.dataset.version;
  const html=app.versions.map(v=>{
    const active=v.id===selectedId;
    return '<span role="presentation" class="'+(active?'selected':'')+'"><button type="button" role="tab" data-slot="tabs-trigger" id="vt-'+esc(v.id)+'" aria-controls="versionPanel" aria-selected="'+active+'" tabindex="'+(active?0:-1)+'" data-state="'+(active?'active':'inactive')+'" data-version="'+esc(v.id)+'">V'+esc(v.version)+' <small>'+esc(v.id===app.project.publishedVersionId?'当前发布':name(v.status))+'</small></button></span>';
  }).join('') || '<p class="meta">暂无草稿</p>';
  if(list.innerHTML!==html){
    list.innerHTML=html;
    if(focused)document.getElementById('vt-'+selectedId)?.focus({preventScroll:true});
  }
  if(selectedId)$('versionPanel').setAttribute('aria-labelledby','vt-'+selectedId);
  else $('versionPanel').removeAttribute('aria-labelledby');
}
function showExport(){
  const doc=stepEditor?.selectedDocument();
  const teacher=app.role!=='viewer';
  const selectedStyle=$('exportChapters').checked;
  const fallback=app.draft?.exportVariants?.find(exp=>!!exp.showChapters===selectedStyle) ??
    (latestExport && !!latestExport.showChapters===selectedStyle ? latestExport : null);
  selectedExport=doc ? {id:doc.exportId,status:doc.videoStatus,url:doc.videoUrl} : fallback;
  exportJob=doc ? {id:doc.videoJobId,status:doc.videoStatus} : fallback && {id:fallback.jobId,status:fallback.status,error:fallback.error??(fallback.id===latestExport?.id?latestExportJob?.error:null)};
  const same=Boolean(selectedExport && app.project?.publication?.exportId===selectedExport.id);
  const waiting=doc && ['queued','running'].includes(doc.status);
  $('retryExport').hidden=exportJob?.status!=='failed' || !teacher;
  $('publish').hidden=!teacher || selectedExport?.status!=='succeeded';
  $('publish').disabled=!!waiting || stepEditor?.publicationPending() || (same && !stepEditor?.publicationNeedsUpdate(app.project.publication,selectedExport));
  $('publish').textContent=waiting?'正在生成步骤 PDF…':same?($('publish').disabled?'当前已发布':'更新已发布的步骤 PDF'):doc?.status==='failed'?'仅发布视频':'发布培训片';
  $('exportState').textContent=exportJob?.status==='succeeded'?'成片已就绪。':exportJob?.status==='failed'?'导出失败。'+message(exportJob.error):
    exportJob?'正在生成 MP4…':app.draft?.previewUrl?'草稿已就绪，可以导出。':'草稿生成后可以导出。';
  link($('exportLink'),selectedExport?.url);downloadLink();
}
async function render(id,token,serial){
  const d=id?await api('/drafts/'+encodeURIComponent(id)):null;
  if(!current(token) || serial!==readSerial)return false;
  let ex=null,ej=null,dj=null;
  if(d){
    [dj,ex]=await Promise.all([d.jobId?api('/jobs/'+d.jobId):null,d.latestExportId?api('/exports/'+d.latestExportId):null]);
    if(ex?.jobId && current(token))ej=await api('/jobs/'+ex.jobId);
  }
  if(!current(token) || serial!==readSerial)return false;
  app.draft=d;draftJob=dj;latestExport=ex;latestExportJob=ej;
  $('exportChaptersField').hidden=!(d?.clipList?.length>1);
  if(d && $('exportChapters').dataset.draft!==d.id){
    $('exportChapters').dataset.draft=d.id;
    $('exportChapters').checked=chapterChoices.get(d.id)??ex?.showChapters??!!d.chapters?.length;
    chapterChoices.set(d.id,$('exportChapters').checked);
  }
  const teacher=app.role!=='viewer';
  $('draftMetrics').textContent=d?'V'+d.version+' · '+name(d.status)+' · '+(d.frames ?? '—')+' 帧 · '+time(d.durationMs):'';
  $('jobState').textContent=d?(d.mode==='manual'?'手工修改':'本地剪辑规则')+' · '+(dj?jobText(dj):name(d.status)):'请在原片批注清单中生成草稿。';
  const boxed=d?.annotations.some(a=>['point','replay'].includes(a.kind) && a.box && Math.round(a.holdMs/40)>0 && d.reviewStates?.[a.id]?.status!=='skipped');
  $('enhanceVersion').hidden=!teacher || !boxed || Boolean(d.superResolution);
  if(boxed && d.superResolution && dj?.status==='succeeded')$('jobState').textContent+=' · 定格放大区已启用本地超分';
  if(boxed && !d.superResolution)$('jobState').textContent+=' · 历史版本未启用超分';
  media($('preview'),d?.previewUrl);link($('previewLink'),d?.previewUrl);
  stepEditor?.select(d);
  $('retryJob').hidden=dj?.status!=='failed';
  $('export').disabled=!teacher || !d?.previewUrl;
  showExport();
  if(d && $('exportName').dataset.draft!==d.id){
    $('exportName').dataset.draft=d.id;$('exportName').value=mp4Filename(app.project.name);
  }
  downloadLink();
  if(ex && pendingExport===ex.id && ['succeeded','failed'].includes(ex.status)){
    pendingExport=null;
    notify(ex.status==='succeeded'?'「'+app.project.name+'」已导出，可以下载。':'导出失败，请查看下方原因。',ex.status==='failed');
  }
  if(d)app.versions=app.versions.map(v=>v.id===d.id?d:v);
  versionList(id);
  // The job can finish between the draft and job GETs. Read its linked media on the next poll.
  return [dj,ej,...(d?.exportVariants??[])].some(j=>j && ['queued','running'].includes(j.status))
    || (dj?.status==='succeeded' && !d.previewUrl)
    || (ej?.status==='succeeded' && !ex.url);
}
export function leaveReview(){
  if(stepEditor && !stepEditor.canLeave())return false;
  latestExport=latestExportJob=selectedExport=null;stepEditor?.invalidate();
  ++epoch;clearTimeout(timer);recheck=null;pendingExport=null;
  $('queryNotice').hidden=true;$('queryMessage').textContent='';
  return true;
}
function lockDraft(locked){
  for(const card of $('review').querySelectorAll('.card')) {
    if(!card.contains($('versions')))card.inert=locked;
  }
}
async function readDraft(id,token,reloadList){
  if(!current(token))return false;
  const serial=++readSerial;
  clearTimeout(timer);recheck=null;
  try{
    if(reloadList){
      await refreshVersions(()=>current(token));
      if(!current(token) || serial!==readSerial)return false;
      reloadList=false;
      id ||= app.versions[0]?.id;
      versionList(id);
      if(id)history.replaceState(null,'',reviewUrl(id));
    }
    const pending=await render(id,token,serial);
    if(!current(token) || serial!==readSerial)return false;
    $('queryNotice').hidden=true;$('queryMessage').textContent='';
    lockDraft(false);
    if(pending)timer=setTimeout(()=>readDraft(id,token,false),900);
    return true;
  }catch(error){
    if(!current(token) || serial!==readSerial)return false;
    const transient=!error.status || error.status>=500 || [408,429].includes(error.status);
    $('queryMessage').textContent=(transient?'任务状态查询中断，将自动重新查询。':'任务状态查询失败。')+' '+error.message;
    $('queryNotice').hidden=false;
    recheck=()=>readDraft(id,token,reloadList);
    if(transient)timer=setTimeout(recheck,1800);
    return false;
  }
}
export function showDraft(id,reloadList=false){
  if(!leaveReview())return false;
  lockDraft(true);
  versionList(id);media($('preview'),null);link($('previewLink'),null);
  $('exportState').textContent='';
  link($('exportLink'),null);downloadLink();$('enhanceVersion').hidden=$('retryJob').hidden=$('retryExport').hidden=$('publish').hidden=true;
  $('draftMetrics').textContent='';$('jobState').textContent='正在读取版本…';
  if(id)history.replaceState(null,'',reviewUrl(id));
  return readDraft(id,epoch,reloadList);
}
function refresh(token){
  if(!current(token))return false;
  return readDraft(app.draft.id,++epoch,true);
}
function bindAction(id,fn,event){
  bind(id,async e=>{
    const token=epoch;
    try{await fn(e,token);}catch(error){if(current(token))throw error;}
  },event);
}
export function initReview(versions,pane){
  refreshVersions=versions;showPane=pane;
  stepEditor=initSteps(()=>current(epoch) && app.draft ? readDraft(app.draft.id,epoch,false) : false,showExport);
  $('exportChapters').addEventListener('change',()=>{if(app.draft)chapterChoices.set(app.draft.id,$('exportChapters').checked);});
  $('exportName').addEventListener('input',downloadLink);
  bind('editNotes',()=>showPane('source'));
  bindAction('enhanceVersion',async(e,token)=>{
    const result=await api(pp('/drafts'),'POST',{draftId:app.draft.id,enhanceDetails:true});
    if(current(token))await showDraft(result.draft.id,true);
  });
  $('versions').addEventListener('click',e=>{const id=e.target.closest('[data-version]')?.dataset.version;if(id)void showDraft(id);});
  bindTabKeys($('versions'));
  $('checkAgain').addEventListener('click',()=>recheck?.());
  bindAction('export',async(e,token)=>{
    const r=await api(draftPath()+'/exports','POST',{profile:'1080p',showChapters:$('exportChapters').checked});
    if(!current(token))return;
    pendingExport=r.export.id;notify('正在导出「'+app.project.name+'」…');
    await refresh(token);
  });
  bindAction('retryJob',async(e,token)=>{await api('/jobs/'+draftJob.id+'/retry','POST',{});await refresh(token);});
  bindAction('retryExport',async(e,token)=>{await api('/jobs/'+exportJob.id+'/retry','POST',{});if(await refresh(token))notify('正在从当前版本重新导出');});
  bindAction('publish',async(e,token)=>{
    if(!selectedExport)return;
    const doc=stepEditor?.selectedDocument();
    const expected=doc?.status==='succeeded'?doc.id:null;
    app.project.publication=await api('/exports/'+selectedExport.id+'/publish','POST',{stepDocumentId:expected,...stepEditor.publicationRevision()});
    if(!current(token))return;
    await showPane('published');
    if(!$('published').hidden)notify('培训片已发布');
  });
}

