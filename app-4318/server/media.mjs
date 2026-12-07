import {stepCards} from '../web/step-title.mjs';
import { canvasSize } from './cards.mjs';
import {editPlan} from './narration.mjs';
import { insetRect,legacyInsetRect,circleBox,freezePanes } from '../web/freeze-layout.mjs';
import { usesNoteOverlay } from './state.mjs';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { execFile, spawn } from 'node:child_process';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const fps = 25;
export const step = 1000 / fps;
const second = ms => (ms / 1000).toFixed(6);
export const frameIndex = ms => Math.round(ms / step);

export function ffmpegPath(app) {
  const bundled = join(app, '..', 'work', 'lib_nodes', 'decoder', 'imageio_ffmpeg', 'binaries', 'ffmpeg-win-x86_64-v9.0.2.exe');
  return process.env.SOP_FFMPEG || (existsSync(bundled) ? bundled : 'ffmpeg');
}

export async function ffmpeg(binary, args, options = {}) {
  try {
    return await exec(binary, ['-nostdin', '-hide_banner', ...args], {
      windowsHide: true, timeout: 600_000, maxBuffer: 64 * 1024 * 1024, ...options,
    });
  } catch (error) {
    const output = error.stderr?.trim().split(/\r?\n/).slice(-7).join('\n');
    throw new Error(output || error.message);
  }
}

export async function probe(binary, file) {
  // showinfo produces a line per frame. Keep timestamps, without buffering the whole log.
  const child = spawn(binary, ['-nostdin','-hide_banner','-nostats','-loglevel','info','-i',file,
    '-map','0:v:0','-an','-vf','showinfo=checksum=0','-fps_mode','passthrough','-f','null','-'],
    {windowsHide:true, stdio:['ignore','ignore','pipe']});
  const closed = once(child,'close');
  const framePtsMs = [];
  let input = '', beforeMapping = true, display, firstMs, lastDuration, lastLine;
  const lines = createInterface({input:child.stderr,crlfDelay:Infinity});
  lines.on('line', line => {
    if (line.startsWith('Stream mapping:')) beforeMapping = false;
    if (beforeMapping && input.length < 100_000) input += line + '\n';
    const frame = line.match(/\bn:\s*\d+\s+pts:\s*-?\d+\s+pts_time:([-\d.e+]+)\s+duration:\s*\S+\s+duration_time:([-\d.e+]+)/);
    if (frame) {
      display ??= line.match(/\bs:(\d+)x(\d+)\b/);
      const pts = Number(frame[1])*1000;
      firstMs ??= pts;
      framePtsMs.push(Math.round(pts-firstMs));
      lastDuration = Number(frame[2])*1000;
    } else if (line.trim()) lastLine = line;
  });
  const [status] = await closed;
  if (status !== 0) throw new Error(lastLine || '无法读取视频');
  const video = input.split(/\r?\n/).find(line => line.includes(': Video:'));
  if (!video || !display || !framePtsMs.length) throw new Error('FFmpeg 未读出视频帧和显示尺寸');
  const rotation = Number(input.match(/rotation of ([\d.-]+) degrees/)?.[1] ?? 0);
  const sourceFps = Number(video.match(/([\d.]+) fps/)?.[1] ?? fps);
  const durationMs = Math.round(framePtsMs.at(-1) + (lastDuration || 1000 / sourceFps));
  const sar = video.match(/SAR (\d+):(\d+)/);
  const pixelRatio = sar && Number(sar[1]) && Number(sar[2]) ? Number(sar[1]) / Number(sar[2]) : 1;
  const rotated = Math.round(Math.abs(rotation)) % 180 === 90;
  return {
    durationMs, width: Number(display[1]), height: Number(display[2]), rotation, fps: sourceFps,
    displayAspect: Number(display[1]) / Number(display[2]) * (rotated ? 1 / pixelRatio : pixelRatio),
    hasAudio: /: Audio:/.test(input), codec: video.match(/Video: (\w+)/)?.[1],
    audioCodec: input.match(/Audio: (\w+)/)?.[1] ?? null,
    browserCompatible: /\bVideo: h264\b.*\byuv420p\b/.test(video) && /Input #0, mov,mp4,/.test(input) &&
      (!/: Audio:/.test(input) || /: Audio: aac/.test(input)) && rotation === 0 && pixelRatio === 1,
    framePtsMs,
  };
}

