import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, rm, writeFile, rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {setTimeout as pause} from 'node:timers/promises';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {ffmpeg, ffmpegPath} from '../server/media.mjs';
import {sweepTrash} from '../server/trash.mjs';
import * as api from '../server/step-documents.mjs';
import {readSession} from '../server/accounts.mjs';
import {stateStore} from '../server/state.mjs';
import {queuePreview,snapshotDraft,jobRunner,exportView} from '../server/workflow.mjs';

const app=fileURLToPath(new URL('../',import.meta.url));
const python=process.env.SOP_IMAGE_PYTHON || fileURLToPath(new URL('../../work/realesrnet/python/python.exe',import.meta.url));
const exec=promisify(execFile);
const binary=ffmpegPath(app);
const teacher={role:'teacher',userId:'teacher'};
async function fixture(t,portrait=false){
  const dir=await mkdtemp(join(tmpdir(),'sop-steps-'));
  for(const folder of ['media','uploads','temp'])await mkdir(join(dir,folder));
  const store=stateStore(join(dir,'state.sqlite'));
  t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
  const draft=store.change(s=>{
    const p=s.projects.p={id:'p',name:'泵体对中培训',publications:[],watchToken:'watch_123'};
    const a=s.assets.a={id:'a',kind:'video',projectId:'p',sha256:'test',storageName:'a.mp4',width:portrait?96:160,height:portrait?160:96,durationMs:1200,
      framePtsMs:Array.from({length:30},(_,i)=>40*i),hasAudio:false};
    const common={assetId:'a',rev:1,text:'',inset:{x:.75,y:.25},position:{x:.5,y:.8},box:{x:.2,y:.2,w:.3,h:.3},magnify:true};
    const notes=[{...common,id:'n1',label:'A01',kind:'slow',range:{startMs:200,endMs:600},sourceMs:200,speed:.5},
      {...common,id:'n2',label:'A02',kind:'freezeZoom',sourceMs:760,holdMs:400}];
    const draft=snapshotDraft(s,p,a,notes,[],teacher.userId);
    const {job}=queuePreview(s,draft); job.status='succeeded';
    return draft;
  });
  return {dir,store,draft};
}
function row(frame=0,title='核对挡位'){return {id:'first',frame,title,description:'确认当前位置。'};}
function save(store,draft,revision,steps){return store.change(s=>api.saveDraftSteps(s,draft.id,teacher,{previewJobId:draft.jobId,revision,steps}));}
function enqueue(store,draft,revision,showChapters=false){return store.change(s=>api.queueStepExport(s,draft.id,teacher,{previewJobId:draft.jobId,revision,showChapters}));}
async function completed(store,id){
  for(let i=0;i<600;i++){
    const doc=api.documentView(store.read(),id);
    if(['succeeded','failed'].includes(doc.status))return doc;
    await pause(100);
  }
  assert.fail('文档任务未结束');
}

test('步骤列表校验范围、作者权限、并发保存和预览版本隔离',async t=>{
  const {store,draft}=await fixture(t);
  assert.equal(save(store,draft,0,[row()]).revision,1);
  assert.throws(()=>save(store,draft,0,[row(7)]),e=>e.status===409);
  assert.throws(()=>save(store,draft,1,[row(draft.frames)]),e=>e.status===422);
  assert.throws(()=>save(store,draft,1,[row(4),row(6)]),e=>e.status===422);
  assert.throws(()=>store.change(s=>api.saveDraftSteps(s,draft.id,{role:'viewer'},{previewJobId:draft.jobId,revision:1,steps:[]})),e=>e.status===403);
  store.change(s=>{s.jobs.j2={...s.jobs[draft.jobId],id:'j2'};s.drafts[draft.id].jobId='j2';});
  assert.throws(()=>save(store,draft,1,[row(2)]),e=>e.status===409);
  assert.deepEqual(api.draftStepsView(store.read(),draft.id,teacher).steps,[]);
  store.change(s=>{s.drafts[draft.id].jobId=draft.jobId;s.projects.p.deletedAt=new Date().toISOString();});
  assert.throws(()=>api.draftStepsView(store.read(),draft.id,teacher),e=>e.status===403);
});

