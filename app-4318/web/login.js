try {
  if(localStorage.getItem('sop-mayi-theme')==='light')document.documentElement.dataset.theme='light';
} catch { /* 存储不可用时沿用默认深色。 */ }
const $=id=>document.getElementById(id),q=new URLSearchParams(location.search);
const intended=q.get('next')??'/';
const next=/^\/watch\/watch_[a-f0-9-]+$/.test(intended) || /^\/(?:\?[^#]*)?$/.test(intended) || intended==='/account' ? intended : '/';
let setup=false;
async function start(){
  const status=await fetch('/api/auth/status',{cache:'no-store'});
  if(!status.ok)throw Error('登录服务暂时不可用，请稍后刷新。');
  const data=await status.json();setup=data.setupRequired;
  if(!setup && (q.get('from')==='4318' || next.startsWith('/watch/'))){
    const session=await fetch('/api/session',{cache:'no-store'});
    if(session.ok){location.replace(next);return;}
  }
  if(setup && !data.local){$('hint').textContent='请先由负责人在服务器本机设置首个超级管理员。';return;}
  if(setup){
    $('title').textContent='设置首个超级管理员';$('hint').textContent='用这个账号管理教学者和观看者。';
    $('nameField').hidden=$('repeatField').hidden=false;$('displayName').required=$('repeat').required=true;
    $('password').autocomplete='new-password';$('password').minLength=8;$('password').placeholder='至少 8 个字符';$('submit').textContent='创建并进入工作台';
  }else if(next.startsWith('/watch/')){$('title').textContent='登录后观看';$('hint').textContent='登录后会自动打开刚才扫码的视频。';}
  if(!setup){
    $('rememberField').hidden=!data.rememberDeviceAvailable;
    $('sessionHint').hidden=false;
    $('sessionHint').textContent=data.rememberDeviceAvailable?'共用设备请保留默认的 12 小时登录。':'当前地址登录有效期为 12 小时。用受信任的 HTTPS 地址可选择保持登录 30 天。';
  }
  $('loginForm').hidden=false;$('username').focus();
}
$('loginForm').onsubmit=async e=>{
  e.preventDefault();if($('submit').disabled)return;$('error').textContent='';
  if(setup && $('password').value!==$('repeat').value){$('error').textContent='两次输入的密码不一致。';return;}
  $('submit').disabled=true;
  try{
    const res=await fetch(setup?'/api/accounts/bootstrap':'/api/session',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:$('username').value.trim(),displayName:$('displayName').value.trim(),password:$('password').value,rememberDevice:!$('rememberField').hidden && $('rememberDevice').checked})});
    if(!res.ok)throw Error((await res.json()).error?.message||'登录失败。');
    location.replace(next);
  }catch(err){$('error').textContent=err.message;}
  finally{$('submit').disabled=false;}
};
start().catch(e=>$('hint').textContent=e.message);
