import {lanDeployment, readSession} from './accounts.mjs';
import QRCode from 'qrcode';
import {networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {need} from './state.mjs';
import {mp4Filename} from '../web/video-files.mjs';
import {publishedStepDocument} from './step-documents.mjs';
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
  const m=/^\/watch\/(watch_[a-f0-9-]+)(\/(?:video\.mp4|steps\.pdf))?$/.exec(path);
  const state=store.read(),p=m&&Object.values(state.projects).find(p=>p.watchToken===m[1]&&!p.deletedAt&&p.publication);
  if(!p){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});return res.end('这条视频尚未发布或已下架。');}
  const account=readSession(req,state);
  if(!account){
    if(m[2]){res.writeHead(401,{'Cache-Control':'no-store'});return res.end('请先登录。');}
    res.writeHead(303,{Location:'/login?next='+encodeURIComponent(path),'Cache-Control':'no-store'});return res.end();
  }
  const doc=publishedStepDocument(state,p,dir);
  const expected=new URL(req.url??path,'http://localhost').searchParams.get('export');
  if(m[2]&&expected)need(expected===p.publication.exportId,409,'publication_changed','发布版本已更新，请刷新观看页。');
  if(m[2]==='/steps.pdf'){
    need(doc,404,'document','此发布版本没有步骤 PDF。');
    return stream(req,res,join(dir,'media',doc.id+'.pdf'),'application/pdf',{name:p.name+'-V'+doc.version+'-步骤.pdf',download:true});
  }
  if(m[2]==='/video.mp4'){
    const exp=state.exports[p.publication.exportId],job=exp&&state.jobs[exp.jobId];
    need(job?.fileName,404,'media_not_ready','正式文件尚不可读。');
    return stream(req,res,join(dir,'media',job.fileName),'video/mp4',{name:mp4Filename(p.name)});
  }
  const name=p.name.replace(/[&<>"]/g,k=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[k]));
  const published=encodeURIComponent(p.publication.exportId);
  const version=state.drafts?.[p.publication.draftId]?.version;
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  res.end(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${name}</title><link rel="stylesheet" href="/interaction.css">
    <style>:root{color-scheme:dark}body{margin:0 auto;max-width:900px;background:#191919;color:#eee;font:16px system-ui;padding:16px}h1{font-size:22px}h1 small{font-size:15px;color:#bbb}video{width:100%;max-height:80vh;background:#000}button{font:inherit;padding:.4em .8em}a{color:#b4d6ff}footer{border-top:1px solid #555;padding-top:1em}</style></head><body>
    <h1>${name}${version?' <small>V'+Number(version)+'</small>':''}</h1>
    <video controls playsinline preload="metadata" src="${path}/video.mp4?export=${published}"></video>
    ${doc?'<p><a href="'+path+'/steps.pdf?export='+published+'" download>下载步骤 PDF</a></p>':''}
    <div data-scan-interaction data-watch="${m[1]}" data-export="${published}"></div>
    <footer><details class="watch-history" id="scan-history"><summary>我的浏览记录</summary><div data-history-list></div></details>
    <p><button id="logout">退出登录</button> <span id="status" role="status"></span></p></footer>
    <script type="module" src="/interaction.js"></script>
    <script>document.querySelector("#logout").onclick=async function(){this.disabled=true;try{const r=await fetch("/api/session",{method:"DELETE"});if(!r.ok && r.status!==401)throw Error();location.replace("/login?next="+encodeURIComponent(location.pathname));}catch{this.disabled=false;document.querySelector("#status").textContent="退出失败，请重试。";}}</script></body></html>`);
}
