import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,readdir,realpath,rm,stat,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {networkInterfaces,tmpdir} from 'node:os';
import {basename,dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {ffmpeg,ffmpegPath} from '../../server/media.mjs';
import {openBrowser} from './browser.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const ip=process.env.SOP_TEST_LAN_IP || Object.values(networkInterfaces()).flat().find(n=>
  n.family==='IPv4' && !n.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address))?.address;
assert(ip,'需要一块局域网网卡。可通过 SOP_TEST_LAN_IP 选择其 IPv4 地址。');
const socket=createServer();
await new Promise((ok,fail)=>socket.once('error',fail).listen(0,ip,ok));
const port=socket.address().port;
await new Promise(ok=>socket.close(ok));
const base='http://'+ip+':'+port,local='http://127.0.0.1:'+port;
const temp=await mkdtemp(join(tmpdir(),'sop-lan-mic-'));
const server=spawn(process.execPath,['server/index.mjs'],{cwd:root,windowsHide:true,stdio:['ignore','pipe','inherit'],
  env:{...process.env,SOP_LAN_DEPLOYMENT:'1',SOP_PORT:String(port),SOP_LISTEN_HOST:ip,SOP_DATA_DIR:temp,SOP_PUBLIC_URL:base,SOP_TLS_PFX:'',SOP_TLS_PASSPHRASE:''}});
const exited=once(server,'exit');
let browser;
async function downloadFile(matches){
  for(let i=0;i<80;i++){
    const file=(await readdir(temp)).find(matches);
    if(file && (await stat(join(temp,file))).size>0)return join(temp,file);
    await delay(150);
  }
  throw Error('浏览器未完成下载。');
}
try{
  await Promise.race([once(server.stdout,'data'),exited.then(()=>{throw Error('局域网测试服务启动失败');})]);
  const password=randomBytes(18).toString('hex');
  const admin=await fetch(local+'/api/accounts/bootstrap',{method:'POST',headers:{Origin:local,'Content-Type':'application/json'},
    body:JSON.stringify({username:'test-admin',displayName:'测试管理员',password:randomBytes(18).toString('hex')})});
  assert.equal(admin.status,201,await admin.text());
  const teacher=await fetch(local+'/api/accounts',{method:'POST',headers:{Origin:local,'Content-Type':'application/json',Cookie:admin.headers.get('set-cookie').split(';')[0]},
    body:JSON.stringify({username:'mic-teacher',displayName:'配音老师',role:'teacher',password})});
  assert.equal(teacher.status,201,await teacher.text());
  const binary=ffmpegPath(root),wav=join(temp,'microphone.wav'),video=join(temp,'source.mp4');
  await ffmpeg(binary,['-f','lavfi','-i','sine=frequency=600','-t','3','-ar','48000',wav]);
  await ffmpeg(binary,['-f','lavfi','-i','testsrc2=s=160x120:r=25','-t','4','-c:v','libx264','-pix_fmt','yuv420p',video]);
  browser=await openBrowser({base,output:temp,wav});
  const {goto,wait,fill,click,files,js,send}=browser;
  await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:temp});
  await goto(base+'/login');
  await fill('#username','mic-teacher');await fill('#password',password);await click('#submit');
  await wait('!document.querySelector("#home").hidden');
  assert.deepEqual(await js('[isSecureContext,typeof navigator.mediaDevices?.getUserMedia,typeof crypto.randomUUID]'),[false,'undefined','undefined']);
  const project=await js('import("/common.js").then(m=>m.api("/projects","POST",{name:"局域网录音测试"}))');
  await goto(base+'/?p='+project.id+'&tab=source');
  await wait('!document.querySelector("#source").hidden');
  await js('document.querySelector("#materials").open=true');
  await files('#file',video);await click('#upload');
  await wait('document.querySelector("#clipRows .clip-row")');await click('#assemble');
  await wait('!document.querySelector("#stepCards").hidden');
  await click('#newCardPage');
  const duration='#cardPages [name=duration]';
  await fill(duration,'0');
  assert(await js(`(()=>{
    const n=document.querySelector('${duration}');n.checkValidity();
    return !!document.getElementById(n.getAttribute('aria-describedby'))?.textContent;
  })()`));
  await fill(duration,'1');
  assert.equal(await js('document.querySelector("#cardPages [name=duration]").hasAttribute("aria-invalid")'),false);
  await click('#cardPages [name=enabled]');await click('#saveCard');
  await wait('document.querySelector("#cardStatus").textContent==="已保存"');
  await click('#generate');await wait('!document.querySelector("#dubbing").hidden && !document.querySelector("#dubFile").disabled');
  assert(await js('document.querySelector("#dubRecord").hidden && !document.querySelector("#dubOffline").hidden'));
  const draftUrl=await js('location.href');
  await click('#dubRecorderDownload');
  const recorderFile=await downloadFile(name=>name.endsWith('.html'));
  await goto(pathToFileURL(recorderFile).href);
  assert(await js('isSecureContext && !!navigator.mediaDevices.getUserMedia'));
  await click('#record');await wait('document.querySelector("#record").textContent==="结束录音"');
  await wait('document.querySelector("#elapsed").value==="00:01"');await click('#record');
  await wait('!document.querySelector("#result").hidden && document.querySelector("#preview").readyState>=2');
  await js('document.querySelector("#preview").play()');await wait('document.querySelector("#preview").currentTime>0');
  await click('#save');
  const audio=await downloadFile(name=>/\.(webm|m4a|ogg)$/.test(name));
  await goto(draftUrl);await wait('!document.querySelector("#dubFile").disabled && !document.querySelector("#dubbing").hidden');
  const invalid=join(temp,'invalid.wav');await writeFile(invalid,'invalid audio');
  await files('#dubFile',invalid);
  await wait('document.querySelector("#dubStatus").textContent.includes("请选择有效的录音") && !document.querySelector("#dubFile").disabled');
  await files('#dubFile',audio);await wait('document.querySelector("#dubLibrary [data-sound]")');
  await click('#dubLibrary [data-sound]');await fill('#dubSeek','0.7');await click('#dubInsert');
  await wait('document.querySelector("#dubTrack [data-voice]") && !document.querySelector("#dubFile").disabled');
  const draft=await js('import("/common.js").then(m=>m.api("/drafts/"+new URLSearchParams(location.search).get("v")+"/dubbing"))');
  assert.equal(draft.voices.length,1);
  assert(Math.abs(draft.voices[0].startMs-700)<=25 && draft.voices[0].durationMs>=900);
  assert.deepEqual(browser.errors,[]);
  console.log('通过：局域网 HTTP 教师登录、原片上传、材料页表单校验与保存、下载本地录音页、file:// 麦克风录音试听、无效音频恢复及 0.7 秒处插入配音。');
}finally{
  if(browser)await browser.close();
  if(server.exitCode===null)server.kill();
  await exited;
  const target=await realpath(temp);
  assert.equal(dirname(target),await realpath(tmpdir()));
  assert(basename(target).startsWith('sop-lan-mic-'));
  await rm(target,{recursive:true,force:true,maxRetries:3,retryDelay:200});
}
