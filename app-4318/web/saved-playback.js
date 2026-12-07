import {$,api,notify,pp} from './common.js';

export function placeAt(element,{x=.5,y=.93}={}){
  Object.assign(element.style,{left:100*x+'%',top:100*y+'%',transform:'translate('+(-100*x)+'%,'+(-100*y)+'%)'});
}

// Stills and tool cards pause the underlying video. The transport keeps its own
// play state so the same button can pause and resume halfway through a still.
export function savedPlayback(video,source,current,repaint,image=$('savedImage')){
  const voice=new Audio();let voiceId=null,originalVolume=null;
  function mixSource(muteSegment=false,withVoice=false){
    const mute=source()?.muteOriginal || muteSegment;
    if(mute || withVoice){
      originalVolume??=video.volume;
      const volume=mute?0:originalVolume*.25;
      if(video.volume!==volume)video.volume=volume;
    }else if(originalVolume!==null){video.volume=originalVolume;originalVolume=null;}
  }
  let session=null,completed=false,timer,titleFade;
  function clearFade(){titleFade?.cancel();titleFade=null;}
  function syncSource(muteSegment){if(!session)mixSource(muteSegment);}
  function stop(){
    clearFade();if(session)video.pause();
    voice.pause();voiceId=null;mixSource();
    session=null;completed=false;clearTimeout(timer);
    image.hidden=true;video.playbackRate=1;
  }
  function fail(s,error){
    if(session!==s)return;
    stop();repaint();notify(error.message,true);
  }
  function artwork(s,part){
    const {card,note}=part;
    if(!card && !note?.text)return null;
    const key=card?'card:'+(card.pageId??JSON.stringify(card)):note.id;
    if(!s.images.has(key)){
      const fields=card || {text:note.text,textStyle:note.textStyle};
      const promise=api(pp(card?'/card-preview':'/note-image'),'POST',{...fields,assetId:source().id})
        .then(async png=>{
          const img=new Image();img.src=png.url;await img.decode();return png;
        });
      promise.catch(()=>{}); // Prefetch failures are reported if this segment is played.
      s.images.set(key,promise);
    }
    return s.images.get(key);
  }
  function syncVoice(s){
    if(!s?.ready||!s.running||!s.part)return;
    const p=s.part;
    const offset=p.duration!==undefined?p.duration-(s.until?Math.max(0,s.until-performance.now()):s.remaining):
      (video.currentTime*1000-p.start)/(p.kind==='effect'?p.note.speed:1);
    const time=p.outputMs+Math.max(0,offset),v=p.voices?.find(v=>time>=v.at&&time<v.at+v.durationMs);
    mixSource(p.kind==='effect' && p.note.muteOriginal,Boolean(v));
    if(!v){if(voiceId){voice.pause();voiceId=null;}return;}
    const key=v.recordingId+':'+v.at;
    if(key!==voiceId){
      voice.volume=originalVolume;
      voiceId=key;voice.src='/api/media/assets/'+encodeURIComponent(v.recordingId);
      voice.currentTime=Math.max(0,(time-v.at)/1000);
    }
    if(voice.muted!==video.muted)voice.muted=video.muted;
    if(voice.paused&&!voice.ended)voice.play().catch(()=>{});
  }
  function run(s){
    if(!s.running || !s.ready)return;
    if(s.part.duration!==undefined){
      titleFade?.play();s.until=performance.now()+s.remaining;
      timer=setTimeout(()=>advance(s),s.remaining);syncVoice(s);
    }else{
      const part=s.part;syncVoice(s);
      video.play().catch(err=>{if(session===s && s.running && s.part===part && err.name!=='AbortError')fail(s,err);});
    }
  }
  async function advance(s,from){
    if(session!==s)return;
    clearTimeout(timer);
    const part=s.parts[++s.index];
    if(!part){stop();completed=true;repaint();return;}
    clearFade();s.part=part;s.ready=false;s.until=0;
    image.hidden=true;video.pause();
    video.playbackRate=part.kind==='effect'?part.note.speed:1;
    const at=part.frame ?? (part.kind==='replay'?part.start:Math.max(from ?? 0,part.start));
    const target=Math.min(video.duration,(at+.5)/1000);
    if(Math.abs(video.currentTime-target)>.001)video.currentTime=target;
    repaint();
    try{
      const png=await artwork(s,part);
      if(session!==s || s.part!==part)return;
      if(png){
        image.src=png.url;image.alt=part.card?.large ?? part.card?.stepName ?? part.note?.text ?? '';
        image.style.width=png.width*100+'%';placeAt(image,part.card?{x:0,y:0}:part.note.position ?? undefined);
        image.hidden=false;
        if(part.card?.type==='step'){
          const hold=Math.max(0,1-240/part.duration);
          titleFade=image.animate([{opacity:1},{opacity:1,offset:hold},{opacity:0}],{duration:part.duration,fill:'forwards'});
          titleFade.pause();
        }
      }
      if(video.seeking)await new Promise(ok=>video.addEventListener('seeked',ok,{once:true}));
      if(session!==s || s.part!==part)return;
      s.remaining=part.duration;s.ready=true;repaint();run(s);
      const next=s.parts[s.index+1];
      if(next)artwork(s,next);
    }catch(err){fail(s,err);}
  }
  function tick(){
    const s=session;syncVoice(s);
    if(s?.running && s.ready && s.part.end!==undefined && !video.seeking &&
      (video.ended || video.currentTime*1000>=s.part.end))advance(s);
  }
  async function toggle(){
    if(session){
      const s=session;
      s.running=!s.running;
      if(s.running)run(s);
      else{
        clearTimeout(timer);titleFade?.pause();
        if(s.until)s.remaining=Math.max(0,s.until-performance.now());
        s.until=0;video.pause();voice.pause();
      }
      repaint();return;
    }
    const from=completed || video.ended?0:current();
    completed=false;
    const s=session={running:true,ready:false,images:new Map()};
    repaint();
    try{
      s.parts=await api(pp('/playback-plan'));
      if(session!==s)return;
      const index=s.parts.findIndex(p=>p.kind==='source' || p.kind==='effect'?p.end>from:p.at>=from);
      if(index<0){stop();completed=true;repaint();return;}
      s.index=index-1;await advance(s,from);
    }catch(err){fail(s,err);}
  }
  return {stop,toggle,tick,syncSource,get active(){return Boolean(session);},get running(){return Boolean(session?.running);},
    get hold(){return session?.part?.kind==='hold';},get note(){return session?.part?.note;}};
}