export async function makeCover(binary, input, output, seconds) {
  const partial = output + '.tmp.jpg';
  try {
    await ffmpeg(binary, ['-y', '-loglevel', 'error', '-ss', String(seconds), '-i', input,
      '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=640:360:force_original_aspect_ratio=decrease:reset_sar=1,pad=640:360:(ow-iw)/2:(oh-ih)/2',
      '-q:v', '3', '-threads', '1', partial]);
    await rename(partial, output);
  } finally { await rm(partial, { force: true }); }
}

export function previewSize(asset) {
  const ratio = asset.displayAspect || asset.width / asset.height;
  const shortSide = Math.min(asset.height, asset.height * ratio, 720, 1280 * Math.min(ratio, 1/ratio));
  const even = n => Math.max(2, Math.round(n/2)*2);
  return ratio >= 1 ? [even(shortSide * ratio), even(shortSide)] : [even(shortSide), even(shortSide/ratio)];
}

export const previewEncoding = ['-c:v','libx264','-preset','veryfast','-threads','4','-crf','25',
  '-maxrate','2500k','-bufsize','5000k','-force_key_frames','expr:gte(t,n_forced*1)','-c:a','aac','-b:a','96k'];

export async function makeProxy(binary, input, output, asset) {
  const [width,height] = previewSize(asset || await probe(binary,input));
  await ffmpeg(binary, ['-loglevel','error','-y','-i',input,'-map','0:v:0','-map','0:a:0?',
    '-vf','scale='+width+':'+height+',setsar=1,format=yuv420p','-fps_mode','passthrough','-enc_time_base','filter',
    ...previewEncoding,'-video_track_timescale','1000000','-movflags','+faststart',output], {timeout:0});
}

function lastFrameBefore(pts, ms, inclusive) {
  let low = 0;
  let high = pts.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (pts[mid] < ms || (inclusive && pts[mid] === ms)) low = mid + 1;
    else high = mid;
  }
  return Math.max(0, low - 1);
}

const isMoving = item => ['slow','zoomRange'].includes(item.kind);
const isModern = item => usesNoteOverlay(item.kind);

export function makePlan(asset,annotations,cards=[],voices=[],chapters=[]){
  return editPlan(asset,annotations,[...stepCards(asset.clips),...cards],voices,chapters,buildPlan);
}
function buildPlan(asset, annotations, cards=[], boundaries=[]) {
  if (!boundaries.length && !cards.length && !annotations.some(isModern)) return legacyPlan(asset,annotations);
  const segments=[], timeline=[], events=new Map();
  const total=frameIndex(asset.durationMs);
  function at(frame) {
    if (!events.has(frame)) events.set(frame,{cards:[],holds:[],starts:[],ends:[]});
    return events.get(frame);
  }
  at(0); at(total);for(const ms of boundaries)at(frameIndex(ms));
  for (const card of cards) at(frameIndex(card.sourceMs)).cards.push(card);
  for (const item of annotations) {
    if (isMoving(item)) {
      at(frameIndex(item.range.startMs)).starts.push(item);
      at(frameIndex(item.range.endMs)).ends.push(item);
    } else at(frameIndex(item.range?.endMs ?? item.sourceMs)).holds.push(item);
  }
  let output=0, cursor=0, moving=null;
  function push(kind,frames,data) {
    if (frames>0) segments.push({kind,frames,output,...data});
    output+=frames;
  }
  function mark(item,frame,holdMs=0) {
    const t={annotationId:item.id,label:item.label,sourceMs:item.sourceMs,frameMs:asset.framePtsMs[frame],
      outputMs:output*step,holdStartMs:output*step,holdMs,replayStartMs:item.range?output*step:null};
    timeline.push(t);
    return t;
  }
  for (const [stop,event] of [...events].sort((a,b)=>a[0]-b[0])) {
    if (stop>cursor) {
      const start=moving?frameIndex(moving.range.startMs):cursor;
      const frames=moving ? Math.round((stop-start)/moving.speed)-Math.round((cursor-start)/moving.speed) : stop-cursor;
      push(moving?'effect':'source',frames,{start:cursor,end:stop,item:moving});
    }
    if (event.ends.length) moving=null;
    for (const card of event.cards) push('card',frameIndex(card.durationMs),{card,...(card.type==='step'?{frame:lastFrameBefore(asset.framePtsMs,card.sourceMs,true)}:{})});
    for (const item of event.holds.sort((a,b)=>a.label.localeCompare(b.label))) {
      const frame=lastFrameBefore(asset.framePtsMs,item.range?.endMs ?? item.sourceMs,!item.range);
      const frames=frameIndex(item.holdMs);
      const t=mark(item,frame,frames*step);
      if (item.range) {
        const start=frameIndex(item.range.startMs);
        push('replay',stop-start,{start,end:stop,item});
        t.holdStartMs=output*step;
      }
      push('hold',frames,{frame,item});
    }
    for (const item of event.starts) {
      moving=item;
      mark(item,lastFrameBefore(asset.framePtsMs,item.sourceMs,true));
    }
    cursor=stop;
  }
  return {frames:output,durationMs:output*step,timeline,segments,aspect:asset.displayAspect || asset.width/asset.height};
}

