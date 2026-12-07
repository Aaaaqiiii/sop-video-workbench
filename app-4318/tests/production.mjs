import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {makePlan,makePlaybackPlan} from '../server/media.mjs';
import {installAssembly} from '../server/assembly.mjs';
import {voicePlacements} from '../server/narration.mjs';
import {shareInfo,serveWatch} from '../server/watch.mjs';
import {insetRect} from '../web/freeze-layout.mjs';
import {mp4Filename} from '../web/video-files.mjs';

const clips=[{assetId:'a',name:'装夹',startMs:0,endMs:4000},{assetId:'b',name:'对孔',startMs:4000,endMs:8000},{assetId:'c',name:'打孔',startMs:8000,endMs:14000}];
const asset={id:'source',projectId:'p',width:720,height:1280,durationMs:14000,framePtsMs:Array.from({length:350},(_,i)=>i*40),clips};
const range=(id,startMs,endMs,speed)=>({id,label:id,kind:'slow',sourceMs:startMs,range:{startMs,endMs},speed});
const hold={id:'hold',label:'A03',kind:'pause',sourceMs:6000,holdMs:2000};
const notes=[range('A01',0,4000,2),range('A02',4000,6000,.5),hold];
const cards=[1,2].map(pageId=>({pageId,sourceMs:0,durationMs:2000,items:[{}]}));
const voice={id:'v',recordingId:'rec',name:'对孔',sourceMs:6000,durationMs:3000,mode:'pause'};
test('原片 14 秒经两页材料、快慢速、同帧配音后为 21 秒',()=>{
  const plan=makePlan(asset,notes,cards,[voice],clips);
  assert.equal(plan.durationMs,21000);assert.deepEqual(plan.chapters.map(c=>[c.start*40,c.end*40]),[[4000,6000],[6000,15000],[15000,21000]]);
  assert.equal(plan.voices[0].at,10000);assert.equal(plan.segments.filter(s=>s.kind==='hold').length,1);
  const preview=makePlaybackPlan(asset,notes,cards,[voice]);
  assert.deepEqual(preview.filter(p=>p.kind==='card').map(p=>p.card.pageId),[1,2]);assert.equal(preview.find(p=>p.kind==='hold').duration,3000);
});
test('随画面播放使用正常语速，放早、放晚和重叠有确定结果',()=>{
  const over={...voice,sourceMs:5000,mode:'over',durationMs:1000};
  const p=makePlan(asset,notes,cards,[over],clips);assert.equal(p.voices[0].at,8000);assert.equal(p.durationMs,20000);
  assert.throws(()=>makePlan(asset,notes,cards,[{...over,sourceMs:13900}],clips),/超过/);
  assert.throws(()=>makePlan(asset,notes,cards,[over,{...over,id:'v2'}],clips),/重叠/);
  assert.throws(()=>voicePlacements({assets:{rec:{kind:'recording',projectId:'other'}}},asset,[voice]),/已转换/);
});
test('重新排序时批注和配音跟随原片段，跨界重排提示核对',()=>{
  const project={id:'p',sourceId:'source',sourceVersion:1};
  const state={assets:{source:{...asset,voices:[voice]}},annotations:{x:{...hold,id:'x',assetId:'source'}},annotationHistory:{}};
  const sorted=[{...clips[1],startMs:0,endMs:4000},{...clips[0],startMs:4000,endMs:8000},clips[2]];
  const next={...asset,id:'next',clips:sorted};installAssembly(state,project,'source',next);
  assert.equal(next.voices[0].sourceMs,2000);assert(Object.values(state.annotations).some(a=>a.assetId==='next'&&a.sourceMs===2000));
  state.annotations.y={...range('y',3600,4400,1),assetId:'source'};project.sourceId='source';
  assert.throws(()=>installAssembly(state,project,'source',{...next,id:'again'}),/跨越/);
});
test('悬浮窗完整留在竖屏内，坐标可迁移到横屏',()=>{
  for(const [w,h] of [[720,1280],[1920,1080]])for(const pos of [{x:0,y:0},{x:1,y:1}]){
    const r=insetRect(w,h,{x:.4,y:.5,w:.2,h:.15},pos);assert(r.x>=0&&r.y>=0&&r.x+r.w<=w&&r.y+r.h<=h);
  }
});
test('竖屏画布改为横屏时，红框继续圈住横屏素材的同一处',()=>{
  const land={width:1600,height:900}, portrait={width:900,height:1600};
  const clips=[{assetId:'portrait',startMs:0,endMs:1000},{assetId:'land',startMs:1000,endMs:2000}];
  const ratio=(900/1600)/(1600/900), box={x:.1,y:(1-ratio)/2+.2*ratio,w:.5,h:.4*ratio};
  const note={id:'spot',assetId:'old',sourceMs:1500,box}, original={id:'old',...portrait,clips};
  const state={assets:{old:original,portrait,land},annotations:{spot:note},annotationHistory:{}};
  installAssembly(state,{id:'p',sourceId:'old',sourceVersion:1},'old',{id:'new',...land,clips});
  const moved=Object.values(state.annotations).find(n=>n.assetId==='new');
  for(const [name,value] of Object.entries({x:.1,y:.2,w:.5,h:.4}))assert(Math.abs(moved.box[name]-value)<1e-9);
  assert.deepEqual(state.annotations.spot.box,box);
});
test('下载使用项目名或自定义文件名，保留中文和 MP4 后缀',()=>{
  assert.equal(mp4Filename('', '焊接'),'焊接.mp4');
  assert.equal(mp4Filename('焊接 教学.MP4'),'焊接 教学.mp4');
  assert.equal(mp4Filename('A/B:C'),'A_B_C.mp4');
  assert.equal(mp4Filename('NUL'),'_NUL.mp4');
});
test('观看码指向固定地址，只提供当前已发布的影片',async()=>{
  const token='watch_01234567-abcd',share=await shareInfo(token,4319);assert(share.url.endsWith('/watch/'+token));assert(share.qr.startsWith('data:image/png;base64,'));assert(share.svg.includes('<svg'));
  const project={name:'测试',watchToken:token,publication:{exportId:'first'}},state={projects:{p:project},exports:{first:{jobId:'j1'},next:{jobId:'j2'}},jobs:{j1:{fileName:'first.mp4'},j2:{fileName:'next.mp4'}}};
  const raw='a'.repeat(64),key=createHash('sha256').update(raw).digest('hex');
  state.accounts={reader:{id:'reader',role:'viewer',enabled:true}};
  state.sessions={[key]:{userId:'reader',expires:Date.now()+60000}};
  const req={method:'GET',headers:{}};
  const res={writeHead(n){this.status=n;},end(s){this.body=s;}},get=path=>serveWatch(req,res,'/watch/'+token+path,{read:()=>state},'data',(req,res,file)=>file);
  get('');assert.equal(res.status,303);get('/video.mp4');assert.equal(res.status,401);
  req.headers.cookie='sop_4318_account='+raw;
  get('');assert.equal(res.status,200);assert.match(get('/video.mp4'),/first.mp4$/);project.publication.exportId='next';
  assert.match(get('/video.mp4'),/next.mp4$/);project.deletedAt='now';get('');assert.equal(res.status,404);
});