test('组合任务锁定正式导出、步骤快照和发布附件',async t=>{
  const {draft,store}=await fixture(t);
  assert.throws(()=>enqueue(store,draft,0),e=>e.status===422);
  save(store,draft,0,[row(2)]);
  const first=enqueue(store,draft,1),repeat=enqueue(store,draft,1);
  assert.equal(first.document.id,repeat.document.id);
  assert.equal(first.export.id,repeat.export.id);
  const different=enqueue(store,draft,1,true);
  assert.notEqual(different.export.id,first.export.id);
  const options=api.draftStepsView(store.read(),draft.id,teacher).documents;
  assert.deepEqual(options.map(doc=>doc.exportId).sort(),[different.export.id,first.export.id].sort());
  assert.notEqual(different.job.id,first.job.id,'片段进度设置不同的成片不可串用任务编号');
  store.change(s=>{
    s.stepDocuments[first.document.id].status='succeeded';
    const p=s.projects.p;
    p.publication={id:'pub',draftId:draft.id,exportId:first.export.id};
    p.publications.push({...p.publication});
    api.attachStepDocument(s,p,p.publication);
    assert.equal(api.publishedStepDocument(s,p)?.id,first.document.id);
    assert.equal(p.publications[0].stepDocumentId,first.document.id);
  });
  save(store,draft,1,[row(11,'新稿保密')]);
  assert.equal(api.draftStepsView(store.read(),draft.id,teacher).document,null);
  const next=enqueue(store,draft,2);
  assert.equal(first.export.id,next.export.id);
  assert.notEqual(first.document.id,next.document.id);
  store.change(s=>{
    const p=s.projects.p;
    assert.equal(api.publishedStepDocument(s,p).id,first.document.id);
    api.attachStepDocument(s,p,p.publication);
    assert.equal(api.publishedStepDocument(s,p),null);
    p.publication={id:'pub2',draftId:draft.id,exportId:different.export.id,stepDocumentId:first.document.id};
    assert.equal(api.publishedStepDocument(s,p),null);
  });
});

test('取件时识别缺失文件，重试仅重新生成缺失的项目',async t=>{
  const {dir,store,draft}=await fixture(t);
  save(store,draft,0,[row()]);
  const {document,job}=enqueue(store,draft,1);
  store.change(s=>{
    s.stepDocuments[document.id].status='succeeded';s.jobs[job.id].status='succeeded';
  });
  assert.equal(api.documentView(store.read(),document.id,dir).status,'failed');
  assert.equal(api.documentView(store.read(),document.id,dir).videoUrl,null);
  store.change(s=>{
    const p=s.projects.p;
    p.publication={id:'pub',exportId:document.exportId,draftId:draft.id,stepDocumentId:document.id};
    assert.equal(api.publishedStepDocument(s,p,dir),null);
    assert.equal(api.attachStepDocument(s,p,p.publication,dir).stepDocumentId,undefined);
  });
  await writeFile(join(dir,'media',store.read().jobs[job.id].fileName),'intact');
  store.change(s=>api.retryStepDocument(s,document.id,teacher,dir));
  assert.equal(store.read().jobs[job.id].attempt,1);assert.equal(store.read().stepDocuments[document.id].status,'queued');
  await writeFile(join(dir,'media',document.id+'.pdf'),'old pixels');
  store.change(s=>{
    Object.assign(s.stepDocuments[document.id],{status:'succeeded',videoAttempt:1});
    Object.assign(s.jobs[job.id],{status:'succeeded',attempt:2});
    assert.equal(api.documentView(s,document.id,dir).url,null,'旧成片截图须重新从新渲染结果提取');
    assert.equal(api.documentView(s,document.id,dir).status,'queued');
  });
});

