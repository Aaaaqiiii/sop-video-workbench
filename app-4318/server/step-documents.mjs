import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp,rename,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {ffmpeg} from './media.mjs';
import {canTeach,readSession} from './accounts.mjs';
import {id, get, int, need, now, requiredText} from './state.mjs';
import {exportView,jobView,projectAccess,queueExport} from './workflow.mjs';

const exec=promisify(execFile);
const painter=fileURLToPath(new URL('step_pdf.py',import.meta.url));
const python=process.env.SOP_IMAGE_PYTHON || fileURLToPath(new URL('../../work/realesrnet/python/python.exe',import.meta.url));
function editableDraft(s,draftId,user){
  need(canTeach(user),403,'forbidden','仅教学者和管理员可编辑步骤。');
  const draft=get(s.drafts,draftId);
  projectAccess(s,draft.projectId,user);
  return draft;
}
function listFor(s,draft){
  return s.stepLists?.[draft.id]?.[draft.jobId] ?? {revision:0,steps:[]};
}
function checkPreview(s,draft,previewJobId){
  need(previewJobId && previewJobId===draft.jobId,409,'preview_changed','预览版本已更新，请重新打开并核对帧位置。');
  const preview=s.jobs[draft.jobId];
  need(preview?.status==='succeeded',409,'preview_required','请先完成草稿放映的生成。');
  return preview;
}
function checkedList(s,draft,input){
  checkPreview(s,draft,input.previewJobId);
  const list=listFor(s,draft);
  need(input.revision===list.revision,409,'steps_changed','其他窗口已保存步骤，请重新载入后再编辑。',{revision:list.revision});
  return list;
}
const olderRender=(doc,job)=>doc.status==='succeeded' && (doc.videoAttempt??1)!==(job?.attempt??1);
export function documentView(s,documentId,dir){
  const d=get(s.stepDocuments??{},documentId), exp=get(s.exports,d.exportId), job=get(s.jobs,exp.jobId);
  const missingVideo=job.status==='succeeded' && dir && !existsSync(join(dir,'media',job.fileName));
  const missingPdf=d.status==='succeeded' && dir && !existsSync(join(dir,'media',d.id+'.pdf'));
  const videoStatus=missingVideo?'failed':job.status;
  const stale=olderRender(d,job);
  const status=missingVideo || missingPdf?'failed':stale && videoStatus==='succeeded'?'queued':d.status==='succeeded'?videoStatus:d.status;
  const error=missingVideo || missingPdf?{code:'file_missing',message:'导出文件缺失，请重试恢复。'}:d.error??null;
  return {id:d.id,draftId:d.draftId,previewJobId:d.previewJobId,revision:d.revision,exportId:exp.id,showChapters:!!exp.showChapters,
    status,error,videoJobId:job.id,videoStatus,videoUrl:videoStatus==='succeeded'?'/api/media/exports/'+exp.id:null,
    url:d.status==='succeeded' && !missingPdf && !stale?'/api/step-documents/'+d.id+'/file':null};
}
export function draftStepsView(s,draftId,user,dir){
  const draft=editableDraft(s,draftId,user), list=listFor(s,draft);
  const documents=list.lastDocumentId?Object.values(s.stepDocuments??{}).filter(doc=>doc.draftId===draftId &&
    doc.previewJobId===draft.jobId && doc.revision===list.revision &&
    (s.exports[doc.exportId]?.approvalId??null)===(draft.approval?.id??null)).map(doc=>documentView(s,doc.id,dir)):[];
  return {draftId,previewJobId:draft.jobId,revision:list.revision,steps:list.steps,documents,
    document:documents.find(doc=>doc.id===list.lastDocumentId)??null};
}
export function saveDraftSteps(s,draftId,user,input,dir){
  const draft=editableDraft(s,draftId,user), list=checkedList(s,draft,input);
  need(Array.isArray(input.steps) && input.steps.length<=60,422,'steps','每版最多保存 60 个步骤。');
  const seen=new Set();
  const steps=input.steps.map(item=>{
    need(typeof item?.id==='string' && /^[a-zA-Z0-9_-]{1,80}$/.test(item.id) && !seen.has(item.id),422,'step_id','步骤编号无效或重复。');
    seen.add(item.id);
    const description=item.description??'';
    need(typeof description==='string' && description.length<=4000 && !description.includes('\0'),422,'description','操作说明最多 4000 字。');
    return {id:item.id,frame:int(item.frame,0,draft.frames-1,'成片帧号'),title:requiredText(item.title,100,'步骤标题'),description:description.trim()};
  });
  if(JSON.stringify(steps)!==JSON.stringify(list.steps)){
    const lists=s.stepLists??={};
    (lists[draft.id]??={})[draft.jobId]={revision:list.revision+1,steps};
  }
  return draftStepsView(s,draftId,user,dir);
}
export function queueStepExport(s,draftId,user,input,dir){
  const draft=editableDraft(s,draftId,user), list=checkedList(s,draft,input);
  need(list.steps.length,422,'empty_steps','请先选取一个步骤画面。');
  need(input.showChapters===undefined || typeof input.showChapters==='boolean',422,'chapters','片段进度开关无效。');
  const {exp,job,reused}=queueExport(s,draft,'1080p',input.showChapters??!!draft.chapters?.length);
  need(list.steps.every(x=>x.frame<job.plan.frames),409,'frames_changed','导出帧数已更新，请重新核对步骤画面。');
  const documents=s.stepDocuments??={};
  let doc=Object.values(documents).find(d=>d.exportId===exp.id && d.revision===list.revision && d.previewJobId===draft.jobId);
  if(!doc){
    doc={id:id('pdf'),projectId:draft.projectId,projectName:s.projects[draft.projectId].name,draftId,version:draft.version,
      previewJobId:draft.jobId,exportId:exp.id,revision:list.revision,status:'queued',createdAt:now(),steps:structuredClone(list.steps)};
    documents[doc.id]=doc;
  }
  list.lastDocumentId=doc.id;
  if(dir && documentView(s,doc.id,dir).error?.code==='file_missing')retryStepDocument(s,doc.id,user,dir);
  return {export:exportView(s,exp),job:jobView(job),reused,document:documentView(s,doc.id)};
}
export function attachStepDocument(s,project,publication,dir){
  const draft=s.drafts[publication.draftId], exp=s.exports[publication.exportId];
  const list=draft && listFor(s,draft);
  const doc=list && Object.values(s.stepDocuments??{}).find(d=>d.status==='succeeded' && d.projectId===project.id &&
    d.exportId===publication.exportId && d.draftId===draft.id && d.previewJobId===draft.jobId && d.previewJobId===exp?.previewJobId &&
    d.revision===list.revision && !olderRender(d,s.jobs[exp.jobId]) && (!dir || existsSync(join(dir,'media',d.id+'.pdf'))));
  for(const pub of [publication,...(project.publications??[]).filter(p=>p.id===publication.id)]){
    if(doc){
      pub.stepDocumentId=doc.id;
      pub.stepDocumentUrl='/watch/'+project.watchToken+'/steps.pdf';
    }else{
      delete pub.stepDocumentId;delete pub.stepDocumentUrl;
    }
  }
  return publication;
}
export function publishedStepDocument(s,project,dir){
  const pub=project?.publication, d=pub && s.stepDocuments?.[pub.stepDocumentId];
  return !project?.deletedAt && d?.status==='succeeded' && d.exportId===pub.exportId && d.draftId===pub.draftId && d.projectId===project.id &&
    !olderRender(d,s.jobs?.[s.exports?.[d.exportId]?.jobId]) && (!dir || existsSync(join(dir,'media',d.id+'.pdf')))?d:null;
}

