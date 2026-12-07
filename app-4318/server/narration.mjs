import {get,int,need,id} from './state.mjs';
export function voicePlacements(state,src,rows){
  need(Array.isArray(rows)&&rows.length<=100,422,'voice_count','每条原片最多可放 100 条配音');
  const ids=new Set();
  return rows.map(v=>{
    const a=get(state.assets,v.recordingId);
    need(a.projectId===src.projectId&&a.kind==='recording'&&a.durationMs>0,422,'voice','请选择已转换的录音');
    need(['pause','over'].includes(v.mode),422,'mode','请选择插入方式');
    const key=v.id||id('voice');need(typeof key==='string'&&key.length<100&&!ids.has(key),422,'voice_id','配音重复');ids.add(key);
    return {id:key,recordingId:a.id,name:a.filename.replace(/\.[^.]+$/,''),durationMs:a.durationMs,mode:v.mode,sourceMs:int(v.sourceMs,0,src.durationMs-1,'配音起点')};
  });
}
export function editPlan(asset,notes,cards,voices,chapters,makePlan){
  const items=notes.map(a=>({...a})), extra=voices.map(v=>({...v})),frame=ms=>Math.round(ms/40);
  for(const v of extra.filter(v=>v.mode==='pause')){
    let hold=v.annotationId?items.find(a=>a.id===v.annotationId):v.standalone?null:items.find(a=>['pause','freezeZoom'].includes(a.kind)&&frame(a.sourceMs)===frame(v.sourceMs));
    if(!hold){hold={id:v.id,label:'配音',kind:'pause',sourceMs:v.sourceMs,text:'',holdMs:0};items.push(hold);}
    hold.holdMs=Math.max(hold.holdMs,Math.ceil(v.durationMs/40)*40);v.holdId=hold.id;
  }
  const plan=makePlan(asset,items,cards,chapters.map(c=>c.startMs).concat(extra.map(v=>v.sourceMs)));
  for(const s of plan.segments)s.frames??=s.end-s.start;
  const voicesOut=[];
  for(const v of extra){
    const f=frame(v.sourceMs);
    const anchored=v.anchor && plan.segments.find(s=>s.kind===v.anchor.kind && String(s.item?.id??s.card?.pageId)===v.anchor.key);
    const s=anchored || (v.holdId?plan.segments.find(s=>s.kind==='hold'&&s.item.id===v.holdId):
      plan.segments.find(s=>['source','effect'].includes(s.kind)&&s.start<=f&&s.end>f));
    need(s,422,'voice_end','配音起点太靠近片尾，请往前移动');
    const at=s.output*40+(anchored?Math.min(v.anchor.offsetMs,Math.max(0,s.frames*40-1)):0);need(at+v.durationMs<=plan.durationMs+20,422,'voice_end','配音超过成片结尾，请往前移动');
    voicesOut.push({...v,at});
  }
  for(const s of plan.segments){
    if(s.kind==='hold'&&s.item.recordingId&&!voicesOut.some(v=>v.holdId===s.item.id)){
      voicesOut.push({recordingId:s.item.recordingId,at:s.output*40,durationMs:s.frames*40});
    }
  }
  voicesOut.sort((a,b)=>a.at-b.at);
  for(let i=1;i<voicesOut.length;i++)need(voicesOut[i-1].at+voicesOut[i-1].durationMs<=voicesOut[i].at+15,422,'voice_overlap','两条配音重叠，请调整配音位置');
  const pages=[];
  for(const s of plan.segments){
    if(s.kind==='card')continue;
    const ms=s.start!==undefined?s.start*40:s.item?.sourceMs;
    const clip=chapters.findLast(c=>frame(c.startMs)<=frame(ms));if(!clip)continue;
    const prior=pages.at(-1);
    if(prior?.assetId===clip.assetId&&prior.end===s.output)prior.end+=s.frames;
    else pages.push({...clip,start:s.output,end:s.output+s.frames});
  }
  return {...plan,voices:voicesOut,chapters:pages,aspect:asset.displayAspect||asset.width/asset.height};
}