test('旧库共用视频任务的两个导出各自保留可授权的下载编号',()=>{
  const state={jobs:{shared:{id:'shared',exportId:'older',status:'succeeded'}}};
  assert.equal(exportView(state,{id:'later',jobId:'shared'}).url,'/api/media/exports/later');
});

test('最长项目名、步骤标题和竖屏截图之间的说明不会覆盖页脚',async t=>{
  const {dir}=await fixture(t);
  await exec(python,[join(app,'tests','verify-step-layout.py'),dir],{windowsHide:true});
});

test('请求体读取期间的账号撤销和未知文档编号均不能越过教学权限',async t=>{
  const {store,dir,draft}=await fixture(t);
  const viewer={role:'viewer',userId:'viewer'};
  await assert.rejects(api.handleStepDocuments({req:{method:'GET'},parts:['step-documents','missing'],store,user:viewer,dir}),e=>e.status===403);
  const raw='4'.repeat(64),cookie=process.env.SOP_LAN_DEPLOYMENT==='1'?'sop_lan_'+(process.env.SOP_PORT||4320)+'_account':'sop_4318_account';
  const req={method:'PUT',headers:{cookie:cookie+'='+raw}};
  store.change(s=>{
    s.accounts={t:{id:'t',role:'teacher',enabled:true}};
    s.sessions[createHash('sha256').update(raw).digest('hex')]={userId:'t',expires:Date.now()+60000};
  });
  const user=readSession(req,store.read());
  assert.equal(user.role,'teacher');
  await assert.rejects(api.handleStepDocuments({req,parts:['drafts',draft.id,'steps'],store,user,dir,
    readJson:async()=>{store.change(s=>{s.accounts.t.enabled=false;});return {previewJobId:draft.jobId,revision:0,steps:[row()]};}}),e=>e.status===401);
  assert.deepEqual(api.draftStepsView(store.read(),draft.id,teacher).steps,[]);
});

test('到期回收等待活动的PDF任务，随后删除步骤文案、快照和文件',async t=>{
  const {dir,store,draft}=await fixture(t);
  save(store,draft,0,[row()]);
  const {document}=enqueue(store,draft,1);
  const file=join(dir,'media',document.id+'.pdf');await writeFile(file,'pdf');
  store.change(s=>{s.projects.p.deletedAt='2000-01-01T00:00:00Z';s.stepDocuments[document.id].status='running';});
  sweepTrash(store,dir);
  assert(store.read().projects.p,'应等PDF写入结束后再清理');
  store.change(s=>s.stepDocuments[document.id].status='succeeded');
  sweepTrash(store,dir);
  assert(!store.read().projects.p);
  assert(!store.read().stepDocuments[document.id]);
  assert(!store.read().stepLists[draft.id]);
  await assert.rejects(readFile(file),{code:'ENOENT'});
});

