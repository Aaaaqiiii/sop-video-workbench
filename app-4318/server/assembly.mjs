import {join} from 'node:path';
import {rename,rm} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {ffmpeg,makeProxy,previewSize,previewEncoding} from './media.mjs';
import {get,id,need,int,optionalText,requiredText,now} from './state.mjs';
import {canvasSize} from './cards.mjs';

export function clipsOf(src){
  return src?.clips ?? (src?[{assetId:src.id,name:src.filename,startMs:0,endMs:src.durationMs}]:[]);
}
const aspect = asset => asset.displayAspect || asset.width / asset.height;

// Bounds occupied by a clip after fitting it inside the composition, in normalized coordinates.
function contentBounds(canvas, clip) {
  const ratio = aspect(clip) / aspect(canvas);
  const w = Math.min(1, ratio), h = Math.min(1, 1 / ratio);
  return {x:(1-w)/2, y:(1-h)/2, w, h};
}
function reframeBox(box, clip, before, after) {
  if (!box || !clip || aspect(before) === aspect(after)) return box;
  const old = contentBounds(before, clip), next = contentBounds(after, clip);
  const clamp = value => Math.max(0, Math.min(1, value));
  const left = clamp((box.x - old.x) / old.w), right = clamp((box.x + box.w - old.x) / old.w);
  const top = clamp((box.y - old.y) / old.h), bottom = clamp((box.y + box.h - old.y) / old.h);
  if (right <= left || bottom <= top) return box;
  return {x:next.x + left*next.w, y:next.y + top*next.h, w:(right-left)*next.w, h:(bottom-top)*next.h};
}
export async function prepareAssembly(binary,dir,state,project,rows){
  need(Array.isArray(rows)&&rows.length>0&&rows.length<=50,422,'clips','请选择 1 到 50 段视频');
  const ids=new Set();
  const inputs=rows.map(r=>{
    const a=get(state.assets,r.assetId);
    need(a.projectId===project.id && a.kind==='video' && !ids.has(a.id),422,'clip','片段无效或重复');
    ids.add(a.id);
    let stepCard;
    if(r.stepCard!=null){
      const card=r.stepCard;
      need(typeof card==='object' && !Array.isArray(card),422,'step_card','请检查步骤标题卡');
      const durationMs=int(card.durationMs,100,Number.MAX_SAFE_INTEGER,'标题停留时间');
      need(durationMs%100===0,422,'step_time','请按 0.1 秒调整标题停留时间');
      stepCard={durationMs};
      for(const key of ['small','large'])if(card[key]!=null)stepCard[key]=optionalText(card[key],80,'标题文字');
    }
    return {asset:a,name:requiredText(r.name,80,'片段名称'),stepCard};
  });
  const first=inputs[0].asset, clips=[];let endMs=0;
  for(const {asset,name,stepCard} of inputs){
    const startMs=endMs;endMs+=inputs.length===1?asset.durationMs:Math.max(1,Math.round(asset.durationMs/40))*40;
    clips.push({assetId:asset.id,name,startMs,endMs,...(stepCard?{stepCard}:{})});
  }
  const src={...first,id:id('asset'),filename:project.name+'.mp4',createdAt:now(),clips,preparation:{rev:0,cards:[]},voices:[],workspaceRev:0};
  if(inputs.length===1)return src;
  const canvas = inputs.find(({asset}) => aspect(asset) > 1)?.asset ?? first;
  const longSide = Math.max(...inputs.map(({asset}) => Math.max(asset.width,asset.height)));
  const [w,h]=canvasSize(aspect(canvas),Math.min(1920,longSide),2);
  const composition = inputs.map(({asset},i)=>[asset.sha256 || asset.id,clips[i].endMs-clips[i].startMs]);
  Object.assign(src,{
    deferredAssembly:true, storageName:src.id+'.mp4', width:w,height:h,displayAspect:w/h,rotation:0,fps:25,
    hasAudio:true, codec:'h264',audioCodec:'aac',browserCompatible:true,durationMs:endMs,
    framePtsMs:Array.from({length:endMs/40},(_,i)=>i*40),
    byteLength:inputs.reduce((sum,{asset})=>sum+asset.byteLength,0),
    sha256:createHash('sha256').update(JSON.stringify(['assembly-v1',w,h,composition])).digest('hex'),
  });
  delete src.proxyName;
  await editingVideo(binary,dir,src,state.assets);
  return src;
}

// Publish complete files atomically and share one encode between concurrent readers.
const building = new Map();
async function cachedVideo(path, build) {
  if (existsSync(path)) return path;
  if (!building.has(path)) {
    const partial=path+'.'+randomUUID()+'.mp4';
    const job=(async()=>{
      try { await build(partial); await rename(partial,path); return path; }
      finally { await rm(partial,{force:true}); }
    })().finally(()=>building.delete(path));
    building.set(path,job);
  }
  return building.get(path);
}

export const editingFilename=asset=>'edit720-v1-'+(asset.sha256 || asset.id)+'.mp4';
export function editingVideo(binary,dir,asset,assets) {
  if (asset.deferredAssembly && asset.clips.length===1)
    return editingVideo(binary,dir,get(assets,asset.clips[0].assetId),assets);
  const path=join(dir,'media',editingFilename(asset));
  return cachedVideo(path, output=>asset.deferredAssembly
    ? renderAssembly(binary,dir,asset,assets,output,true)
    : makeProxy(binary,join(dir,'uploads',asset.storageName),output,asset));
}

