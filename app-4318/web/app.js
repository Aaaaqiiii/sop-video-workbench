import {$,app,api,bind,esc,notify,pp,projectUrl,uploadAsset,media,link,safeLink,mayLeave,bindTabKeys} from './common.js';
import {initEditor,loadNotes,closeEditor,recordingActive} from './editor.js';
import {initProduction,refreshProduction,onDubbing,leaveDubbing,activeDubId,showShare,addFiles,waitForWorkspace} from './production.js';
import {videoAccept,videoFormatHint} from './video-files.mjs';
import {initReview,showDraft,leaveReview,createDraft} from './review.js';
import {showInteraction} from './interaction.js';
let projects=[],pane='',paneEpoch=0;
const referenceHash='7dd983f485489ef8ed7f418d76ab201433f5631e490eb986bc0232af88b0549b';
const software=p=>p.source?.sha256===referenceHash || /^T-500ULTRA$/i.test(p.model?.trim());
let models=[], deletedProjects=[], deletedModels=[], deletion=null, canDeleteProjects=false;
let trashRefresh;
const folder = new URLSearchParams(location.search).get('folder');
const folderUrl = name => '/?' + new URLSearchParams({folder:name});
function deleteButton(kind,key,label){
  if(!canDeleteProjects)return '';
  return '<button type="button" class="danger library-delete" data-remove="'+kind+'" data-key="'+esc(key)+'">'+label+'</button>';
}
function projectRow(p){
  const destination=app.role==='viewer'?'published':'source';
  const legacyVideo=safeLink(p.publication?.url || p.source?.url);
  const image=p.coverUrl?'<img loading="lazy" src="'+esc(p.coverUrl)+'" alt="">':legacyVideo?'<video muted playsinline preload="metadata" aria-hidden="true" src="'+esc(legacyVideo)+'#t=0.25"></video>':'<span>待上传视频</span>';
  return '<article class="project-entry"><a href="'+esc(projectUrl(p.id,destination))+'"><div class="project-picture">'+image+(software(p)?'<span class="film-label">软件演示</span>':'')+'</div><div class="project-caption"><h3>'+esc(p.name)+'</h3><small class="publication-status">'+(p.publishedVersionId?'已发布':'制作中')+'</small></div></a>'+deleteButton('project',p.id,'删除项目')+'</article>';
}
function listProjects(){
  const query=$('search').value.trim().toLowerCase();
  const inside=folder!==null;
  const groups=new Map(models.map(name=>[name,[]]));
  for(const project of projects){
    const key=project.model || '';
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(project);
  }
  $('folderBack').hidden=!inside;
  $('libraryTitle').textContent=inside?(folder || '未分机型'):'机型文件夹';
  if(inside){
    const allItems=groups.get(folder) || [];
    const items=allItems.filter(p=>p.name.toLowerCase().includes(query));
    $('projectCount').textContent=items.length+' 个项目';
    $('projectList').innerHTML=items.map(projectRow).join('') || '<p class="empty">'+(query?'没有匹配的项目':'这个机型还没有项目。')+'</p>';
    if(folder && models.includes(folder) && !allItems.length){
      $('projectList').insertAdjacentHTML('beforeend',deleteButton('model',folder,'删除空机型'));
    }
    return;
  }
  const cards=[];
  for(const [model,items] of [...groups].sort(([a],[b])=>a.localeCompare(b,'zh-CN'))){
    const title=model || '未分机型';
    const hits=items.filter(p=>p.name.toLowerCase().includes(query));
    if(query && !title.toLowerCase().includes(query) && !hits.length)continue;
    const matches=query?hits.map(p=>'<div class="folder-result"><a class="folder-hit" href="'+esc(projectUrl(p.id,app.role==='viewer'?'published':'source'))+'">'+esc(p.name)+'</a>'+deleteButton('project',p.id,'删除项目')+'</div>').join(''):'';
    cards.push('<article class="model-folder"><a class="folder-open" href="'+esc(folderUrl(model))+'"><i aria-hidden="true"></i><span><strong>'+esc(title)+'</strong><small>'+items.length+' 个项目</small></span></a>'+matches+(model && !items.length?deleteButton('model',model,'删除空机型'):'')+'</article>');
  }
  $('projectCount').textContent=cards.length+' 个机型';
  $('projectList').innerHTML=cards.join('') || '<p class="empty">'+(query?'没有匹配的机型或项目':'暂无机型文件夹')+'</p>';
}
async function versions(stillCurrent=()=>true){
  const data=await api(pp('/versions'));
  if(!stillCurrent())return;
  app.versions=data.versions;
  app.project.publishedVersionId=data.publishedVersionId || null;
  $('publishedLink').hidden=!data.publishedVersionId || app.role==='viewer';
  $('publishedLink').href=projectUrl(app.project.id,'published');
}
async function showPane(next,versionId){
  if(pane==='source' && next!=='source' && !mayLeave()) return;
  if(pane==='source' && next!=='source') closeEditor();
  if(pane==='review' && next!=='review' && !leaveReview())return;
  if(pane==='dubbing' && next==='dubbing')return;
  const token=++paneEpoch;
  const fromDubbing=pane==='dubbing';
  if(pane==='dubbing'){
    if(next==='review')versionId??=activeDubId();
    await leaveDubbing();
    if(token!==paneEpoch)return;
  }
  pane=app.role==='viewer'?'published':next;
  if(!['source','dubbing','review','published'].includes(pane)) pane='source';
  for(const id of ['source','dubbing','review','published']) {
    $(id).hidden=id!==pane;
    if(id!==pane) $(id).querySelector('video')?.pause();
  }
  for(const b of $('tabs').querySelectorAll('button')){
    const active=b.dataset.pane===pane;b.setAttribute('aria-selected',String(active));b.tabIndex=active?0:-1;
  }
  history.replaceState(null,'',projectUrl(app.project.id,pane,versionId));
  if(pane==='source' && fromDubbing){app.project=await api('/projects/'+encodeURIComponent(app.project.id));await refreshProduction();await loadNotes();}
  else if(pane==='dubbing')await onDubbing(versionId,()=>pane==='dubbing'&&token===paneEpoch);
  else if(pane==='review'){
    await showDraft(versionId,true);
  }else if(pane==='published') {
    const [project]=await Promise.all([api(pp('')),versions(()=>token===paneEpoch)]);
    if(token!==paneEpoch)return;
    const pub=project.publication;
    const d=app.versions.find(v=>v.id===pub?.draftId);
    const url=pub?.url;
    media($('publicVideo'),url);
    $('publicVersion').textContent=d?'当前发布版本 V'+d.version:'';
    $('publicInfo').innerHTML=safeLink(url)?'<a href="'+esc(safeLink(url))+'" target="_blank" rel="noopener">打开正式 MP4 ↗</a>':'暂无可播放的发布版本。';
    if(pub?.stepDocumentUrl && /^\/watch\/watch_[a-f0-9-]+\/steps\.pdf$/.test(pub.stepDocumentUrl)){
      const pdf=document.createElement('a');
      pdf.href=pub.stepDocumentUrl+'?export='+encodeURIComponent(pub.exportId);pdf.textContent='下载步骤 PDF';pdf.download='';
      $('publicInfo').append('　',pdf);
    }
    let interaction=$('publishedInteraction');
    if(!interaction){
      interaction=document.createElement('div');interaction.id='publishedInteraction';
      $('publicInfo').after(interaction);
    }
    if(safeLink(url))showInteraction(interaction,project.id,pub.exportId);
    else interaction.replaceChildren();
    if(d && app.role!=='viewer')await showShare();
  }
}
async function loadProject(id){
  app.project=await api('/projects/'+encodeURIComponent(id));
  const p=app.project;
  if(!Object.hasOwn(p,'coverUrl'))notify('此入口仍连接旧后台。新版服务就绪后请重新打开工作台。');
  for(const label of document.querySelectorAll('[data-software]'))label.hidden=!software(p);
  $('projectName').textContent=p.name;
  $('deleteProject').hidden=app.role==='viewer' || p.canDelete!==true;
  $('projectMeta').textContent=p.model || '未分机型';
  $('work').hidden=false;
  $('tabs').hidden=app.role==='viewer';
  await versions();
  if(app.role!=='viewer'){
    if(!p.source) $('materials').parentElement.prepend($('materials'));
    await initProduction();
    initEditor();
    await loadNotes();
    initReview(versions,showPane);
    const files=[p.source,...(p.manuals || [])].filter(Boolean);
    $('fileCount').textContent=files.length+' 份';
    $('assets').innerHTML=files.map(f=>'<a target="_blank" rel="noopener" href="'+esc(safeLink(f.url))+'">'+esc([f.filename,f.label,f.page?'第 '+f.page+' 页':''].filter(Boolean).join(' · '))+'</a>').join('');
    $('materials').open=!p.source;
    $('manualId').innerHTML='<option value="">无手册引用</option>'+(p.manuals || []).map(m=>'<option value="'+esc(m.id)+'">'+esc(m.filename)+'</option>').join('');
    bind('generate',async()=>{await waitForWorkspace();await createDraft();});
  }
  const q=new URLSearchParams(location.search);
  await showPane(q.get('tab') || 'source',q.get('v') || '');
}
bindTabKeys($('tabs'));
$('tabs').addEventListener('click',e=>{
  if(e.target.dataset.pane) showPane(e.target.dataset.pane).catch(err=>notify(err.message,true));
});
bind('newFolder',()=>{$('folderForm').reset();$('folderDialog').showModal();$('folderName').focus();});
bind('cancelFolder',()=>$('folderDialog').close());
bind('folderForm',async()=>{
  const result=await api('/models','POST',{name:$('folderName').value.trim()});
  location.assign(folderUrl(result.model));
},'submit');
function modelSelection(){
  const create=Boolean($('model').selectedOptions[0]?.dataset.create);
  $('newModelLabel').hidden=!create;$('newModelName').required=create;
}
bind('newProject',()=>{
  $('createForm').reset();
  const select=$('model');select.replaceChildren();
  if(folder===null && models.length){const choose=new Option('请选择机型','');choose.disabled=true;select.add(choose);}
  for(const model of models)select.add(new Option(model,model));
  if(folder==='' && !models.includes(''))select.add(new Option('未分机型',''));
  const create=new Option('＋ 新建机型','');create.dataset.create='1';select.add(create);
  if(folder!==null)select.value=folder;
  if(!models.length && folder!=='')select.selectedIndex=select.options.length-1;
  modelSelection();$('createDialog').showModal();
  ($('newModelLabel').hidden?$('name'):$('newModelName')).focus();
});
$('model').addEventListener('change',modelSelection);
bind('cancelCreate',()=>$('createDialog').close());
bind('createForm',async()=>{
  const name=$('name').value.trim();
  const option=$('model').selectedOptions[0];
  if(!name || !option || option.disabled)throw new Error('请选择机型并填写项目名称');
  let model=option.value;
  if(option.dataset.create)model=(await api('/models','POST',{name:$('newModelName').value.trim()})).model;
  const p=await api('/projects','POST',{name,model});
  location.assign(projectUrl(p.id));
},'submit');
async function loadLibrary(){
  const library=await api('/projects');projects=library.projects;models=library.models ?? [...new Set(projects.map(p=>p.model).filter(Boolean))];
  canDeleteProjects=app.role!=='viewer' && Array.isArray(library.deletedProjects);
  deletedProjects=library.deletedProjects ?? [];deletedModels=library.deletedModels ?? [];
  $('trash').hidden=!canDeleteProjects;
  $('trashCount').textContent=String(deletedProjects.length+deletedModels.length);
  clearTimeout(trashRefresh);
  if(library.trashExpiresAt)trashRefresh=setTimeout(()=>loadLibrary().catch(e=>notify(e.message,true)),Math.max(0,library.trashExpiresAt-Date.now()));
  const row=(kind,key,title)=>'<div class="trash-row"><span>'+esc(title)+'</span><button data-restore="'+kind+'" data-key="'+esc(key)+'">恢复</button></div>';
  $('trashItems').innerHTML=deletedProjects.map(p=>row('project',p.id,p.name+'（'+(p.model || '未分机型')+'）')).concat(deletedModels.map(m=>row('model',m,'机型文件夹 · '+m))).join('') || '回收站为空';
  listProjects();
}
function askDelete(kind,key){
  const p=kind==='project'?(app.project?.id===key?app.project:projects.find(p=>p.id===key)):null;
  if(kind==='project' && !p)return;
  if(p && app.project?.id===key && recordingActive())throw new Error('请先结束录音并等待保存，再删除项目。');
  deletion={kind,key,model:p?.model || ''};
  $('deleteTitle').textContent=kind==='project'?'删除项目“'+p.name+'”？':'删除空机型“'+key+'”？';
  $('deleteMessage').textContent=kind==='project'?'项目会在回收站保留 7 天。期间可以恢复，恢复后已发布的链接也能继续播放。':'文件夹会在回收站保留 7 天，期间可以恢复。';
  if(p && app.project?.id===key && app.dirty)$('deleteMessage').textContent+=' 当前批注有未保存的修改。取消后可以继续编辑，确认删除将丢弃这些修改。';
  $('deleteError').hidden=true;$('deleteDialog').showModal();$('cancelDelete').focus();
}
bind('deleteProject',()=>askDelete('project',app.project.id));
bind('projectList',e=>{
  const b=e.target.closest('[data-remove]');if(b)askDelete(b.dataset.remove,b.dataset.key);
});
bind('cancelDelete',()=>$('deleteDialog').close());
$('deleteDialog').addEventListener('cancel',e=>{if($('confirmDelete').disabled)e.preventDefault();});
bind('deleteForm',async()=>{
  if($('confirmDelete').disabled)return;
  const {kind,key,model}=deletion;
  $('confirmDelete').disabled=$('cancelDelete').disabled=true;
  try{
    if(kind==='project')await api('/projects/'+encodeURIComponent(key),'DELETE');
    else await api('/models','DELETE',{name:key});
  }catch(e){$('deleteError').textContent=e.message;$('deleteError').hidden=false;return;}
  finally{$('confirmDelete').disabled=$('cancelDelete').disabled=false;}
  $('deleteDialog').close();
  if(app.project){app.dirty=false;location.assign(folderUrl(model)+'&removed=1');return;}
  if(kind==='model' && folder===key){location.assign('/?removed=model');return;}
  await loadLibrary();$('trash').open=true;notify('已移入回收站');
},'submit');
bind('trashItems',async e=>{
  const b=e.target.closest('[data-restore]');if(!b)return;
  try{
    if(b.dataset.restore==='model')await api('/models/restore','POST',{name:b.dataset.key});
    else await api('/projects/'+encodeURIComponent(b.dataset.key)+'/restore','POST',{});
  }catch(error){if(error.code==='gone')await loadLibrary();throw error;}
  await loadLibrary();notify('已恢复');
});
$('search').addEventListener('input',listProjects);
bind('signOut',async()=>{if(!mayLeave())return;await api('/session','DELETE');app.dirty=false;location.replace('/login');});
$('accountLink').addEventListener('click',e=>{if(!mayLeave())e.preventDefault();});
$('videoFormatHint').textContent=videoFormatHint;
$('file').accept=videoAccept;
$('assetKind').addEventListener('change',()=>{
  const manual=$('assetKind').value==='manual';
  $('manualFields').hidden=!manual;
  $('file').accept=manual?'application/pdf,image/*':videoAccept;
  $('videoFormatHint').hidden=manual;
  $('file').multiple=!manual;$('assembly').hidden=manual;
  $('file').value='';
});
bind('uploadForm',async()=>{
  if(!mayLeave()) return;
  const f=$('file').files[0], kind=$('assetKind').value;
  if(kind==='video'){await addFiles([...$('file').files]);return;}
  if(!f)throw Error('请选择文件');
  const fields={kind};
  if(kind==='manual') Object.assign(fields,{label:$('manualLabel').value.trim(),page:Number($('manualPage').value) || 1});
  if(kind==='video' && app.project.source && !confirm('将此文件设为当前原片？已有草稿仍引用各自的原片。')) return;
  $('uploadState').textContent='正在上传…';
  try {
    await uploadAsset(f,fields,n=>$('uploadState').textContent=n===100?'正在核验素材…':'已上传 '+n+'%','upload:'+JSON.stringify([app.project.id,fields,f.name,f.size,f.lastModified]));
    app.dirty=false;location.assign(projectUrl(app.project.id));
  } catch(e){$('uploadState').textContent='上传未完成，保留文件后可重试';throw e;}
},'submit');
async function start(){
  let session;
  try{session=await api('/session');}
  catch(e){if(e.status!==401)throw e;location.replace('/login?next='+encodeURIComponent(location.pathname+location.search));return;}
  app.role=session.role;app.userId=session.userId;$('signedIn').hidden=false;
  $('signedName').textContent=session.displayName+'（'+({admin:'超级管理员',teacher:'教学者',viewer:'观看者'})[app.role]+'）';
  $('accountLink').textContent=app.role==='viewer'?'我的账号':'账号管理';$('noteAiSettings').hidden=app.role!=='admin';
  const historyLink=document.createElement('a');
  historyLink.href='/account#history';historyLink.textContent='我的浏览记录';
  historyLink.onclick=e=>{if(!mayLeave())e.preventDefault();};
  $('accountLink').after(historyLink);
  const id=new URLSearchParams(location.search).get('p');
  if(id) return loadProject(id);
  await loadLibrary();
  $('homeAiSettings').hidden=app.role!=='admin';
  $('newFolder').hidden=app.role==='viewer';
  $('newProject').hidden=app.role==='viewer';$('home').hidden=false;
  const url=new URL(location.href);
  if(url.searchParams.has('removed') && canDeleteProjects){
    $('trash').open=true;notify(url.searchParams.get('removed')==='model'?'机型已移入回收站':'项目已移入回收站');
    url.searchParams.delete('removed');history.replaceState(null,'',url);
  }
}
bind('closeNotice',()=>notify(''));
start().catch(e=>{
  const reviewDenied=e.status===403 && app.role==='viewer' && new URLSearchParams(location.search).get('tab')==='review';
  notify(reviewDenied?'观看者只能查看已发布的教学视频。':e.message,true);$('noticeMessage').append(' · ',Object.assign(document.createElement('a'),{href:'/',textContent:'返回项目库'}));});

