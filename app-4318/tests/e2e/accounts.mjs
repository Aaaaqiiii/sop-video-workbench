import assert from 'node:assert/strict';
import {withVideoProject} from './project.mjs';

await withVideoProject(async({browser,project,url})=>{
  const base=new URL(url).origin;
  function client(){
    let session='';
    return async(path,method='GET',data,status=200)=>{
      const res=await fetch(base+'/api'+path,{method,headers:{Cookie:session,'Content-Type':'application/json'},body:data && JSON.stringify(data)});
      const result=await res.json();
      assert.equal(res.status,status,method+' '+path+' '+(result.error?.message??''));
      if(res.headers.has('set-cookie'))session=res.headers.get('set-cookie').split(';')[0];
      return result;
    };
  }
  const {goto,fill,click,js,wait}=browser;
  const admin=client(),teacher=client(),viewer=client(),second=client();
  const credentials=username=>({username,password:'test-'+username+'-password'});
  const create=(name,role)=>({...credentials(name),displayName:name,role});
  const owner=await admin('/session','POST',{username:'test-admin',password:'test-setup-password'});
  await admin('/accounts/bootstrap','POST',create('other','admin'),403);
  await admin('/accounts/'+owner.userId,'PATCH',{enabled:false},422);
  await admin('/accounts','POST',create('second-admin','admin'),201);

  await goto(base+'/account');
  await wait('!document.querySelector("#directory").hidden');
  for(const [field,value] of Object.entries(create('teacher','teacher')))await fill('#create [name="'+field+'"]',value);
  await click('#create button');
  await wait('document.querySelector("#status").textContent.includes("已创建教学者")');
  const teacherRecord=await teacher('/session','POST',credentials('teacher'));
  const peer=await teacher('/accounts','POST',create('peer','teacher'),201);
  const reader=await teacher('/accounts','POST',create('reader','viewer'),201);
  await teacher('/accounts','POST',create('extra-admin','admin'),403);
  await teacher('/accounts','POST',create('teacher','viewer'),409);
  await teacher('/accounts','GET',undefined,403);
  for(const id of [owner.userId,peer.userId,reader.userId,teacherRecord.userId]){
    await teacher('/accounts/'+id,'PATCH',{password:'different-private-password'},403);
    await teacher('/accounts/'+id,'PATCH',{role:'admin'},403);
  }
  await teacher('/settings/deepseek','GET',undefined,403);
  const p='/projects/'+project.id;
  assert.equal((await teacher(p)).id,project.id);
  const annotation=await teacher(p+'/annotations','POST',{kind:'pause',text:'确认孔位',sourceMs:0,holdMs:1000},201);
  assert.equal((await admin(p+'/annotations')).annotations[0].id,annotation.id);
  await teacher(p,'DELETE');await teacher(p+'/restore','POST',{});
  await viewer('/session','POST',credentials('reader'));
  assert.deepEqual((await viewer('/projects')).projects,[]);
  await viewer(p,'GET',undefined,403);
  await viewer('/projects','POST',{name:'未授权'},403);
  await viewer(p,'DELETE',undefined,403);
  await viewer('/accounts','POST',create('extra','viewer'),403);
  await viewer('/accounts','GET',undefined,403);
  await second('/session','POST',credentials('teacher'));
  await teacher('/me/password','PUT',{currentPassword:'incorrect',password:'updated-teacher-password'},422);
  await teacher('/me/password','PUT',{currentPassword:credentials('teacher').password,password:'updated-teacher-password'});
  assert.equal((await teacher('/session')).userId,teacherRecord.userId);
  await second('/session','GET',undefined,401);
  await second('/session','POST',credentials('teacher'),401);

  await goto(base+'/account');
  await wait('document.querySelector("#rows").textContent.includes("reader")');
  await fill('#search','reader');
  await wait('document.querySelector("#rows .person")?.textContent.includes("reader")');
  await click('#rows button');await wait('document.querySelector("#editDialog").open');
  await fill('#edit [name=password]','reset-reader-password');
  await click('#edit button.primary');await wait('!document.querySelector("#editDialog").open');
  await viewer('/session','GET',undefined,401);
  await viewer('/session','POST',credentials('reader'),401);
  await viewer('/session','POST',{username:'reader',password:'reset-reader-password'});
  await admin('/accounts/'+reader.userId,'PATCH',{enabled:false});
  await viewer('/session','GET',undefined,401);
  await viewer('/session','POST',{username:'reader',password:'reset-reader-password'},401);
  await admin('/accounts/'+reader.userId,'PATCH',{enabled:true});

  async function signIn(name,pass){
    await goto(base+'/login?next=/account');
    await wait('!document.querySelector("#loginForm").hidden');
    await fill('#username',name);await fill('#password',pass);await click('#submit');
    await wait('document.querySelector("#identity")?.textContent.includes('+JSON.stringify(name)+')');
  }
  await signIn('teacher','updated-teacher-password');
  assert.deepEqual(await js('Array.from(document.querySelector("#create [name=role]").options,o=>o.value)'),['viewer','teacher']);
  assert(await js('document.querySelector("#directory").hidden'));
  await signIn('reader','reset-reader-password');
  assert(await js('document.querySelector("#creation").hidden && document.querySelector("#directory").hidden && !document.querySelector("#mine").hidden'));
  await goto(base+'/');await wait('!document.querySelector("#home").hidden');
  assert(await js('document.querySelector("#newProject").hidden && document.querySelector("#newFolder").hidden'));
  await click('#signOut');await wait('location.pathname==="/login"');
  // 发布教学者刚刚编辑的项目，从二维码验证登录回跳和视频分段读取。
  async function finished(id){
    for(let n=0;n<240;n++){
      const job=await teacher('/jobs/'+id);
      if(job.status==='succeeded')return;
      assert.notEqual(job.status,'failed',job.error?.message);
      await new Promise(r=>setTimeout(r,250));
    }
    assert.fail('视频生成超时');
  }
  const preview=await teacher(p+'/drafts','POST',{},202);
  await finished(preview.job.id);
  const draft='/drafts/'+preview.draft.id;
  await teacher(draft+'/reviews','POST',{action:'item',annotationId:annotation.id,decision:'confirmed'});
  await teacher(draft+'/reviews','POST',{action:'approve'});
  const exp=await teacher(draft+'/exports','POST',{},202);
  await finished(exp.job.id);
  await teacher('/exports/'+exp.export.id+'/publish','POST',{});
  const watch=new URL((await teacher(p+'/share')).url).pathname;
  await browser.send('Page.navigate',{url:base+watch});
  await wait('document.querySelector("#title")?.textContent==="登录后观看" && !document.querySelector("#loginForm").hidden');
  assert.equal(await js('new URLSearchParams(location.search).get("next")'),watch);
  await fill('#username','reader');await fill('#password','reset-reader-password');await click('#submit');
  await wait('document.querySelector("video")?.readyState>=1');
  assert.equal(await js('location.pathname'),watch);
  assert((await js('document.querySelector("video").duration'))>0);
  await click('#logout');await wait('location.pathname==="/login"');
  assert.equal((await fetch(base+watch+'/video.mp4')).status,401);
  assert.deepEqual(browser.errors,[]);
  console.log('通过：三种角色、全项目编辑、仅建号、独立密码、会话撤销、管理表单与观看者工作台。');
});