// A select filter counts decoded presentation frames. Distinct frame numbers are read in one pass.
export async function extractStepFrames(binary,input,frames,folder){
  const sorted=[...new Set(frames)].sort((a,b)=>a-b);
  const select=sorted.map(n=>'eq(n,'+n+')').join('+');
  await ffmpeg(binary,['-loglevel','error','-y','-i',input,'-map','0:v:0','-an','-vf',"select='"+select+"'",
    '-fps_mode','passthrough','-frames:v',String(sorted.length),'-threads','1',join(folder,'frame-%03d.png')],{timeout:0});
  const files=new Map();
  for(const [i,n] of sorted.entries()){
    const path=join(folder,'frame-'+String(i+1).padStart(3,'0')+'.png');
    if(!(await stat(path).catch(()=>null))?.size)throw Error('成片没有包含选定的第 '+(n+1)+' 帧，请核对该版本。');
    files.set(n,path);
  }
  return files;
}
async function makeDocument(dir,binary,doc,fileName){
  const folder=await mkdtemp(join(dir,'temp','steps-'));
  try{
    const frames=await extractStepFrames(binary,join(dir,'media',fileName),doc.steps.map(s=>s.frame),folder);
    const data={name:doc.projectName,version:doc.version,steps:doc.steps.map(s=>({...s,image:frames.get(s.frame)}))};
    const manifest=join(folder,'pages.json'),pdf=join(folder,'result.pdf');
    await writeFile(manifest,JSON.stringify(data),'utf8');
    await exec(python,[painter,manifest,pdf],{windowsHide:true});
    await rename(pdf,join(dir,'media',doc.id+'.pdf'));
  }finally{await rm(folder,{recursive:true,force:true});}
}
export function stepDocumentRunner(store,dir,binary){
  let active=false,closed=false;
  store.change(s=>{
    for(const d of Object.values(s.stepDocuments??{}))if(d.status==='running')d.status='queued';
  });
  function kick(){
    if(active || closed)return;
    active=true;
    setImmediate(()=>void drain().catch(e=>console.error('步骤 PDF 队列',e)).finally(()=>{active=false;}));
  }
  async function drain(){
    while(!closed){
      const s=store.read();
      const doc=Object.values(s.stepDocuments??{}).find(d=>{
        const job=s.jobs[s.exports[d.exportId]?.jobId];
        return ['succeeded','failed'].includes(job?.status) && (d.status==='queued' || olderRender(d,job) ||
          d.error?.code==='video_failed' && job.status==='succeeded');
      });
      if(!doc)return;
      const video=s.jobs[s.exports[doc.exportId].jobId];
      try{
        if(s.projects[doc.projectId]?.deletedAt)throw Error('项目已放入回收站，请还原后重试。');
        if(video.status==='failed')throw Error('正式视频导出失败，可重试视频和步骤 PDF。');
        store.change(fresh=>{fresh.stepDocuments[doc.id].status='running';});
        await makeDocument(dir,binary,doc,video.fileName);
        store.change(fresh=>Object.assign(fresh.stepDocuments[doc.id],{status:'succeeded',videoAttempt:video.attempt??1,error:null,finishedAt:now()}));
      }catch(error){
        store.change(fresh=>Object.assign(fresh.stepDocuments[doc.id],{status:'failed',finishedAt:now(),
          error:{code:video.status==='failed'?'video_failed':'pdf_failed',message:video.status==='failed'?error.message:'步骤 PDF 生成失败，请检查正式视频和主机空间后重试。'}}));
        if(video.status!=='failed')console.error('步骤 PDF 生成失败',doc.id,error.message);
      }
    }
  }
  kick();
  return {kick,close:()=>{closed=true;}};
}
export function retryStepDocument(s,docId,user,dir){
  const doc=get(s.stepDocuments??{},docId);
  projectAccess(s,doc.projectId,user);
  const job=get(s.jobs,get(s.exports,doc.exportId).jobId);
  if(job.status==='failed' || (job.status==='succeeded' && !existsSync(join(dir,'media',job.fileName)))){
    Object.assign(job,{status:'queued',stage:'probe',attempt:job.attempt+1,error:null,finishedAt:null});
  }
  if(doc.status==='failed' || (doc.status==='succeeded' && !existsSync(join(dir,'media',doc.id+'.pdf')))){
    Object.assign(doc,{status:'queued',error:null,finishedAt:null});
  }
  return documentView(s,docId);
}