// Use the export sequence, but navigate the editor in the original video's time.
export function makePlaybackPlan(asset, notes, cards,voices=[]) {
  const boundaries=new Map([[0,0],[frameIndex(asset.durationMs),asset.durationMs]]);
  for (const ms of [...notes.flatMap(n=>n.range?[n.range.startMs,n.range.endMs]:[n.sourceMs]),...cards.map(c=>c.sourceMs)]) {
    const frame=frameIndex(ms);
    if (!boundaries.has(frame)) boundaries.set(frame,ms);
  }
  const sourceTime=frame=>boundaries.get(frame) ?? frame*step;
  const plan=makePlan(asset,notes,cards,voices);
  return plan.segments.map(s=>{
    if (s.kind==='card') return {outputMs:s.output*40,voices:plan.voices,kind:s.kind,at:s.card.sourceMs,frame:s.card.sourceMs,duration:s.frames*step,card:s.card};
    const note=s.item;
    if (s.kind==='hold') return {outputMs:s.output*40,voices:plan.voices,kind:s.kind,at:note.range?.endMs ?? note.sourceMs,frame:asset.framePtsMs[s.frame],duration:s.frames*step,note};
    const start=sourceTime(s.start),end=sourceTime(s.end);
    return {outputMs:s.output*40,voices:plan.voices,kind:s.kind,at:s.kind==='replay'?end:start,start,end,note};
  });
}

function legacyPlan(asset, annotations) {
  const timeline = [];
  const segments = [];
  let cursor = 0;
  let output = 0;
  const move = (start, end, item = null) => {
    if (start >= end) return;
    segments.push({ kind: item ? 'replay' : 'source', start, end, output, item });
    output += end - start;
  };
  const ordered = [...annotations].sort((a, b) =>
    (a.range?.endMs ?? a.sourceMs) - (b.range?.endMs ?? b.sourceMs) || a.label.localeCompare(b.label));
  for (const item of ordered) {
    const anchor = item.range?.endMs ?? item.sourceMs;
    const stop = Math.min(frameIndex(anchor), frameIndex(asset.durationMs));
    move(cursor, stop);
    cursor = stop;
    const replayStart = output;
    if (item.range) move(frameIndex(item.range.startMs), stop, item);
    const frame = lastFrameBefore(asset.framePtsMs, anchor, !item.range);
    const holdFrames = frameIndex(item.holdMs);
    if (holdFrames) {
      segments.push({ kind: 'hold', frame, frames: holdFrames, output, item });
    }
    timeline.push({
      annotationId: item.id, label: item.label, sourceMs: item.sourceMs, frameMs: asset.framePtsMs[frame],
      outputMs: replayStart * step, holdStartMs: output * step, holdMs: holdFrames * step,
      replayStartMs: item.range ? replayStart * step : null,
    });
    output += holdFrames;
  }
  move(cursor, frameIndex(asset.durationMs));
  return { frames: output, durationMs: output * step, timeline, segments };
}

