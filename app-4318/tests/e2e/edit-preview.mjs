import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {open,rename,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {ffmpeg,probe} from '../../server/media.mjs';
import {maxVideoBytes} from '../../web/video-files.mjs';
import {withVideoProject} from './project.mjs';

// The optional large fixture exercises all browser upload chunks without encoding hours of video.
async function padMp4(path) {
  const handle=await open(path,'r+');
  try {
    const {size}=await handle.stat(), header=Buffer.alloc(8);
    header.writeUInt32BE(maxVideoBytes-size); header.write('free',4);
    await handle.write(header,0,8,size); await handle.truncate(maxVideoBytes);
  } finally { await handle.close(); }
}

async function fineDetail(binary,file) {
  const {stdout}=await ffmpeg(binary,['-loglevel','error','-ss','0.3','-i',file,'-frames:v','1',
    '-vf','crop=128:2:(iw-128)/2:(ih-2)/2,format=gray','-f','rawvideo','-'],{encoding:'buffer'});
  let sum=0;
  for(let i=1;i<128;i++) sum+=Math.abs(stdout[i]-stdout[i-1]);
  return Math.round(sum/127);
}

await withVideoProject(async ({browser,project,temp,binary,video})=>{
  const {js,files,click,wait}=browser;
  const db=new DatabaseSync(join(temp,'sop.sqlite'),{readOnly:true});
  const state=()=>JSON.parse(db.prepare('SELECT json FROM demo_state WHERE id=1').get().json);
  try {
    const file=join(temp,'水平细纹.mp4');
    await ffmpeg(binary,['-loglevel','error','-f','lavfi','-i',
      "nullsrc=s=1920x1080:r=30,geq=lum='if(mod(X,2),220,32)':cb=128:cr=128",'-f','lavfi','-i','sine=f=440',
      '-t','1.2','-threads','4','-c:v','libx264','-preset','ultrafast','-crf','12','-c:a','aac',file]);
    if(process.env.SOP_TEST_3GB==='1') await padMp4(file);
    const size=(await stat(file)).size;
    const over=await js(`fetch('/api/projects/${project.id}/uploads',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'video',filename:'over.mp4',byteLength:${maxVideoBytes+1}})}).then(async r=>[r.status,(await r.json()).error.code])`);
    assert.deepEqual(over,[422,'video_too_large']);
    const openMaterials=()=>js('document.querySelector("#materials").open=true');
    const add=async(path,count)=>{
      await files('#file',path);await click('#upload');
      await wait('document.querySelectorAll("#clipRows .clip-row").length==='+count,240000);
    };
    const waitVideo=id=>wait(`document.querySelector("#${id}").videoWidth===1280 && document.querySelector("#${id}").videoHeight===720`);
    await openMaterials();await click('#clipRows [data-remove]');await add(file,1);
    await click('#assemble');await waitVideo('sourceVideo');
    await click('#tab-dubbing');await waitVideo('dubVideo');await click('#tab-source');

    for(const multi of [false,true]) {
      if(multi){
        const oldSrc=await js('document.querySelector("#sourceVideo").currentSrc');
        await openMaterials();await add(video,2);await click('#assemble');
        await wait('document.querySelector("#sourceVideo").currentSrc && document.querySelector("#sourceVideo").currentSrc!== '+JSON.stringify(oldSrc));
        await waitVideo('sourceVideo');
      }
      const snapshot=state(),src=snapshot.assets[snapshot.projects[project.id].sourceId];
      assert.equal(src.clips.length,multi?2:1);
      const hd=snapshot.assets[src.clips[0].assetId], original=join(temp,'uploads',hd.storageName);
      const master=join(temp,'uploads',src.storageName);
      const preview=join(temp,'media','edit720-v1-'+src.sha256+'.mp4');
      assert.equal(hd.byteLength,size);
      if(multi) assert(!existsSync(master),'开始编辑时就生成了高清合片');
      const low=await probe(binary,preview);
      assert.deepEqual([low.width,low.height,low.hasAudio],[1280,720,true]);
      assert.equal(low.durationMs,src.durationMs);
      assert.deepEqual(low.framePtsMs,src.framePtsMs);

      // A draft must still work when only the editing copy is available.
      await rename(original,original+'.offline');
      try{
        await click('#generate');await click('#dubToReview');
        await wait('!document.querySelector("#review").hidden && !document.querySelector("#export").disabled');
        const records=state();
        const draft=Object.values(records.jobs).find(j=>j.kind==='draft' && j.status==='succeeded' && records.drafts[j.draftId].assetId===src.id);
        assert(draft);
        const draftMedia=await probe(binary,join(temp,'media',draft.fileName));
        assert.deepEqual([draftMedia.width,draftMedia.height],[1280,720]);
      }finally{await rename(original+'.offline',original);}
      if(multi)assert(!existsSync(master));
      await click('#export');await wait('!document.querySelector("#downloadPanel").hidden');
      const records=state(),job=Object.values(records.jobs).find(j=>j.kind==='export' && j.status==='succeeded' && records.drafts[j.draftId].assetId===src.id);
      assert(job);
      const output=join(temp,'media',job.fileName),full=await probe(binary,output);
      const contrast=await fineDetail(binary,output),lowContrast=await fineDetail(binary,preview);
      assert.deepEqual([full.width,full.height,full.hasAudio],[1920,1080,true]);
      assert(contrast>150 && lowContrast<40,'细纹对比度 '+JSON.stringify({contrast,lowContrast}));
      assert.equal(full.durationMs,job.plan.durationMs);
      console.log(JSON.stringify({clips:src.clips.length,uploadBytes:size,preview:[low.width,low.height],export:[full.width,full.height],fineDetail:{preview:lowContrast,export:contrast},outputMs:full.durationMs}));
      if(!multi) await click('#tab-source');
    }
    assert.deepEqual(browser.errors,[]);
  } finally {db.close();}
});
