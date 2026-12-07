import assert from 'node:assert/strict';
import {join} from 'node:path';
import {copyFile,writeFile,cp} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {ffmpeg,probe} from '../../server/media.mjs';
import {withVideoProject} from './project.mjs';

const example=process.env.SOP_DUB_PROOF;
await withVideoProject(async({browser:b,project,temp,binary,url})=>{
  const {click,fill,js,wait,get,files}=b;
  const api=(p,method,data)=>js('import("/common.js").then(m=>m.api('+JSON.stringify(p)+','+JSON.stringify(method)+','+JSON.stringify(data)+'))');
  const p='/projects/'+project.id;
  await api(p+'/annotations','POST',{kind:'slow',sourceMs:700,range:{startMs:700,endMs:1700},speed:.5,text:'观察钻头靠近桶壁'});
  const n2=await api(p+'/annotations','POST',{kind:'pause',sourceMs:2000,holdMs:5000,text:'看红框里的孔位',box:{x:.44,y:.62,w:.32,h:.22},magnify:true,inset:{x:.73,y:.19},position:{x:.42,y:.85}});
  await click('#generate');await wait('!document.querySelector("#dubbing").hidden');
  const ready=()=>wait('document.querySelector("#dubVideo").readyState>=2 && !document.querySelector("#dubRecord").disabled && document.querySelector("#dubVideo").getAttribute("src")?.includes("/jobs/")',120000);
  const read=()=>js('import("/common.js").then(m=>m.api("/drafts/"+new URLSearchParams(location.search).get("v")+"/dubbing"))');
  await ready();const initial=await read();
  assert.equal(initial.annotations.length,2);const original=initial.annotations.find(n=>n.id===n2.id);
  assert.equal(original.endMs-original.startMs,5000);
  assert.equal(await js('document.querySelector("#dubNoteLock").getAttribute("aria-pressed")'), 'true');
  // Keep the pointer down across several seeks, including a reversal during playback.
  await click('#dubPreview');
  const rail=await js(`(()=>{
    const slider=document.querySelector('#dubSeek');slider.scrollIntoView({block:'center'});
    const r=slider.getBoundingClientRect();return {x:r.x,y:r.y+r.height/2,w:r.width};
  })()`);
  const dragSeek=(type,fraction)=>b.send('Input.dispatchMouseEvent',{type,x:rail.x+rail.w*fraction,y:rail.y,
    button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
  await dragSeek('mousePressed',.12);
  for(const fraction of [.65,.28,.8]){
    await dragSeek('mouseMoved',fraction);
    const target=initial.durationMs*fraction/1000;
    await wait('Math.abs(document.querySelector("#dubSeek").valueAsNumber-'+target+')<.35',2500);
    assert.equal(await js('document.querySelector("#dubSeek").disabled'),false);
  }
  await dragSeek('mouseReleased',.8);
  await wait('document.querySelector("#dubVideo").paused && !document.querySelector("#dubVideo").seeking && Math.abs(document.querySelector("#dubVideo").currentTime-document.querySelector("#dubSeek").valueAsNumber)<.11');
  assert(await js(`(()=>{
    const rect=id=>document.querySelector(id).getBoundingClientRect();
    return rect('#dubSeek').top>=rect('#dubStage').bottom && rect('#dubSeek').top<rect('#dubPreview').top &&
      rect('#dubToReview').top>=rect('#dubPreview').bottom && rect('#dubToReview').top>=rect('#dubInsert').bottom;
  })()`));
  await b.send('Emulation.setDeviceMetricsOverride',{width:375,height:812,deviceScaleFactor:1,mobile:true});
  await b.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  for(const selector of ['#dubSeek','#dubTrack']){
    const rail=await js('(()=>{const el=document.querySelector('+JSON.stringify(selector)+');el.scrollIntoView({block:"center"});return el.getBoundingClientRect().toJSON();})()');
    const end=selector==='#dubSeek'?.25:.62;
    for(const [type,fraction] of [['touchStart',.8],['touchMove',.55],['touchMove',end],['touchEnd',0]]){
      await b.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x:rail.x+rail.width*fraction,y:rail.y+rail.height/2}]});
    }
    await wait('!document.querySelector("#dubVideo").seeking');
    const landed=await js('document.querySelector("#dubVideo").currentTime');
    assert(Math.abs(landed-initial.durationMs*end/1000)<.6,JSON.stringify({selector,rail,end,landed,
      hit:await js('document.elementFromPoint('+ (rail.x+rail.width*end)+','+(rail.y+rail.height/2)+')?.id')}));
    assert.equal(await js('document.querySelector("#dubVoiceLock").getAttribute("aria-pressed")'),'true');
  }
  assert(await js('document.querySelector("#dubToReview").getBoundingClientRect().top>=document.querySelector("#dubInsert").getBoundingClientRect().bottom'));
  await b.send('Emulation.setTouchEmulationEnabled',{enabled:false});
  await b.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1024,deviceScaleFactor:1,mobile:false});
  await fill('#dubSeek','.2');await click('#dubRecord');
  await wait('document.querySelector("#dubRecord").hasAttribute("data-live") && !document.querySelector("#dubVideo").paused');
  await wait('document.querySelector("#dubVideo").currentTime>1.25 && document.querySelector("#dubTrack [data-ghost]")');
  await click('#dubRecord');await wait('document.querySelector("[data-sound]:checked") && !document.querySelector("#dubInsert").disabled');
  assert(await js('document.querySelector("#dubVideo").paused'));
  await fill('#dubSeek','2.6');assert.match(await js('document.querySelector("#dubInsert").textContent'),/0.2 秒/);
  await click('#dubInsert');await wait('document.querySelector("#dubTrack [data-voice]")');await ready();
  const live=(await read()).voices[0];assert(Math.abs(live.startMs-200)<=21);assert.equal(live.mode,'over');
  // Record on a freeze and verify the playhead stays on its start even while the mic is running.
  await click('[name=dubMode][value=pause]');await fill('#dubHold',n2.id);await click('#dubRecord');
  await wait('document.querySelector("#dubRecord").hasAttribute("data-live")');
  const freezeTime=await js('document.querySelector("#dubVideo").currentTime');
  await new Promise(r=>setTimeout(r,600));assert.equal(await js('document.querySelector("#dubVideo").currentTime'),freezeTime);
  await click('#dubRecord');await wait('document.querySelectorAll("[data-sound]").length===2 && !document.querySelector("#dubRecord").disabled');
  for(const [len,name] of [[3,'短讲解'],[10,'孔位讲解']]){
    const sound=join(temp,name+'.wav');
    const input=example?['-i',join(example,name+'.wav'),'-af','atempo=1.35,apad']:['-f','lavfi','-i','sine=frequency=580'];
    await ffmpeg(binary,[...input,'-t',String(len),'-ar','48000',sound]);
    await files('#dubFile',sound);
    const nth=len===3?3:4;await wait('document.querySelectorAll("[data-sound]").length==='+nth);
    await click('.sound-row:nth-child('+nth+') [data-sound]');await fill('#dubHold',n2.id);
    await click('#dubInsert');await wait('document.querySelectorAll("#dubTrack [data-voice]").length===2');await ready();
    const view=await read(),note=view.annotations.find(n=>n.id===n2.id),voice=view.voices.find(v=>v.annotationId===n2.id);
    assert.equal(note.endMs-note.startMs,Math.max(len*1000,5000));assert.equal(view.durationMs-initial.durationMs,len===10?5000:0);assert.equal(voice.startMs,note.startMs);
    if(len===3){await click('[data-voice="'+voice.id+'"]');await click('#dubRemove');await wait('document.querySelectorAll("#dubTrack [data-voice]").length===1');await ready();}
  }
  const final=await read(),pause=final.voices.find(v=>v.annotationId===n2.id);
  await click('#dubNoteLock');await click('[data-note="'+n2.id+'"]');
  const target=Math.round((pause.startMs+500)/100)*100;
  await fill('#dubAt',(target/1000).toFixed(1));await click('#dubMove');
  assert.match(await js('document.querySelector("#dubStatus").textContent'),/解锁配音行/);
  await click('#dubVoiceLock');await click('#dubMove');
  await wait('document.querySelector("#dubRecord").disabled || document.querySelector("#dubStatus").textContent.includes("正在生成")',5000);
  await ready();let moved=await read();const bound=moved.voices.find(v=>v.annotationId===n2.id);
  assert(Math.abs(bound.startMs-target)<=21);assert.equal(bound.startMs,moved.annotations.find(n=>n.id===n2.id).startMs);
  assert.equal(moved.voices.find(v=>v.id===live.id).startMs,live.startMs);
  // Move the group back from the voice strip with a real pointer, then move an independent take by keyboard.
  const sel='[data-voice="'+bound.id+'"]';
  const xy=await js('(()=>{const el=document.querySelector('+JSON.stringify(sel)+');el.scrollIntoView({block:"center"});const r=el.getBoundingClientRect();return {x:r.x+8,y:r.y+r.height/2,w:el.parentElement.clientWidth};})()');
  const mouse=(type,x)=>b.send('Input.dispatchMouseEvent',{type,x,y:xy.y,button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
  await mouse('mousePressed',xy.x);await mouse('mouseMoved',xy.x-xy.w*500/moved.durationMs);const dragAt=await js('document.querySelector("#dubAt").value');await mouse('mouseReleased',xy.x-xy.w*500/moved.durationMs);
  await wait('import("/common.js").then(m=>m.api("/drafts/"+new URLSearchParams(location.search).get("v")+"/dubbing")).then(d=>d.rev>'+moved.rev+' && d.status==="succeeded" && document.querySelector("#dubVideo").src.endsWith(d.mediaUrl))');
  await ready();moved=await read();
  assert(Math.abs(moved.annotations.find(n=>n.id===n2.id).startMs-pause.startMs)<=21,JSON.stringify({dragAt,before:bound.startMs,now:moved.annotations.find(n=>n.id===n2.id).startMs,original:pause.startMs,xy}));
  assert.equal(moved.voices.find(v=>v.id===bound.id).startMs,moved.annotations.find(n=>n.id===n2.id).startMs);
  await click('#dubNoteLock');
  await js('document.querySelector('+JSON.stringify('[data-voice="'+live.id+'"]')+').focus()');
  await b.send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight'});
  await b.send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight'});
  await wait('import("/common.js").then(m=>m.api("/drafts/"+new URLSearchParams(location.search).get("v")+"/dubbing")).then(d=>d.rev>'+moved.rev+' && d.status==="succeeded" && document.querySelector("#dubVideo").src.endsWith(d.mediaUrl))');
  await ready();moved=await read();
  assert(Math.abs(moved.voices.find(v=>v.id===live.id).startMs-live.startMs-100)<=21);
  assert(Math.abs(moved.annotations.find(n=>n.id===n2.id).startMs-pause.startMs)<=21);
  await click('#dubToReview');await wait('!document.querySelector("#review").hidden && !document.querySelector("#export").disabled');
  await click('#export');await wait('document.querySelector("#exportLink").hasAttribute("href")',120000);
  const download=await js('document.querySelector("#exportLink").href');
  const exp=await get('/exports/'+new URL(download).pathname.split('/').at(-1));const db=new DatabaseSync(join(temp,'sop.sqlite'),{readOnly:true});
  const s=JSON.parse(db.prepare('select json from demo_state where id=1').get().json);db.close();
  const output=s.jobs[exp.jobId],preview=s.jobs[moved.jobId];
  assert.deepEqual(output.plan.timeline,preview.plan.timeline);
  assert.deepEqual(output.plan.voices,preview.plan.voices);
  const file=join(temp,'media',output.fileName),meta=await probe(binary,file);
  assert(meta.hasAudio);assert(Math.abs(meta.durationMs-moved.durationMs)<65);
  assert.deepEqual(b.errors,[]);
  if(example){
    // Export a self-contained demonstration project without copying any test accounts or sessions.
    for(const k of ['sessions','accounts','uploads'])s[k]={};
    await writeFile(join(example,'project.json'),JSON.stringify(s));
    await writeFile(join(example,'result.json'),JSON.stringify({projectId:project.id,draftId:moved.id,durationMs:meta.durationMs,exportId:exp.id},null,2));
    await copyFile(file,join(example,'打孔配音示例.mp4'));
    for(const k of ['media','uploads'])await cp(join(temp,k),join(example,k),{recursive:true});
  }
  console.log('通过：草稿播放、麦克风起点、暂停录音、3/10 秒定格、单轨锁定、整组移位和真实 MP4 导出。',moved.durationMs);
},{sourceFile:process.env.SOP_DUB_VIDEO,micFile:example?join(example,'现场讲解.wav'):undefined,projectName:'打孔 · 双轨配音示例'});
