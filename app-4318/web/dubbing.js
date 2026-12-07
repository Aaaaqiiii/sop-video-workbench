import {$,api,app,bind,esc,pp,media,notify,projectUrl,uploadAsset} from './common.js';

const video=$('dubVideo'),audio=$('dubAudio'),waves=new Map();
const path=id=>'/api/media/assets/'+encodeURIComponent(id);
const seconds=ms=>(ms/1000).toFixed(1);
const display=ms=>seconds(ms)+' 秒';
const shortName=a=>a.filename.replace(/\.[^.]+$/,'');
const mode=()=>document.querySelector('[name=dubMode]:checked').value;
const canRecord=Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
let draft,recordings=[],choice=null,selection=null,epoch=0,poll,desired=0;
let locks={note:true,voice:true},pending=null,take=null,micPending=false,saving=false,writing=false,gesture=null;
const ready=()=>Boolean(draft?.mediaUrl && video.readyState>=2);
const busy=()=>Boolean(take||micPending||saving||writing);
// A seek may drop readyState to HAVE_METADATA while the new frame is decoded.
const canSeek=()=>Boolean(draft?.mediaUrl && !video.error && video.readyState>=HTMLMediaElement.HAVE_METADATA && !busy());
const at=()=>Math.min(Math.max(0,(draft?.durationMs??1)-1),Math.round(video.currentTime*10)*100||0);
const status=text=>{$('dubStatus').textContent=text;};
const selectedSound=()=>recordings.find(a=>a.id===choice);
const selectedItem=()=>selection && (selection.track==='note'?draft.annotations:draft.voices).find(i=>i.id===selection.id);
export const activeDubId=()=>draft?.id;
function waveform(id){
  if(!waves.has(id))waves.set(id,(async()=>{
    const data=await (await fetch(path(id))).arrayBuffer();
    const ctx=new AudioContext();let pcm;
    try{pcm=await ctx.decodeAudioData(data);}finally{await ctx.close();}
    const a=pcm.getChannelData(0),count=84,step=Math.max(1,Math.floor(a.length/count)),bins=[];
    for(let i=0;i<count;i++){let power=0,n=0;for(let j=i*step;j<Math.min(a.length,(i+1)*step);j+=8){power+=a[j]*a[j];n++;}bins.push(Math.sqrt(power/(n||1)));}
    return bins;
  })().catch(()=>[]));
  return waves.get(id);
}
function paintWaves(){
  for(const canvas of document.querySelectorAll('canvas[data-wave]')){
    waveform(canvas.dataset.wave).then(bins=>{
      if(!canvas.isConnected||!bins.length)return;
      canvas.width=420;canvas.height=52;const ctx=canvas.getContext('2d'),max=Math.max(.001,...bins);
      ctx.fillStyle='#bc8458';
      bins.forEach((v,i)=>{const h=Math.max(2,Math.round(48*v/max));ctx.fillRect(i*5,Math.floor((52-h)/2),3,h);});
    });
  }
}

