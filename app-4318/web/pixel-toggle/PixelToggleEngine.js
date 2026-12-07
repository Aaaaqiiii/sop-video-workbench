// PixelToggle: self-contained renderer. DOM, GPU and audio resources are instance-owned.
const TAU=Math.PI*2, PITCH=6.85, GRID=256;
const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v));
const mix=(a,b,t)=>a+(b-a)*t;
const smooth=t=>t*t*(3-2*t);
const chase=(rate,dt)=>1-Math.exp(-rate*dt);
const rgba=(r,g,b,a)=>'rgba('+[r,g,b,a].join(',')+')';
const bandColor=(t,a=1)=>rgba(Math.round(mix(111,255,t)),Math.round(mix(134,168,t)),Math.round(mix(255,46,t)),a);
const knobColor=(t,a=1)=>rgba(Math.round(mix(255,50,t)),Math.round(mix(245,50,t)),Math.round(mix(216,53,t)),a);
function shapes(){
  const moon=[],sun=new Map();
  for(let y=-8;y<=8;y++)for(let x=-8;x<=8;x++){
    if(Math.hypot(x,y)<=6.6){
      const lit=Math.hypot(x-3.3,y+2.4)>5.4;
      if(lit||(x+y)%2===0)moon.push([x,y,lit?1:.15]);
    }
    if(Math.hypot(x,y)<=3.7)sun.set(x+','+y,[x,y,1]);
  }
  for(const [dx,dy,a] of [[0,0,1],[1,0,.45],[-1,0,.45],[0,1,.45],[0,-1,.45]])moon.push([7+dx,-7+dy,a]);
  for(let i=0;i<8;i++)for(const r of i%2?[5.9,7.2]:[5.6,6.6,7.6]){
    const x=Math.round(Math.cos(i*Math.PI/4)*r),y=Math.round(Math.sin(i*Math.PI/4)*r);
    sun.set(x+','+y,[x,y,1]);
  }
  return [moon,[...sun.values()]];
}
const ICONS=shapes();
function particles(){
  let seed=85173;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  return Array.from({length:Math.max(...ICONS.map(s=>s.length))+20},()=>{
    const angle=random()*TAU,r=Math.sqrt(random());
    return {x:0,y:0,vx:0,vy:0,a:0,tx:0,ty:0,ta:0,ax:74*r*Math.cos(angle),ay:63*r*Math.sin(angle),angle};
  });
}
const css=`
:host{display:block;position:relative;width:min(100%,var(--pt-width,720px));aspect-ratio:4/3;isolation:isolate;user-select:none;-webkit-user-select:none}
.scene,.gpu,.fx,.base{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.scene{overflow:hidden;--day:0;background:radial-gradient(ellipse 140% 155% at 92% -8%,#212123,#0d0d0e);color-scheme:dark}
.base{display:none}.fallback .base{display:block}.fallback .gpu{display:none}
.track,.glass{position:absolute;box-sizing:border-box}
.track{inset:29.0963% 20.02778%;border-radius:16.54% / 31.62%;border:1px solid #0007;border-bottom-color:#ffffff24;box-shadow:0 var(--shadow-y) var(--shadow-blur) #0006,inset 0 2px 5px #0004}
.glass{border-radius:28.75%;border:1px solid transparent;border-top-color:#ffffff65;border-left-color:#ffffff38;box-shadow:0 2px 6px #0004,inset -1px -2px 3px #0003}
.switch{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:59.94444%;height:41.80741%;min-height:min(44px,100%);box-sizing:border-box;border:0;padding:0;margin:0;border-radius:16.54% / 31.62%;background:transparent;appearance:none;cursor:grab;touch-action:pan-y;-webkit-tap-highlight-color:transparent}
.switch{pointer-events:auto}.switch:active{cursor:grabbing}.switch:focus-visible{outline:2px solid var(--ring,#91a4ff);outline-offset:2px}
`;
const vertex=`#version 300 es
void main(){vec2 v=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(v*2.-1.,0.,1.);}
`;
const fragment=`#version 300 es
precision highp float;
uniform vec2 uRes,uCenter,uHalf;
uniform float uTheme,uPhase;
uniform sampler2D uMask;
out vec4 outColor;
float sd(vec2 p,vec2 b,float r){vec2 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}
vec2 normalAt(vec2 p,vec2 b,float r){
  vec2 q=abs(p)-b+r, positive=max(q,0.);
  return sign(p)*(length(positive)>.0001?normalize(positive):(q.x>q.y?vec2(1,0):vec2(0,1)));
}
float noise(vec2 uv){return fract(sin(dot(floor(uv),vec2(41.23,17.17)))*13758.513);}
float maskAt(vec2 p){return texture(uMask,(p+128.)/256.).a;}
void main(){
  vec2 uv=vec2(gl_FragCoord.x/uRes.x,1.-gl_FragCoord.y/uRes.y);
  vec2 p=(uv*vec2(720,540)-vec2(360,270))/.83;
  float t=uTheme,aa=max(.5,fwidth(p.x)*.65);
  float rad=clamp(length((uv-vec2(.92,-.08))/vec2(1.4,1.55)),0.,1.);
  vec3 bg=mix(mix(vec3(33,33,35),vec3(13,13,14),rad),mix(vec3(236,236,234),vec3(205,205,204),rad),t)/255.;
  float track=sd(p,vec2(260,136),86.);
  float shadow=sd(p-vec2(0,17),vec2(260,136),86.);
  vec3 col=bg*(1.-mix(.59,.23,t)*exp(-max(shadow,0.)/13.));
  float trackY=clamp((p.y+136.)/272.,0.,1.);
  vec3 tray=mix(mix(vec3(.041),vec3(.064),trackY),mix(vec3(.884),vec3(.913),trackY),t);
  tray+=mix(-.09,.12,trackY)*exp(-abs(track)/max(1.,aa));
  col=mix(col,tray,1.-smoothstep(-aa,aa,track));
  vec2 q=p-uCenter;
  float r=69.*min(uHalf.x,uHalf.y)/120.;
  float d=sd(q,uHalf,r),inside=1.-smoothstep(-aa,aa,d);
  vec2 n=normalAt(q,uHalf,r);
  float ang=atan(q.y,q.x+.000001),central=1.5707963-6.2831853*uPhase;
  float diff=abs(atan(sin(ang-central),cos(ang-central)));
  float beam=1.-smoothstep(.24,.92,diff);
  vec3 light=mix(vec3(111,134,255),vec3(255,168,46),t)/255.;
  float dist=abs(d-8.);
  float glow=beam*(.43*exp(-dist/21.)+.33*exp(-dist/85.));
  col=mix(col+light*glow*.87,mix(col,light,glow*.78),t);
  float core=beam*(1.-smoothstep(1.1-aa,1.8+aa,dist));
  col=mix(col,mix(light,vec3(1),.45),clamp(core,0.,1.));
  float depth=max(-d,0.),slope=pow(1.-clamp(depth/31.,0.,1.),2.6);
  vec2 rel=q*120./uHalf;
  vec2 lookup=rel*.945-n*slope*47.;
  float blur=(maskAt(lookup+vec2(4,0))+maskAt(lookup-vec2(4,0))+maskAt(lookup+vec2(0,4))+maskAt(lookup-vec2(0,4)))*.25;
  vec2 fringe=n*(.32+slope*1.4);
  vec3 ink=mix(vec3(maskAt(lookup+fringe),maskAt(lookup),maskAt(lookup-fringe)),vec3(blur),slope*.58);
  float grad=clamp(.46+q.y/(uHalf.y*2.)+q.x/(uHalf.x*5.),0.,1.);
  vec3 glass=mix(mix(vec3(.295,.298,.316),vec3(.112,.114,.127),grad),mix(vec3(1.),vec3(.864,.867,.878),grad),t);
  float inner=beam*(.32*exp(-depth/28.)+.17*exp(-depth/73.));
  glass=mix(glass+light*inner,mix(glass,light,inner*.89),t);
  glass+=((noise(uv*vec2(720,540))-.5)*.020);
  float lit=clamp(dot(n,normalize(vec2(-.64,-.77))),0.,1.);
  glass+=vec3(.065+.36*lit)*exp(-depth/max(1.,aa));
  glass+=light*beam*.7*exp(-depth/2.8);
  float halo=(maskAt(lookup+vec2(2,2))+maskAt(lookup+vec2(-2,2))+maskAt(lookup+vec2(2,-2))+maskAt(lookup-vec2(2,2)))*.25;
  glass+=vec3(1.,.91,.71)*halo*.12*(1.-t);
  glass=mix(glass,mix(vec3(1.,.956,.847),vec3(.19,.19,.20),t),ink);
  col=mix(col,glass,inside);outColor=vec4(clamp(col,0.,1.),1.);
}
`;
function gpuRenderer(canvas,mask){
  const gl=canvas.getContext('webgl2',{alpha:false,antialias:false,depth:false,stencil:false,preserveDrawingBuffer:false});
  if(!gl||gl.isContextLost())return null;
  const program=gl.createProgram(),shaders=[];
  let texture;
  function dispose(){
    if(texture)gl.deleteTexture(texture);
    shaders.forEach(s=>gl.deleteShader(s));gl.deleteProgram(program);
  }
  try{
    for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
      const shader=gl.createShader(type);shaders.push(shader);gl.shaderSource(shader,source);gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program,shader);
    }
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);
    for(const param of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,param,gl.LINEAR);
    for(const param of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,param,gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,GRID,GRID,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
    const loc=Object.fromEntries(['Res','Center','Half','Theme','Phase','Mask'].map(k=>[k,gl.getUniformLocation(program,'u'+k)]));
    gl.uniform1i(loc.Mask,0);
    return {dispose,draw(g,t,phase){
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,mask);
      gl.uniform2f(loc.Res,canvas.width,canvas.height);gl.uniform2f(loc.Center,g.x,0);gl.uniform2f(loc.Half,g.w/2,g.h/2);
      gl.uniform1f(loc.Theme,t);gl.uniform1f(loc.Phase,phase);gl.drawArrays(gl.TRIANGLES,0,3);
    }};
  }catch(err){dispose();throw err;}
}
// Sample the rounded-rectangle contour on a ray, so the light also wraps flat sides.
function contour(angle,hw,hh,r){
  const x=Math.cos(angle),y=Math.sin(angle),ax=Math.abs(x),ay=Math.abs(y);
  const side=Math.min(hw/Math.max(ax,1e-9),hh/Math.max(ay,1e-9));
  if(ax*side<=hw-r || ay*side<=hh-r)return [x*side,y*side];
  const cx=hw-r,cy=hh-r,proj=ax*cx+ay*cy;
  const reach=proj+Math.sqrt(Math.max(0,proj*proj-cx*cx-cy*cy+r*r));
  return [x*reach,y*reach];
}
function drawFallback(ctx,scene,track,glass,g,t,phase,points,size){
  const gray=(a,b)=>Math.round(mix(a,b,t));
  const shade=(n,m,blue=0,alpha=1)=>rgba(gray(n,m),gray(n,m),gray(n+blue,m+blue),alpha);
  scene.style.background='radial-gradient(ellipse 140% 155% at 92% -8%,'+
    rgba(gray(33,236),gray(33,236),gray(35,234),1)+','+rgba(gray(13,205),gray(13,205),gray(14,204),1)+')';
  track.style.background='linear-gradient('+shade(11,227)+','+shade(17,233)+')';
  const sx=.83/720*100,sy=.83/540*100;
  Object.assign(glass.style,{left:(50+(g.x-g.w/2)*sx)+'%',top:(50-g.h/2*sy)+'%',width:g.w*sx+'%',height:g.h*sy+'%',background:'linear-gradient(145deg,'+shade(76,254,1,.96)+','+shade(31,222,2,.91)+')'});
  const {canvas}=ctx;
  ctx.setTransform(canvas.width/720,0,0,canvas.height/540,0,0);ctx.clearRect(0,0,720,540);
  ctx.translate(360,270);ctx.scale(.83,.83);ctx.translate(g.x,0);
  const r=69*Math.min(g.w,g.h)/240;
  const center=Math.PI/2-TAU*phase;
  ctx.lineCap='round';ctx.globalCompositeOperation=t<.5?'lighter':'source-over';
  for(const [width,alpha,inset] of [[64,.045,8],[18,.14,8],[9,.30,8],[3.5,.96,8],[3.5,.44,-1]]){
    ctx.lineWidth=width;
    let last;
    for(let j=0;j<=44;j++){
      const u=j/44,ang=center+(u*2-1)*.92;
      const point=contour(ang,g.w/2+inset,g.h/2+inset,r+inset);
      if(last){ctx.strokeStyle=bandColor(t,alpha*Math.sin(Math.PI*u));ctx.beginPath();ctx.moveTo(...last);ctx.lineTo(...point);ctx.stroke();}
      last=point;
    }
  }
  ctx.globalCompositeOperation='source-over';ctx.scale(g.w/240,g.h/240);
  ctx.fillStyle=knobColor(t);ctx.shadowColor=knobColor(t,.35*(1-t));ctx.shadowBlur=(1-t)*2;
  for(const p of points){const s=size(p);ctx.globalAlpha=p.a;ctx.fillRect(p.x-s/2,p.y-s/2,s,s);}
  ctx.globalAlpha=1;ctx.shadowBlur=0;
}

