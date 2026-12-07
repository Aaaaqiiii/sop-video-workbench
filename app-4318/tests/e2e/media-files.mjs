import assert from 'node:assert/strict';
import {join} from 'node:path';
import {ffmpeg} from '../../server/media.mjs';
import {withVideoProject} from './project.mjs';

await withVideoProject(async ({browser,project,temp,binary}) => {
  const {js,wait,click,files,fill,get}=browser;
  const projectPath='/projects/'+project.id;
  const openMaterials=()=>js('document.querySelector("#materials").open=true');
  const add=async(file,n)=>{
    await files('#file',file);await click('#upload');
    await wait('document.querySelectorAll("#clipRows .clip-row").length==='+n,20000);
  };
  const make=async(name,codec,size)=>{
    const file=join(temp,name);
    await ffmpeg(binary,['-f','lavfi','-i','testsrc2=s='+size+':r=25','-t','0.6','-c:v',codec,'-pix_fmt','yuv420p',file]);
    return file;
  };
  await openMaterials();await click('#clipRows [data-remove]');
  const portrait=await make('竖拍.mp4','libx264','90x160');
  await add(portrait,1);await click('#assemble');
  await wait('document.querySelector("#sourceVideo").videoWidth===90 && document.querySelector("#sourceVideo").videoHeight===160');
  await openMaterials();
  const rotated=join(temp,'旋转标记.mov');
  await ffmpeg(binary,['-display_rotation','90','-i',portrait,'-c','copy',rotated]);
  await add(rotated,2);
  for(const [i,[file,codec]] of [['横屏.mkv','libx264'],['横屏.webm','libvpx-vp9'],['横屏.avi','mpeg4'],['横屏.m4v','libx264']].entries()){
    await add(await make(file,codec,'160x90'),i+3);
  }
  assert(await js('!document.querySelector("#mixedClipHint").hidden'));
  const workspace=await get(projectPath+'/workspace');
  const landscape=workspace.videos.find(a=>a.filename==='旋转标记.mov');
  assert.deepEqual([landscape.width,landscape.height],[160,90]);
  await click('#assemble');
  await wait('document.querySelector("#sourceVideo").videoWidth===160 && document.querySelector("#sourceVideo").videoHeight===90',30000);
  assert.equal((await get(projectPath)).source.clips.length,6);
  await click('#generate');await click('#dubToReview');await wait('!document.querySelector("#review").hidden && !document.querySelector("#export").disabled',60000);
  await click('#export');await wait('!document.querySelector("#downloadPanel").hidden',60000);
  assert.equal(await js('document.querySelector("#downloadFilm").download'),project.name+'.mp4');
  assert(!/\b[jde]_[0-9a-f-]{8}/.test(await js('document.querySelector("#notice").textContent')));
  await fill('#exportName','我的横版培训片');
  const inspect=(selector,range)=>js('(async()=>{const r=await fetch(document.querySelector('+JSON.stringify(selector)+').href,'+
    (range?'{headers:{Range:"bytes=0-15"}}':'{method:"HEAD"}')+');return [r.status,decodeURIComponent(r.headers.get("Content-Disposition"))];})()');
  const [status,download]=await inspect('#downloadFilm',true);
  assert.equal(status,206);assert(download.startsWith('attachment;')&&download.includes('我的横版培训片.mp4'));
  const [inlineStatus,inline]=await inspect('#exportLink',false);
  assert.equal(inlineStatus,200);assert(inline.startsWith('inline;')&&inline.includes(project.name+'.mp4'));
  assert.deepEqual(browser.errors,[]);
  console.log('六种容器均已实际导入。单竖屏、带旋转信息的横屏、混合拼接、项目名和自定义下载名已通过。');
});