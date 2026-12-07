import assert from 'node:assert/strict';
import {withVideoProject} from './project.mjs';

await withVideoProject(async ({browser,url})=>{
  const {js,wait,click,fill,send,goto}=browser;
  const rect=selector=>js('document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect().toJSON()');
  async function drag(x,y,dx,dy){
    const mouse=(type,x,y,pressed)=>send('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:pressed?1:0,clickCount:1});
    await mouse('mousePressed',x,y,true);
    await mouse('mouseMoved',x+dx,y+dy,true);
    await mouse('mouseReleased',x+dx,y+dy,false);
  }
  await wait('document.querySelector("#sourceVideo").readyState>=2');
  await click('#addNote');await fill('#kind','pause');await click('#magnify');await click('#draw');
  await js('document.querySelector("#stage").scrollIntoView({block:"center"})');
  const frame=await rect('#surface');
  await drag(frame.x+.65*frame.width,frame.y+.58*frame.height,.20*frame.width,.20*frame.height);
  await wait('!document.querySelector("#insetHandle").hidden');
  for(const corner of ['nw','ne','sw','se']){
    const before=await rect('#insetHandle'),grip=await rect('[data-corner="'+corner+'"]');
    const west=corner.endsWith('w'),north=corner.startsWith('n');
    await drag(grip.x+grip.width/2,grip.y+grip.height/2,(west?1:-1)*before.width*.13,(north?1:-1)*before.height*.13);
    const after=await rect('#insetHandle');
    assert(after.width<before.width*.92 && after.height<before.height*.92,corner+' should shrink');
    assert(Math.abs(west?after.right-before.right:after.left-before.left)<2,corner+' horizontal anchor');
    assert(Math.abs(north?after.bottom-before.bottom:after.top-before.top)<2,corner+' vertical anchor');
  }
  const small=await rect('#insetHandle');
  await drag(small.right,small.bottom,small.width*.25,small.height*.25);
  const enlarged=await rect('#insetHandle');
  assert(enlarged.width>small.width*1.15);
  await drag(enlarged.x+enlarged.width/2,enlarged.y+enlarged.height/2,30,25);
  const moved=await rect('#insetHandle');
  assert.equal(moved.width,enlarged.width);assert(Math.abs(moved.x-enlarged.x-30)<2);
  const layout=()=>js(`(()=>{
    const f=document.querySelector('#surface').getBoundingClientRect(),r=document.querySelector('#insetHandle').getBoundingClientRect();
    return [(r.x-f.x)/f.width,(r.y-f.y)/f.height,r.width/f.width,r.height/f.height];
  })()`);
  const expected=await layout();
  await click('#saveNote');await wait('document.querySelector("#editorCard").hidden');
  await goto(url);await click('#notes [data-open]');await wait('!document.querySelector("#insetHandle").hidden');
  const restored=await layout();restored.forEach((n,i)=>assert(Math.abs(n-expected[i])<.002));
  await click('#discard');await click('#generate');await click('#dubToReview');await wait('document.querySelector("#previewLink").hasAttribute("href") && !document.querySelector("#export").disabled && !document.querySelector("#review").hidden');
  await click('#export');await wait('!document.querySelector("#downloadPanel").hidden');
  // Sample the actual circular rim at the editor's saved coordinates.
  const matches=await js(`(async()=>{
    const video=document.createElement('video');video.src=document.querySelector('#exportLink').href;
    await new Promise((ok,fail)=>{video.onloadedmetadata=ok;video.onerror=fail;});
    await new Promise(ok=>{video.onseeked=ok;video.currentTime=.5;});
    const canvas=document.createElement('canvas'),w=canvas.width=video.videoWidth,h=canvas.height=video.videoHeight;
    const ctx=canvas.getContext('2d');ctx.drawImage(video,0,0);
    const pixels=ctx.getImageData(0,0,w,h).data,[x,y,rw,rh]=${JSON.stringify(expected)}.map((n,i)=>n*(i%2?h:w));
    const beige=(px,py)=>{
      const i=(Math.round(py)*w+Math.round(px))*4;
      return Math.abs(pixels[i]-241)+Math.abs(pixels[i+1]-234)+Math.abs(pixels[i+2]-219)<48;
    };
    // The editor rounds to even source pixels; this fixture is scaled up from 160 by 120.
    const source=document.querySelector('#sourceVideo');
    const tolerance=Math.ceil(Math.max(w/source.videoWidth,h/source.videoHeight))+2;
    return Array.from({length:12},(_,j)=>{
      const a=(j+.5)*Math.PI/6;
      for(let d=-tolerance;d<=tolerance;d++){
        if(beige(x+rw/2+(rw/2+d)*Math.cos(a),y+rh/2+(rh/2+d)*Math.sin(a)))return true;
      }
      return false;
    });
  })()`);
  assert(matches.filter(Boolean).length>=11,'MP4 circle border: '+matches);
  assert.deepEqual(browser.errors,[]);
  console.log('四角等比调整、移动、保存后重开及导出 MP4 圆形边缘位置均通过。');
});