function origin(){
  const o=draft?.origins[choice];
  if(o && $('dubOrigin').checked && mode()===o.mode)return {atMs:o.atMs,annotationId:o.annotationId};
  const n=mode()==='pause' && draft?.annotations.find(n=>n.id===$('dubHold').value);
  return {atMs:n?n.startMs:at(),annotationId:n?.id??null};
}
function position(ms){
  desired=Math.min(Math.max(0,ms),Math.max(0,draft.durationMs-1));
  if(video.readyState>=HTMLMediaElement.HAVE_METADATA && video.currentTime!==desired/1000)video.currentTime=desired/1000;
  drawTime(desired);
}
function drawTime(ms=at()){
  if(!draft)return;
  $('dubTime').textContent=seconds(ms)+' / '+display(draft.durationMs);
  $('dubSeek').value=ms/1000;
  $('dubbing').style.setProperty('--head',100*ms/draft.durationMs+'%');
  updateControls();
}
function updateControls(){
  const a=selectedSound(),usable=ready()&&!busy();
  const seekable=canSeek();
  video.controls=seekable;
  $('dubPreview').disabled=!usable;$('dubPreview').textContent=video.paused?'播放草稿':'暂停播放';
  $('dubRecord').disabled=take?false:(!usable&&!pending)||saving||micPending||writing;
  $('dubRecord').hidden=!canRecord&&!pending;
  $('dubRecord').textContent=take?'结束录音':pending?'重试保存':'开始录音';
  $('dubFile').disabled=!usable||!!pending;$('dubSeek').disabled=!seekable;
  $('dubHoldField').hidden=mode()!=='pause';
  $('dubOriginField').hidden=!draft?.origins[choice] || draft.origins[choice].mode!==mode();
  $('dubHold').disabled=!usable;
  for(const x of document.querySelectorAll('[name=dubMode],#dubLibrary input,#dubOrigin'))x.disabled=busy();
  $('dubInsert').disabled=!usable||!a?.durationMs||!!pending;
  $('dubInsert').textContent=a?'把「'+shortName(a)+'」插到 '+display(origin().atMs):'请先勾选一条录音';
  $('dubToReview').disabled=!draft||busy()||!!pending;
}
function drawLibrary(){
  if(!selectedSound())choice=null;
  $('dubPicker').hidden=!recordings.length;
  $('dubLibrary').innerHTML=recordings.map(a=>'<div class="sound-row"><label class="sound-choice"><input type="checkbox" data-sound="'+esc(a.id)+'" '+(choice===a.id?'checked':'')+'><span>'+esc(shortName(a))+'</span></label><canvas aria-hidden="true" data-wave="'+esc(a.id)+'"></canvas><small>'+display(a.durationMs||0)+'</small><button type="button" data-hear="'+esc(a.id)+'">试听</button><a href="'+path(a.id)+'" download="'+esc(a.libraryVoice?shortName(a)+'.mp4':a.filename)+'">下载录音</a></div>').join('');
  paintWaves();updateControls();
}
function showLocks(){
  for(const [track,id,name] of [['note','dubNoteLock','批注'],['voice','dubVoiceLock','配音']]){
    const b=$(id),locked=locks[track];b.setAttribute('aria-pressed',String(locked));b.title=name+'行'+(locked?'已锁，点击解锁':'已解锁，点击锁住');b.setAttribute('aria-label',b.title);
    b.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+(locked?'M8 10V7a4 4 0 0 1 8 0v3':'M8 10V7a4 4 0 0 1 7.5-2')+'"/><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M12 14v3"/></svg>';
  }
}
function renderTrack(el,items,track){
  // Vertically stagger only intersecting items so short and concurrent notes remain selectable.
  const ends=[];el.replaceChildren();
  for(const item of [...items].sort((a,b)=>a.startMs-b.startMs)){
    const end=item.endMs??item.startMs+item.durationMs;
    let lane=ends.findIndex(t=>t<=item.startMs);if(lane<0)lane=ends.length;ends[lane]=Math.max(end,item.startMs+40);
    const b=document.createElement('button');b.type='button';b.dataset[track]=item.id;b.dataset.track=track;
    b.textContent=item.label??item.name;b.title=b.textContent+' · '+display(item.startMs)+(item.text?' · '+item.text:'');
    b.setAttribute('aria-pressed',String(selection?.id===item.id));
    Object.assign(b.style,{left:100*item.startMs/draft.durationMs+'%',top:(4+lane*34)+'px',width:Math.max(0,(end-item.startMs)/draft.durationMs*100)+'%'});
    el.append(b);
  }
  el.style.height=(Math.max(1,ends.length)*34+6)+'px';
}
function placementControls(){
  const i=selectedItem();$('dubPlacement').hidden=!i;
  if(!i)return;
  $('dubSelected').textContent=i.label??i.name;$('dubAt').value=seconds(i.startMs);$('dubAt').max=seconds(draft.durationMs);
  $('dubRemove').hidden=selection.track!=='voice';
  for(const b of document.querySelectorAll('#dubbing [data-track]'))b.setAttribute('aria-pressed',String(b.dataset[b.dataset.track]===i.id));
}
function ghost(){
  const strip=$('dubTrack');let g=strip.querySelector('[data-ghost]');
  const o=take?.origin??pending?.origin??(selectedSound()?origin():null);
  if(!o || (!take && !pending && !choice)){g?.remove();return;}
  if(!g){g=document.createElement('div');g.dataset.ghost='';strip.append(g);}
  const len=take?performance.now()-take.start:pending?.durationMs??selectedSound()?.durationMs??0;
  g.textContent=take?'录音中':'待插入';g.style.left=100*o.atMs/draft.durationMs+'%';
  g.style.width=Math.min(100*(draft.durationMs-o.atMs)/draft.durationMs,100*len/draft.durationMs)+'%';
}
function draw(){
  const was=$('dubHold').value,focused=document.activeElement?.dataset.track;
  $('dubTitle').textContent='剪辑草稿 V'+draft.version;
  $('dubHold').replaceChildren(new Option('在当前位置暂停',''),...draft.annotations.filter(n=>n.hold).map(n=>new Option(n.label+' · '+display(n.startMs)+(n.text?' · '+n.text:''),n.id)));
  $('dubHold').value=was;
  $('dubSeek').max=draft.durationMs/1000;
  $('dubTicks').innerHTML=Array.from({length:6},(_,i)=>'<small>'+seconds(draft.durationMs*i/5)+'</small>').join('');
  renderTrack($('dubNotes'),draft.annotations,'note');renderTrack($('dubTrack'),draft.voices,'voice');
  placementControls();showLocks();ghost();drawTime(desired);
  if(focused&&selection)document.querySelector('#dubbing [data-'+focused+'="'+CSS.escape(selection.id)+'"]')?.focus({preventScroll:true});
}
async function loadView(id,generation){
  const view=await api('/drafts/'+id+'/dubbing');
  if(generation===epoch)applyView(view);
}
function applyView(view){
  clearTimeout(poll);draft=view;
  history.replaceState(null,'',projectUrl(app.project.id,'dubbing',view.id));
  media(video,view.mediaUrl);video.controls=!!view.mediaUrl&&!busy();
  $('dubRetry').hidden=view.status!=='failed';
  draw();
  if(['queued','running'].includes(view.status)){
    status('正在生成草稿画面…');const g=epoch;
    const refresh=()=>loadView(view.id,g).catch(e=>{if(g===epoch){status(e.message+'，正在重试');poll=setTimeout(refresh,1200);}});
    poll=setTimeout(refresh,650);
  }else status(view.status==='failed'?(view.error||'草稿生成失败，可重试。'):'');
}
async function mutate(fields){
  // A scrub can briefly drop the video's readyState while the requested frame decodes.
  // Placement uses the loaded draft timeline even during that seek.
  if(draft?.status!=='succeeded'||busy())return false;
  writing=true;video.pause();audio.pause();updateControls();const g=epoch;
  try{
    const next=await api('/drafts/'+draft.id+'/dubbing','PATCH',{...fields,rev:draft.rev,jobId:draft.jobId});
    if(g!==epoch)return false;
    desired=fields.atMs??at();applyView(next);return true;
  }catch(e){if(e.status===409&&g===epoch)await loadView(draft.id,g);throw e;}
  finally{writing=false;updateControls();}
}
function pick(track,id,seek=true){
  selection={track,id};placementControls();const item=selectedItem();
  if(!item)return;
  if(track==='note'&&item.hold){$('dubHold').value=id;$('dubOrigin').checked=false;}
  if(seek){video.pause();position(item.startMs);}
  updateControls();ghost();
}
function movable(track,id){
  const buddy=track==='note'?draft.voices.some(v=>v.annotationId===id):draft.voices.find(v=>v.id===id)?.annotationId;
  const locked=locks[track]?track:buddy&&locks[track==='note'?'voice':'note']?(track==='note'?'voice':'note'):null;
  if(locked){status('请先解锁'+(locked==='note'?'批注行':'配音行')+'。');return false;}return true;
}
async function move(track,id,ms){
  if(!Number.isFinite(ms)||!movable(track,id))return;
  const dest=Math.round(ms/100)*100;
  if(dest!==selectedItem()?.startMs)await mutate({action:'move',track,id,atMs:dest});
}
function bindStrip(el,track){
  function seekAt(x){
    if(!canSeek())return;
    const rect=el.getBoundingClientRect();
    const ms=Math.round((x-rect.left)/rect.width*draft.durationMs/100)*100;
    video.pause();position(ms);ghost();
  }
  el.onpointerdown=e=>{
    if(!canSeek()||!e.isPrimary||e.button!==0)return;
    const b=e.target.closest('[data-track]');
    if(!b){gesture={scrub:true,pointer:e.pointerId};el.setPointerCapture(e.pointerId);seekAt(e.clientX);return;}
    const id=b.dataset[track];pick(track,id,false);
    const item=selectedItem();gesture={id,track,b,pointer:e.pointerId,x:e.clientX,start:item.startMs,slot:item.hold?item.endMs-item.startMs:0,moved:false};b.setPointerCapture(e.pointerId);
  };
  el.onpointermove=e=>{
    const g=gesture;if(!g||g.pointer!==e.pointerId)return;
    if(g.scrub){seekAt(e.clientX);return;}
    if(Math.abs(e.clientX-g.x)<3&&!g.moved)return;
    if(!movable(track,g.id)){gesture=null;return;}
    g.moved=true;video.pause();
    g.at=Math.max(0,Math.min(Math.floor((draft.durationMs-1)/100)*100,Math.round((g.start+(e.clientX-g.x)/el.clientWidth*draft.durationMs)/100)*100));
    const note=track==='note'?draft.annotations.find(n=>n.id===g.id):draft.annotations.find(n=>n.id===selectedItem()?.annotationId);
    const offset=note?.hold && g.at>g.start?note.endMs-note.startMs:0;
    for(const b of document.querySelectorAll('#dubbing [data-track]')){
      const match=b===g.b||note&&(b.dataset.note===note.id||draft.voices.some(v=>v.id===b.dataset.voice&&v.annotationId===note.id));
      if(match)b.style.left=g.at/draft.durationMs*100+'%';
    }
    position(g.at+offset);drawTime(g.at);$('dubAt').value=seconds(g.at);
  };
  el.onpointerup=async e=>{
    const g=gesture;if(!g||g.pointer!==e.pointerId)return;gesture=null;
    if(g.scrub){seekAt(e.clientX);return;}
    if(!g.moved){pick(track,g.id);return;}
    try{await move(track,g.id,g.at);}catch(err){notify(err.message,true);}finally{draw();}
  };
  el.onpointercancel=el.onlostpointercapture=e=>{if(gesture?.pointer===e.pointerId){gesture=null;draw();}};
  el.onclick=e=>{const b=e.target.closest('[data-track]');if(b&&e.detail===0&&!busy())pick(track,b.dataset[track]);};
  el.onkeydown=async e=>{
    const b=e.target.closest('[data-track]');if(!b||!['ArrowLeft','ArrowRight'].includes(e.key)||busy())return;e.preventDefault();
    pick(track,b.dataset[track],false);
    try{await move(track,b.dataset[track],selectedItem().startMs+(e.key==='ArrowRight'?100:-100));}catch(err){notify(err.message,true);}
  };
}
async function saveFile(file,originInfo){
  saving=true;pending={file,origin:originInfo,durationMs:pending?.durationMs};updateControls();status('正在保存录音…');
  try{
    const asset=await uploadAsset(file,{kind:'recording',libraryVoice:true,assetId:draft.assetId,sourceMs:0,...(originInfo?{takeOrigin:{...originInfo,outputMs:originInfo.atMs}}:{})},()=>{},'dub:'+draft.id+':'+file.name+':'+file.size+':'+file.lastModified);
    recordings.push(asset);
    if(originInfo){draft.origins[asset.id]={...originInfo};choice=asset.id;$('dubOrigin').checked=true;}
    pending=null;drawLibrary();ghost();status('已保存「'+shortName(asset)+'」，可试听后插入。');
  }catch(error){
    if(error.status===422){pending=null;ghost();status('请选择有效的录音文件后重新导入。');}
    else status('录音尚未保存，请点击「重试保存」。');
    throw error;
  }finally{saving=false;updateControls();}
}
async function record(){
  if(take){if(take.rec.state==='recording'){video.pause();take.rec.stop();}return;}
  if(pending)return saveFile(pending.file,pending.origin);
  if(busy()||!ready())return;
  const n=mode()==='pause'&&draft.annotations.find(n=>n.id===$('dubHold').value);
  const startMs=n?n.startMs:at(),o={draftId:draft.id,jobId:draft.jobId,atMs:startMs,annotationId:n?.id??null,mode:mode()};
  const oldMute=video.muted;video.pause();audio.pause();position(startMs);
  micPending=true;video.controls=false;updateControls();let stream,rec;
  try{
    if(!canRecord)throw Error('请下载本地录音页，录好后导入。');
    stream=await navigator.mediaDevices.getUserMedia({audio:true});rec=new MediaRecorder(stream);
    const chunks=[];rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
    video.muted=true;
    if(o.mode==='over')await video.play();
    rec.start();take={rec,origin:o,start:performance.now()};
    const clock=setInterval(()=>{if(take){ghost();status('正在录音 '+display(performance.now()-take.start));}},100);
    rec.onstop=()=>{
      const durationMs=performance.now()-take.start;clearInterval(clock);stream.getTracks().forEach(t=>t.stop());
      video.pause();video.muted=oldMute;video.controls=true;take=null;delete $('dubRecord').dataset.live;
      const type=rec.mimeType,file=new File(chunks,'配音-'+new Date().toLocaleTimeString('zh-CN',{hour12:false}).replaceAll(':','-')+(type.includes('mp4')?'.mp4':'.webm'),{type});
      pending={file,origin:o,durationMs};saveFile(file,o).catch(e=>notify(e.message,true));
    };
    $('dubRecord').dataset.live='1';ghost();status('正在录音…');
  }catch(e){stream?.getTracks().forEach(t=>t.stop());video.pause();video.controls=true;video.muted=oldMute;throw e;}
  finally{micPending=false;updateControls();}
}
export async function onDubbing(versionId,current){
  const g=++epoch;locks={note:true,voice:true};selection=null;choice=null;desired=0;gesture=null;
  if(!app.project.source){draft=null;media(video,null);status('请先导入视频并开始编辑原片。');updateControls();return;}
  $('dubToReview').disabled=true;$('dubFile').disabled=true;$('dubRecord').disabled=true;
  status('正在打开剪辑草稿…');
  const ws=await api(pp('/workspace'));if(!current()||g!==epoch)return;
  recordings=ws.recordings;
  let id=versionId;
  if(!id){const made=await api(pp('/drafts'),'POST',{assetId:ws.sourceId,manualIds:(app.project.manuals??[]).map(m=>m.id)});id=made.draft.id;}
  if(!current()||g!==epoch)return;
  await loadView(id,g);if(g===epoch)drawLibrary();
}
export async function leaveDubbing(){
  if(busy()||pending)throw Error('请先结束录音，等待保存完成。');
  ++epoch;clearTimeout(poll);video.pause();audio.pause();gesture=null;
}
export function initDubbing(){
  $('dubOffline').hidden=canRecord;
  $('dubMicHint').textContent=window.isSecureContext?'当前浏览器无法直接录音。':'当前使用 HTTP 局域网地址，请在自己的电脑上录音。';
  bind('dubRecord',record);bind('dubFile',async()=>{const f=$('dubFile').files[0];if(f){try{await saveFile(f,null);}finally{$('dubFile').value='';}}},'change');
  $('dubLibrary').onchange=e=>{
    if(!e.target.matches('[data-sound]'))return;
    choice=e.target.checked?e.target.dataset.sound:null;
    $('dubOrigin').checked=true;const o=draft.origins[choice];
    if(o){document.querySelector('[name=dubMode][value="'+o.mode+'"]').checked=true;$('dubHold').value=o.annotationId??'';position(o.atMs);}
    drawLibrary();ghost();
  };
  bind('dubLibrary',async e=>{const a=e.target.closest('[data-hear]');if(!a||busy())return;
    video.pause();media(audio,path(a.dataset.hear));$('dubAudition').hidden=false;$('dubListenName').textContent='试听「'+shortName(recordings.find(r=>r.id===a.dataset.hear))+'」';await audio.play();});
  for(const r of document.querySelectorAll('[name=dubMode]'))r.onchange=()=>{updateControls();ghost();};
  $('dubHold').onchange=()=>{const n=draft.annotations.find(n=>n.id===$('dubHold').value);if(n)pick('note',n.id);else{updateControls();ghost();}};
  $('dubOrigin').onchange=()=>{updateControls();ghost();};
  bind('dubInsert',async()=>{const a=selectedSound();if(!a)return;
    const o=origin();if(await mutate({action:'insert',recordingId:a.id,mode:mode(),...o})){choice=null;drawLibrary();ghost();notify('已插入「'+shortName(a)+'」。');}});
  bind('dubMove',()=>selection&&move(selection.track,selection.id,$('dubAt').valueAsNumber*1000));
  bind('dubRemove',async()=>{if(selection?.track==='voice'&&await mutate({action:'remove',id:selection.id})){selection=null;placementControls();}});
  for(const [track,id,strip] of [['note','dubNoteLock','dubNotes'],['voice','dubVoiceLock','dubTrack']]){
    $(id).onclick=()=>{if(busy())return;locks[track]=!locks[track];showLocks();};bindStrip($(strip),track);
  }
  $('dubSeek').oninput=()=>{if(!busy()){video.pause();position(Number($('dubSeek').value)*1000);ghost();}};
  video.onloadedmetadata=()=>{if(draft)position(desired);};video.onloadeddata=()=>drawTime();
  video.onseeked=()=>{if(!gesture&&draft)drawTime();};
  video.ontimeupdate=()=>{if(!gesture&&!video.seeking&&ready()){drawTime();if(!take&&choice)ghost();}};
  video.onplay=()=>{audio.pause();updateControls();};video.onpause=updateControls;
  bind('dubPreview',async()=>{if(video.paused)await video.play();else video.pause();});
  bind('dubRetry',async()=>{const g=epoch;await api('/jobs/'+draft.jobId+'/retry','POST',{});await loadView(draft.id,g);});
  bind('dubToReview',()=>$('tab-review').click());
  window.addEventListener('beforeunload',e=>{if(busy()||pending){e.preventDefault();e.returnValue='';}});
}