// The editing thumbnail seeks into the 25 fps preview. The PDF always extracts from the bound final MP4.
const thumbnails=new Map();
let readingFrames=0;
const waitingFrames=[];
async function thumbnail(binary,file,n){
  if(readingFrames>=3)await new Promise(resolve=>waitingFrames.push(resolve));
  else readingFrames++;
  try{
    const result=await exec(binary,['-nostdin','-hide_banner','-loglevel','error','-ss',(n/25).toFixed(3),'-i',file,
      '-map','0:v:0','-frames:v','1','-an','-vf','scale=320:240:force_original_aspect_ratio=decrease:reset_sar=1',
      '-c:v','mjpeg','-threads','1','-q:v','3','-f','image2pipe','pipe:1'],{windowsHide:true,encoding:'buffer',maxBuffer:800000,timeout:60000});
    return result.stdout;
  }finally{
    if(waitingFrames.length)waitingFrames.shift()();
    else readingFrames--;
  }
}
function sessionUser(req,s){
  const user=readSession(req,s);need(user,401,'unauthorized','请重新登录。');return user;
}
async function previewFrame(req,res,url,parts,store,user,dir,binary){
  const s=store.read(),draft=editableDraft(s,parts[1],user);
  const preview=checkPreview(s,draft,url.searchParams.get('previewJobId'));
  need(/^\d+$/.test(parts[3]),422,'frame','帧号无效。');
  const n=int(Number(parts[3]),0,draft.frames-1,'帧号'),file=join(dir,'media',preview.fileName);
  const key=file+'#'+n;
  if(!thumbnails.has(key)){
    need(thumbnails.size<120,429,'busy','取帧繁忙，请稍后重试。');
    const p=thumbnail(binary,file,n).finally(()=>thumbnails.delete(key));
    thumbnails.set(key,p);
  }
  const image=await thumbnails.get(key);
  const fresh=store.read();
  checkPreview(fresh,editableDraft(fresh,draft.id,sessionUser(req,fresh)),preview.id);
  need(image.length,404,'frame_missing','未读到对应预览帧。');
  res.writeHead(200,{'Content-Type':'image/jpeg','Content-Length':image.length,'Cache-Control':'private, no-store'});
  res.end(req.method==='HEAD'?undefined:image);
}
export async function handleStepDocuments({req,res,url,parts,store,user,dir,binary,runner,documents,readJson,json,streamFile}){
  const [group,key,action]=parts, method=req.method;
  if(group==='drafts' && parts.length===4 && action==='step-frame' && ['GET','HEAD'].includes(method)){
    await previewFrame(req,res,url,parts,store,user,dir,binary);return true;
  }
  if(group==='drafts' && parts.length===3 && ['steps','step-exports'].includes(action)){
    if(method==='GET' && action==='steps'){
      json(res,draftStepsView(store.read(),key,user,dir));return true;
    }
    const save=method==='PUT' && action==='steps';
    need(save || method==='POST' && action==='step-exports',405,'method','此步骤接口不支持该方式。');
    editableDraft(store.read(),key,user);
    const input=await readJson(req,save?1048576:65536);
    const result=store.change(s=>save?saveDraftSteps(s,key,sessionUser(req,s),input,dir):queueStepExport(s,key,sessionUser(req,s),input,dir));
    if(!save){runner.kick();documents.kick();}
    json(res,result,save?200:202);return true;
  }
  if(group!=='step-documents')return false;
  need(canTeach(user),403,'forbidden','请从已发布的观看页读取步骤 PDF。');
  const s=store.read(),doc=get(s.stepDocuments??{},key);
  projectAccess(s,doc.projectId,user);
  if(parts.length===2 && method==='GET')json(res,documentView(s,key,dir));
  else if(parts.length===3 && action==='retry' && method==='POST'){
    await readJson(req);
    const result=store.change(fresh=>retryStepDocument(fresh,key,sessionUser(req,fresh),dir));
    runner.kick();documents.kick();json(res,result,202);
  }else if(parts.length===3 && action==='file' && ['GET','HEAD'].includes(method)){
    need(documentView(s,key,dir).url,404,'not_ready','步骤 PDF 尚未生成。');
    streamFile(req,res,join(dir,'media',doc.id+'.pdf'),'application/pdf',{download:url.searchParams.get('download')==='1',name:doc.projectName+'-V'+doc.version+'-步骤.pdf'});
  }else need(false,404,'not_found','找不到步骤接口。');
  return true;
}
