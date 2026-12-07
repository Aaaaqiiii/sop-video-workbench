import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';

export async function openBrowser({base,wav,output,onEvent}){
  const profile=await mkdtemp(join(tmpdir(),'sop-edge-'));
  const edge=process.env.SOP_EDGE || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const child=spawn(edge,['--headless=new','--no-first-run','--disable-gpu','--disable-renderer-backgrounding','--disable-background-timer-throttling','--disable-extensions','--disable-sync','--disable-background-networking','--disable-features=msEdgeFirstRunExperience','--remote-debugging-port=0','--user-data-dir='+profile,'--autoplay-policy=no-user-gesture-required','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--use-file-for-fake-audio-capture='+wav,'about:blank'],{windowsHide:true,stdio:'ignore'});
  let endpoint;
  for(let n=0;n<150 && !endpoint;n++){
    try{endpoint='http://127.0.0.1:'+Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);}catch{await sleep(100);}
  }
  assert(endpoint,'Edge 调试端口未就绪');
  const pages=await (await fetch(endpoint+'/json/list')).json();
  const socket=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
  await new Promise((ok,fail)=>{socket.onopen=ok;socket.onerror=fail;});
  let sequence=0;const pending=new Map(),requests=[],errors=[];
  socket.onmessage=e=>{
    const m=JSON.parse(e.data);
    if(m.id){const p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}}
    if(m.method==='Network.responseReceived' && m.params.response.url.startsWith(base+'/api/')) requests.push({url:m.params.response.url.slice(base.length),status:m.params.response.status});
    if(m.method==='Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if(m.method==='Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog',{accept:true}).catch(()=>{});
    if(m.method && onEvent)Promise.resolve(onEvent(m.method,m.params,send)).catch(e=>errors.push(e.message));
  };
  function send(method,params={}){return new Promise((resolve,reject)=>{
    const id=++sequence;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('浏览器响应超时 '+method));},method==='Browser.close'?3000:30000);
    pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
  });}
  async function js(expression){
    const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  const sel=s=>'document.querySelector('+JSON.stringify(s)+')';
  async function wait(expression,timeout=60000){
    const end=Date.now()+timeout;
    while(Date.now()<end){try{const v=await js(expression);if(v)return v;}catch{}await sleep(120);}
    const note=await js('document.querySelector("#notice")?.textContent');
    throw Error('等待超时 '+expression+' · '+note+' · '+errors.slice(-2).join(' '));
  }
  async function click(s){
    await wait(sel(s)+' && '+sel(s)+'.getClientRects().length && !'+sel(s)+'.disabled');
    await js(sel(s)+'.click()');
  }
  async function fill(s,value){await js('(()=>{const n='+sel(s)+'; n.value='+JSON.stringify(String(value))+'; n.dispatchEvent(new Event("input",{bubbles:true}));n.dispatchEvent(new Event("change",{bubbles:true}));})()');}
  async function files(s,f){
    const {root}=await send('DOM.getDocument');
    const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector:s});
    await send('DOM.setFileInputFiles',{nodeId,files:[resolve(f)]});
  }
  async function screenshot(name){
    const {data}=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    await writeFile(join(output,name+'.png'),Buffer.from(data,'base64'));
  }
  async function get(path){return js('fetch('+JSON.stringify('/api'+path)+').then(r=>r.json())');}
  async function goto(url){await send('Page.navigate',{url});await wait('document.readyState==="complete" && location.href==='+JSON.stringify(url));}
  await Promise.all([send('Runtime.enable'),send('Network.enable'),send('Page.enable')]);
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1024,deviceScaleFactor:1,mobile:false});
  return {js,send,wait,click,fill,files,screenshot,get,goto,requests,errors,sel,
    close:async()=>{await send('Browser.close').catch(()=>{});socket.close();if(child.exitCode===null) await Promise.race([new Promise(ok=>child.once('exit',ok)),sleep(2500)]);if(child.exitCode===null)child.kill();await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200}).catch(()=>{});}
  };
}
export function speechFile(target){
  const command="Add-Type -AssemblyName System.Speech; $v=[System.Speech.Synthesis.SpeechSynthesizer]::new(); try { $v.SelectVoice('Microsoft Huihui Desktop'); $v.SetOutputToWaveFile($env:SOP_E2E_WAV); $v.Speak('看丝杠右端的支撑座'); $v.SetOutputToNull() } finally { $v.Dispose() }";
  execFileSync('powershell.exe',['-NoProfile','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{env:{...process.env,SOP_E2E_WAV:target},windowsHide:true});
}
