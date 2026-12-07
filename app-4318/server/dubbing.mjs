import {get,id,int,need,now,detectIssues} from './state.mjs';
import {makePlan} from './media.mjs';
import {currentReview,draftFingerprint,queuePreview,snapshotDraft} from './workflow.mjs';

const frameMs=40;
const isHold=n=>['pause','freezeZoom','point'].includes(n.kind) && !n.range;
const validNotes=d=>d.annotations.filter(n=>currentReview(d,n)?.decision!=='skipped');
function savedPlan(job){
  const plan=job.plan;
  if(plan.voices && plan.segments.every(p=>Number.isFinite(p.frames)))return plan;
  return {...plan,voices:plan.voices??[],segments:plan.segments.map(p=>({...p,frames:p.frames??p.end-p.start}))};
}
function locationAt(plan,ms,asset){
  const t=Math.max(0,Math.min(plan.durationMs-1,Math.round(ms)));
  const part=plan.segments.find(s=>t<(s.output+s.frames)*frameMs);
  need(part,422,'position','这个位置没有画面。');
  const offset=t-part.output*frameMs;
  const stationary=['hold','card'].includes(part.kind);
  const src=stationary?(part.item?.range?.endMs??part.item?.sourceMs??part.card?.sourceMs??0):
    part.start*frameMs+offset*(part.end-part.start)/part.frames;
  const point={sourceMs:Math.max(0,Math.min(asset.durationMs-1,Math.round(src)))};
  if(stationary || part.kind==='replay')point.anchor={kind:part.kind,key:String(part.item?.id??part.card?.pageId),offsetMs:offset};
  return point;
}
function projectTime(plan,point){
  const f=Math.round(point.sourceMs/frameMs);
  const anchor=point.anchor && plan.segments.find(s=>s.kind===point.anchor.kind && String(s.item?.id??s.card?.pageId)===point.anchor.key);
  if(anchor)return anchor.output*frameMs+Math.min(point.anchor.offsetMs,anchor.frames*frameMs-1);
  const part=plan.segments.find(s=>['effect','source'].includes(s.kind) && s.start<=f && f<s.end);
  return part?Math.round((part.output+(f-part.start)*part.frames/(part.end-part.start))*frameMs):plan.durationMs-1;
}
export function takeOrigin(state,project,input){
  const d=get(state.drafts,input.draftId);
  need(d.projectId===project.id,403,'project','录音和草稿不在同一项目。');
  // The preview may have been revised by another editor while this take was recording.
  const viewed=get(state.jobs,input.jobId);
  need(viewed.draftId===d.id && viewed.kind==='draft',409,'changed','请重新打开这版草稿。');
  const plan=savedPlan(viewed);
  const ms=int(input.outputMs,0,plan.durationMs-1,'录音起点');
  const note=input.annotationId && plan.segments.find(s=>s.kind==='hold'&&s.item.id===input.annotationId);
  return {draftId:d.id,jobId:viewed.id,outputMs:ms,mode:input.mode==='over'?'over':'pause',
    annotationId:note?.item.id??null,...locationAt(plan,ms,get(state.assets,d.assetId))};
}
function groupFor(d,v){
  if(!v || v.mode!=='pause')return null;
  if(v.annotationId)return d.annotations.find(n=>n.id===v.annotationId)?.id??null;
  if(v.standalone)return null;
  return d.annotations.find(n=>isHold(n)&&Math.round(n.sourceMs/40)===Math.round(v.sourceMs/40))?.id??null;
}
export function dubbingView(s,d){
  const job=get(s.jobs,d.jobId),plan=savedPlan(job),notes=validNotes(d);
  const annotations=notes.flatMap(n=>{
    const t=plan.timeline.find(t=>t.annotationId===n.id);if(!t)return [];
    const parts=plan.segments.filter(p=>p.item?.id===n.id);
    const end=parts.length?Math.max(...parts.map(p=>(p.output+p.frames)*40)):t.outputMs;
    return [{id:n.id,label:n.label,text:n.text,kind:n.kind,startMs:t.outputMs,endMs:end,hold:isHold(n)}];
  });
  const voices=plan.voices.filter(v=>v.id).map(v=>({id:v.id,name:v.name,mode:v.mode,startMs:v.at,durationMs:v.durationMs,
    recordingId:v.recordingId,annotationId:groupFor(d,v)}));
  const origins={};
  const lineage=new Set();
  for(let version=d;version && !lineage.has(version.id);version=s.drafts[version.parentId])lineage.add(version.id);
  for(const a of Object.values(s.assets)){
    const o=a.takeOrigin;if(!o || !lineage.has(o.draftId))continue;
    const n=annotations.find(n=>n.id===o.annotationId);
    origins[a.id]={mode:o.mode,annotationId:n?.id??null,atMs:n&&o.mode==='pause'?n.startMs:projectTime(plan,o)};
  }
  return {id:d.id,projectId:d.projectId,version:d.version,assetId:d.assetId,rev:d.dubbingRev??0,jobId:job.id,
    status:job.status,error:job.error?.message,mediaUrl:job.status==='succeeded'?'/api/media/jobs/'+job.id:null,
    durationMs:plan.durationMs,annotations,voices,origins};
}
export function editDubbing(s,key,c,userId){
  let d=get(s.drafts,key);
  need(c.rev===(d.dubbingRev??0) && c.jobId===d.jobId,409,'changed','草稿已更新，请重新核对位置。');
  const prior=savedPlan(get(s.jobs,d.jobId)),asset=get(s.assets,d.assetId);
  const liveNotes=Object.values(s.annotations).filter(n=>n.assetId===asset.id&&!n.deleted);
  const syncWorkspace=s.projects[d.projectId].sourceId===asset.id &&
    d.fingerprint===draftFingerprint(asset,liveNotes,d.manualIds);
  if(d.approval || d.latestExportId || s.projects[d.projectId].publication?.draftId===d.id){
    d=snapshotDraft(s,s.projects[d.projectId],asset,d.annotations,d.manualIds,userId,d);
  }
  const voices=d.voices=(d.voices??[]).map(v=>({...v}));
  const voice=voices.find(v=>v.id===c.id);
  if(c.action==='insert'){
    const a=get(s.assets,c.recordingId);
    need(a.projectId===d.projectId && a.kind==='recording' && a.durationMs>0 && voices.length<100,422,'voice','请选择本项目中有效的录音。');
    need(['pause','over'].includes(c.mode),422,'mode','请选择录音方式。');
    const at=int(c.atMs,0,prior.durationMs-1,'插入位置');
    const pos=locationAt(prior,at,asset);
    const target=c.annotationId && validNotes(d).find(n=>n.id===c.annotationId && isHold(n));
    need(!c.annotationId||target,409,'target','目标定格已变化，请重新选择。');
    if(c.mode==='pause' && !target)need(!pos.anchor,422,'position','请在普通画面上暂停，或选中要讲解的定格。');
    voices.push({id:id('voice'),recordingId:a.id,name:a.filename.replace(/\.[^.]+$/,''),mode:c.mode,durationMs:a.durationMs,
      sourceMs:target?target.sourceMs:pos.sourceMs,...(target?{annotationId:target.id}:c.mode==='pause'?{standalone:true}:pos.anchor?{anchor:pos.anchor}:{})});
  }else if(c.action==='remove'){
    need(voice,404,'voice','找不到这条配音。');d.voices=voices.filter(v=>v!==voice);
  }else if(c.action==='move'){
    const at=int(c.atMs,0,prior.durationMs-1,'移动位置');
    const noteId=c.track==='note'?c.id:groupFor(d,voice);
    const n=validNotes(d).find(a=>a.id===noteId);
    need((c.track==='note'&&n)||(c.track==='voice'&&voice),404,'item','找不到要移动的条目。');
    if(n){
      const bound=voices.filter(v=>groupFor(d,v)===n.id);
      const rest=validNotes(d).filter(a=>a.id!==n.id);
      // Resolve the drop on the sequence without the moving effect's own added time.
      const base=makePlan(asset,rest,d.cards??[],voices.filter(v=>!bound.includes(v)&&v.mode==='pause'));
      need(at<base.durationMs,422,'position','这个位置超出可移动范围。');
      const point=locationAt(base,at,asset);
      need(!point.anchor,422,'position','请放在相应的动作画面上。');
      const delta=point.sourceMs-(n.kind==='replay' && n.range?n.range.endMs:n.sourceMs);
      const moved={...n,sourceMs:n.sourceMs+delta,rev:n.rev+1,updatedAt:now(),updatedBy:userId};
      if(n.range){
        moved.range={startMs:n.range.startMs+delta,endMs:n.range.endMs+delta};
        need(moved.range.startMs>=0 && moved.range.endMs<=asset.durationMs,422,'range','片段超过原片范围。');
        if(['slow','zoomRange'].includes(n.kind))need(!rest.some(o=>['slow','zoomRange'].includes(o.kind) && o.range.startMs<moved.range.endMs && o.range.endMs>moved.range.startMs),422,'overlap','两个倍速片段不能重叠。');
      }
      d.annotations=d.annotations.map(o=>o.id===n.id?moved:o);
      for(const v of bound){v.sourceMs=moved.sourceMs;v.annotationId=moved.id;}
      // A voice laid over this shot is independent. Moving its visual anchor keeps the voice at its previous time.
      const independent=voices.filter(v=>v.mode==='over' && v.anchor?.key===n.id);
      if(independent.length){
        const after=makePlan(asset,validNotes(d),d.cards??[],voices.filter(v=>v.mode==='pause'));
        for(const v of independent){
          const previous=prior.voices.find(p=>p.id===v.id);
          if(!previous)continue;
          delete v.anchor;
          Object.assign(v,locationAt(after,previous.at,asset));
        }
      }
    }else{
      const base=voice.mode==='pause'?makePlan(asset,validNotes(d),d.cards??[],voices.filter(v=>v!==voice&&v.mode==='pause')):prior;
      need(at<base.durationMs,422,'position','这个位置超出可移动范围。');
      const pos=locationAt(base,at,asset);delete voice.anchor;
      Object.assign(voice,pos);
      if(voice.mode==='pause'){need(!pos.anchor,422,'position','请放在动作画面上。');voice.standalone=true;}
    }
  }else need(false,422,'command','不支持的操作。');
  if(syncWorkspace){
    asset.voices=d.voices;
    for(const n of d.annotations){
      if(s.annotations[n.id] && n.rev!==s.annotations[n.id].rev){s.annotations[n.id]=n;(s.annotationHistory[n.id]??=[]).push(n);}
    }
    asset.workspaceRev=(asset.workspaceRev??0)+1;
    d.fingerprint=draftFingerprint(asset,d.annotations,d.manualIds);
  }
  d.issues=detectIssues(d.annotations);
  d.dubbingRev=(d.dubbingRev??0)+1;
  queuePreview(s,d);
  return dubbingView(s,d);
}
