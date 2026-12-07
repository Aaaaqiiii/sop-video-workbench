import test from 'node:test';
import assert from 'node:assert/strict';
import {makePlan,makePlaybackPlan} from '../server/media.mjs';
import {annotationValues} from '../server/state.mjs';
import {queuePreview,snapshotDraft} from '../server/workflow.mjs';

const asset={id:'video',kind:'video',projectId:'project',durationMs:11600,width:544,height:960,
  framePtsMs:Array.from({length:348},(_,i)=>Math.round(i*1000/30))};
const point={id:'freeze',kind:'freezeZoom',label:'A02',sourceMs:8433,holdMs:3000,box:{x:.2,y:.3,w:.5,h:.5}};
const range={id:'range',label:'A01',kind:'zoomRange',sourceMs:8433,holdMs:0,speed:.5,box:point.box,range:{startMs:8433,endMs:10433}};
const card={stepName:'打孔',sourceMs:0,enabled:true,durationMs:4000,items:[{imageId:'photo'}]};
const project={id:'project',sourceId:asset.id};

test('暂停解说使用完整原帧，文字样式与位置随批注保存',()=>{
  const state={assets:{video:asset},annotations:{}};
  const values=annotationValues(state,project,{...point,box:null,kind:'pause',text:'看这里',holdMs:2300,
    position:{x:.2,y:.7},textStyle:{color:'#FFBB33',sizePercent:160}});
  assert.equal(values.box,null);
  assert.deepEqual(values.textStyle,{color:'#ffbb33',sizePercent:160});
  assert.deepEqual(values.position,{x:.2,y:.7});
  const plan=makePlan(asset,[{...values,id:'pause'},range]);
  assert.deepEqual(plan.segments.map(s=>s.kind),['source','hold','effect','source']);
  assert.equal(asset.framePtsMs[plan.segments[1].frame],8433);
  assert.equal(plan.segments[1].frames,58);
  assert.deepEqual(annotationValues(state,project,point).textStyle,{color:'#ffffff',sizePercent:100});
  for(const style of [{color:'red'},{sizePercent:201}]){
    assert.throws(()=>annotationValues(state,project,{...values,textStyle:style}),e=>e.status===422);
  }
});

test('步骤卡、同帧定格、慢放使用原片坐标，选段仅播放一次',()=>{
  const p=makePlan(asset,[range,point],[card]);
  assert.equal(p.durationMs,20600);
  assert.deepEqual(p.segments.map(s=>[s.kind,s.frames]),[['card',100],['source',211],['hold',75],['effect',100],['source',29]]);
  assert.deepEqual(p.timeline.map(t=>[t.annotationId,t.outputMs,t.frameMs]),[['freeze',12440,8433],['range',15440,8433]]);
  assert.equal(makePlan(asset,[point,range]).durationMs,16600);
});
test('编辑页连续播放沿用成片顺序，拖动和定格仍按原片的实际时间定位',()=>{
  const parts=makePlaybackPlan(asset,[range,point],[card]);
  assert.deepEqual(parts.map(p=>p.kind),['card','source','hold','effect','source']);
  assert.deepEqual(parts.map(p=>p.at),[0,0,8433,8433,10433]);
  assert.equal(parts[1].end,8433);
  assert.equal(parts[2].frame,8433);
  assert.equal(parts[2].duration,3000);
  assert.equal(parts[3].end,10433);
  assert.equal(parts[3].note.speed,.5);
  assert.equal(parts[4].end,11600);
});
test('四种批注都可保存选框、切换缩放、清除选框',()=>{
  const state={assets:{video:asset},annotations:{}};
  for(const [kind,base] of [['freezeZoom',point],['pause',point],['zoomRange',range],['slow',range]]){
    const note=annotationValues(state,project,{...base,kind,magnify:false});
    assert.deepEqual(note.box,point.box);
    assert.equal(note.magnify,false);
    const changed=annotationValues(state,project,{magnify:true},note);
    assert.equal(changed.magnify,true);assert.deepEqual(changed.box,note.box);
    assert.equal(annotationValues(state,project,{box:null},changed).box,null);
    assert.throws(()=>annotationValues(state,project,{magnify:'false'},note),e=>e.code==='invalid_magnify');
  }
});
test('新草稿保留缩放选择，历史版本沿用生成时的画面',()=>{
  const state={drafts:{},jobs:{},assets:{video:asset}};
  const draft=snapshotDraft(state,project,asset,[point,{...range,magnify:false}],[],'teacher');
  const segments=queuePreview(state,draft).job.plan;
  assert.equal(segments.segments[1].item.magnify,true);
  assert.equal(segments.segments[2].item.magnify,false);
  assert.deepEqual(segments.segments.map(s=>s.kind),['source','hold','effect','source']);
  const historical={...draft,id:'historical',annotations:[point,range],splitFreezeZoom:true};
  const oldPlan=queuePreview(state,historical).job.plan;
  assert.equal(oldPlan.splitFreezeZoom,true);
  assert.equal(oldPlan.segments[2].item.magnify,undefined);
});
test('片段中的下一步骤卡只在该步骤起点插入，保留剩余慢放',()=>{
  const data=makePlan(asset,[{...range,kind:'slow',box:null,speed:.75}],[{...card,sourceMs:9400}]);
  const parts=data.segments.filter(s=>s.kind==='effect');
  assert.equal(parts.length,2);
  assert.equal(parts[0].end,parts[1].start);
  assert.equal(parts[0].frames+parts[1].frames,Math.round(50/.75));
  assert.equal(data.segments.find(s=>s.kind==='card').output,parts[0].output+parts[0].frames);
});
test('关闭或空卡不占时，后续编辑保留旧版本的卡片',()=>{
  const state={drafts:{}};
  const src={...asset,preparation:{cards:[card]}};
  const snapshot=()=>snapshotDraft(state,project,src,[point,range],[],'teacher');
  const first=snapshot();
  src.preparation={cards:[{...card,enabled:false},{...card,items:[]}]};
  assert.equal(snapshot().durationMs,16600);
  const copy=snapshotDraft(state,project,src,[point,range],[],'teacher',first);
  assert.equal(copy.durationMs,20600);
  assert.equal(copy.fingerprint,first.fingerprint);
});
test('同帧可加定格，两个连续片段不能覆盖同一段原片',()=>{
  const state={assets:{video:asset},annotations:{range:{...range,assetId:'video'}}};
  assert.equal(annotationValues(state,project,point).sourceMs,8433);
  assert.throws(()=>annotationValues(state,project,range),e=>e.code==='overlap');
  assert.throws(()=>annotationValues(state,project,{...point,position:{x:1.2,y:0}}),e=>e.code==='invalid_position');
});
