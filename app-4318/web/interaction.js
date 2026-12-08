const timeFormat=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});

function requestId(){
  // getRandomValues also works on the plant's HTTP LAN addresses.
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

async function request(path,method='GET',body){
  const response=await fetch('/api/interactions/'+path,{method,cache:'no-store',
    headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
  if(!response.ok){
    if(response.status===401)location.replace('/login?next='+encodeURIComponent(location.pathname+location.search));
    const result=await response.json().catch(()=>({}));
    throw Object.assign(new Error(result.error?.message||'加载失败，请重试。'),{status:response.status});
  }
  return response.json();
}

function node(tag,text,cls){
  const el=document.createElement(tag);
  if(text!==undefined)el.textContent=text;
  if(cls)el.className=cls;
  return el;
}
function button(text){
  const el=node('button',text,'ui-button');
  el.type='button';
  return el;
}
function style(){
  if(document.querySelector('link[href="/interaction.css"]'))return;
  const css=node('link');css.rel='stylesheet';css.href='/interaction.css';document.head.append(css);
}
function historyList(root,path,{personal=false}={}){
  const list=node('ul',undefined,'watch-records');
  const status=node('p','','watch-message');
  status.setAttribute('role','status');
  const more=button('加载更早记录');
  root.replaceChildren(list,status,more);
  let cursor=null;
  async function load(){
    more.disabled=true;status.textContent='';
    try{
      const url=path+(cursor?(path.includes('?')?'&':'?')+'cursor='+encodeURIComponent(cursor):'');
      const data=await request(url);
      for(const row of data.items){
        const li=node('li');
        if(personal){
          const name=node(row.watchUrl?'a':'strong',row.name);
          if(row.watchUrl)name.href=row.watchUrl;
          li.append(name,' · ');
        }else if(row.displayName){
          const account=row.username?'登录账号：'+row.username:'账号 ID：'+row.userId;
          li.append(row.displayName+'（'+account+'） · ');
        }
        li.append(timeFormat.format(new Date(row.lastAt))+' · V'+row.version);
        if(personal && !row.watchUrl)li.append(' · 已下架');
        list.append(li);
      }
      cursor=data.nextCursor;
      if(!list.children.length)status.textContent='暂无浏览记录。';
      more.hidden=!cursor;
      more.textContent='加载更早记录';
    }catch(error){status.textContent=error.message;more.hidden=false;more.textContent='重新加载';}
    finally{more.disabled=false;}
  }
  more.onclick=load;
  void load();
}

export function personalHistory(details){
  style();
  const root=details.querySelector('[data-history-list]');
  const show=()=>{if(details.open && !root.children.length)historyList(root,'mine',{personal:true});};
  details.addEventListener('toggle',show);show();
}

export function showInteraction(container,ref,exportId){
  style();
  const root=node('section',undefined,'watch-interaction');
  root.setAttribute('aria-label','浏览和评论');
  root.innerHTML=`<details class="watch-visit-details"><summary><strong class="watch-count">正在读取浏览次数…</strong><small class="watch-since"></small></summary>
    <div class="watch-scope" hidden><label>浏览记录范围 <select><option value="all">全部浏览者</option><option value="mine">仅看本人</option></select></label></div><div class="watch-visits"></div></details>
    <div class="watch-comments"><h3>评论<span class="watch-comment-count"></span></h3><ul></ul><button class="watch-more-comments ui-button" type="button" hidden>加载更早评论</button>
    <form><label>匿名评论<textarea maxlength="1000" rows="2" required placeholder="写下你的问题或经验……"></textarea></label>
    <button class="ui-button" type="submit" disabled>匿名发送</button></form></div>
    <p class="watch-message" role="status"></p><button type="button" class="watch-retry ui-button" hidden>重新加载</button>`;
  container.replaceChildren(root);
  const find=s=>root.querySelector(s);
  const form=find('form'),field=find('textarea'),send=form.querySelector('button'),status=find('[role=status]');
  const entry={exportId,requestId:requestId()},prefix=encodeURIComponent(ref)+'/';
  const list=find('.watch-comments ul'),more=find('.watch-more-comments'),details=find('.watch-visit-details');
  const scope=find('select'),visits=find('.watch-visits'),retry=find('.watch-retry');
  let canModerate=false,initialized=false,cursor=null,submission=null,commentLoad=0;

  function handleError(error){
    status.textContent=error.message;
    if(error.status===404||error.status===409){
      send.disabled=true;field.disabled=true;
    }
  }
  function loadVisits(){
    if(details.open&&initialized)historyList(visits,prefix+'visits?scope='+(canModerate?scope.value:'mine'));
  }
  scope.onchange=loadVisits;
  details.ontoggle=()=>{if(!visits.children.length)loadVisits();};

  async function comments(append=false){
    const generation=++commentLoad;
    more.disabled=true;
    try{
      const data=await request(prefix+'comments'+(append&&cursor?'?cursor='+encodeURIComponent(cursor):''));
      if(generation!==commentLoad)return;
      if(!append)list.replaceChildren();
      for(const comment of data.items){
        const li=node('li'),header=node('div',undefined,'watch-comment-head');
        header.append(node('strong','匿名'),node('small','V'+comment.version));
        if(canModerate){
          const remove=button('删除');
          remove.onclick=async()=>{
            if(!confirm('删除这条匿名评论？'))return;
            remove.disabled=true;
            try{
              await request(prefix+'comments/'+comment.id,'DELETE');
              await comments();status.textContent='评论已删除。';
            }catch(error){handleError(error);}
            finally{remove.disabled=false;}
          };
          header.append(remove);
        }
        li.append(header,node('p',comment.text));list.append(li);
      }
      find('.watch-comment-count').textContent='（'+data.total+'）';
      cursor=data.nextCursor;more.hidden=!cursor;
    }finally{if(generation===commentLoad)more.disabled=false;}
  }
  more.onclick=()=>comments(true).catch(handleError);
  form.onsubmit=async event=>{
    event.preventDefault();
    if(send.disabled)return;
    const text=field.value.trim();
    if(!text){status.textContent='请先写下评论。';field.focus();return;}
    if(!submission||submission.text!==text)submission={text,exportId,requestId:requestId()};
    send.disabled=true;field.readOnly=true;status.textContent='';
    try{
      await request(prefix+'comments','POST',submission);
      submission=null;field.value='';status.textContent='已匿名发送。';
      await comments();
    }catch(error){handleError(error);}
    finally{send.disabled=field.disabled;field.readOnly=false;}
  };
  async function start(){
    retry.hidden=true;status.textContent='';
    try{
      const data=await request(prefix+'visits','POST',entry);
      find('.watch-count').textContent='已浏览 '+data.total+' 次';
      find('.watch-since').textContent=data.preexisting?'自启用记录起统计':'';
      canModerate=data.canModerate;initialized=true;
      find('.watch-scope').hidden=!canModerate;
      send.disabled=false;
      loadVisits();await comments();
    }catch(error){handleError(error);retry.hidden=[401,404,409].includes(error.status);}
  }
  retry.onclick=start;
  if(document.prerendering)document.addEventListener('prerenderingchange',start,{once:true});else void start();
}

const scanned=document.querySelector('[data-scan-interaction]');
if(scanned)showInteraction(scanned,scanned.dataset.watch,scanned.dataset.export);
const ownHistory=document.querySelector('#scan-history');
if(ownHistory)personalHistory(ownHistory);
