import {$,api,bind,notify} from './common.js';

const path='/settings/deepseek',dialog=$('aiSettingsDialog');
let saving=false;

export async function openAiSettings(message='') {
  if(dialog.open)return;
  const {source}=await api(path);
  if(dialog.open)return;
  $('aiKeyForm').reset();
  $('aiKeyStatus').textContent={
    saved:'这台电脑已保存密钥。粘贴新密钥即可更换。',
    environment:'正在使用服务端配置的密钥。填入后将优先使用你的密钥。',
    none:'保存一次，这台电脑上的所有项目都可以用它优化讲解词。'
  }[source];
  $('removeAiKey').hidden=source!=='saved';
  $('aiKeyError').textContent=message;
  $('aiKeyError').hidden=!message;
  dialog.showModal();
  $('aiKey').focus();
}

async function changeKey(remove) {
  if(saving)return;
  saving=true;
  for(const id of ['aiKey','saveAiKey','cancelAiKey','removeAiKey'])$(id).disabled=true;
  try {
    const result=remove ? await api(path,'DELETE') : await api(path,'PUT',{apiKey:$('aiKey').value.trim()});
    dialog.close();
    notify(remove ? (result.source==='environment'?'已移除本机密钥，正在使用服务端密钥。':'已移除本机密钥。') : 'DeepSeek 密钥已保存。');
  } catch(error) {
    $('aiKeyError').textContent=error.message;
    $('aiKeyError').hidden=false;
  } finally {
    saving=false;
    for(const id of ['aiKey','saveAiKey','cancelAiKey','removeAiKey'])$(id).disabled=false;
  }
}

for(const id of ['homeAiSettings','noteAiSettings'])bind(id,()=>openAiSettings());
bind('aiKeyForm',()=>changeKey(false),'submit');
bind('removeAiKey',()=>changeKey(true));
bind('cancelAiKey',()=>dialog.close());
dialog.addEventListener('cancel',e=>{if(saving)e.preventDefault();});
dialog.addEventListener('close',()=>$('aiKeyForm').reset());
