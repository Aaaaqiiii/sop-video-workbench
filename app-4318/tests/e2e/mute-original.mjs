import assert from 'node:assert/strict';
import {join} from 'node:path';
import {ffmpeg} from '../../server/media.mjs';
import {withVideoProject} from './project.mjs';

await withVideoProject(async ({browser,project,url,temp,binary})=>{
  const {click,fill,wait,js,files,goto,get}=browser;
  await click('#addNote');await fill('#kind','slow');await fill('#startMs',1);await fill('#endMs',3);
  await fill('#speed',2);await click('#muteSegmentOriginal');await click('#saveNote');
  await wait('document.querySelector("#editorCard").hidden');
  await goto(url);await click('#notes [data-open]');
  assert(await js('document.querySelector("#muteSegmentOriginal").checked'));
  await click('#effectPreview');
  await wait('document.querySelector("#sourceVideo").playbackRate===2 && document.querySelector("#sourceVideo").volume===0');
  await wait('document.querySelector("#sourceVideo").currentTime>=3 && document.querySelector("#sourceVideo").volume>0');
  await click('#discard');await click('#tab-dubbing');
  const voice=join(temp,'讲解.wav');
  await ffmpeg(binary,['-f','lavfi','-i','sine=frequency=960:duration=0.35',voice]);
  await wait('document.querySelector("#dubVideo").readyState>=2 && !document.querySelector("#dubFile").disabled');
  await files('#dubFile',voice);await click('[data-sound]');await click('[name=dubMode][value=over]');
  await fill('#dubSeek','1.2');await click('#dubInsert');await wait('document.querySelector("#dubTrack [data-voice]")');
  await click('#tab-source');

  // Read both encoded mixes. The original is 440 Hz and the inserted voice is 960 Hz.
  async function checkMix(selector,globalMute){
    const mediaId=await js('document.querySelector('+JSON.stringify(selector)+').href.split("/").pop()');
    const {stdout}=await ffmpeg(binary,['-loglevel','error','-i',join(temp,'media',mediaId+'.mp4'),
      '-vn','-ac','1','-ar','8000','-f','f32le','-'],{encoding:'buffer'});
    const tone=(at,hz)=>{
      let re=0,im=0;
      for(let n=0;n<400;n++){
        const sample=stdout.readFloatLE(4*(Math.round(at*8000)+n)),phase=2*Math.PI*hz*n/8000;
        re+=sample*Math.cos(phase);im+=sample*Math.sin(phase);
      }
      return 2*Math.hypot(re,im)/400;
    };
    for(const at of [.4,1.08,1.34,1.8,2.4]){
      const original=tone(at,440),voice=tone(at,960);
      const originalOn=!globalMute && (at<1 || at>2),voiceOn=at===1.34;
      assert(originalOn?original>.03:original<.003,selector+' original at '+at+': '+original);
      assert(voiceOn?voice>.03:voice<.003,selector+' voice at '+at+': '+voice);
    }
  }
  for(const globalMute of [false,true]){
    if(globalMute)await click('#muteVideoOriginal');
    await click('#generate');await click('#dubToReview');await wait('document.querySelector("#previewLink").hasAttribute("href") && !document.querySelector("#review").hidden && !document.querySelector("#export").disabled');
    await checkMix('#previewLink',globalMute);
    await click('#export');await wait('!document.querySelector("#downloadPanel").hidden');
    await checkMix('#exportLink',globalMute);
    await click('#tab-source');
  }
  await goto(url);
  assert(await js('document.querySelector("#muteVideoOriginal").checked'));
  await click('#muteVideoOriginal');await wait('!document.querySelector("#muteVideoOriginal").disabled');
  assert.equal((await get('/projects/'+project.id+'/workspace')).muteOriginal,false);
  await click('#notes [data-open]');assert(await js('document.querySelector("#muteSegmentOriginal").checked'));
  assert.deepEqual(browser.errors,[]);
  console.log('片段和整片的原声开关、刷新、配音保留、草稿与 MP4 实际音轨均通过。');
},{withAudio:true});
