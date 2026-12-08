import {$,api} from './common.js';
import {personalHistory} from './interaction.js';
const names={admin:'超级管理员',teacher:'教学者',viewer:'观看者'};
let me,list=[],selected;
const formData=form=>Object.fromEntries(new FormData(form));
function roles(select,choices){select.replaceChildren(...choices.map(role=>new Option(names[role],role)));}
function edit(a){
  selected=a;const f=$('edit').elements;f.displayName.value=a.displayName;f.role.value=a.role;f.enabled.checked=a.enabled;f.password.value='';
  const self=a.userId===me.userId;f.role.disabled=f.enabled.disabled=self;$('resetField').hidden=self;
  $('editLogin').textContent=a.username;$('editError').textContent='';$('editDialog').showModal();
}
function draw(){
  const search=$('search').value.trim().toLowerCase();const rows=[];
  for(const a of list.filter(a=>(a.displayName+' '+a.username).toLowerCase().includes(search))){
    const row=document.createElement('li');
    row.className='person';
    const identity=document.createElement('div');
    const name=document.createElement('strong');
    name.textContent=a.displayName;
    const login=document.createElement('small');
    login.textContent=a.username;
    identity.append(name,login);
    const role=document.createElement('span');
    role.className='person-role';
    role.textContent=names[a.role]+(a.enabled?'':' · 已停用');
    const button=document.createElement('button');
    button.type='button';
    button.className='ui-button';
    button.textContent='编辑';
    button.setAttribute('aria-label','编辑账号 '+a.username);
    button.dataset.userId=a.userId;
    button.onclick=()=>edit(a);
    row.append(identity,role,button);
    rows.push(row);
  }
  $('rows').replaceChildren(...rows);
  $('noMatches').hidden=rows.length>0;
}
async function refresh(){if(me.role==='admin'){list=(await api('/accounts')).accounts;draw();}}
function submit(id,action){
  const form=$(id);form.onsubmit=async e=>{e.preventDefault();const b=e.submitter||form.querySelector('button');if(b.disabled)return;b.disabled=true;
    const err=$(id+'Error');err.textContent='';$('status').textContent='';
    try{await action(form);}catch(e){err.textContent=e.message;}finally{b.disabled=false;}
  };
}
async function start(){
  try{me=await api('/session');}catch(e){if(e.status===401){location.replace('/login?next=/account');return;}throw e;}
  $('identity').textContent=me.displayName+'（'+me.username+'）　'+names[me.role];$('mine').hidden=$('logout').hidden=false;
  if($('history').hidden){
    $('history').hidden=false;
    $('history').open=location.hash==='#history';
    personalHistory($('history'));
  }
  if(me.role!=='viewer'){$('title').textContent='账号管理';$('creation').hidden=false;roles($('create').elements.role,me.role==='admin'?['viewer','teacher','admin']:['viewer','teacher']);}
  if(me.role==='admin'){$('directory').hidden=false;roles($('edit').elements.role,Object.keys(names));await refresh();}
}
submit('create',async f=>{const a=await api('/accounts','POST',formData(f));f.reset();$('status').textContent='已创建'+names[a.role]+'账号「'+a.username+'」。';await refresh();});
submit('change',async f=>{const data=formData(f);if(data.password!==data.confirm)throw Error('两次输入的新密码不一致。');await api('/me/password','PUT',{currentPassword:data.currentPassword,password:data.password});f.reset();$('status').textContent='密码已更新。';});
submit('edit',async f=>{const data=formData(f);if(!data.password)delete data.password;
  if(!f.elements.enabled.disabled)data.enabled=f.elements.enabled.checked;
  await api('/accounts/'+selected.userId,'PATCH',data);$('editDialog').close();$('status').textContent='账号已更新。';await start();
  const trigger=$('rows').querySelector('button[data-user-id="'+selected.userId+'"]');
  (trigger || $('search')).focus();
});
$('cancel').onclick=()=>$('editDialog').close();$('editDialog').onclose=()=>$('edit').reset();$('search').oninput=draw;
$('logout').onclick=async()=>{try{await api('/session','DELETE');location.replace('/login');}catch(e){$('error').textContent=e.message;}};
start().catch(e=>$('error').textContent=e.message);
