import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import http from 'node:http';
import {mkdtemp, realpath, rm, mkdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {openBrowser} from './e2e/browser.mjs';
import {stateStore} from '../server/state.mjs';
import {sweepTrash} from '../server/trash.mjs';

const root = process.env.SOP_TEST_APP_ROOT || fileURLToPath(new URL('../', import.meta.url));
const projectId='p_'+randomUUID(), watchToken='watch_'+randomUUID();
const basePath='/api/interactions/'+projectId, scanPath='/api/interactions/'+watchToken;
const exportId='exp_'+randomUUID(), draftId='draft_'+randomUUID();
const cookies={viewer:'1'.repeat(64),teacher:'2'.repeat(64),admin:'3'.repeat(64)};
const entry=(version=exportId)=>({exportId:version,requestId:randomUUID()});

async function fixture(t) {
  const temp=await mkdtemp(join(tmpdir(),'sop-interaction-'));
  let child,db;
  t.after(async()=>{
    if(child && child.exitCode===null&&child.signalCode===null){const closed=once(child,'close');child.kill();await closed;}
    db?.close();
    const target=await realpath(temp);
    assert.equal(dirname(target),await realpath(tmpdir()));
    assert.ok(basename(target).startsWith('sop-interaction-'));
    await rm(target,{recursive:true,force:true,maxRetries:5});
  });
  db=new DatabaseSync(join(temp,'sop.sqlite'));
  const state=Object.fromEntries(['projects','uploads','assets','annotations','annotationHistory','drafts','jobs','exports','proposals','sessions','accounts'].map(k=>[k,{}]));
  const publication={id:'pub1',draftId,exportId,projectId,url:'/api/media/exports/'+exportId,publishedAt:'2020-01-01T00:00:00Z'};
  state.projects[projectId]={id:projectId,name:'测试 SOP',model:'测试',watchToken,publication,publications:[publication],manualIds:[]};
  state.drafts[draftId]={id:draftId,projectId,version:1,annotations:[]};
  state.exports[exportId]={id:exportId,projectId,draftId,jobId:'j'};
  state.jobs.j={id:'j',projectId,draftId,status:'succeeded',fileName:'one.mp4',exportId};
  for(const [role,raw] of Object.entries(cookies)){
    const userId='u_'+role;
    state.accounts[userId]={id:userId,username:role,displayName:'姓名'+role,role,enabled:true};
    state.sessions[createHash('sha256').update(raw).digest('hex')]={userId,expires:Date.now()+86400000};
  }
  db.exec('CREATE TABLE demo_state (id INTEGER PRIMARY KEY, json TEXT NOT NULL)');
  db.prepare('INSERT INTO demo_state VALUES(1, ?)').run(JSON.stringify(state));
  await mkdir(join(temp,'media'));
  await writeFile(join(temp,'media','one.mp4'),Buffer.alloc(32));
  const change=fn=>{
    const state=JSON.parse(db.prepare('SELECT json FROM demo_state WHERE id=1').get().json);
    fn(state);db.prepare('UPDATE demo_state SET json=? WHERE id=1').run(JSON.stringify(state));
  };
  child=spawn(process.execPath,['server/index.mjs'],{cwd:root,windowsHide:true,env:{...process.env,
    SOP_DATA_DIR:temp,SOP_LISTEN_HOST:'127.0.0.1',SOP_PORT:'0',SOP_PUBLIC_URL:'',SOP_LAN_DEPLOYMENT:'0',SOP_TLS_PFX:''},stdio:['ignore','pipe','pipe']});
  let log='';
  for(const out of [child.stdout,child.stderr])out.on('data',data=>{log+=data;});
  for(let i=0;i<120&&!log.includes('data=')&&child.exitCode===null;i++)await sleep(50);
  const base=log.match(/SOP (http:\/\/127\.0\.0\.1:\d+)\//)?.[1];
  assert.ok(base,log);
  async function request(path,{role='viewer',method='GET',body,remote=false,status=200,headers={}}={}){
    const host=remote?'scan.example.test':new URL(base).host;
    const res=await new Promise((resolve,reject)=>{
      const req=http.request(base+path,{method,headers:{Host:host,Origin:'http://'+host,
        ...(cookies[role]?{Cookie:'sop_4318_account='+cookies[role]}:{}),...(body?{'Content-Type':'application/json'}:{}),...headers}},resolve);
      req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
    });
    const chunks=[];for await(const chunk of res)chunks.push(chunk);
    const text=Buffer.concat(chunks).toString();
    assert.equal(res.statusCode,status,method+' '+path+' '+text.slice(0,250));
    return res.headers['content-type']?.includes('json')?JSON.parse(text):text;
  }
  return {base,db,request,change,temp};
}

test('扫码与发布放映合并访问，旧库升级保留账号，明细按权限翻页',async t=>{
  const {request,db,change}=await fixture(t);
  await request('/watch/'+watchToken+'/video.mp4',{remote:true});
  assert.deepEqual((await request('/api/interactions/mine')).items,[]);
  const first=entry();
  assert.equal((await request(scanPath+'/visits',{method:'POST',body:first,remote:true})).total,1);
  assert.equal((await request(basePath+'/visits',{method:'POST',body:entry()})).total,1);
  assert.equal((await request(basePath+'/visits',{method:'POST',role:'teacher',body:entry()})).total,2);
  for(const role of ['viewer','teacher']){
    const list=await request(scanPath+'/visits',{role});
    assert.equal(list.items.length,1);
    assert.equal(list.items[0].version,1);
    assert.deepEqual(Object.keys(list.items[0]).sort(),['lastAt','version']);
    await request(scanPath+'/visits?scope=all',{role,status:403});
    const own=(await request('/api/interactions/mine?userId=u_admin',{role})).items;
    assert.equal(own.length,1);
    assert.deepEqual(Object.keys(own[0]).sort(),['lastAt','name','version','watchUrl']);
  }
  const all=await request(scanPath+'/visits',{role:'admin'});
  assert.deepEqual(all.items.map(row=>row.displayName).sort(),['姓名teacher','姓名viewer']);
  assert.deepEqual(all.items.map(row=>row.username).sort(),['teacher','viewer']);
  assert.equal((await request(scanPath+'/visits?scope=mine',{role:'admin'})).items.length,0);
  await request(basePath+'/visits',{method:'POST',body:entry(),role:'guest',status:401});
  await request(scanPath+'/visits',{method:'POST',body:entry(),remote:true,headers:{Origin:'http://other.test'},status:403});
  await request(basePath+'/visits',{remote:true,status:403});
  const ago=Date.now()-31*60000;
  db.prepare('UPDATE watch_visits SET last_at=? WHERE user_id=?').run(ago,'u_viewer');
  assert.equal((await request(scanPath+'/visits',{method:'POST',body:first})).total,2);
  assert.equal((await request(basePath+'/visits',{method:'POST',body:entry()})).total,3);
  const page=await request(scanPath+'/visits?limit=1',{role:'admin'});
  assert.equal(page.items.length,1);
  assert.ok(page.nextCursor);
  const next=await request(scanPath+'/visits?limit=1&cursor='+page.nextCursor,{role:'admin'});
  assert.notDeepEqual(next.items,page.items);
  const pdfStatus=await request(scanPath+'/visits',{method:'POST',body:entry()});
  assert.equal(pdfStatus.preexisting,true);
  const v2='exp_'+randomUUID();
  change(s=>{s.drafts.v2={id:'v2',projectId,version:2};s.projects[projectId].publication={id:'pub2',exportId:v2,draftId:'v2'};});
  await request(scanPath+'/visits',{method:'POST',body:entry(),status:409});
  assert.equal((await request(scanPath+'/visits',{method:'POST',body:entry(v2)})).total,4);
  const mine=await request('/api/interactions/mine',{remote:true});
  assert.equal(mine.items[0].version,2);
  assert.equal(mine.items[0].watchUrl,'/watch/'+watchToken);
  change(s=>{s.projects[projectId].deletedAt=new Date().toISOString();});
  await request(scanPath+'/visits',{status:404});
  assert.equal((await request('/api/interactions/mine')).items[0].watchUrl,null);
});

test('并发匿名留言、重复提交、版本归属和管理员删除审计',async t=>{
  const {request,db,change}=await fixture(t);
  const one={...entry(),text:'第一条留言'}, two={...entry(),text:'第二条留言'};
  await Promise.all([one,two,one].map((body,i)=>request(i===1?scanPath+'/comments':basePath+'/comments',{method:'POST',body,role:i===1?'teacher':'viewer'})));
  let result=await request(scanPath+'/comments',{role:'admin'});
  assert.equal(result.total,2);
  assert.deepEqual(result.items.map(c=>c.text).sort(),['第一条留言','第二条留言'].sort());
  for(const c of result.items)assert.deepEqual(Object.keys(c).sort(),['id','text','version'].sort());
  const columns=db.prepare('PRAGMA table_info(watch_comments)').all().map(row=>row.name);
  assert.deepEqual(columns.sort(),['id','project_id','version','request_key','body'].sort());
  const target=result.items.find(c=>c.text===one.text).id;
  await request(basePath+'/comments/'+target,{method:'DELETE',role:'viewer',status:403});
  await request(basePath+'/comments/'+target,{method:'DELETE',role:'teacher',status:403});
  await request(scanPath+'/comments/'+target,{method:'DELETE',role:'admin'});
  await request(scanPath+'/comments/'+target,{method:'DELETE',role:'admin'});
  await request(basePath+'/comments',{method:'POST',body:one});
  result=await request(scanPath+'/comments');assert.equal(result.total,1);
  const audit=db.prepare('SELECT * FROM watch_comment_deletions').all();
  assert.equal(audit.length,1);
  assert.deepEqual(Object.keys(audit[0]).sort(),['admin_id','comment_id','deleted_at'].sort());
  assert.equal(audit[0].admin_id,'u_admin');assert.equal(audit[0].comment_id,target);
  await request(basePath+'/comments',{method:'POST',body:{...entry(),text:' '},status:422});
  await request(basePath+'/comments',{method:'POST',body:{...entry(),text:'凭证'},role:'guest',status:401});
  const v2='exp_'+randomUUID();
  change(s=>{s.drafts.v2={id:'v2',projectId,version:2};s.projects[projectId].publication={id:'pub2',draftId:'v2',exportId:v2};});
  await request(basePath+'/comments',{method:'POST',body:{...entry(),text:'旧页面'},status:409});
  await request(basePath+'/comments',{method:'POST',body:{...entry(v2),text:'新版'}});
  assert.deepEqual((await request(basePath+'/comments')).items.map(c=>c.version),[2,1]);
  change(s=>{s.projects[projectId].publication=null;});
  await request(scanPath+'/comments',{method:'POST',body:{...entry(v2),text:'已下架'},status:404});
  await request(scanPath+'/comments',{role:'admin',status:404});
});

test('在浏览器从扫码页发送匿名留言，再从资料库和账号找回浏览记录',async t=>{
  const {base}=await fixture(t);
  const b=await openBrowser({base});
  try {
    await b.send('Network.setCookie',{name:'sop_4318_account',value:cookies.viewer,url:base});
    await b.goto(base+'/watch/'+watchToken);
    await b.wait('document.querySelector(".watch-interaction textarea")',3000);
    await b.fill('.watch-interaction textarea','扫码留言 <img>');
    await b.click('.watch-interaction button[type=submit]');
    await b.wait('document.querySelector(".watch-comments")?.textContent.includes("扫码留言 <img>")',4000);
    await b.goto(base+'/?p='+projectId+'&tab=published');
    await b.wait('document.querySelector("#published .watch-count")?.textContent.includes("已浏览 1 次")',5000);
    await b.wait('document.querySelector("#published .watch-comments li p")?.textContent === "扫码留言 <img>"',5000);
    await b.click('#published .watch-visit-details summary');
    await b.wait('document.querySelector("#published .watch-visit-details")?.textContent.includes("V1")',4000);
    await b.goto(base+'/account#history');
    await b.wait('document.querySelector("#history a")?.textContent.includes("测试 SOP")',4000);
    assert.equal(await b.js('document.querySelector("#history a").pathname'),'/watch/'+watchToken);
    assert.deepEqual(b.errors,[]);
  }finally{await b.close();}
});

test('管理员从扫码和发布页按登录账号区分同名观看者，翻页也能识别旧记录',async t=>{
  const {base,db,change}=await fixture(t);
  change(s=>{
    Object.assign(s.accounts.u_viewer,{displayName:'张明',username:'zhang.a'});
    Object.assign(s.accounts.u_teacher,{displayName:'张明',username:'zhang.b',role:'viewer'});
  });
  const insert=db.prepare('INSERT INTO watch_visits(project_id,project_name,user_id,draft_id,version,last_at) VALUES(?,?,?,?,?,?)');
  const day=86400000,now=Date.now();
  for(let i=1;i<=18;i++)insert.run(projectId,'测试 SOP','u_admin',draftId,1,now-i*day);
  insert.run(projectId,'测试 SOP','u_teacher',draftId,1,now-19*day);
  insert.run(projectId,'测试 SOP','u_removed',draftId,1,now-20*day);
  const b=await openBrowser({base});
  const scanned=base+'/watch/'+watchToken,published=base+'/?p='+projectId+'&tab=published';
  const rows='Array.from(document.querySelectorAll(".watch-visits li"),li=>li.textContent)';
  try{
    for(const [role,url,count] of [['viewer',scanned,1],['teacher',published,2]]){
      await b.send('Network.setCookie',{name:'sop_4318_account',value:cookies[role],url:base});
      await b.goto(url);
      await b.click('.watch-visit-details summary');
      await b.wait(rows+'.length === '+count,5000);
      assert.doesNotMatch((await b.js(rows)).join(' '),/张明|zhang\.|u_removed/);
    }
    await b.send('Network.setCookie',{name:'sop_4318_account',value:cookies.admin,url:base});
    for(const url of [scanned,published]){
      await b.goto(url);
      await b.click('.watch-visit-details summary');
      await b.wait(rows+'.length === 20',5000);
      const first=await b.js(rows);
      const twins=first.filter(row=>row.includes('张明'));
      assert.equal(twins.length,2);
      assert.equal(twins.filter(row=>row.includes('zhang.a')).length,1);
      assert.equal(twins.filter(row=>row.includes('zhang.b')).length,1);
      await b.click('.watch-visits button');
      await b.wait(rows+'.length === 23',5000);
      const older=(await b.js(rows)).slice(20);
      assert.ok(older.some(row=>row.includes('张明') && row.includes('zhang.b')));
      assert.ok(older.some(row=>row.includes('已移除账号') && row.includes('u_removed')));
      await b.fill('.watch-scope select','mine');
      await b.wait(rows+'.length === 19',5000);
      assert.doesNotMatch((await b.js(rows)).join(' '),/张明|zhang\.|admin|u_removed/);
    }
    assert.deepEqual(b.errors,[]);
  }finally{await b.close();}
});

test('扫码下载只提供当前发布记录关联的步骤 PDF，旧页面不能取到新片',async t=>{
  const {request,change,temp}=await fixture(t);
  const watch='/watch/'+watchToken;
  await request(watch+'/steps.pdf',{status:404});
  change(s=>{
    s.stepDocuments={document:{id:'document',status:'succeeded',exportId,draftId,projectId,version:1}};
    Object.assign(s.projects[projectId].publication,{stepDocumentId:'document',stepDocumentUrl:watch+'/steps.pdf'});
  });
  await writeFile(join(temp,'media','document.pdf'),'%PDF-test');
  assert.match(await request(watch),/下载步骤 PDF/);
  assert.equal(await request(watch+'/steps.pdf',{remote:true}),'%PDF-test');
  await request(watch+'/steps.pdf',{role:'guest',status:401});
  change(s=>{s.projects[projectId].publication.exportId='new-export';});
  await request(watch+'/steps.pdf',{status:404});
  await request(watch+'/video.mp4?export='+exportId,{status:409});
});

test('回收期可恢复互动，到期只清除此项目的留言、审计、访问与重试记录',async t=>{
  const {db,request,change,temp}=await fixture(t);
  const other='p_'+randomUUID(),otherPath='/api/interactions/'+other;
  change(s=>{s.projects[other]={...s.projects[projectId],id:other,watchToken:'watch_'+randomUUID()};});
  for(const prefix of [basePath,otherPath]){
    await request(prefix+'/visits',{method:'POST',body:entry()});
    await request(prefix+'/comments',{method:'POST',body:{...entry(),text:'保留期'}});
    const c=(await request(prefix+'/comments')).items[0];
    await request(prefix+'/comments/'+c.id,{method:'DELETE',role:'admin'});
  }
  const sweep=at=>{
    const store=stateStore(join(temp,'sop.sqlite'));
    try{sweepTrash(store,temp,at);}finally{store.close();}
  };
  const mark=Date.now(),week=7*86400000;
  change(s=>{s.projects[projectId].deletedAt=new Date(mark).toISOString();});
  sweep(mark+week-1);
  change(s=>{delete s.projects[projectId].deletedAt;});
  assert.equal((await request(basePath+'/visits')).items.length,1);
  change(s=>{s.projects[projectId].deletedAt=new Date(mark).toISOString();});
  sweep(mark+week);
  assert.equal((await request('/api/interactions/mine')).items.length,1);
  for(const table of ['watch_comments','watch_comment_deletions','watch_visits','watch_entries'])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,1,table);
  assert.equal((await request(otherPath+'/visits')).items.length,1);
});