const assTime = frame => {
  const centiseconds = frame * 4;
  return Math.floor(centiseconds / 360000) + ':' +
    String(Math.floor(centiseconds / 6000) % 60).padStart(2, '0') + ':' +
    String(Math.floor(centiseconds / 100) % 60).padStart(2, '0') + '.' +
    String(centiseconds % 100).padStart(2, '0');
};

function assCaption(text) {
  const sanitized = text.replaceAll('\\', '＼').replaceAll('{', '｛').replaceAll('}', '｝').trim();
  return sanitized.split(/\r?\n/).flatMap(line => {
    const chars = [...line];
    const lines = [];
    for (let i = 0; i < chars.length; i += 28) lines.push(chars.slice(i, i + 28).join(''));
    return lines;
  }).join('\\N');
}

function subtitles(plan) {
  const events = [];
  for (const s of plan.segments) {
    if (!s.item || isModern(s.item)) continue;
    const end = s.output + (s.frames ?? (s.end - s.start));
    const event = (style, value) => {
      if (value) events.push('Dialogue: 0,' + assTime(s.output) + ',' + assTime(end) + ',' +
        style + ',,0,0,0,,' + assCaption(value));
    };
    if (s.kind === 'replay') event('Replay', '动作回放');
    event('Caption', s.item.text);
  }
  const [cx,cy]=plan.chapters?.length>1?canvasSize(plan.aspect,1280):[1280,720];
  if(plan.chapters?.length>1){
    const chapters=plan.chapters,total=chapters.reduce((n,c)=>n+c.end-c.start,0);
    const gap=3,side=Math.ceil(cx*.035),room=cx-2*side,size=Math.max(19,Math.round(Math.min(cx,cy)*.038));
    const compact=chapters.length>5 || chapters.some(c=>room*(c.end-c.start)/total < [...c.name].length*size+12);
    const line=Math.round(cy*.965),height=Math.max(4,Math.round(cy*.008)),bs=String.fromCharCode(92);
    for(const [i,active] of chapters.entries()){
      const event=(layer,body)=>events.push('Dialogue: '+layer+','+assTime(active.start)+','+assTime(active.end)+',Caption,,0,0,0,,'+body);
      let x=side;
      for(const c of chapters){
        const w=room*(c.end-c.start)/total,px=Math.round(x),width=Math.max(1,Math.round(w)-gap);
        const color=c===active?'A4F5AE':'535B57';
        event(1,'{'+bs+'an7'+bs+'pos('+px+','+line+')'+bs+'bord0'+bs+'shad0'+bs+'c&H'+color+'&'+bs+'p1}m 0 0 l '+width+' 0 '+width+' '+height+' 0 '+height);
        if(!compact)event(2,'{'+bs+'an2'+bs+'fs'+size+bs+'pos('+Math.round(x+w/2)+','+(line-3)+')'+bs+'c&H'+(c===active?'B0FFC0':'EEEEEE')+'&}'+assCaption(c.name));
        x+=w;
      }
      if(compact)event(2,'{'+bs+'an2'+bs+'fs'+size+bs+'pos('+Math.round(cx/2)+','+(line-3)+')}'+(i+1)+'/'+chapters.length+'  '+assCaption(active.name));
    }
  }
  return [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: '+cx, 'PlayResY: '+cy, 'WrapStyle: 0',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    'Style: Caption,Microsoft YaHei,38,&H00FFFFFF,&H00FFFFFF,&H00141414,&H78000000,-1,0,0,0,100,100,0,0,1,3,1,2,56,56,36,1',
    'Style: Replay,Microsoft YaHei,32,&H007CF6FF,&H00FFFFFF,&H00141414,&H78000000,-1,0,0,0,100,100,0,0,1,2,1,7,32,32,28,1',
    '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text', ...events, '',
  ].join('\n');
}