export function exportSource(binary,dir,asset,assets) {
  const path=join(dir,'uploads',asset.storageName);
  if (!asset.deferredAssembly) return path;
  if (asset.clips.length===1) return exportSource(binary,dir,get(assets,asset.clips[0].assetId),assets);
  return cachedVideo(path,output=>renderAssembly(binary,dir,asset,assets,output,false));
}

async function renderAssembly(binary,dir,src,assets,output,preview) {
  const [w,h]=preview ? previewSize(src) : [src.width,src.height];
  const clips=src.clips,inputs=[];
  for (const clip of clips) {
    const asset=get(assets,clip.assetId);
    const path=await (preview ? editingVideo : exportSource)(binary,dir,asset,assets);
    inputs.push({asset,path});
  }
  const graph=[],args=['-y','-loglevel','error','-filter_complex_threads','2'];
  inputs.forEach(({asset,path},i)=>{
    const n=(clips[i].endMs-clips[i].startMs)/40;
    args.push('-i',path);
    graph.push('['+i+':v]setpts=PTS-STARTPTS,fps=25,scale='+w+':'+h+':force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,pad='+w+':'+h+':(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,tpad=stop_mode=clone:stop=2,trim=end_frame='+n+',setpts=N/(25*TB)[v'+i+']');
    graph.push((asset.hasAudio?'['+i+':a]aresample=48000,aformat=channel_layouts=stereo,apad':'anullsrc=r=48000:cl=stereo')+',atrim=end_sample='+n*1920+',asetpts=PTS-STARTPTS[a'+i+']');
  });
  graph.push(inputs.map((_,i)=>'[v'+i+'][a'+i+']').join('')+'concat=n='+inputs.length+':v=1:a=1[v][a]');
  const encoding=preview ? previewEncoding : ['-threads','4','-c:v','libx264','-preset','veryfast','-crf','17','-c:a','aac'];
  await ffmpeg(binary,[...args,'-filter_complex',graph.join(';'),'-map','[v]','-map','[a]',...encoding,'-movflags','+faststart',output],{timeout:0});
}
export function installAssembly(state,p,expected,src){
  need(p.sourceId===expected,409,'source_changed','原片已变化，请刷新后再排片');
  const old=state.assets[expected];
  if(old){
    const oldClips=clipsOf(old), order=new Map(src.clips.map(c=>[c.assetId,c]));
    function shift(ms){
      const c=oldClips.find(c=>ms>=c.startMs && ms<c.endMs) ?? oldClips.at(-1);
      const next=order.get(c.assetId);need(next,409,'clip_in_use','移除的片段仍有批注、配音或材料页，请先移除这些内容。');
      return next.startMs+Math.min(next.endMs-next.startMs-1,Math.max(0,ms-c.startMs));
    }
    const noteIds=new Map();
    for(const a of Object.values(state.annotations).filter(n=>n.assetId===old.id&&!n.deleted)){
      const copy={...a,id:id('a'),assetId:src.id,sourceMs:shift(a.sourceMs),rev:1};
      const clip=oldClips.find(c=>a.sourceMs>=c.startMs && a.sourceMs<c.endMs);
      if(a.box)copy.box=reframeBox(a.box,state.assets[clip?.assetId],old,src);
      if(a.range){
        const used=oldClips.filter(c=>c.startMs<a.range.endMs&&c.endMs>a.range.startMs);
        need(used.every((c,i)=>order.has(c.assetId)&&(!i||order.get(used[i-1].assetId).endMs===order.get(c.assetId).startMs)),409,'clip_range','批注 '+a.label+' 跨越重排边界，请先调整区间。');
        copy.range={startMs:shift(a.range.startMs),endMs:shift(a.range.endMs-1)+1};
      }
      noteIds.set(a.id,copy.id);state.annotations[copy.id]=copy;state.annotationHistory[copy.id]=[copy];
    }
    src.preparation={rev:0,cards:(old.preparation?.cards??[]).map(c=>({...c,sourceMs:c.sourceMs===0?0:shift(c.sourceMs)})).sort((a,b)=>a.sourceMs-b.sourceMs)};
    src.voices=(old.voices??[]).map(v=>({...v,sourceMs:shift(v.sourceMs),annotationId:noteIds.get(v.annotationId)??null}));src.showChapters=old.showChapters;
    src.muteOriginal=!!old.muteOriginal;
  }
  state.assets[src.id]=src;p.sourceId=src.id;src.version=++p.sourceVersion;
}
export async function audioMP4(binary,input,path){
  const {stderr}=await ffmpeg(binary,['-y','-loglevel','info','-i',input,'-vn','-af','aresample=48000','-c:a','aac','-b:a','128k','-movflags','+faststart',path]);
  const times=[...stderr.matchAll(/time=(\d+):(\d+):([\d.]+)/g)];
  const t=times.at(-1)??stderr.match(/Duration: (\d+):(\d+):([\d.]+)/);
  need(t,422,'recording','未识别到有效录音');return Math.max(40,Math.round((Number(t[1])*3600+Number(t[2])*60+Number(t[3]))*1000));
}
