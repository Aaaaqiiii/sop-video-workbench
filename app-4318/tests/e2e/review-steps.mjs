import assert from 'node:assert/strict';
import {withVideoProject} from './project.mjs';

await withVideoProject(async({browser:b,project})=>{
  const {click,wait,js,get,fill}=b;
  await click('#generate');
  await click('#dubToReview');
  await wait('!document.querySelector("#export").disabled && document.querySelector("#preview").readyState>=2');
  assert(await js('!!document.querySelector("#stepCapture")'),'预览播放器应提供截为步骤图');
  const draftId=await js('new URLSearchParams(location.search).get("v")');
  const path='/drafts/'+draftId+'/steps';
  const player='document.querySelector("#preview")';
  const seek=seconds=>js(`new Promise(ok=>{const v=${player};v.pause();v.addEventListener("seeked",()=>ok(true),{once:true});v.currentTime=${seconds}})`);
  const row=i=>'#stepRows > :nth-child('+i+') ';
  const count=n=>wait('document.querySelector("#stepRows").children.length==='+n);
  const save=async()=>{await click('#stepSave');await wait('document.querySelector("#stepSave").disabled && !document.querySelector("#stepRows").inert');};

  await seek(.997); // 24th zero-based frame is visible until 1.000s.
  await click('#stepCapture');await click('#stepNext');await click('#stepPrevious');await click('#stepAdd');
  await count(1);
  await fill(row(1)+'[data-field=title]','核对挡位');
  await fill(row(1)+'[data-field=description]','核对显示屏的数字。');
  await seek(2);await click('#stepCapture');await click('#stepAdd');await count(2);
  await click(row(2)+'[data-action=up]');
  await seek(1.28);await click('#stepCapture');await click(row(1)+'[data-action=replace]');
  await click(row(2)+'[data-action=jump]');
  await wait(player+'.paused && Math.abs('+player+'.currentTime-.96)<.001 && !'+player+'.seeking');
  await wait('Array.from(document.querySelectorAll("#stepRows img")).every(im=>im.complete && im.naturalWidth>0)');
  await save();
  const list=await get(path);
  assert.deepEqual(list.steps.map(s=>s.frame),[32,24]);
  assert.equal(list.steps[1].description,'核对显示屏的数字。');
  assert.equal(list.steps[1].title,'核对挡位');

  // Real concurrent saves in separate teacher sessions must leave the local edits recoverable.
  const put=await js(`import('/common.js').then(m=>m.api(${JSON.stringify(path)},'PUT',${JSON.stringify({previewJobId:list.previewJobId,revision:list.revision,steps:list.steps.map((s,i)=>i?s:{...s,title:'另一页已修改'})})}))`);
  await fill(row(1)+'[data-field=title]','本地待保存');await click('#stepSave');
  await wait('!document.querySelector("#stepReload").hidden');
  assert.equal(await js('document.querySelector("#stepRows [data-field=title]").value'),'本地待保存');
  await click('#stepReload');await wait('document.querySelector("#stepRows [data-field=title]").value==="另一页已修改"');
  await click(row(1)+'[data-action=delete]');await count(1);await save();
  assert((await get(path)).revision>put.revision);

  await click('#exportSteps');
  await wait('!document.querySelector("#stepPdfPreview").hidden && !document.querySelector("#downloadPanel").hidden',180000);
  const links=await js('["downloadFilm","stepPdfDownload","stepPdfPreview"].map(id=>document.getElementById(id).href)');
  assert.match(links[0],/\/api\/media\/exports\//);
  const paired=(await get(path)).document;
  const alternate=await js(`import('/common.js').then(m=>m.api(${JSON.stringify('/drafts/'+draftId+'/exports')},'POST',{profile:'1080p',showChapters:!${paired.showChapters}}))`);
  assert.notEqual(alternate.export.id,paired.exportId);
  await click('#vt-'+draftId);await count(1);
  await wait('!document.querySelector("#stepPdfPreview").hidden');
  assert.equal(new URL(await js('document.querySelector("#downloadFilm").href')).pathname,paired.videoUrl);
  const pdf=await js(`fetch(${JSON.stringify(links[1])}).then(async r=>[r.status,(await r.text()).slice(0,5)])`);
  assert.deepEqual(pdf,[200,'%PDF-']);
  assert.equal(new URL(links[1]).pathname,new URL(links[2]).pathname);

  const other=await js(`import('/common.js').then(async m=>{const copy=await m.api('/drafts/'+${JSON.stringify(draftId)}+'/revisions','POST',{action:'copy'});return (await m.api('/projects/'+${JSON.stringify(project.id)}+'/drafts','POST',{draftId:copy.draft.id})).draft.id})`);
  await click('#tab-source');await click('#tab-review');
  await click('#vt-'+other);await wait('document.querySelector("#stepRows").children.length===0 && !document.querySelector("#stepCapture").disabled');
  assert(await js('document.querySelector("#stepPdfPreview").hidden && document.querySelector("#exportSteps").disabled'));
  await click('#vt-'+draftId);await count(1);
  assert.equal(await js('document.querySelector("#stepRows [data-field=title]").value'),'核对挡位');
  await click('#stepLayout');await wait('document.querySelector("#stepLayoutDialog").open && document.querySelector("#stepSheets article img")');await click('#closeStepLayout');
  await click('#publish');
  await wait('!document.querySelector("#published").hidden');
  const published=await get('/projects/'+project.id);
  assert(published.publication.stepDocumentUrl);
  assert.equal(published.publication.exportId,paired.exportId);
  const stale=await js('fetch('+JSON.stringify('/api/exports/'+paired.exportId+'/publish')+',{method:"POST",headers:{"Content-Type":"application/json"},body:'+JSON.stringify(JSON.stringify({stepDocumentId:null,previewJobId:paired.previewJobId,stepRevision:paired.revision-1}))+'}).then(r=>r.status)');
  assert.equal(stale,409);
  assert.equal((await get('/projects/'+project.id)).publication.stepDocumentId,paired.id);
  const publishedPdf=await js('fetch('+JSON.stringify(published.publication.stepDocumentUrl)+').then(async r=>[r.status,(await r.text()).slice(0,5)])');
  assert.deepEqual(publishedPdf,[200,'%PDF-']);
  await click('#tab-review');await click('#vt-'+draftId);await count(1);
  await click(row(1)+'[data-action=delete]');await count(0);await save();
  await wait('document.querySelector("#publish").textContent.includes("更新") && !document.querySelector("#publish").disabled');
  await click('#publish');await wait('!document.querySelector("#published").hidden');
  assert.equal((await get('/projects/'+project.id)).publication.stepDocumentUrl,undefined);
  const outdated=await js('fetch('+JSON.stringify(published.publication.stepDocumentUrl)+').then(r=>r.status)');
  assert.equal(outdated,404);
  assert.deepEqual(b.errors,[]);
  console.log('Edge 已核对选帧、回跳、替换、排序、冲突保护、版本隔离与 PDF/视频分开下载。');
});