function split(filters, input, name, indexes, audio = false) {
  if (!indexes.length) return;
  const outputs = indexes.map(i => '[' + name + i + ']').join('');
  const operation = indexes.length === 1 ? (audio ? 'anull' : 'null') : (audio ? 'asplit=' : 'split=') + indexes.length;
  filters.push(input + operation + outputs);
}

function renderGraph(plan, width, height, hasAudio, details, overlays) {
  const filters = [];
  const source = plan.segments.flatMap((s, i) => ['hold','card'].includes(s.kind) ? [] : [i]);
  const holds = plan.segments.flatMap((s, i) => s.kind === 'hold' || s.card?.type==='step' ? [i] : []);
  const scale = 'scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease' +
    ':force_divisible_by=2:reset_sar=1,setsar=1';
  if (source.length && holds.length) {
    filters.push('[0:v:0]split=2[rawmoving][stills]', '[rawmoving]' + scale + '[moving]');
  } else if (source.length) filters.push('[0:v:0]' + scale + '[moving]');
  else filters.push('[0:v:0]null[stills]');
  if (source.length) {
    filters.push('[moving]setpts=PTS-STARTPTS,fps=25:start_time=0,tpad=stop_mode=clone:stop=1[cfr]');
    split(filters, '[cfr]', 'vsrc', source);
  }
  split(filters, '[stills]', 'vsrc', holds);
  if (hasAudio && source.length) {
    filters.push('[0:a:0]aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo,apad[asrc]');
    split(filters, '[asrc]', 'asrc', source, true);
  }
  for (const [i, s] of plan.segments.entries()) {
    let video = '[vsrc' + i + ']';
    let audio;
    const overlay=overlays.get(i);
    const roi=s.item?.box;
    const selectable=typeof s.item?.magnify==='boolean';
    const splitFreeze=s.item?.kind==='freezeZoom' && plan.splitFreezeZoom;
    const compare=selectable?s.item.magnify:s.kind==='hold' && (plan.detailInset || splitFreeze);
    // Earlier draft snapshots used a full-frame crop for these two effects.
    const zoom=roi && !selectable && (s.item?.kind==='zoomRange' || (s.item?.kind==='freezeZoom' && !splitFreeze));
    const side=zoom ? Math.max(roi.w,roi.h) : 1;
    const crop=zoom ? 'crop=w=max(2\\,iw*'+side+'):h=max(2\\,ih*'+side+'):x=iw*'+
      Math.max(0,Math.min(1-side,roi.x+roi.w/2-side/2))+':y=ih*'+Math.max(0,Math.min(1-side,roi.y+roi.h/2-side/2))+',' : '';
    if(s.card?.type==='step'){
      const fade=Math.min(6,s.frames-1),end=s.frames-1;
      filters.push(video+'trim=start_frame='+s.frame+':end_frame='+(s.frame+1)+','+scale+',pad='+width+':'+height+':(ow-iw)/2:(oh-ih)/2,settb=1/25,setpts=0,tpad=stop_mode=clone:stop='+end+'[stepframe'+i+']');
      filters.push('['+overlay+':v]scale='+width+':'+height+',format=rgba,settb=1/25,setpts=0,tpad=stop_mode=clone:stop='+end+(fade?',fade=t=out:s='+(end-fade)+':n='+fade+':alpha=1':'')+'[steptitle'+i+']');
      video='[stepframe'+i+'][steptitle'+i+']overlay=shortest=1';
      audio='anullsrc=r=48000:cl=stereo,atrim=end_sample='+s.frames*1920;
    }else if (s.kind === 'card') {
      video='['+overlay+':v]scale='+width+':'+height+',setsar=1,settb=1/25,setpts=0,tpad=stop_mode=clone:stop='+(s.frames-1);
      audio='anullsrc=r=48000:cl=stereo,atrim=end_sample='+s.frames*1920;
    } else if (s.kind === 'hold') {
      video += 'trim=start_frame=' + s.frame + ':end_frame=' + (s.frame + 1) +
        ',settb=1/25,setpts=0';
      audio = 'anullsrc=r=48000:cl=stereo,atrim=end_sample=' + (s.frames * 1920);
    } else {
      video += 'trim=start_frame=' + s.start + ':end_frame=' + s.end + ',setpts=PTS-STARTPTS';
      audio = hasAudio ? '[asrc' + i + ']atrim=start_sample=' + (s.start * 1920) +
        ':end_sample=' + (s.end * 1920) + ',asetpts=PTS-STARTPTS' :
        'anullsrc=r=48000:cl=stereo,atrim=end_sample=' + ((s.end - s.start) * 1920);
    }
    if(s.kind==='hold' || s.kind==='effect'){
      if(roi && plan.circleRoi){
        const box=circleBox(roi,width,height),border=Math.max(2,Math.round(Math.max(width,height)/320));
        const even=n=>Math.max(2,2*Math.round(n/2));
        const d=Math.min(even(box.w*width),width,height),x=Math.min(width-d,Math.round(box.x*width)),y=Math.min(height-d,Math.round(box.y*height));
        const marked=header=>'['+header+i+']';
        const ring=(diam,rgb,label)=>{
          const radius=(diam-1)/2,dist='hypot(X-'+radius+',Y-'+radius+')';
          const alpha='255*clip('+radius+'+0.5-'+dist+',0,1)*clip('+dist+'-'+(radius-border)+'+0.5,0,1)';
          filters.push('nullsrc=s='+diam+'x'+diam+':r=25,trim=end_frame=1,format=rgba,geq=r='+rgb[0]+':g='+rgb[1]+':b='+rgb[2]+":a='"+alpha+"'"+marked(label));
        };
        video+=','+scale+',pad='+width+':'+height+':(ow-iw)/2:(oh-ih)/2';
        const enhanced=details.get(i);
        const fork=compare && !enhanced?',split=2'+marked('bg')+marked('crop'):marked('bg');
        filters.push(video+fork);
        video=marked('bg');
        ring(d,[245,34,45],'red');
        video+=marked('red')+'overlay=x='+x+':y='+y;
        if(compare){
          filters.push(video+marked('outlined'));
          const r=insetRect(width,height,box,s.item.inset),radius=(r.w-1)/2;
          filters.push('nullsrc=s='+r.w+'x'+r.h+":r=25,trim=end_frame=1,format=gray,geq=lum='255*clip("+radius+"+0.5-hypot(X-"+radius+",Y-"+radius+"),0,1)'"+marked('mask'));
          const zoomSource=enhanced?'['+enhanced.number+':v]settb=1/25,setpts=0':marked('crop')+'crop='+d+':'+d+':'+x+':'+y;
          filters.push(zoomSource+',scale='+r.w+':'+r.h+',setsar=1'+marked('detail'));
          filters.push(marked('detail')+marked('mask')+'alphamerge'+marked('disk'));
          ring(r.w,[241,234,219],'rim');
          filters.push(marked('disk')+marked('rim')+'overlay=format=auto'+marked('lens'));
          video=marked('outlined')+marked('lens')+'overlay=x='+r.x+':y='+r.y;
        }
      }else if (zoom) { video+=','+crop+scale; }
      else if(roi && compare && plan.floating){
        const r=legacyInsetRect(width,height,roi,s.item.inset),border=Math.max(2,Math.round(Math.max(width,height)/320));
        filters.push(video+','+scale+',pad='+width+':'+height+':(ow-iw)/2:(oh-ih)/2,split=2[whole'+i+'][roi'+i+']');
        filters.push('[whole'+i+']drawbox=x=iw*'+roi.x+':y=ih*'+roi.y+':w=iw*'+roi.w+':h=ih*'+roi.h+':color=0xf5222d:t='+border+'[mark'+i+']');
        filters.push('[roi'+i+']crop=w=max(2\\,iw*'+roi.w+'):h=max(2\\,ih*'+roi.h+'):x=iw*'+roi.x+':y=ih*'+roi.y+',scale='+r.w+':'+r.h+',setsar=1,drawbox=color=0xf1eadb:t='+border+'[inset'+i+']');
        video='[mark'+i+'][inset'+i+']overlay=x='+r.x+':y='+r.y;
      }else if (roi && compare) {
        const {x, y, w, h} = s.item.box;
        const half = width / 2;
        const margin = height === 1080 ? 24 : 16;
        const fit = (w, h) => 'scale=' + w + ':' + h + ':force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,setsar=1';
        const {paneWidth,paneHeight,lineWidth}=selectable || splitFreeze ? freezePanes(width,height) :
          {paneWidth:half-margin*2,paneHeight:height-margin*8,lineWidth:height===1080?5:3};
        const outline = ':color=0xF5222D:t=' + lineWidth;
        const padPane = ',pad=' + half + ':' + height + ':(ow-iw)/2:(oh-ih)/2:color=0x172323';
        let overview=video+',';
        let detail;
        if(plan.superResolution && !isModern(s.item)){
          const input=details.get(i);
          if(!input)throw new Error('定格缺少本地超分图像');
          detail='['+input.number+':v]settb=1/25,setpts=0,setsar='+input.sar+':max=10000,';
        }else{
          filters.push(video + ',split=2[overview' + i + '][detail' + i + ']');
          overview='[overview'+i+']';
          detail='[detail'+i+']crop=w=max(2\\,iw*'+w+'):h=max(2\\,ih*'+h+'):x=iw*'+x+':y=ih*'+y+',';
        }
        filters.push(overview + fit(paneWidth, paneHeight) +
          ',drawbox=x=iw*'+x+':y=ih*'+y+':w=iw*'+w+':h=ih*'+h+outline + padPane + '[left' + i + ']');
        filters.push(detail + fit(paneWidth, paneHeight) + padPane + '[right' + i + ']');
        video = '[left' + i + '][right' + i + ']hstack=inputs=2';
      } else {
        if(s.kind==='hold')video += ',' + scale;
        if(roi && (selectable || s.kind==='hold')){
          const thickness=selectable?freezePanes(width,height).lineWidth:(height===1080?7:5);
          video+=',drawbox=x=iw*'+roi.x+':y=ih*'+roi.y+':w=iw*'+roi.w+':h=ih*'+roi.h+':color=0xF5222D:t='+thickness;
        }
      }
      if (s.kind==='hold' && s.frames > 1) {
        video += ',tpad=stop_mode=clone:stop=' + (s.frames - 1);
      }
      if (s.kind==='effect' && s.item.speed!==1) {
        video+=',setpts=PTS/'+s.item.speed+',fps=25,tpad=stop_mode=clone:stop=5,trim=end_frame='+s.frames;
        const rate=s.item.speed;
        const tempo=rate<0.5?'atempo=0.5,atempo='+rate*2:rate>2?'atempo=2,atempo='+rate/2:'atempo='+rate;
        audio+=','+tempo+',apad,atrim=end_sample='+s.frames*1920+',asetpts=PTS-STARTPTS';
      }
    }
    if(s.kind==='effect' && s.item.muteOriginal)audio+=',volume=0';
    if (s.kind!=='card' && overlay) {
      filters.push(video+',pad='+width+':'+height+':(ow-iw)/2:(oh-ih)/2,settb=1/25,setpts=N[base'+i+']');
      const ratio=Math.max(width,height)/1280;
      filters.push('['+overlay+':v]scale=w=round(iw*'+ratio+'):h=round(ih*'+ratio+'),format=rgba[txt'+i+']');
      const pos=s.item.position ?? {x:.5,y:.93};
      video='[base'+i+'][txt'+i+']overlay=x=(W-w)*'+pos.x+':y=(H-h)*'+pos.y;
    }
    filters.push(video + ',pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2,settb=1/25,setpts=N,format=yuv420p[v' + i + ']', audio + '[a' + i + ']');
  }
  const labels = prefix => plan.segments.map((_, i) => '[' + prefix + i + ']').join('');
  filters.push(labels('v') + 'concat=n=' + plan.segments.length + ':v=1:a=0,settb=1/25,setpts=N,pad=' +
    width + ':' + height + ':(ow-iw)/2:(oh-ih)/2,ass=captions.ass[v]');
  filters.push(labels('a') + 'concat=n=' + plan.segments.length + ':v=0:a=1[a]');
  return filters.join(';\n');
}

