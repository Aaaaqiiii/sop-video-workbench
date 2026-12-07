import {lanDeployment, readSession} from './accounts.mjs';
import QRCode from 'qrcode';
import {networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {need} from './state.mjs';
import {mp4Filename} from '../web/video-files.mjs';
export async function shareInfo(token,port){
  const ips=Object.values(networkInterfaces()).flat().filter(n=>n.family==='IPv4'&&!n.internal&&!n.address.startsWith('169.254.'));
  const ip=ips.find(n=>n.address.startsWith('192.168.'))??ips[0];
  const selected = lanDeployment && process.env.SOP_LISTEN_HOST;
  const host = selected && !['0.0.0.0','::'].includes(selected) ? selected : (ip?.address || '127.0.0.1');
  const scheme = lanDeployment && process.env.SOP_TLS_PFX ? 'https://' : 'http://';
  const base=process.env.SOP_PUBLIC_URL || scheme + (host.includes(':') ? '[' + host + ']' : host) + ':' + port;
  const url=new URL('/watch/'+token,base).href;
  return {url,qr:await QRCode.toDataURL(url,{width:384,margin:4,errorCorrectionLevel:'M'}),svg:await QRCode.toString(url,{type:'svg',margin:4})};
}
export function serveWatch(req,res,path,store,dir,stream){
  need(['GET','HEAD'].includes(req.method),405,'method','仅支持观看');
  const m=/^\/watch\/(watch_[a-f0-9-]+)(\/video\.mp4)?$/.exec(path);
  const state=store.read(),p=m&&Object.values(state.projects).find(p=>p.watchToken===m[1]&&!p.deletedAt&&p.publication);
  if(!p){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});return res.end('这条视频尚未发布或已下架。');}
  const account=readSession(req,state);
  if(!account){
    if(m[2]){res.writeHead(401,{'Cache-Control':'no-store'});return res.end('请先登录。');}
    res.writeHead(303,{Location:'/login?next='+encodeURIComponent(path),'Cache-Control':'no-store'});return res.end();
  }
  if(m[2]){const exp=state.exports[p.publication.exportId],job=state.jobs[exp.jobId];return stream(req,res,join(dir,'media',job.fileName),'video/mp4',{name:mp4Filename(p.name)});}
  const name=p.name.replace(/[&<>"]/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[k]));
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+name+'</title><style>body{margin:0 auto;max-width:900px;background:#191919;color:#eee;font:16px system-ui;padding:16px}h1{font-size:22px}video{width:100%;max-height:80vh;background:#000}button{font:inherit;padding:.4em .8em}</style><h1>'+name+'</h1><video controls playsinline preload="metadata" src="'+path+'/video.mp4"></video><p><button id="logout">退出登录</button> <span id="status" role="status"></span></p><script>document.querySelector("#logout").onclick=async function(){this.disabled=true;try{const r=await fetch("/api/session",{method:"DELETE"});if(!r.ok && r.status!==401)throw Error();location.replace("/login?next="+encodeURIComponent(location.pathname));}catch{this.disabled=false;document.querySelector("#status").textContent="退出失败，请重试。";}}</script></html>');
}