export function createPixelToggle(host,options={}){
  const doc=host.ownerDocument,win=doc.defaultView;
  const root=doc.createElement('div');root.className='pixel-toggle-frame';
  const shadow=root.attachShadow({mode:'open'});
  shadow.innerHTML='<style>'+css+'</style><div class="scene"><div class="base"><div class="track"></div><div class="glass"></div></div><canvas class="gpu" aria-hidden="true"></canvas><canvas class="fx" aria-hidden="true"></canvas><button class="switch" type="button" role="switch" aria-label="日间模式"></button></div>';
  const $=s=>shadow.querySelector(s),scene=$('.scene'),button=$('button'),gpu=$('.gpu'),fx=$('.fx'),track=$('.track'),glass=$('.glass');
  const mask=doc.createElement('canvas');mask.width=mask.height=GRID;
  const ink=mask.getContext('2d'),ctx=fx.getContext('2d');
  const prefs=win.matchMedia('(prefers-reduced-motion: reduce)'),listeners=new AbortController();
  const points=particles(),R=()=>opts.reducedMotion??prefs.matches;
  let opts={sound:true,height:540,...options};
  let checked=!!opts.checked,goal=+checked,t=goal,x=goal,v=0,phase=goal*.5;
  let elapsed=0,lastFrame=null,frame=0,morph=0,morphV=0,press=0,excite=0,scatter=0;
  let group=-1,themeTween=null,lightTween=null,gesture=null,suppressClick=false;
  let cursor=null,renderer=null,audio=null,dead=false,cssWidth=0,cssHeight=0;
  const pointerOpts={signal:listeners.signal};
  function on(target,name,fn){target.addEventListener(name,fn,pointerOpts);}
  function assign(){
    const side=+(t>=.5);if(side===group)return;group=side;
    const icon=ICONS[group];
    for(let i=0;i<points.length;i++){
      const p=points[i],cell=icon[i];
      p.tx=cell?cell[0]*PITCH:p.ax;p.ty=cell?cell[1]*PITCH:p.ay;p.ta=cell?.[2]??0;
    }
  }
  function geometry(){
    const squash=1-press*.055;
    const over=Math.max(0,-x,x-1),wall=Math.min(.16,over*1.12);
    const w=240*squash*(1+morph)*(1-wall),h=240*squash*(1-morph*.45)*(1+wall*.42);
    let cx=-124+clamp(x)*248;
    if(x<0)cx=-244+w/2;
    else if(x>1)cx=244-w/2;
    return {x:cx,w,h};
  }
  function pixelSize(p){return PITCH*.82*(1-Math.min(.35,Math.hypot(p.vx,p.vy)/780))*(1-.35*scatter);}
  function draw(){
    if(dead||!cssWidth||!cssHeight)return;
    const g=geometry();
    scene.style.setProperty('--ring',t>.5?'#ab6009':'#91a4ff');
    if(renderer){
      ink.clearRect(0,0,GRID,GRID);ink.fillStyle='#fff';
      for(const p of points){const s=pixelSize(p);ink.globalAlpha=p.a;ink.fillRect(128+p.x-s/2,128+p.y-s/2,s,s);}
      ink.globalAlpha=1;renderer.draw(g,t,phase);
    }else drawFallback(ctx,scene,track,glass,g,t,phase,points,pixelSize);
  }
  function stop(){if(frame)win.cancelAnimationFrame(frame);frame=0;lastFrame=null;}
  function snap(active=goal){
    stop();x=active;t=active;phase=active*.5;v=morph=morphV=press=excite=scatter=0;
    themeTween=lightTween=null;cursor=null;assign();
    for(const p of points){p.x=p.tx;p.y=p.ty;p.a=p.ta;p.vx=p.vy=0;}
    if(!doc.hidden)draw();
  }
  function resize(){
    if(dead)return;
    const rect=root.getBoundingClientRect();cssWidth=rect.width;cssHeight=rect.height;
    if(!cssWidth||!cssHeight){stop();return;}
    const ratio=Math.min(win.devicePixelRatio||1,Math.sqrt(1200000/(cssWidth*cssHeight)));
    for(const c of [gpu,fx]){
      const w=Math.max(1,Math.floor(cssWidth*ratio)),h=Math.max(1,Math.floor(cssHeight*ratio));
      if(c.width!==w)c.width=w;if(c.height!==h)c.height=h;
    }
    track.style.setProperty('--shadow-y',cssWidth/720*.83*17+'px');
    track.style.setProperty('--shadow-blur',cssWidth/720*.83*20+'px');
    if(!doc.hidden)draw();
  }
  function useRenderer(restore=true){
    let warning='';
    try{renderer=restore?gpuRenderer(gpu,mask):null;}catch(e){warning=String(e.message);renderer=null;}
    const mode=renderer?'webgl2':'canvas2d';root.dataset.renderer=mode;
    scene.classList.toggle('fallback',!renderer);fx.hidden=!!renderer;
    root.dispatchEvent(new CustomEvent('pixelrenderchange',{bubbles:true,detail:{mode,warning}}));
    resize();
  }
  function schedule(){
    if(!dead&&!doc.hidden&&!frame&&cssWidth&&cssHeight&&!R())frame=win.requestAnimationFrame(step);
  }
  function impulse(power){
    if(R())return;
    excite=Math.min(1,excite+power);
    for(const p of points){p.vx+=Math.cos(p.angle)*power*145;p.vy+=Math.sin(p.angle)*power*145;}
  }
  function step(now){
    frame=0;if(dead||doc.hidden)return;
    const dt=Math.min(.033,Math.max(.001,(now-(lastFrame??(now-16)))/1000));lastFrame=now;elapsed+=dt;
    const dragging=gesture?.dragging;
    if(dragging){
      if(now-gesture.last.time>24)v*=Math.exp(-24*dt);
      t=mix(t,1/(1+Math.exp(-(x-.5)/.07)),chase(14,dt));
      phase=mix(phase,nearestPhase(clamp(x)*.5),chase(18,dt));
    }else{
      if(themeTween){
        const u=clamp((now-themeTween.start)/themeTween.ms);
        t=mix(themeTween.from,goal,smooth(u));if(u===1)themeTween=null;
      }
      if(lightTween){
        const u=clamp((now-lightTween.start)/lightTween.ms);
        phase=mix(lightTween.from,lightTween.to,1-(1-u)**3);if(u===1)lightTween=null;
      }
    }
    const h=dt/4;
    for(let j=0;j<4;j++){
      if(!dragging){v+=(224*(goal-x)-15.5*v)*h;x+=v*h;}
      const stretch=Math.min(.18,Math.abs(v)*.024);
      morphV+=(420*(stretch-morph)-24*morphV)*h;morph+=morphV*h;
    }
    press=mix(press,gesture?1:0,chase(gesture?30:21,dt));
    excite*=Math.exp(-7*dt);
    scatter=Math.max(excite,clamp(1-Math.abs(2*t-1)*1.6));assign();
    const g=geometry();let rest=true;
    for(const p of points){
      const tx=mix(p.tx,p.ax,scatter)+6*scatter*Math.sin(elapsed*6+p.angle);
      const ty=mix(p.ty,p.ay,scatter)+6*scatter*Math.cos(elapsed*5+p.angle);
      let rx=0,ry=0;
      if(cursor&&now-cursor.time<160){
        const dx=p.x-(cursor.x-g.x)*240/g.w,dy=p.y-cursor.y*240/g.h,dist=Math.hypot(dx,dy);
        if(dist>0&&dist<49){const force=2800*(1-(dist/49)**2)/dist;rx=dx*force;ry=dy*force;}
      }
      for(let j=0;j<4;j++){
        p.vx+=(340*(tx-p.x)-27*p.vx+rx)*h;p.vy+=(340*(ty-p.y)-27*p.vy+ry)*h;p.x+=p.vx*h;p.y+=p.vy*h;
      }
      p.a=mix(p.a,p.ta,chase(p.ta>p.a?9:12,dt));
      if(Math.abs(p.x-tx)+Math.abs(p.y-ty)>.045||Math.abs(p.vx)+Math.abs(p.vy)>.15||Math.abs(p.a-p.ta)>.002)rest=false;
    }
    draw();
    const settled=!themeTween&&!lightTween&&Math.abs(x-goal)<.0003&&Math.abs(v)<.002&&Math.abs(morph)+Math.abs(morphV)<.002&&press<.002&&excite<.001&&rest;
    if(!gesture&&settled){snap();return;}
    const dragMoving=dragging&&(scatter>.001||Math.abs(v)>.002||
      Math.abs(t-1/(1+Math.exp(-(x-.5)/.07)))>.001||Math.abs(phase-nearestPhase(clamp(x)*.5))>.001);
    const heldMoving=themeTween||lightTween||press<.998||!rest||excite>.001||Math.abs(morph)+Math.abs(morphV)>.002;
    if(!gesture||dragMoving||heldMoving)schedule();else lastFrame=null;
  }
  function nearestPhase(base){return base+Math.round(phase-base);}
  function sound(day){
    if(opts.sound===false)return;
    try{
      const Audio=win.AudioContext||win.webkitAudioContext;if(!Audio)return;
      audio??=new Audio();
      if(audio.state==='suspended')audio.resume().catch(()=>{});
      const osc=audio.createOscillator(),gain=audio.createGain(),at=audio.currentTime;
      osc.type='triangle';osc.frequency.setValueAtTime(day?1500:900,at);osc.frequency.exponentialRampToValueAtTime(day?2300:480,at+.1);
      gain.gain.setValueAtTime(.0001,at);gain.gain.exponentialRampToValueAtTime(.035,at+.009);gain.gain.exponentialRampToValueAtTime(.0001,at+.1);
      osc.connect(gain);gain.connect(audio.destination);osc.onended=()=>{osc.disconnect();gain.disconnect();};osc.start(at);osc.stop(at+.105);
    }catch{/* Audio is optional on devices that restrict playback. */}
  }
  function settle(next,{drag=false,user=false,trusted=false}={}){
    const changed=checked!==next;
    checked=next;goal=+next;button.setAttribute('aria-checked',String(next));
    const at=win.performance.now(),base=goal*.5;
    if(R()||doc.hidden)snap();
    else{
      const end=drag?nearestPhase(base):base+Math.ceil(phase+.1-base);
      themeTween={start:at,from:t,ms:drag?140:(next?100:70)};
      lightTween={start:at+(drag?0:10),from:phase,to:end,ms:drag?700:900};
      if(!drag){press=Math.max(.65,press);impulse(.68);}
      schedule();
    }
    if(user&&changed){if(trusted)sound(next);opts.onCheckedChange?.(next);}
  }
  function pointer(e){
    const rect=root.getBoundingClientRect(),scale=rect.width/720*.83;
    return {x:(e.clientX-rect.left-rect.width/2)/scale,y:(e.clientY-rect.top-rect.height/2)/scale,time:win.performance.now()};
  }
  function release(){
    if(!gesture)return;
    const id=gesture.id;gesture=null;
    if(button.hasPointerCapture(id))button.releasePointerCapture(id);
  }
  function cancel(){
    if(!gesture)return;
    suppressClick=true;release();settle(checked,{drag:true});
  }
  on(button,'pointerdown',e=>{
    if(!e.isPrimary||e.button!==0||gesture)return;
    suppressClick=false;const pos=pointer(e);
    gesture={id:e.pointerId,begin:pos,last:pos,from:x,dragging:false,speed:0};
    button.setPointerCapture(e.pointerId);impulse(.35);schedule();
  });
  function move(e){
    const pos=pointer(e);
    if(!gesture){if(e.pointerType!=='touch'&&!R()){cursor=pos;schedule();}return;}
    if(gesture.id!==e.pointerId)return;
    const dx=pos.x-gesture.begin.x,dy=pos.y-gesture.begin.y;
    if(!gesture.dragging&&e.pointerType==='touch'&&Math.abs(dy)>5&&Math.abs(dy)>Math.abs(dx)){cancel();return;}
    if(!gesture.dragging && Math.abs(dx)>3){gesture.dragging=true;themeTween=lightTween=null;}
    if(gesture.dragging){
      const delta=pos.x-gesture.last.x;
      if(delta!==0){
        gesture.speed=delta/Math.max(1,pos.time-gesture.last.time);gesture.last=pos;
        if(Math.abs(gesture.speed)>.6)impulse(.12);
      }
      const f=gesture.from+dx/248;
      x=f<0?-.05*(-f)**.6:f>1?1+.05*(f-1)**.6:f;
      v=clamp(gesture.speed*1000/248,-12,12);
      if(R()){snap(clamp(x));return;}
    }
    cursor=pos;schedule();
  }
  on(button,'pointermove',move);
  on(button,'pointerup',e=>{
    if(gesture?.id!==e.pointerId)return;
    if(gesture.dragging || Math.abs(pointer(e).x-gesture.begin.x)>3)move(e);
    const g=gesture;if(!g)return;
    release();
    if(g.dragging){
      suppressClick=true;
      const speed=win.performance.now()-g.last.time<90?g.speed:0;
      settle(Math.abs(speed)>.6?speed>0:x>=.5,{drag:true,user:true,trusted:e.isTrusted});
    }else{press=Math.max(press,.65);schedule();}
  });
  on(button,'pointercancel',cancel);on(button,'lostpointercapture',e=>{if(gesture?.id===e.pointerId)cancel();});
  on(button,'click',e=>{
    if(suppressClick&&e.detail!==0){suppressClick=false;return;}
    suppressClick=false;settle(!checked,{user:true,trusted:e.isTrusted});
  });
  on(button,'keydown',e=>{if(e.repeat&&[' ','Enter'].includes(e.key))e.preventDefault();});
  function visibility(){if(doc.hidden){release();suppressClick=true;snap();}else{resize();snap();}}
  on(doc,'visibilitychange',visibility);on(prefs,'change',()=>{if(R())snap();});
  on(gpu,'webglcontextlost',e=>{e.preventDefault();renderer=null;useRenderer(false);});
  on(gpu,'webglcontextrestored',()=>useRenderer());
  on(win,'resize',resize);
  function watchDensity(){
    const density=win.matchMedia('(resolution: '+win.devicePixelRatio+'dppx)');
    density.addEventListener('change',()=>{resize();watchDensity();},{once:true,signal:listeners.signal});
  }
  watchDensity();
  const observer=new ResizeObserver(resize);
  function dimensions(){const h=Number(opts.height??540);root.style.setProperty('--pt-width',(Number.isFinite(h)&&h>0?h:540)*4/3+'px');}
  dimensions();button.setAttribute('aria-checked',String(checked));assign();host.append(root);snap();useRenderer();observer.observe(root);
  return {
    element:root,button,
    get checked(){return checked;},
    update(patch={}){
      if(dead)return;
      const previous=opts;opts={...opts,...patch};
      if(opts.height!==previous.height){dimensions();resize();}
      if(opts.reducedMotion!==previous.reducedMotion&&R())snap();
      if(typeof patch.checked==='boolean'&&patch.checked!==checked){release();settle(patch.checked);}
    },
    destroy(){
      if(dead)return;dead=true;release();listeners.abort();observer.disconnect();stop();
      if(renderer){
        renderer.dispose();
        gpu.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
        renderer=null;
      }
      if(audio&&audio.state!=='closed')audio.close().catch(()=>{});
      root.remove();mask.width=mask.height=1;gpu.width=fx.width=1;gpu.height=fx.height=1;
    }
  };
}
