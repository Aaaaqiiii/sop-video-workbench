import {$,app,api,bind,esc,time,notify} from './common.js';

const fps=25;
export function initSteps(onExportChange,onPresentationChange){
  const video=$('preview'), rows=$('stepRows');
  let draft=null, saved=null, steps=[], candidate=null, dragged=null;
  let dirty=false, busy=false, timer, generation=0, conflict=false;

  const path=()=>'/drafts/'+encodeURIComponent(draft.id);
  const active=()=>Boolean(draft?.previewUrl && saved && !$('review').hidden);
  const chosen=()=>saved?.documents?.find(doc=>doc.showChapters===$('exportChapters').checked);
  function remember(doc){
    if(!saved || doc.revision!==saved.revision || doc.previewJobId!==saved.previewJobId)return;
    saved.documents=saved.documents.filter(other=>other.showChapters!==doc.showChapters).concat(doc);
  }
  function controls(){
    const editing=active() && !busy;
    $('stepCapture').disabled=!editing || video.readyState<1;
    $('stepPicker').hidden=candidate===null;
    $('stepPosition').textContent=candidate===null?'':time(candidate*40)+' · 第 '+(candidate+1)+' 帧';
    $('stepPrevious').disabled=!editing || candidate===null || candidate<=0;
    $('stepNext').disabled=!editing || candidate===null || candidate>=draft.frames-1;
    $('stepAdd').disabled=!editing || candidate===null || steps.length>=60;
    const allFrames=steps.every(s=>Number.isInteger(s.frame));
    $('stepSave').disabled=!editing || !dirty || conflict || !allFrames;
    $('stepLayout').disabled=!editing || !steps.length || !allFrames;
    $('stepCopy').disabled=!editing || conflict;
    rows.inert=!editing;
    syncPublish();
    $('stepReload').hidden=!conflict;
    $('exportSteps').disabled=!editing || !steps.length || !allFrames || conflict;
    const doc=!dirty && chosen();
    const stateText={queued:'步骤 PDF 已排队',running:'正在生成步骤 PDF',succeeded:'步骤 PDF 已就绪',failed:'步骤 PDF 生成失败'};
    $('stepDocumentState').textContent=doc?(stateText[doc.status]||'')+(doc.error?.message?' · '+doc.error.message:''):'';
    $('stepRetry').hidden=doc?.status!=='failed';
    for(const id of ['stepPdfDownload','stepPdfPreview']){
      const link=$(id),ready=Boolean(doc?.status==='succeeded' && doc.url);
      link.hidden=!ready;
      if(ready){
        link.href=doc.url+(id==='stepPdfDownload'?'?download=1':'');
        if(id==='stepPdfDownload')link.download='步骤清单.pdf';
      }else link.removeAttribute('href');
    }
  }
  function invalidate(){
    generation++;clearTimeout(timer);
    draft=saved=null;steps=[];dirty=busy=conflict=false;candidate=null;
    rows.replaceChildren();$('stepEditor').hidden=true;$('stepMessage').textContent='';controls();
  }
  function canLeave(){
    if(busy){notify('正在保存或提交导出，请稍候。');return false;}
    return !dirty || window.confirm('步骤清单还没保存，放弃修改并离开？');
  }
  function thumb(frame){return '/api'+path()+'/step-frame/'+frame+'?previewJobId='+encodeURIComponent(saved.previewJobId);}
  function newId(){return Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');}
  function list(){
    rows.innerHTML=steps.map((step,i)=>{
      const picture=step.frame===null?'待重新选图':'<img loading="lazy" alt="" src="'+esc(thumb(step.frame))+'"><span>'+time(step.frame*40)+'</span>';
      return '<li data-id="'+esc(step.id)+'"><button type="button" data-action="jump" aria-label="跳到步骤 '+(i+1)+'" '+(step.frame===null?'disabled':'')+'>'+picture+'</button><div><label>步骤 '+(i+1)+' 标题<input maxlength="100" class="ui-field" data-field="title" value="'+esc(step.title)+'"></label><label>操作说明<textarea class="ui-field" maxlength="4000" data-field="description">'+esc(step.description)+'</textarea></label><div class="step-row-tools"><button type="button" draggable="true" aria-label="拖动调整步骤顺序">拖动排序</button><button type="button" data-action="up" '+(!i?'disabled':'')+'>上移</button><button type="button" data-action="down" '+(i===steps.length-1?'disabled':'')+'>下移</button><button type="button" data-action="replace">替换截图</button><button type="button" data-action="delete">删除步骤</button></div></div></li>';
    }).join('');
    controls();
  }
  function syncPublish(){
    onPresentationChange();
  }
  function markDirty(){
    dirty=true;$('stepMessage').textContent=conflict?'此版本的步骤已在别处修改，请重新读取。':'步骤清单尚未保存。';controls();
  }
  function apply(result){
    saved=result;steps=result.steps.map(s=>({...s}));dirty=conflict=false;
    list();track();
  }
  async function load(){
    const token=generation;
    try{
      const result=await api(path()+'/steps');
      if(token!==generation)return;
      apply(result);$('stepMessage').textContent='';syncPublish();
    }catch(error){
      if(token===generation){conflict=true;$('stepMessage').textContent=error.message;controls();}
    }
  }
  function select(d){
    if(d?.id===draft?.id && d?.jobId===draft?.jobId && d?.previewUrl===draft?.previewUrl){controls();return;}
    invalidate();draft=d;
    if(!d?.previewUrl)return;
    const others=app.versions.filter(other=>other.id!==d.id);
    $('stepSourceVersion').replaceChildren(...others.map(other=>new Option('V'+other.version,other.id)));
    $('stepReuse').hidden=!others.length;$('stepReuse').open=false;
    $('stepEditor').hidden=false;
    void load();
  }
  function move(from,to){
    if(from<0 || to<0 || to>=steps.length || from===to)return;
    const [s]=steps.splice(from,1);steps.splice(to,0,s);markDirty();list();
  }
  function seek(frame){
    video.pause();
    video.currentTime=frame/fps;
  }
  function capture(){
    if(!active() || video.readyState<1 || !Number.isFinite(video.currentTime))return;
    video.pause();candidate=Math.min(draft.frames-1,Math.max(0,Math.floor(video.currentTime*fps+1e-7)));
    seek(candidate);controls();
  }
  function track(){
    clearTimeout(timer);
    const pdf=chosen();
    if(!pdf || !['running','queued'].includes(pdf.status))return;
    const id=pdf.id,token=generation;
    timer=setTimeout(async()=>{
      try{
        const doc=await api('/step-documents/'+encodeURIComponent(id));
        if(token!==generation || id!==chosen()?.id)return;
        remember(doc);controls();
        if(['failed','succeeded'].includes(doc.status))onExportChange();
      }catch(error){if(token===generation)$('stepDocumentState').textContent='正在重新查询步骤导出状态。'+error.message;}
      if(token===generation)track();
    },1000);
  }
  async function save(){
    if(!dirty)return true;
    if(conflict)return false;
    if(steps.some(s=>!s.title.trim())){notify('请给每个步骤填写标题。',true);return false;}
    const token=generation;
    try{
      const result=await api(path()+'/steps','PUT',{revision:saved.revision,previewJobId:saved.previewJobId,steps});
      if(token!==generation)return false;
      apply(result);$('stepMessage').textContent='步骤清单已保存。';return true;
    }catch(error){
      if(error.status===409){conflict=true;$('stepMessage').textContent='此版本的步骤已更改。本页修改仍在，请复制需要保留的文字后重新读取。';controls();return false;}
      throw error;
    }
  }
  async function perform(fn){
    if(busy || !active())return;
    busy=true;controls();
    try{await fn();}finally{busy=false;controls();}
  }
  bind('stepLayout',()=>{
    $('stepSheets').innerHTML=steps.map((s,i)=>'<article><small>'+esc(app.project.name)+' · V'+draft.version+' · 步骤 '+(i+1)+'</small><h4>'+esc(s.title)+'</h4><img loading="lazy" src="'+esc(thumb(s.frame))+'" alt="步骤 '+(i+1)+'"><p>'+esc(s.description)+'</p><small>'+time(s.frame*40)+'</small></article>').join('');
    $('stepLayoutDialog').showModal();
  });
  bind('closeStepLayout',()=>$('stepLayoutDialog').close());
  bind('stepCopy',()=>perform(async()=>{
    const source=$('stepSourceVersion').value, token=generation;
    if(!source)return;
    const data=await api('/drafts/'+encodeURIComponent(source)+'/steps');
    if(token!==generation)return;
    if(!data.steps.length){notify('所选版本还没有保存步骤。');return;}
    if(steps.length+data.steps.length>60){notify('复制后会超过每个版本 60 个步骤的上限。',true);return;}
    steps.push(...data.steps.map(s=>({id:newId(),frame:null,title:s.title,description:s.description})));
    markDirty();list();$('stepMessage').textContent='已复制说明。请为每个待选图的步骤截取当前版本的新画面。';
  }));
  bind('stepSave',()=>perform(save));
  bind('stepReload',async()=>{
    if(busy || !draft || (dirty && !window.confirm('重新读取后将替换本页尚未保存的步骤，继续？')))return;
    busy=true;controls();try{await load();}finally{busy=false;controls();}
  });
  bind('stepCapture',capture);
  for(const [id,delta] of [['stepPrevious',-1],['stepNext',1]])bind(id,()=>{
    if(candidate===null)return;candidate=Math.max(0,Math.min(draft.frames-1,candidate+delta));seek(candidate);controls();
  });
  bind('stepAdd',()=>{
    if(candidate===null || steps.length>=60)return;
    const id=newId();
    steps.push({id,frame:candidate,title:'步骤 '+(steps.length+1),description:''});candidate=null;markDirty();list();
  });
  rows.addEventListener('input',e=>{
    const field=e.target.dataset.field;if(!['title','description'].includes(field))return;
    const step=steps.find(s=>s.id===e.target.closest('li').dataset.id);if(step){step[field]=e.target.value;markDirty();}
  });
  rows.addEventListener('click',e=>{
    const action=e.target.closest('[data-action]')?.dataset.action;
    const index=steps.findIndex(s=>s.id===e.target.closest('li')?.dataset.id);
    if(!action || index<0 || busy)return;
    if(action==='jump'){candidate=steps[index].frame;seek(candidate);controls();return;}
    if(action==='up' || action==='down'){move(index,index+(action==='up'?-1:1));return;}
    if(action==='replace'){if(candidate===null){notify('先暂停到新画面，点「截为步骤图」，再替换截图。');return;}steps[index].frame=candidate;candidate=null;}
    if(action==='delete')steps.splice(index,1);
    markDirty();list();
  });
  rows.addEventListener('dragstart',e=>{if(e.target.closest('[draggable=true]')){dragged=e.target.closest('li').dataset.id;e.dataTransfer.setData('text/plain',dragged);}});
  rows.addEventListener('dragover',e=>{if(dragged)e.preventDefault();});
  rows.addEventListener('drop',e=>{if(!dragged)return;e.preventDefault();move(steps.findIndex(s=>s.id===dragged),steps.findIndex(s=>s.id===e.target.closest('li')?.dataset.id));dragged=null;});
  rows.addEventListener('dragend',()=>{dragged=null;});
  bind('exportSteps',()=>perform(async()=>{
    const token=generation;
    if(!steps.length || !await save())return;
    const result=await api(path()+'/step-exports','POST',{previewJobId:saved.previewJobId,revision:saved.revision,showChapters:$('exportChapters').checked});
    if(token!==generation)return;
    remember(result.document);controls();track();await onExportChange();
  }));
  bind('stepRetry',()=>perform(async()=>{
    const doc=chosen();if(!doc)return;
    remember(await api('/step-documents/'+encodeURIComponent(doc.id)+'/retry','POST',{}));
    controls();track();await onExportChange();
  }));
  video.addEventListener('loadedmetadata',controls);
  $('exportChapters').addEventListener('change',()=>{controls();track();});
  $('stepLayoutDialog').addEventListener('close',()=>$('stepSheets').replaceChildren());
  window.addEventListener('beforeunload',e=>{if(dirty||busy){e.preventDefault();e.returnValue='';}});
  return {select,invalidate,canLeave,publicationPending:()=>Boolean(draft?.previewUrl && (!saved || dirty || conflict || busy)),publicationRevision:()=>saved ? {previewJobId:saved.previewJobId,stepRevision:saved.revision} : {},selectedDocument:()=>active() && !dirty ? chosen() : null,publicationNeedsUpdate(publication,exp){
    if(!saved || !publication || publication.exportId!==exp?.id || dirty)return false;
    const doc=chosen();
    if(doc?.status==='succeeded' && doc.exportId===exp.id)return publication.stepDocumentId!==doc.id;
    return !steps.length && Boolean(publication.stepDocumentId);
  }};
}
