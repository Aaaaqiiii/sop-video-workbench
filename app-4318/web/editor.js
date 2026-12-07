import {validSpeed,minSpeed,maxSpeed} from './playback-speed.mjs';
import {$,app,api,bind,esc,time as fullTime,notify,pp,uploadAsset,media,mayLeave} from './common.js';
import {initCards} from './cards.js';
import {openAiSettings} from './ai-settings.js';
import {placeAt,savedPlayback} from './saved-playback.js';
import {drawSelectedFrame,insetRect,dragInset,magnifies,circleBox} from './freeze-layout.mjs';
const modern=kind=>['freezeZoom','zoomRange','slow','pause'].includes(kind);
const moving=kind=>['zoomRange','slow'].includes(kind);
const followsPlayhead=kind=>kind==='freezeZoom' || kind==='pause';
const effectName={freezeZoom:'暂停解说',zoomRange:'片段放大',slow:'画面倍速调整',pause:'暂停解说',point:'定格提醒',replay:'回放＋末帧定格'};
let noteSession=0,inset=null, polishCount=0, originalText='';
let position={x:.5,y:.93}, stickerDrag=null, noteTimer, noteRequest=0, preview=null, holdTimer;
const video=$('sourceVideo'),surface=$('surface');
let editing=null,box=null,recording=null,recorder=null,voiceBusy=false,captureStart=0,wantStop=false,rangeEnd=null;
let drag=null,bufferedVoice=null;
const source=()=>app.project.source;
const fps=()=>source()?.fps || 25;
const frameMs=index=>Math.round(index*1000/fps());
const frameIndex=ms=>Math.floor(ms*fps()/1000+0.0001);
const lastMs=()=>frameMs(Math.max(0,Math.ceil(source().durationMs*fps()/1000)-1));
const current=()=>Math.min(lastMs(),frameMs(frameIndex(video.currentTime*1000)));
const saved=savedPlayback(video,source,current,refreshPlayback);
const tenths=ms=>Math.round(ms/100);
const time=ms=>fullTime(tenths(ms)*100).slice(0,-2);
function showSeconds(id,ms,keepExact=false){
  const field=$(id);
  const seconds=Math.max(Number(field.min),Math.min(Number(field.max),tenths(ms)/10));
  field.value=Number.isFinite(seconds)?seconds.toFixed(1):'';
  // Opening an existing note must not move its original frame when only its text changes.
  if(keepExact)field.dataset.exactMs=String(ms);
  else delete field.dataset.exactMs;
}
function fieldMs(id){
  const field=$(id);
  if(field.dataset.exactMs!==undefined)return Number(field.dataset.exactMs);
  const ms=Math.round(field.valueAsNumber*10)*100;
  if(field.valueAsNumber===Number(field.max)){
    if(id==='endMs' || id==='rangeOut')return source().durationMs;
    if(id==='seekMs' || id==='scrub' || id==='anchor')return Math.min(ms,lastMs());
  }
  return ms;
}
function stopPreview(){
  preview=null;clearTimeout(holdTimer);video.playbackRate=1;
}
function seek(ms,keepPreview=false){
  if(!keepPreview){saved.stop();stopPreview();}
  if(!Number.isFinite(ms) || !source()) return;
  rangeEnd=null;video.pause();
  const target=Math.max(0,Math.min(lastMs(),ms));
  // Seek inside the requested decoded frame while displaying its original timestamp.
  video.currentTime=Math.min((target+0.5)/1000,video.duration || Infinity);
  updateTime();
}
function syncAnchorToPlayhead(){
  if($('editorCard').hidden || !followsPlayhead($('kind').value) || $('anchor').readOnly || preview)return;
  const at=current();
  if(at===fieldMs('anchor'))return;
  showSeconds('anchor',at,true);app.dirty=true;
}
function seekSource(ms){
  if(!Number.isFinite(ms))return;
  seek(ms);syncAnchorToPlayhead();paintBox();
}
export function syncSourceAudio(){
  const ms=video.currentTime*1000;
  saved.syncSource(!$('editorCard').hidden && moving($('kind').value) && $('muteSegmentOriginal').checked &&
    ms>=fieldMs('startMs') && ms<fieldMs('endMs'));
}
function refreshPlayback(){
  syncSourceAudio();
  $('play').textContent=(saved.active?saved.running:!video.paused)?'暂停':'播放';
  paintBox();
}
function updateTime(){
  if(!source()) return;
  const at=current();
  $('timecode').textContent=time(at)+' / '+time(source().durationMs);
  showSeconds('scrub',at);
  if(document.activeElement!==$('seekMs')) showSeconds('seekMs',at);
  if(rangeEnd!==null && video.currentTime*1000>=rangeEnd){
    const end=rangeEnd;seek(frameMs(Math.ceil(end*fps()/1000)-1));
  }
  if(saved.active)saved.tick();
  else if(preview && !video.paused)advancePreview();
  else if(!video.paused)syncAnchorToPlayhead();
  refreshPlayback();
}
let animation;
function watchFrames(){
  cancelAnimationFrame(animation);
  if(video.paused) return;
  updateTime();animation=requestAnimationFrame(watchFrames);
}
function layout(){
  const stage=$('stage').getBoundingClientRect();
  if(!video.videoWidth || !stage.width) return;
  // videoWidth and videoHeight describe the displayed video after browser rotation.
  const scale=Math.min(stage.width/video.videoWidth,stage.height/video.videoHeight);
  const w=video.videoWidth*scale,h=video.videoHeight*scale;
  Object.assign(surface.style,{width:w+'px',height:h+'px',left:(stage.width-w)/2+'px',top:(stage.height-h)/2+'px'});
}
function placeSticker(){
  placeAt($('noteSticker'),position);
}
function textStyle(){
  return {color:$('fontColor').value,sizePercent:$('fontSize').valueAsNumber};
}
function loadSticker(){
  clearTimeout(noteTimer);
  const token=++noteRequest, text=$('caption').value.trim();
  const sticker=$('noteSticker'),img=sticker.querySelector('img'),style=textStyle();
  $('fontSizeValue').textContent=style.sizePercent+'%';
  $('fontSize').setAttribute('aria-valuetext',style.sizePercent+'%');
  if(!modern($('kind').value) || !text || img.alt!==text){sticker.dataset.ready='';sticker.hidden=true;}
  if(!text || !modern($('kind').value))return;
  if(sticker.dataset.ready){
    const width=Number(img.dataset.width)*style.sizePercent/Number(img.dataset.size);
    sticker.style.width=Math.min(.92,width)*100+'%';
  }
  noteTimer=setTimeout(async()=>{
    try{
      const png=await api(pp('/note-image'),'POST',{assetId:source().id,text,textStyle:style});
      if(token!==noteRequest)return;
      img.src=png.url;img.alt=text;img.dataset.width=png.width;img.dataset.size=style.sizePercent;
      sticker.style.width=png.width*100+'%';sticker.dataset.ready='1';placeSticker();paintBox();
    }catch(err){if(token===noteRequest)notify(err.message,true);}
  },160);
}
function paintEffect(){
  const kind=$('kind').value;
  const ms=video.currentTime*1000;
  const selected=moving(kind) ? ms>=fieldMs('startMs')-1 && ms<fieldMs('endMs') :
    Math.abs(ms-fieldMs('anchor'))<1000/fps();
  const visible=(selected || preview?.phase==='effect') && Boolean(kind) && !$('editorCard').hidden && !surface.classList.contains('drawing') && (!preview || preview.phase==='effect');
  const canvas=$('effectCanvas');
  const selectedBox=saved.active?((saved.hold||modern(saved.note?.kind)) && saved.note?.box):(visible && box);
  const crop=selectedBox && video.videoWidth?circleBox(selectedBox,video.videoWidth,video.videoHeight):null;
  canvas.hidden=!(crop && video.readyState>=2);
  const handle=$('insetHandle'),roiHandle=$('roiHandle');
  roiHandle.hidden=canvas.hidden || saved.active || Boolean(preview);
  const compare=saved.active?(modern(saved.note?.kind)?magnifies(saved.note):saved.hold):(modern(kind)?$('magnify').checked:true);
  handle.hidden=roiHandle.hidden || !compare;
  if(!canvas.hidden){
    const vw=video.videoWidth,vh=video.videoHeight;
    if(canvas.width!==vw || canvas.height!==vh){canvas.width=vw;canvas.height=vh;}
    drawSelectedFrame(canvas.getContext('2d'),video,crop,compare,saved.active?saved.note.inset:inset);
    if(!roiHandle.hidden)Object.assign(roiHandle.style,{left:crop.x*100+'%',top:crop.y*100+'%',width:crop.w*100+'%',height:crop.h*100+'%'});
    if(!handle.hidden){
      const r=insetRect(vw,vh,crop,inset);
      Object.assign(handle.style,{left:r.x/vw*100+'%',top:r.y/vh*100+'%',width:r.w/vw*100+'%',height:r.h/vh*100+'%'});
    }
  }
  $('noteSticker').hidden=!(visible && $('noteSticker').dataset.ready);
}
function advancePreview(){
  const p=preview;
  const ms=video.currentTime*1000;
  if(p.phase==='before' && ms>=p.start){
    p.phase='effect';
    if(!moving(p.kind)){
      seek(p.start,true);
      holdTimer=setTimeout(()=>{if(preview===p){p.phase='after';paintBox();video.play().catch(()=>stopPreview());}},p.hold);
    }else video.playbackRate=p.speed;
  }
  if(p.phase==='effect' && moving(p.kind) && ms>=p.end){p.phase='after';video.playbackRate=1;}
  if(p.phase==='after' && ms>=p.end+650)seek(p.start);
}
async function previewEffect(){
  const kind=$('kind').value, start=fieldMs(moving(kind)?'startMs':'anchor');
  const end=moving(kind)?fieldMs('endMs'):start;
  if(!Number.isFinite(start+end) || start<0 || end<start || (moving(kind) && end===start) || end>source().durationMs)throw Error('请检查片段起止位置');
  if(!moving(kind) && !$('hold').reportValidity())return;
  if(moving(kind) && $('speed').value==='custom' && !$('speedValue').reportValidity())return;
  seek(Math.max(0,start-650));
  preview={kind,start,end,phase:'before',speed:moving(kind)?selectedSpeed():1,hold:Number($('hold').value)*1000};
  if(start===0 && !moving(kind)){advancePreview();return;}
  await video.play();
}
function paintBox(){
  paintEffect();
  const b=$('box');
  b.hidden=!box || !surface.classList.contains('drawing');
  if(!b.hidden)Object.assign(b.style,{left:box.x*100+'%',top:box.y*100+'%',width:box.w*100+'%',height:box.h*100+'%'});
  $('boxState').textContent=box?'已圈选':'';
}
function drawMode(on){
  drag=null;surface.classList.toggle('drawing',on);
  $('stage').style.touchAction=on?'none':'';
  $('draw').textContent=on?'退出框选':'框选';$('draw').setAttribute('aria-pressed',String(on));
}
function point(e){
  const r=surface.getBoundingClientRect(), clamp=n=>Math.min(1,Math.max(0,n));
  return {x:clamp((e.clientX-r.left)/r.width),y:clamp((e.clientY-r.top)/r.height)};
}
function resetVoice(){
  recording=null;bufferedVoice=null;
  $('voiceState').textContent='支持本机录音转写，也可手工输入字幕。';
  $('voiceConfirmLabel').hidden=true;$('voiceConfirm').checked=false;$('transcribe').hidden=true;
  media($('voice'),null);$('record').textContent='开始录音';
}
export function recordingActive(){return voiceBusy || (recorder && recorder.state!=='inactive');}
function selectPin(){
  for(const pin of $('pins').querySelectorAll('button')){
    pin.setAttribute('aria-pressed',String(pin.dataset.open===editing?.id));
  }
}
export function closeEditor(){
  if(recordingActive()) throw new Error('请先结束录音并等候录音保存');
  if(preview)video.pause();
  saved.stop();stopPreview();clearTimeout(noteTimer);noteRequest++;$('noteSticker').dataset.ready='';app.dirty=false;editing=null;box=null;resetVoice();drawMode(false);
  $('editorCard').hidden=true;paintBox();selectPin();
}
function selectedSpeed(){
  return $('speed').value==='custom'?$('speedValue').valueAsNumber:Number($('speed').value);
}
function customSpeedFields(isMoving){
  const custom=isMoving && $('speed').value==='custom',input=$('speedValue'),fast=$('speedDirection').value==='fast';
  $('customSpeedFields').hidden=$('speedHint').hidden=!custom;input.disabled=!custom;input.required=custom;
  input.min=fast?'1.01':String(minSpeed);input.max=fast?String(maxSpeed):'0.99';
  const hint=fast?'加快可填 1.01～4 倍':'放慢可填 0.25～0.99 倍';
  const speed=input.valueAsNumber,valid=validSpeed(speed) && (fast?speed>1:speed<1);
  $('speedHint').textContent=hint+'，最多两位小数。';
  input.setCustomValidity(custom && !valid?hint+'，最多两位小数。':'');
}
function updateRange(){
  const kind=$('kind').value, isMoving=moving(kind),replay=kind==='replay' || isMoving;
  const pause=kind==='pause';
  $('effectFields').hidden=!kind;$('speedField').hidden=!isMoving;$('holdField').hidden=isMoving;
  $('muteSegmentField').hidden=!isMoving;
  $('hold').disabled=isMoving;$('magnifyField').hidden=!modern(kind);$('lockField').hidden=modern(kind);
  $('holdLabel').textContent=pause?'暂停时长（秒）':'定格时长（秒）';
  $('hold').step=pause && (!editing || editing.holdMs%100===0)?'0.1':'any';$('hold').min=pause?'0.1':'0';
  $('captionLabel').textContent=pause?'解说文字':'画面备注（可选）';
  $('textStyleFields').hidden=!modern(kind);
  $('effectPreview').hidden=!modern(kind);$('previewRange').hidden=modern(kind);
  customSpeedFields(isMoving);
  $('record').parentElement.hidden=true;
  $('voiceState').hidden=$('record').parentElement.hidden;
  $('rangeFields').hidden=!replay;
  if(replay)showSeconds('anchor',fieldMs('startMs'),$('startMs').dataset.exactMs!==undefined);
  $('rangeIn').value=$('startMs').value;$('rangeOut').value=$('endMs').value;
  for(const id of ['startMs','endMs']) $(id).required=replay;
  const start=fieldMs('startMs'),end=fieldMs('endMs');
  $('lastFrame').textContent=end>start?'回放保留原声；末帧 '+time(frameMs(Math.ceil(end*fps()/1000)-1))+'，随后静音定格。':'结束时间要晚于开始时间。';
  if(isMoving && end>start)$('lastFrame').textContent=$('speed').value==='custom' && !$('speedValue').validity.valid?'请填写有效的播放倍数。':'成片播放 '+((end-start)/1000/selectedSpeed()).toFixed(1)+' 秒';
  $('anchor').readOnly=replay || Boolean(recording || bufferedVoice || recordingActive());
}
function openNote(a=null){
  if(recordingActive()) throw new Error('录音处理中，请稍候');
  if(!mayLeave()) return;
  video.pause();rangeEnd=null;closeEditor();
  editing=a;$('deleteNote').hidden=!a;$('noteForm').reset();$('editorCard').hidden=false;
  const ms=a?.sourceMs ?? current();
  if(a) seek(ms);
  $('editorTitle').textContent=a?'批注 '+a.label:'添加批注';
  $('editRev').textContent=a?'修订 '+a.rev:'原片 '+time(ms);
  const placeholder=$('kind').options[0];
  const savedKind=a && !modern(a.kind) ? a.kind : '';
  placeholder.value=savedKind;
  placeholder.textContent=effectName[savedKind] || '请选择效果';
  $('kind').value=a?.kind==='freezeZoom'?'pause':a?.kind || '';
  noteSession++;inset=a?.inset ?? null;polishCount=0;$('directionField').hidden=$('undoPolish').hidden=true;$('direction').value='';showSeconds('anchor',ms,Boolean(a));
  $('magnify').checked=magnifies(a);
  $('muteSegmentOriginal').checked=!!a?.muteOriginal;
  showSeconds('startMs',a?.range?.startMs ?? ms,Boolean(a?.range));
  showSeconds('endMs',a?.range?.endMs ?? ms+1000,Boolean(a?.range));$('hold').value=(a?.holdMs ?? 2000)/1000;
  $('locked').checked=a?.locked ?? true;$('caption').value=a?.text || '';
  $('fontSize').value=a?.textStyle?.sizePercent ?? 100;$('fontColor').value=a?.textStyle?.color ?? '#ffffff';
  $('manualId').value=a?.manualId || '';$('issue').value=a?.issue?.message || '';$('critical').checked=Boolean(a?.issue?.critical);
  $('noteForm').querySelector('details').open=Boolean(a?.issue || a?.manualId);
  box=a?.box || null;position={...(a?.position ?? {x:.5,y:.93})};const rate=a?.speed??1;
  const fixed=[...$('speed').options].some(o=>o.value===String(rate));
  $('speed').value=a?.customSpeed||!fixed?'custom':String(rate);
  $('speedDirection').value=rate<1?'slow':'fast';$('speedValue').value=rate===1?1.6:rate;
  loadSticker();
  if(a?.recordingId){
    recording={id:a.recordingId,url:'/api/media/assets/'+encodeURIComponent(a.recordingId),sourceMs:ms};
    media($('voice'),recording.url);$('voiceConfirmLabel').hidden=false;$('voiceConfirm').checked=true;
    $('voiceState').textContent='已保存的录音 · 原片 '+time(ms)+' · 字幕已确认';$('transcribe').hidden=false;
  }
  updateRange();paintBox();selectPin();app.dirty=false;
  if(matchMedia('(max-width:850px)').matches)$('editorCard').scrollIntoView({block:'start'});
}
// Ticks stay at their source times. Only the label moves inward at an edge.
function layoutPins(){
  const pins=$('pins'),width=pins.clientWidth;
  if(!width)return;
  const rightEdges=[];
  let height=0;
  for(const button of pins.querySelectorAll('button[data-source-ms]')){
    const anchor=Number(button.dataset.sourceMs)/source().durationMs*width;
    const left=Math.max(0,Math.min(anchor-button.offsetWidth/2,width-button.offsetWidth));
    let row=rightEdges.findIndex(right=>right+4<=left);
    if(row<0)row=rightEdges.length;
    rightEdges[row]=left+button.offsetWidth;
    const top=5+row*(button.offsetHeight+3);
    button.style.left=left+'px';
    button.style.top=top+'px';
    height=Math.max(height,top+button.offsetHeight);
  }
  pins.style.height=height+'px';
}
function updateGenerate(){
  $('generate').disabled=!source();
}
export async function loadNotes(){
  if(saved.active){saved.stop();refreshPlayback();}
  const src=source();
  app.annotations=src?(await api(pp('/annotations?includeDeleted=1&assetId='+encodeURIComponent(src.id)))).annotations:[];
  const active=app.annotations.filter(a=>!a.deleted).sort((a,b)=>a.sourceMs-b.sourceMs);
  $('noteCount').textContent=String(active.length);
  updateGenerate();
  const row=a=>'<div class="row"><button class="note-jump" data-open="'+esc(a.id)+'"><span class="label">'+esc(a.label)+'</span> <span class="time">'+time(a.sourceMs)+'</span><strong>'+esc(a.text)+'</strong></button><div class="pair"><small>'+ effectName[a.kind]+' · '+(moving(a.kind)?time(a.range.endMs)+' · '+a.speed+'×':a.holdMs/1000+' 秒')+' · 修订 '+a.rev+'</small><button data-delete="'+esc(a.id)+'">删除</button></div></div>';
  $('notes').innerHTML=(active.map(row).join('') || '<p class="empty">暂无批注</p>')+app.annotations.filter(a=>a.deleted).map(a=>'<div class="row pair"><small>'+esc(a.label)+' 已删除</small><button data-undo="'+esc(a.id)+'">撤销删除</button></div>').join('');
  $('pins').innerHTML=active.map(a=>(moving(a.kind)?'<button class="pin-range" aria-label="'+esc(a.label)+' 片段 '+time(a.range.startMs)+' 至 '+time(a.range.endMs)+'" data-open="'+esc(a.id)+'" style="left:'+100*a.sourceMs/src.durationMs+'%;width:'+100*(a.range.endMs-a.range.startMs)/src.durationMs+'%"></button>':'<span aria-hidden="true" class="pin-tick" style="left:'+100*a.sourceMs/src.durationMs+'%"></span>')+'<button title="'+esc(a.label)+' '+time(a.sourceMs)+'" data-open="'+esc(a.id)+'" data-source-ms="'+a.sourceMs+'">'+esc(a.label)+'</button>').join('');
  selectPin();layoutPins();
}
async function fromList(e){
  const b=e.target.closest('button');
  if(!b) return;
  const a=app.annotations.find(n=>n.id===(b.dataset.open || b.dataset.delete || b.dataset.undo));
  if(!a)return;
  if(b.dataset.open) return openNote(a);
  if(b.dataset.delete){
    return removeNote(a);
  }else await api('/annotations/'+a.id,'PATCH',{rev:a.rev,deleted:false});
  await loadNotes();
}
async function removeNote(a){
  if(!a)return;
  if(recordingActive())throw new Error('请先结束录音并等待保存，再删除批注。');
  const warning=editing?.id===a.id && app.dirty?' 当前修改尚未保存，撤销删除只能恢复已保存的内容。':'';
  if(!confirm('删除批注 '+a.label+'？可在批注清单中撤销。'+warning))return;
  await api('/annotations/'+a.id+'?rev='+a.rev,'DELETE');
  if(editing?.id===a.id)closeEditor();
  await loadNotes();
}
async function transcribe(){
  const result=await api('/recordings/'+recording.id+'/transcribe','POST',{});
  const t=result.transcription;
  $('voiceConfirm').checked=false;
  if(t.status==='succeeded' && t.text){
    $('caption').value=t.text;loadSticker();
    $('voiceState').textContent='本机语音识别（'+t.engine+'）· 请核对转写 · 原片 '+time(recording.sourceMs);
  }else $('voiceState').textContent='本机转写未成功：'+(t.error?.message || t.error || '未识别到文字')+'。请手工填写并确认字幕。';
}
async function storeVoice(){
  if(!recording){
    recording=await uploadAsset(bufferedVoice,{kind:'recording',assetId:source().id,sourceMs:captureStart},()=>{},'voice:'+bufferedVoice.name);
    bufferedVoice=null;
  }
  media($('voice'),recording.url);
  $('voiceConfirmLabel').hidden=false;$('transcribe').hidden=false;
  $('voiceState').textContent='录音已保存，正在本机转写…';
  try{await transcribe();}catch(err){$('voiceState').textContent='本机转写失败：'+err.message+'。可手工填词并确认。';}
}
async function startVoice(){
  if(recorder?.state==='recording'){recorder.stop();return;}
  if(voiceBusy) return;
  if($('kind').value==='replay') throw new Error('语音位置提醒请使用定格效果');
  showSeconds('anchor',current());captureStart=fieldMs('anchor');seek(captureStart);
  if(!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('此浏览器无法录音，可手工填写字幕');
  voiceBusy=true;wantStop=false;app.dirty=true;
  $('voiceState').textContent='正在请求麦克风 · 原片 '+time(captureStart);$('saveNote').disabled=true;
  let stream;
  try {
    stream=await navigator.mediaDevices.getUserMedia({audio:true});
    const type=['audio/webm;codecs=opus','audio/mp4','audio/webm'].find(t=>MediaRecorder.isTypeSupported(t));
    recorder=new MediaRecorder(stream,type?{mimeType:type}:{});
    const chunks=[];const anchor=captureStart;
    recorder.ondataavailable=e=>{if(e.data.size) chunks.push(e.data);};
    recorder.onstop=async()=>{
      stream.getTracks().forEach(t=>t.stop());voiceBusy=true;recording=null;
      $('record').disabled=true;$('voiceConfirm').checked=false;
      try{
        const mime=recorder.mimeType;
        const fileId=crypto.getRandomValues(new Uint32Array(4)).join('-');
        bufferedVoice=new File(chunks,'voice-'+fileId+(mime.includes('mp4')?'.m4a':'.webm'),{type:mime});
        if(!bufferedVoice.size) throw new Error('录音为空，请重录或手工填词');
        $('voiceState').textContent='正在保存录音…';await storeVoice();
      } catch(err){$('voiceState').textContent='录音未保存：'+err.message;$('transcribe').hidden=false;}
      finally{voiceBusy=false;recorder=null;$('record').disabled=false;$('saveNote').disabled=false;$('record').textContent='重新录音';updateRange();}
    };
    recorder.start();voiceBusy=false;$('record').textContent='停止录音';$('voiceState').textContent='正在录音 · 固定原片 '+time(anchor);updateRange();
    if(wantStop) recorder.stop();
  } catch(err){
    stream?.getTracks().forEach(t=>t.stop());voiceBusy=false;$('saveNote').disabled=false;
    $('voiceState').textContent='麦克风未能启动，可手工填写并保存字幕。';throw err;
  }
}
async function save(){
  if(recordingActive() || bufferedVoice) throw new Error('请结束录音并完成上传后保存');
  const kind=$('kind').value,replay=kind==='replay' || moving(kind);
  if(followsPlayhead(kind)){
    if(!video.paused)syncAnchorToPlayhead();
    seek(fieldMs('anchor'));
  }
  const start=fieldMs('startMs'),end=fieldMs('endMs');
  if(replay && !(start>=0 && end>start && end<=source().durationMs)) throw new Error('回放区间须在原片内，且起点早于终点');
  const ms=replay?start:fieldMs('anchor');
  if(!Number.isFinite(ms) || ms<0 || ms>=source().durationMs) throw new Error('批注位置须在原片内');
  const text=$('caption').value.trim();
  if(!text && recording) throw new Error('请输入并核对录音字幕');
  if(recording){
    if(!$('voiceConfirm').checked) throw new Error('请核对录音和字幕后勾选确认');
    if(ms!==recording.sourceMs) throw new Error('录音绑定按下时的位置，请重新录音');
    await api('/recordings/'+recording.id,'PATCH',{confirmedText:text});
  }
  const next=Math.max(0,...app.annotations.map(a=>Number(/^A(\d+)$/.exec(a.label)?.[1] || 0)))+1;
  const fields={assetId:source().id,label:editing?.label || 'A'+String(next).padStart(2,'0'),sourceMs:ms,kind:$('kind').value,range:replay?{startMs:start,endMs:end}:null,
    locked:$('locked').checked,box,magnify:$('magnify').checked,text,position,textStyle:textStyle(),speed:moving(kind)?selectedSpeed():1,holdMs:Math.round(Number($('hold').value)*1000),inset,customSpeed:moving(kind) && $('speed').value==='custom',recordingId:recording?.id || null,manualId:$('manualId').value || null,
    muteOriginal:moving(kind) && $('muteSegmentOriginal').checked,
    issue:$('issue').value.trim()?{message:$('issue').value.trim(),critical:$('critical').checked}:null};
  try{
    if(editing) await api('/annotations/'+editing.id,'PATCH',{...fields,rev:editing.rev});
    else await api(pp('/annotations'),'POST',fields);
  } catch(err){
    if(err.details?.current){await loadNotes();throw new Error('保存冲突。服务器修订 '+err.details.current.rev+' 的字幕为「'+err.details.current.text+'」。当前输入已保留，请核对后重新打开条目。');}
    throw err;
  }
  closeEditor();await loadNotes();notify(fields.label+' 已保存');
}
export function initEditor(){
  const src=source();
  $('emptyVideo').hidden=Boolean(src);$('transport').hidden=!src;$('stage').hidden=!src;
  $('sourceMeta').textContent=src?'轻量预览 · '+src.fps+' fps · '+(src.hasAudio?'含原声':'无原声'):'等待上传';
  if(!src) return;
  initCards(updateGenerate,current);
  const durationTicks=Math.max(1,tenths(src.durationMs));
  for(const id of ['endMs','rangeOut','scrub','seekMs','anchor']) $(id).max=durationTicks/10;
  for(const id of ['startMs','rangeIn']) $(id).max=(durationTicks-1)/10;
  media(video,src.url);
  video.addEventListener('loadedmetadata',()=>{layout();updateTime();});
  video.addEventListener('error',()=>notify('浏览器无法解码原片，请核对素材格式或浏览器编解码器。',true));
  new ResizeObserver(layout).observe($('stage'));
  new ResizeObserver(layoutPins).observe($('scrub'));
  matchMedia('(pointer:coarse)').addEventListener('change',layoutPins);
  video.addEventListener('play',()=>{drawMode(false);watchFrames();});
  video.addEventListener('pause',updateTime);
  video.addEventListener('timeupdate',updateTime);video.addEventListener('seeked',updateTime);
  video.addEventListener('ended',()=>{
    if(saved.active)saved.tick();
    else if(preview?.phase==='before' && !moving(preview.kind))advancePreview();
    else if(preview)seek(preview.start);
    else syncAnchorToPlayhead();
  });
  updateTime();bind('play',()=>{
    if($('editorCard').hidden && (saved.active || src.clips?.some(c=>c.stepCard) || src.voices?.length || app.annotations.some(a=>!a.deleted) || src.preparation?.cards.some(c=>c.enabled && c.items.length))){
      saved.toggle();return;
    }
    if(preview){seek(preview.start);return;}
    if(video.paused)return video.play();
    syncAnchorToPlayhead();video.pause();
  });
  bind('prevFrame',()=>seekSource(frameMs(Math.round(current()*fps()/1000)-1)));bind('nextFrame',()=>seekSource(frameMs(Math.round(current()*fps()/1000)+1)));
  bind('seek',()=>seekSource(fieldMs('seekMs')));$('scrub').addEventListener('input',()=>seekSource(fieldMs('scrub')));
  bind('deleteNote',()=>removeNote(editing));bind('addNote',()=>openNote());bind('discard',()=>{if(mayLeave())closeEditor();});
  $('noteForm').addEventListener('input',()=>{app.dirty=true;});
  $('caption').addEventListener('input',()=>{$('voiceConfirm').checked=false;loadSticker();});
  for(const id of ['fontSize','fontColor']) $(id).addEventListener('input',loadSticker);
  for(const id of ['seekMs','anchor','startMs','endMs']){
    const field=$(id);
    const boundary=id==='startMs' || id==='endMs';
    function jumpToBoundary(){
      if(!boundary || !field.validity.valid || !Number.isFinite(field.valueAsNumber))return;
      updateRange();seek(fieldMs(id));
    }
    field.addEventListener('input',()=>{
      delete field.dataset.exactMs;
      if(id==='anchor' && followsPlayhead($('kind').value) && field.validity.valid && !field.readOnly)seek(fieldMs(id));
      jumpToBoundary();
    });
    field.addEventListener('change',()=>{
      if(!Number.isFinite(field.valueAsNumber))return;
      showSeconds(id,field.valueAsNumber*1000);
      if(id==='anchor')seek(fieldMs(id));
      jumpToBoundary();
    });
    if(boundary || id==='anchor')field.addEventListener('keydown',e=>{
      if(e.key==='Enter'){e.preventDefault();field.blur();jumpToBoundary();}
    });
  }
  $('kind').addEventListener('change',()=>{
    const kind=$('kind').value;
    if(recording && moving(kind)){ $('kind').value=editing?.kind || 'freezeZoom';notify('录音绑定定格帧，请另建片段批注',true);return; }
    stopPreview();
    if(kind==='slow')$('speed').value='0.5';
    else if(kind==='zoomRange')$('speed').value='1';
    const at=current();
    if(!editing && $('effectFields').hidden){
      showSeconds('startMs',at);showSeconds('endMs',at+1000);
    }
    if(followsPlayhead(kind)){
      drawMode(false);
      showSeconds('anchor',recording?.sourceMs ?? (bufferedVoice || recordingActive()?captureStart:at),true);
      seek(fieldMs('anchor'));
    }else if(!editing && $('effectFields').hidden){
      showSeconds('anchor',at);
      seek(fieldMs(moving(kind)?'startMs':'anchor'));
    }
    if(kind==='pause'){
      const seconds=$('hold').valueAsNumber || 2;
      $('hold').value=Math.max(.1,Math.round(seconds*10)/10);
    }
    if(kind==='freezeZoom' && $('hold').step==='0.1')$('hold').value=(Math.round($('hold').valueAsNumber*25)/25).toFixed(2);
    updateRange();loadSticker();paintBox();
  });
  $('speed').addEventListener('change',updateRange);
  $('speedDirection').addEventListener('change',()=>{
    const fast=$('speedDirection').value==='fast',value=$('speedValue').valueAsNumber;
    if(!validSpeed(value)||(fast?value<=1:value>=1))$('speedValue').value=fast?'1.6':'0.8';
    updateRange();
  });
  $('speedValue').addEventListener('input',updateRange);
  $('magnify').addEventListener('change',paintBox);
  $('muteSegmentOriginal').addEventListener('change',syncSourceAudio);
  for(const [handle,field] of [['rangeIn','startMs'],['rangeOut','endMs']]) $(handle).addEventListener('input',()=>{
    showSeconds(field,fieldMs(handle));updateRange();seek(fieldMs(field));
  });
  bind('effectPreview',previewEffect);
  const sticker=$('noteSticker');
  sticker.addEventListener('pointerdown',e=>{
    if(e.button!==0)return;
    e.preventDefault();e.stopPropagation();
    const rect=sticker.getBoundingClientRect();
    stickerDrag={x:e.clientX-rect.left,y:e.clientY-rect.top};sticker.setPointerCapture(e.pointerId);
  });
  sticker.addEventListener('pointermove',e=>{
    if(!stickerDrag)return;
    const r=surface.getBoundingClientRect(), s=sticker.getBoundingClientRect();
    const clamp=n=>Math.max(0,Math.min(1,n));
    position={x:clamp((e.clientX-r.left-stickerDrag.x)/Math.max(1,r.width-s.width)),
      y:clamp((e.clientY-r.top-stickerDrag.y)/Math.max(1,r.height-s.height))};
    placeSticker();app.dirty=true;
  });
  sticker.onpointerup=sticker.onpointercancel=()=>{stickerDrag=null;};
  sticker.onkeydown=e=>{
    const delta={ArrowRight:[.02,0],ArrowLeft:[-.02,0],ArrowUp:[0,-.02],ArrowDown:[0,.02]}[e.key];
    if(delta){e.preventDefault();position={x:Math.min(1,Math.max(0,position.x+delta[0])),y:Math.min(1,Math.max(0,position.y+delta[1]))};placeSticker();app.dirty=true;}
  };
  bind('markIn',()=>{showSeconds('startMs',current());app.dirty=true;updateRange();seek(fieldMs('startMs'));});
  bind('markOut',()=>{showSeconds('endMs',current()===lastMs()?src.durationMs:current());app.dirty=true;updateRange();});
  bind('previewRange',async()=>{const start=fieldMs('startMs'),end=fieldMs('endMs');if(!(start>=0 && end>start && end<=src.durationMs)) throw new Error('请检查回放区间');seek(start);rangeEnd=end;await video.play();});
  bind('draw',()=>{
    seek(fieldMs('anchor'));drawMode(!surface.classList.contains('drawing'));paintBox();
    if(surface.classList.contains('drawing') && matchMedia('(max-width:850px)').matches)$('stage').scrollIntoView({block:'center'});
  });
  bind('clearBox',()=>{box=null;app.dirty=true;paintBox();});
  surface.addEventListener('pointerdown',e=>{
    if(!e.isPrimary || e.button!==0 || !surface.classList.contains('drawing'))return;
    e.preventDefault();surface.setPointerCapture(e.pointerId);drag={start:point(e),prior:box};
  });
  surface.addEventListener('pointermove',e=>{
    if(!drag || !e.isPrimary)return;
    const a=drag.start,b=point(e);
    box=circleBox({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.abs(a.x-b.x),h:Math.abs(a.y-b.y)},video.videoWidth,video.videoHeight);paintBox();
  });
  surface.addEventListener('pointerup',()=>{if(!drag)return;if(!box || box.w<.005 || box.h<.005)box=drag.prior;else app.dirty=true;drawMode(false);paintBox();});
  surface.addEventListener('pointercancel',()=>{if(drag)box=drag.prior;drawMode(false);paintBox();});
  const handle=$('insetHandle');
  const roi=$('roiHandle');let delta;
  roi.onpointerdown=e=>{if(!e.isPrimary||e.button!==0)return;e.preventDefault();box=circleBox(box,video.videoWidth,video.videoHeight);
    const p=point(e);delta={x:p.x-box.x,y:p.y-box.y,start:box,resize:e.target.hasAttribute('data-roi-size')};roi.setPointerCapture(e.pointerId);};
  roi.onpointermove=e=>{if(!delta||!box)return;const p=point(e);
    if(delta.resize){
      const orig=delta.start,w=video.videoWidth,h=video.videoHeight,cx=orig.x+orig.w/2,cy=orig.y+orig.h/2;
      const radius=Math.min(cx*w,(1-cx)*w,cy*h,(1-cy)*h,Math.max(Math.min(w,h)*.008,Math.hypot((p.x-cx)*w,(p.y-cy)*h)));
      box={x:cx-radius/w,y:cy-radius/h,w:2*radius/w,h:2*radius/h};
    }else box={...box,x:Math.max(0,Math.min(1-box.w,p.x-delta.x)),y:Math.max(0,Math.min(1-box.h,p.y-delta.y))};app.dirty=true;paintBox();};
  roi.onpointerup=roi.onpointercancel=()=>{delta=null;};
  let insetDrag;
  handle.onpointerdown=e=>{
    if(!e.isPrimary || e.button!==0 || !box)return;
    e.preventDefault();
    insetDrag={id:e.pointerId,x:e.clientX,y:e.clientY,initial:inset,corner:e.target.dataset.corner};
    handle.setPointerCapture(e.pointerId);
  };
  handle.onpointermove=e=>{
    if(insetDrag?.id!==e.pointerId || handle.hidden || !box)return;
    const frame=surface.getBoundingClientRect(),w=video.videoWidth,h=video.videoHeight;
    const dx=(e.clientX-insetDrag.x)*w/frame.width,dy=(e.clientY-insetDrag.y)*h/frame.height;
    inset=dragInset(w,h,box,insetDrag.initial,insetDrag.corner,dx,dy);
    app.dirty=true;paintBox();
  };
  handle.onlostpointercapture=e=>{if(insetDrag?.id===e.pointerId)insetDrag=null;};
  bind('polish',async()=>{
    if(polishCount && $('directionField').hidden){$('directionField').hidden=false;$('direction').focus();return;}
    const text=$('caption').value.trim();if(!text)throw Error('先写下关键词或一句讲解。');
    const token=noteSession,button=$('polish');button.textContent='正在改写…';
    try{const result=await api(pp('/polish'),'POST',{text,direction:$('direction').value});
      if(token!==noteSession || $('editorCard').hidden || $('caption').value.trim()!==text)return;
      if(!polishCount)originalText=text;$('caption').value=result.text;polishCount++;$('undoPolish').hidden=false;app.dirty=true;loadSticker();
    }catch(error){
      if(token!==noteSession || $('editorCard').hidden)return;
      if(['ai_key','ai_key_invalid','ai_key_storage'].includes(error.code)){
        if(app.role==='admin')await openAiSettings(error.message);else throw Error('请联系超级管理员检查 DeepSeek 密钥。');
      }
      else throw error;
    }finally{button.textContent='AI 优化讲解词';}
  });
  bind('undoPolish',()=>{$('caption').value=originalText;$('undoPolish').hidden=true;app.dirty=true;loadSticker();});
  let pressed=0;
  $('record').addEventListener('pointerdown',e=>{if(!e.isPrimary || e.button!==0)return;pressed=performance.now();$('record').setPointerCapture(e.pointerId);startVoice().catch(err=>notify(err.message,true));});
  $('record').addEventListener('pointerup',()=>{if(pressed && performance.now()-pressed>450){wantStop=true;if(recorder?.state==='recording')recorder.stop();}pressed=0;});
  $('record').addEventListener('click',e=>{if(e.detail===0)startVoice().catch(err=>notify(err.message,true));});
  bind('transcribe',async()=>{voiceBusy=true;$('saveNote').disabled=true;try{await storeVoice();}finally{voiceBusy=false;$('saveNote').disabled=false;}});
  bind('noteForm',save,'submit');bind('notes',fromList);bind('pins',fromList);
}

