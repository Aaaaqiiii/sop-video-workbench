import {$,api,app,bind,esc,pp,uploadAsset,notify,media,projectUrl,mayLeave} from './common.js';
import {clipTitle} from './step-title.mjs';
import {acceptsVideo,maxVideoBytes} from './video-files.mjs';
import {loadNotes,syncSourceAudio} from './editor.js';
import {initDubbing} from './dubbing.js';
export {onDubbing,leaveDubbing,activeDubId} from './dubbing.js';
let ws,clips=[],uploading=false,actionChain=null;
const path=id=>'/api/media/assets/'+encodeURIComponent(id);
const readable=ms=>(ms/1000).toFixed(1)+' 秒';
const trimName=name=>name.replace(/\.[^.]+$/,'').slice(0,80);
let dragClip=null;
const openCards=new Set();
function titleRow(clip,index){
  const marker=' data-index="'+index+'"',card=clip.stepCard;
  if(!card)return '<div class="clip-gap"'+marker+'><button type="button" data-add-title>＋ '+(index?'添加标题卡':'添加片头标题卡')+'</button></div>';
  const title=clipTitle(clip,index);
  const field=(key,label)=>'<label>'+label+'<input maxlength="80" data-title="'+key+'" value="'+esc(title[key])+'"></label>';
  const preview='<div class="title-still"><video muted playsinline preload="metadata" src="'+path(clip.assetId)+'#t=0.001"></video>'+
    '<div><small data-preview-small>'+esc(title.small)+'</small><strong data-preview-large>'+esc(title.large)+'</strong></div></div>';
  const summary='<summary><strong>步骤标题卡</strong> <span data-title-summary>'+
    esc([title.small,title.large].filter(Boolean).join(' · '))+'</span> <small data-duration>'+
    (card.durationMs?readable(card.durationMs):'请填写时间')+'</small></summary>';
  const duration='<label>停留时间（秒）<input type="number" min="0.1" step="0.1" data-title="durationMs" value="'+
    (card.durationMs==null?'':card.durationMs/1000)+'"></label>';
  return '<details class="clip-title"'+marker+(openCards.has(clip.assetId)?' open':'')+'>'+summary+
    '<div class="title-card-body">'+preview+'<div class="title-fields">'+field('small','上行小字')+
    field('large','下行大字')+duration+'<button type="button" data-remove-title>移除标题卡</button></div></div></details>';
}
const selectionKey=()=>'sop-clips:'+app.project.id+':'+(ws.sourceId||'new');
function rememberClips(){sessionStorage.setItem(selectionKey(),JSON.stringify(clips));}
function clipsView(){
  rememberClips();
  $('clipRows').innerHTML=clips.map((c,i)=>titleRow(c,i)+'<div class="clip-row" draggable="true" data-index="'+i+'"><span aria-label="拖动调整顺序">⠿</span><video muted preload="metadata" src="'+path(c.assetId)+'#t=0.1"></video><input aria-label="片段名称" maxlength="80" value="'+esc(c.name)+'"><small>'+readable(c.durationMs)+'</small><button type="button" data-shift="-1" '+(!i?'disabled':'')+'>上移</button><button type="button" data-shift="1" '+(i===clips.length-1?'disabled':'')+'>下移</button><button type="button" data-remove>移除</button></div>').join('');
  const aspects=clips.map(c=>ws.videos.find(a=>a.id===c.assetId)?.displayAspect);
  $('mixedClipHint').hidden=!(aspects.some(r=>r>1) && aspects.some(r=>r<1));
  $('assemble').disabled=!clips.length||uploading;
}
function moveClip(i,to){if(to<0||to>=clips.length||to===i)return;clips.splice(to,0,clips.splice(i,1)[0]);clipsView();}
export async function addFiles(files){
  if(uploading)return;if(!files.length)throw Error('请选择或拖入视频');
  uploading=true;clipsView();let failed=[];
  try{
    for(const f of files){
      try{
        if(!acceptsVideo(f))throw Error('需要视频文件');
        if(f.size>maxVideoBytes)throw Error('每段视频最多 3 GB');
        const a=await uploadAsset(f,{kind:'video',stageClip:true},n=>$('uploadState').textContent=f.name+(n===100?' · 正在准备轻量预览…':' '+n+'%'),'clip:'+app.project.id+':'+f.name+':'+f.size+':'+f.lastModified);
        ws.videos.push(a);clips.push({assetId:a.id,name:trimName(f.name),durationMs:a.durationMs});
      }catch(e){failed.push(f.name+'：'+e.message);}
    }
  }finally{uploading=false;clipsView();}
  $('file').value='';$('uploadState').textContent=failed.length?failed.join('；'):'已添加，可改名、拖动排序。';
}
function hydrateClips(){
  const pending=sessionStorage.getItem(selectionKey());
  if(pending){try{const list=JSON.parse(pending);
    if(Array.isArray(list)&&list.every(c=>ws.videos.some(a=>a.id===c.assetId))){clips=list;clipsView();return;}
  }catch{}}
  let rows=ws.clips;
  if(!rows.length)rows=ws.videos.map(a=>({assetId:a.id,name:trimName(a.filename),startMs:0,endMs:a.durationMs}));
  clips=rows.map(c=>({...c,durationMs:c.endMs-c.startMs}));clipsView();
}
function workspacePatch(buildPatch){
  const job=(actionChain??Promise.resolve()).catch(()=>{}).then(()=>api(pp('/workspace'),'PATCH',{rev:ws.rev,sourceId:ws.sourceId,...buildPatch()})).then(result=>{
    ws.rev=result.rev;ws.voices=result.voices;if(app.project.source)app.project.source.voices=result.voices;
  });
  actionChain=job;
  return job.finally(()=>{if(actionChain===job)actionChain=null;});
}
export async function waitForWorkspace(){while(actionChain)await actionChain;}
function setupDrops(){
  function target(e){const el=e.target.closest('.file-drop,.photo-picker,#uploadForm');return el;}
  for(const name of ['dragenter','dragover','drop'])document.addEventListener(name,e=>{
    if(!e.dataTransfer?.types.includes('Files'))return;e.preventDefault();
    const el=target(e);document.querySelectorAll('.drop-hot').forEach(n=>{if(n!==el)n.classList.remove('drop-hot');});if(!el)return;
    if(name!=='drop'){el.classList.add('drop-hot');return;}el.classList.remove('drop-hot');
    const input=el.querySelector('input[type=file]'),files=[...e.dataTransfer.files];if(!input||!files.length)return;
    if(el.id==='uploadForm'&&$('assetKind').value==='video'){addFiles(files).catch(e=>notify(e.message,true));return;}
    if(!input.multiple && files.length>1){notify('这里一次接收一个文件。',true);return;}
    const dt=new DataTransfer();files.forEach(f=>dt.items.add(f));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));
    if(el.id==='uploadForm')el.requestSubmit();
  });
  document.addEventListener('dragleave',e=>{const t=target(e);if(t&&!t.contains(e.relatedTarget))t.classList.remove('drop-hot');});
}
function clipEvents(){
  const list=$('clipRows');
  list.addEventListener('toggle',e=>{
    const card=e.target;if(!card.matches('.clip-title')||!card.isConnected)return;
    const id=clips[Number(card.dataset.index)]?.assetId;
    if(card.open)openCards.add(id);else openCards.delete(id);
  },true);
  list.oninput=e=>{
    const input=e.target;if(!input.matches('input'))return;
    const i=Number(input.closest('[data-index]').dataset.index),clip=clips[i],key=input.dataset.title;
    if(key==='durationMs')clip.stepCard.durationMs=input.validity.valid&&input.value!==''?Math.round(input.valueAsNumber*1000):null;
    else if(key)clip.stepCard[key]=input.value;
    else clip.name=input.value;
    if(clip.stepCard){
      const row=list.querySelector('.clip-title[data-index="'+i+'"]'),title=clipTitle(clip,i);
      if(!key && clip.stepCard.large==null)row.querySelector('[data-title="large"]').value=clip.name;
      row.querySelector('[data-preview-small]').textContent=title.small;
      row.querySelector('[data-preview-large]').textContent=title.large;
      row.querySelector('[data-title-summary]').textContent=[title.small,title.large].filter(Boolean).join(' · ');
      row.querySelector('[data-duration]').textContent=clip.stepCard.durationMs?readable(clip.stepCard.durationMs):'请填写时间';
    }
    rememberClips();
  };
  list.onclick=e=>{const row=e.target.closest('[data-index]');if(!row)return;const i=+row.dataset.index;
    if(e.target.hasAttribute('data-add-title')){clips[i].stepCard={durationMs:1500};openCards.add(clips[i].assetId);clipsView();list.querySelector('.clip-title[data-index="'+i+'"] input')?.focus();return;}
    if(e.target.hasAttribute('data-remove-title')){delete clips[i].stepCard;openCards.delete(clips[i].assetId);clipsView();return;}
    if(e.target.hasAttribute('data-remove')){clips.splice(i,1);clipsView();}
    if(e.target.dataset.shift)moveClip(i,i+Number(e.target.dataset.shift));};
  list.ondragstart=e=>{const row=e.target.closest('.clip-row');if(!row)return;dragClip=Number(row.dataset.index);e.dataTransfer.setData('text/plain',String(dragClip));};
  list.ondragover=e=>{if(dragClip!==null)e.preventDefault();};
  list.ondrop=e=>{if(dragClip===null)return;e.preventDefault();const r=e.target.closest('[data-index]');if(r)moveClip(dragClip,+r.dataset.index);dragClip=null;};
  list.ondragend=()=>dragClip=null;
  bind('assemble',async()=>{
    if(!mayLeave()||!clips.length)return;
    if(clips.some(c=>c.stepCard && !(c.stepCard.durationMs>=100)))throw Error('请填写标题卡停留时间，最少 0.1 秒');
    if(clips.some(c=>!c.name.trim()))throw Error('请填好每段视频的名称');
    $('assemblyStatus').textContent='正在准备原片…';$('assemble').disabled=true;
    try{await api(pp('/assembly'),'POST',{sourceId:ws.sourceId,clips:clips.map(({assetId,name,stepCard})=>({assetId,name,stepCard}))});
      sessionStorage.removeItem(selectionKey());app.dirty=false;location.assign(projectUrl(app.project.id));}
    catch(e){$('assemblyStatus').textContent=e.message;throw e;}finally{$('assemble').disabled=false;}
  });
}
export async function refreshProduction(){ws=await api(pp('/workspace'));}
export async function initProduction(){
  ws=await api(pp('/workspace'));hydrateClips();clipEvents();setupDrops();
  const mute=$('muteVideoOriginal');
  mute.checked=ws.muteOriginal;
  mute.onchange=async()=>{
    const value=mute.checked;
    mute.disabled=true;
    try{
      await workspacePatch(()=>({muteOriginal:value}));
      ws.muteOriginal=app.project.source.muteOriginal=value;
      syncSourceAudio();
    }catch(e){mute.checked=ws.muteOriginal;notify(e.message,true);}
    finally{mute.disabled=false;}
  };
  $('chapterToggle').checked=ws.showChapters;$('chapterToggle').disabled=ws.clips.length<2;
  $('chapterToggle').onchange=async()=>{const checked=$('chapterToggle').checked;try{await workspacePatch(()=>({showChapters:checked}));ws.showChapters=checked;}catch(e){$('chapterToggle').checked=ws.showChapters;notify(e.message,true);}};
  initDubbing();
}
export async function showShare(){
  const box=$('shareBox');box.hidden=false;
  try{
    const s=await api(pp('/share'));
    box.innerHTML='<img width="144" height="144" alt="扫码观看已发布视频"><div><h3>扫码观看</h3><div class="actions"><a download="工序观看码.png">下载二维码</a><a download="工序观看码.svg">打印用 SVG</a><button type="button">复制观看链接</button></div><a class="watch-url" target="_blank" rel="noopener"></a></div>';
    box.querySelector('img').src=s.qr;const links=box.querySelectorAll('a');links[0].href=s.qr;links[1].href='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(s.svg);links[2].href=s.url;links[2].textContent=s.url;
    box.querySelector('button').onclick=async()=>{try{await navigator.clipboard.writeText(s.url);notify('已复制观看链接');}catch{notify('请选中下方观看链接复制。');}};
  }catch(e){box.textContent=e.message;}
}