for(const portrait of [false,true])test('从'+(portrait?'竖屏':'横屏')+'最终成片逐帧核对普通、慢放与带框定格并生成中文分页 PDF',async t=>{
  const {dir,store,draft}=await fixture(t,portrait);
  const a=store.read().assets.a,source=join(dir,'uploads',a.storageName);
  await ffmpeg(binary,['-y','-loglevel','error','-f','lavfi','-i','testsrc2=size='+a.width+'x'+a.height+':rate=25:duration=1.2','-c:v','libx264','-pix_fmt','yuv420p',source]);
  const segments=store.read().jobs[draft.jobId].plan.segments;
  const selected=[2,segments.find(s=>s.kind==='effect').output+3,segments.find(s=>s.kind==='hold').output+3];
  const steps=selected.map((n,i)=>({...row(n,['普通动作','慢放复核','带框定格'][i]),id:'step-'+i,description:i===1?'中文说明分行显示，请检查泵体轴线。'.repeat(140):'检查操作并确认。'}));
  save(store,draft,0,steps);
  const {document,job,export:exp}=enqueue(store,draft,1);
  if(portrait)store.change(s=>{s.stepDocuments[document.id].status='running';}); // Previous host stopped mid-document.
  const docs=api.stepDocumentRunner(store,dir,binary);
  const video=jobRunner(store,dir,binary,false,docs.kick);
  t.after(()=>{video.close();docs.close();});
  const result=await completed(store,document.id);
  assert.equal(result.status,'succeeded',result.error?.message);
  assert.equal(result.videoStatus,'succeeded');
  assert.equal(result.videoJobId,job.id);
  const pdf=join(dir,'media',document.id+'.pdf'), mp4=join(dir,'media',store.read().jobs[job.id].fileName);
  const content=(await readFile(pdf)).toString('latin1');
  assert.match(content,/^%PDF-/);
  assert(Number(content.match(/\/Count\s+(\d+)/)[1])>=4,'长说明应独立续页');
  const reference=(await ffmpeg(binary,['-loglevel','error','-i',mp4,'-map','0:v:0','-pix_fmt','rgb24','-f','framemd5','-'])).stdout
    .split(/\r?\n/).filter(x=>x.startsWith('0,')).map(x=>x.split(',').at(-1).trim());
  const paths=await api.extractStepFrames(binary,mp4,selected,join(dir,'temp'));
  for(const frame of selected){
    const digest=(await ffmpeg(binary,['-loglevel','error','-i',paths.get(frame),'-pix_fmt','rgb24','-f','framemd5','-'])).stdout.trim().split(',').at(-1).trim();
    assert.equal(digest,reference[frame],'对照从首帧逐帧解码得到的编号 '+frame);
  }
  await exec(python,[join(app,'tests','verify-step-pdf.py'),pdf,...selected.map(n=>paths.get(n))],{windowsHide:true});
  const oldBytes=await readFile(mp4);
  const missing=join(dir,'simulated-failure.mp4');
  await rename(mp4,missing);
  // A corrupt but present final movie simulates an independently failing frame extraction.
  await writeFile(mp4,'damaged');
  save(store,draft,1,[{...steps[0],title:'复查记录'}]);
  const retry=enqueue(store,draft,2);docs.kick();
  assert.equal((await completed(store,retry.document.id)).status,'failed');
  assert.equal(store.read().jobs[job.id].status,'succeeded');
  await rm(mp4);await rename(missing,mp4);
  store.change(s=>api.retryStepDocument(s,retry.document.id,teacher,dir));docs.kick();
  assert.equal((await completed(store,retry.document.id)).status,'succeeded');
  assert.equal(store.read().jobs[job.id].attempt,1);
  assert.deepEqual(await readFile(mp4),oldBytes);
  assert.equal(exp.id,store.read().stepDocuments[retry.document.id].exportId);
  if(portrait){
    await writeFile(pdf,'上一次渲染的步骤页');
    store.change(s=>{s.jobs[job.id].attempt=2;}); // The missing MP4 has been rendered again.
    docs.kick();
    assert.equal((await completed(store,document.id)).status,'succeeded');
    assert.equal((await completed(store,retry.document.id)).status,'succeeded');
    assert.equal(store.read().stepDocuments[document.id].videoAttempt,2);
    assert.match((await readFile(pdf)).subarray(0,5).toString(),/^%PDF-/);
  }
  if(process.env.SOP_STEP_TEST_ARTIFACTS){
    const {copyFile}=await import('node:fs/promises');
    await mkdir(process.env.SOP_STEP_TEST_ARTIFACTS,{recursive:true});
    await copyFile(pdf,join(process.env.SOP_STEP_TEST_ARTIFACTS,portrait?'portrait.pdf':'landscape.pdf'));
    await copyFile(mp4,join(process.env.SOP_STEP_TEST_ARTIFACTS,portrait?'portrait.mp4':'landscape.mp4'));
  }
});