export async function render(binary, file, output, plan, profile, hasAudio, injectFailure, details=new Map(), paint=null,voicePath=null) {
  const temp = output + '.work';
  await mkdir(temp, { recursive: true });
  try {
    await writeFile(join(temp, 'captions.ass'), subtitles(plan), 'utf8');
    const longSide=profile==='1080p'?1920:1280;
    const [width,height]=plan.aspect ? canvasSize(plan.aspect,longSide) : [longSide,profile==='1080p'?1080:720];
    const inputFiles=[];
    const detailInputs=new Map();
    for(const [segment,{png,sar}] of details){
      inputFiles.push('-i',png);
      detailInputs.set(segment,{number:inputFiles.length/2,sar});
    }
    const overlays=new Map();
    for (const [i,s] of plan.segments.entries()) {
      if (s.kind!=='card' && !(s.item && isModern(s.item) && s.item.text)) continue;
      const png=await paint(s.card?.type==='step'?'step':s.kind==='card'?'card':'note',s.card ?? s.item);
      const path=join(temp,'overlay-'+i+'.png');
      await writeFile(path,png);
      inputFiles.push('-i',path);
      overlays.set(i,inputFiles.length/2);
    }
    await writeFile(join(temp, 'graph.ffscript'), renderGraph(plan, width, height, hasAudio && !plan.muteOriginal, detailInputs,overlays), 'utf8');
    const args = [
      '-y', '-loglevel', 'error', '-filter_complex_threads', '2', '-i', file, ...inputFiles,
      '-/filter_complex', 'graph.ffscript', '-map', '[v]', '-map', '[a]',
      '-r', '25', '-fps_mode', 'cfr', '-threads', '4', '-c:v', 'libx264', '-preset', 'veryfast',
      '-crf', '19', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k',
      '-movflags', '+faststart', '-t', second(plan.durationMs), 'video.mp4',
    ];
    if (injectFailure) args[args.indexOf('libx264')] = 'sop_invalid_test_encoder';
    await ffmpeg(binary, args, { cwd: temp, timeout:0 });
    let result='video.mp4';
    if(plan.voices?.length && voicePath){
      const inputs=[],graph=[],windows=[];
      for(const [i,v] of plan.voices.entries()){
        inputs.push('-i',voicePath(v.recordingId));
        graph.push('['+(i+1)+':a]aresample=48000,aformat=channel_layouts=stereo,atrim=duration='+second(v.durationMs)+',asetpts=PTS-STARTPTS,adelay='+v.at+':all=1[voice'+i+']');
        windows.push('between(t,'+second(v.at)+','+second(v.at+v.durationMs)+')');
      }
      graph.push("[0:a]volume=volume='if("+windows.join('+')+",0.25,1)':eval=frame[original]");
      graph.push('[original]'+plan.voices.map((_,i)=>'[voice'+i+']').join('')+'amix=inputs='+(plan.voices.length+1)+':duration=first:normalize=0,alimiter=limit=.95:latency=1[mix]');
      result='narrated.mp4';
      await ffmpeg(binary,['-y','-loglevel','error','-i','video.mp4',...inputs,'-filter_complex',graph.join(';'),'-map','0:v','-map','[mix]','-c:v','copy','-c:a','aac','-b:a','160k','-movflags','+faststart','-t',second(plan.durationMs),result],{cwd:temp,timeout:0});
    }
    await rename(join(temp,result), output);
  } finally {
    await rm(join(temp, 'video.mp4'), { force: true });
    await rm(join(temp, 'captions.ass'), { force: true });
    await rm(join(temp, 'graph.ffscript'), { force: true });
    await rm(temp,{recursive:true,force:true});
  }
}

export async function recognize(binary, recording, tempDir, script) {
  await mkdir(tempDir, { recursive: true });
  const wav = join(tempDir, basename(recording) + '.wav');
  try {
    await ffmpeg(binary, ['-loglevel', 'error', '-y', '-i', recording, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
    const { stdout } = await exec('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Wav', wav,
    ], { windowsHide: true, timeout: 60_000, encoding: 'utf8' });
    return JSON.parse(stdout.trim());
  } finally {
    await rm(wav, { force: true });
  }
}
