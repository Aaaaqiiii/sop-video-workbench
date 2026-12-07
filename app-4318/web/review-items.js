import {$,app,api,esc,time,media} from './common.js';

const states={unconfirmed:'未确认',needs_review:'待复核',verified:'已核实',returned:'已退回',skipped:'已跳过'};
const decisions={confirmed:'确认正确',returned:'退回核实',skipped:'跳过'};
const edits=new Map();
let draft,selected,refreshDraft,openSource;

function editFor(draftId,itemId){
  const key=draftId+'/'+itemId;
  if(!edits.has(key))edits.set(key,{decision:'',note:'',resolved:false,feedback:'',busy:false,pending:null});
  return edits.get(key);
}
function paintForm(focusPending=false){
  if(!draft || !selected)return;
  const edit=editFor(draft.id,selected);
  $('reviewForm').hidden=Boolean(draft.approval) || app.role==='viewer';
  const locked=edit.busy || Boolean(edit.pending);
  const feedback=$('reviewFeedback'),owner=draft.id+'/'+selected;
  if(feedback.dataset.owner!==owner || feedback.textContent!==edit.feedback){
    for(const animation of feedback.getAnimations())animation.cancel();
    delete feedback.dataset.feedbackFade;
    feedback.dataset.owner=owner;feedback.textContent=edit.feedback;
  }
  feedback.dataset.saved=String(Boolean(edit.savedMessage && edit.savedMessage===edit.feedback));
  $('reviewFeedback').hidden=!edit.feedback;
  $('reviewFeedback').classList.toggle('bad',Boolean(edit.error));
  // Keep the operation's focus on a live node before disabling or hiding its trigger.
  if(focusPending)feedback.focus();
  for(const [id,field] of [['reviewDecision','decision'],['reviewNote','note']]){
    if($(id).value!==edit[field])$(id).value=edit[field];
    $(id).disabled=locked;
  }
  $('resolved').checked=edit.resolved;
  $('resolved').disabled=locked || edit.decision!=='confirmed';
  $('saveReview').disabled=locked || !edit.decision;
  $('readReview').hidden=!edit.pending || edit.busy;
}
function finishFocus(op,target){
  if(draft?.id===op.draftId && selected===op.id && document.activeElement===$('reviewFeedback'))$(target).focus();
}
function stateOf(d,id){
  const state=d.reviewStates?.[id] || {};
  return {...state,text:states[state.status] || '状态待查询'};
}
function paintItems(){
  const items=draft?.annotations || [],focused=document.activeElement?.dataset.item;
  $('reviewCount').textContent=draft?'V'+draft.version+' · '+items.filter(a=>draft.reviewStates?.[a.id]?.status==='verified').length+' / '+items.length+' 已核实':'';
  const html=items.map(a=>{
    const s=stateOf(draft,a.id);
    return '<button type="button" class="review-item" data-slot="button" data-variant="ghost" data-item="'+esc(a.id)+'" aria-controls="reviewDetail" aria-pressed="'+(a.id===selected)+'"><span class="review-copy"><span class="review-ref">V'+esc(draft.version)+' · '+esc(a.label)+' · '+time(a.sourceMs)+'</span><strong>'+esc(a.text)+'</strong>'+(s.criticalPending?'<small class="issue-flag">'+(draft.reviews?.[a.id]?.decision==='confirmed'?'已提交确认 · ':'')+'关键疑点待核实</small>':'')+'</span><span class="review-status" data-slot="badge" data-variant="outline" data-state="'+esc(s.status)+'">'+esc(s.text)+'</span></button>';
  }).join('');
  const list=$('reviewRows');
  if(list.innerHTML!==html){
    list.innerHTML=html;
    if(focused)Array.from(list.children).find(b=>b.dataset.item===focused)?.focus({preventScroll:true});
  }
  const a=items.find(a=>a.id===selected);
  $('reviewDetail').hidden=!a;
  if(!a)return;
  const s=stateOf(draft,a.id),saved=draft.reviews?.[a.id],timeline=draft.timeline.find(t=>t.annotationId===a.id);
  $('detailRef').textContent='V'+draft.version+' · '+a.label+' · 批注修订 '+a.rev;
  $('detailTitle').textContent=a.text || ({freezeZoom:'定格放大',zoomRange:'片段放大',slow:'片段慢放',pause:'暂停解说'}[a.kind] ?? '定格提醒');
  $('detailStatus').textContent=s.text;$('detailStatus').dataset.state=s.status || '';
  const holdLabel=a.kind==='pause'?'暂停解说':'定格';
  $('detailTime').textContent='原片 '+time(a.sourceMs)+(timeline?' · 成片 '+time(timeline.outputMs):'')+' · '+(a.kind==='replay'?'回放 '+time(a.range.startMs)+' – '+time(a.range.endMs)+'，末帧定格':holdLabel)+' '+(timeline?.holdMs ?? a.holdMs)/1000+' 秒';
  if(['slow','zoomRange'].includes(a.kind))$('detailTime').textContent='原片 '+time(a.range.startMs)+' – '+time(a.range.endMs)+' · '+(a.kind==='slow'?'片段慢放':'片段放大')+' · '+a.speed+'×'+(timeline?' · 成片 '+time(timeline.outputMs):'');
  const issues=draft.issues.filter(i=>i.annotationId===a.id);
  $('detailIssues').innerHTML=issues.map(i=>'<p class="issue-note">'+esc(i.critical?(s.criticalPending?'关键疑点待核实':'关键疑点已核实'):(s.issuesPending?'疑点待核实':'疑点已核实'))+' · '+esc(i.message)+'</p>').join('');
  $('detailManual').hidden=!a.manualId;
  $('detailManual').textContent=a.manualId?'参考依据 · '+(app.project.manuals?.find(m=>m.id===a.manualId)?.filename || a.manualId):'';
  $('itemPreview').disabled=!draft.previewUrl || !timeline;
  $('savedReview').hidden=!saved;
  $('savedReview').innerHTML=saved?'<strong>已提交结论 · '+esc(decisions[saved.decision] || saved.decision)+'</strong>'+(saved.note?'<p>'+esc(saved.note)+'</p>':'')+'<p class="meta">'+esc(saved.by)+' · <time datetime="'+esc(saved.at)+'" title="'+esc(saved.at)+'">'+esc(new Date(saved.at).toLocaleString('zh-CN',{hour12:false}))+'</time> · 签核修订 '+esc(saved.rev)+'</p>':'';
  $('issueCheck').hidden=!issues.length;
  paintForm();
}
export function showItems(d){
  if(d?.id!==draft?.id || !d?.annotations.some(a=>a.id===selected))selected=d?.annotations[0]?.id;
  draft=d;paintItems();
}
function matches(record,op){
  return record && record.rev===op.rev && record.by===app.userId && record.at!==op.previousAt &&
    record.decision===op.body.decision && record.note===op.body.note && record.resolved===op.body.resolved;
}
function updateFrom(d,op,edit,accepted,feedback){
  edit.pending=null;edit.busy=false;edit.feedback=feedback;edit.error=!accepted;edit.savedMessage=accepted?feedback:null;
  if(accepted)Object.assign(edit,{decision:'',note:'',resolved:false});
  if(draft?.id!==op.draftId)return;
  // A response only owns its submitted item. Other entries may already have newer writes.
  const reviews={...draft.reviews};
  if(d.reviews[op.id])reviews[op.id]=d.reviews[op.id];else delete reviews[op.id];
  draft={...draft,reviews,reviewStates:{...draft.reviewStates,[op.id]:d.reviewStates[op.id]}};
  paintItems();
  finishFocus(op,accepted?'reviewDecision':'reviewNote');
  // Blur Fade configuration used by the approved prototype: opacity only, no travel or blur.
  if(accepted && selected===op.id && !matchMedia('(prefers-reduced-motion: reduce)').matches){
    const el=$('reviewFeedback');el.dataset.feedbackFade='true';
    el.animate([{opacity:0},{opacity:1}],{duration:180,delay:40,easing:'ease-out',fill:'backwards'});
  }
  refreshDraft(d.id);
}
async function reconcile(op,edit,focusPending=false){
  edit.busy=true;edit.feedback='正在读取 V'+op.version+' 的审核记录…';
  if(draft?.id===op.draftId && selected===op.id)paintForm(focusPending);
  try{
    const d=await api('/drafts/'+encodeURIComponent(op.draftId));
    const ok=!op.rejection && matches(d.reviews[op.id],op);
    const info=ok?'已回读并核对本次提交。':op.rejection?'提交失败 · '+op.rejection+'。可修改后重试。':'已回读，未查到本次提交的记录。请核对后重试。';
    updateFrom(d,op,edit,ok,info);
  }catch(error){
    edit.busy=false;edit.error=true;edit.feedback=(op.rejection?'提交失败 · '+op.rejection+'。':'提交结果未确定。')+'读取审核记录失败 · '+error.message;
    if(draft?.id===op.draftId && selected===op.id){
      paintForm();finishFocus(op,'readReview');
    }
  }
}
async function submit(e){
  e.preventDefault();
  if(!draft || !selected || draft.approval || app.role==='viewer')return;
  const edit=editFor(draft.id,selected);
  if(edit.busy || edit.pending || !edit.decision)return;
  const body={action:'item',annotationId:selected,decision:edit.decision,note:edit.note.trim(),resolved:edit.decision==='confirmed' && edit.resolved};
  if((body.decision!=='confirmed' || body.resolved) && !body.note){
    edit.feedback='请在审核意见中填写处置理由或核实依据。';edit.error=true;paintForm();$('reviewNote').focus();return;
  }
  const op={id:selected,draftId:draft.id,version:draft.version,rev:draft.annotations.find(a=>a.id===selected).rev,previousAt:draft.reviews?.[selected]?.at,body};
  edit.busy=true;edit.feedback='正在提交…';edit.error=false;
  paintForm($('reviewForm').contains(document.activeElement));
  try{
    const d=await api('/drafts/'+encodeURIComponent(op.draftId)+'/reviews','POST',body);
    if(d?.id!==op.draftId || !d.reviewStates?.[op.id])throw Error('未收到完整的审核记录');
    updateFrom(d,op,edit,true,'已保存本条结论。');
  }catch(error){
    if(error.status>=400 && error.status<500 && error.status!==408)op.rejection=error.message;
    edit.pending=op;
    await reconcile(op,edit);
  }
}
function locatePreview(){
  const at=draft?.timeline.find(t=>t.annotationId===selected);
  if(!at || !draft.previewUrl)return;
  const video=$('preview');
  video.pause();media(video,draft.previewUrl);video.currentTime=at.outputMs/1000;
}
export function initItems(refresh,source){
  refreshDraft=refresh;openSource=source;
  $('reviewRows').addEventListener('click',e=>{
    const button=e.target.closest('[data-item]');
    if(!button || !draft)return;
    selected=button.dataset.item;paintItems();locatePreview();
  });
  $('reviewForm').addEventListener('input',()=>{
    if(!draft || !selected)return;
    const edit=editFor(draft.id,selected);
    if(edit.busy || edit.pending)return;
    Object.assign(edit,{decision:$('reviewDecision').value,note:$('reviewNote').value,resolved:$('reviewDecision').value==='confirmed' && $('resolved').checked,feedback:'修改尚未提交。',error:false});
    paintForm();
  });
  $('reviewForm').addEventListener('submit',submit);
  $('readReview').addEventListener('click',()=>{
    const edit=editFor(draft.id,selected);
    if(edit.pending && !edit.busy)void reconcile(edit.pending,edit,document.activeElement===$('readReview'));
  });
  $('itemPreview').addEventListener('click',()=>{
    locatePreview();
    $('preview').scrollIntoView({block:'center'});
  });
  $('itemSource').addEventListener('click',()=>openSource(draft,draft.annotations.find(a=>a.id===selected)));
}

