import {createHash} from 'node:crypto';
import {readSession} from './accounts.mjs';
import {int,need,requiredText} from './state.mjs';

const viewWindow=30*60*1000;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const scanApi=/^\/api\/interactions\/watch_[a-f0-9-]+\/(?:visits|comments(?:\/[1-9]\d*)?)$/;

export function remoteInteractionPath(path){
  return ['/interaction.js','/interaction.css','/api/interactions/mine'].includes(path) || scanApi.test(path);
}

function readPage(query,withDate){
  const limit=int(Number(query.get('limit')??20),1,50,'每页条数');
  const cursor=query.get('cursor');
  if(cursor===null)return {limit,cursor:[]};
  const values=cursor.split('-').map(Number);
  need((withDate?/^\d+-[1-9]\d*$/:/^[1-9]\d*$/).test(cursor) && values.every(Number.isSafeInteger),
    422,'cursor','分页位置无效。');
  return {limit,cursor:values};
}

function commentList(db,p,query){
  const {limit,cursor}=readPage(query,false);
  const rows=db.prepare('SELECT id,version,body AS text FROM watch_comments WHERE project_id=? AND body IS NOT NULL'+
    (cursor.length?' AND id<?':'')+' ORDER BY id DESC LIMIT ?').all(p.id,...cursor,limit+1);
  const total=db.prepare('SELECT count(*) AS n FROM watch_comments WHERE project_id=? AND body IS NOT NULL').get(p.id).n;
  const items=rows.slice(0,limit);
  return {items,total,nextCursor:rows.length>limit?String(items.at(-1).id):null};
}

function visitList(db,state,user,p,query){
  const {limit,cursor}=readPage(query,true);
  const scope=query.get('scope')??(p && user.role==='admin'?'all':'mine');
  need(scope==='mine'||scope==='all',422,'scope','浏览明细范围无效。');
  need(scope==='mine'||(p && user.role==='admin'),403,'forbidden','只能查看自己的浏览记录。');
  const conditions=[],params=[];
  if(p){conditions.push('project_id=?');params.push(p.id);}
  if(scope==='mine'){conditions.push('user_id=?');params.push(user.userId);}
  if(cursor.length){conditions.push('(last_at,id)<(?,?)');params.push(...cursor);}
  const rows=db.prepare('SELECT id,project_id,project_name,user_id,version,last_at FROM watch_visits WHERE '+
    conditions.join(' AND ')+' ORDER BY last_at DESC,id DESC LIMIT ?').all(...params,limit+1);
  const page=rows.slice(0,limit);
  const items=page.map(row=>{
    const item={version:row.version,lastAt:new Date(row.last_at).toISOString()};
    if(scope==='all'){
      const account=state.accounts?.[row.user_id];
      item.displayName=account?.displayName??'已移除账号';
      if(account?.username)item.username=account.username;
      else item.userId=row.user_id;
    }
    if(!p){
      const project=state.projects[row.project_id];
      item.name=project?.name??row.project_name;
      item.watchUrl=project?.publication&&!project.deletedAt
        ? project.watchToken?'/watch/'+project.watchToken:'/?'+new URLSearchParams({p:project.id,tab:'published'})
        : null;
    }
    return item;
  });
  const tail=page.at(-1);
  return {items,nextCursor:rows.length>limit?tail.last_at+'-'+tail.id:null};
}

function recordVisit(db,p,user,version,requestKey){
  const prior=db.prepare('SELECT project_id,user_id,draft_id FROM watch_entries e JOIN watch_visits v ON v.id=e.visit_id WHERE request_key=?').get(requestKey);
  if(prior){
    need(prior.project_id===p.id&&prior.user_id===user.userId&&prior.draft_id===p.publication.draftId,409,'entry_conflict','请重新打开培训片。');
  }else{
    const now=Date.now();
    let row=db.prepare('SELECT id FROM watch_visits WHERE project_id=? AND user_id=? AND draft_id=? AND last_at>? ORDER BY last_at DESC,id DESC LIMIT 1')
      .get(p.id,user.userId,p.publication.draftId,now-viewWindow);
    if(row)db.prepare('UPDATE watch_visits SET last_at=? WHERE id=?').run(now,row.id);
    else row=db.prepare('INSERT INTO watch_visits(project_id,project_name,user_id,draft_id,version,last_at) VALUES(?,?,?,?,?,?) RETURNING id')
      .get(p.id,p.name,user.userId,p.publication.draftId,version,now);
    db.prepare('INSERT INTO watch_entries(request_key,visit_id) VALUES(?,?)').run(requestKey,row.id);
  }
  const enabledAt=db.prepare('SELECT enabled_at FROM watch_tracking WHERE id=1').get().enabled_at;
  const first=p.publications?.[0]?.publishedAt??p.publication.publishedAt;
  const total=db.prepare('SELECT count(*) AS n FROM watch_visits WHERE project_id=?').get(p.id).n;
  return {total,preexisting:!first||Date.parse(first)<enabledAt,canModerate:user.role==='admin'};
}

function submitComment(db,p,version,requestKey,body){
  const text=requiredText(body.text,1000,'评论');
  const previous=db.prepare('SELECT body FROM watch_comments WHERE project_id=? AND request_key=?').get(p.id,requestKey);
  if(previous){
    need(previous.body===null||previous.body===text,409,'submission_conflict','这次提交已保存，请重新发送修改后的留言。');
  }else db.prepare('INSERT INTO watch_comments(project_id,version,request_key,body) VALUES(?,?,?,?)').run(p.id,version,requestKey,text);
  return {};
}

function deleteComment(db,user,p,id){
  need(user.role==='admin',403,'forbidden','只有管理员可以删除评论。');
  const row=db.prepare('SELECT body FROM watch_comments WHERE project_id=? AND id=?').get(p.id,id);
  need(row,404,'comment','找不到这条评论。');
  if(row.body!==null){
    // Retain only the submission key and version so a delayed retry cannot restore a deleted comment.
    db.prepare('UPDATE watch_comments SET body=NULL WHERE id=?').run(id);
    db.prepare('INSERT INTO watch_comment_deletions(comment_id,admin_id,deleted_at) VALUES(?,?,?)').run(id,user.userId,Date.now());
  }
  return {};
}

export async function interactionApi(req,res,url,parts,store,readJson,json){
  const method=req.method;
  const body=method==='POST'?await readJson(req):null;
  const result=store.interact(method!=='GET',(state,db)=>{
    const user=readSession(req,state);
    need(user,401,'unauthorized','请先登录。');
    need(['viewer','teacher','admin'].includes(user.role),403,'forbidden','当前账号无权访问观看区。');
    const [,ref,action,target]=parts;
    if(parts.length===2&&ref==='mine'&&method==='GET')return visitList(db,state,user,null,url.searchParams);
    const p=ref?.startsWith('watch_')?Object.values(state.projects).find(project=>project.watchToken===ref):
      Object.hasOwn(state.projects,ref??'')?state.projects[ref]:null;
    need(p?.publication&&!p.deletedAt,404,'unpublished','这条视频尚未发布或已下架。');
    if(parts.length===4&&action==='comments'&&method==='DELETE'&&/^[1-9]\d*$/.test(target))
      return deleteComment(db,user,p,int(Number(target),1,Number.MAX_SAFE_INTEGER,'评论编号'));
    need(parts.length===3&&['visits','comments'].includes(action),404,'not_found','找不到接口。');
    if(method==='GET')return action==='comments'?commentList(db,p,url.searchParams):visitList(db,state,user,p,url.searchParams);
    need(method==='POST',405,'method','不支持此操作。');
    need(p.publication.exportId===body.exportId,409,'publication_changed','发布版本已更新，请刷新页面后再试。');
    need(typeof body.requestId==='string'&&uuid.test(body.requestId),422,'request_id','提交编号无效。');
    const version=state.drafts[p.publication.draftId]?.version;
    need(Number.isSafeInteger(version),409,'publication_changed','发布版本不可用，请重新打开培训片。');
    const key=createHash('sha256').update(body.requestId.toLowerCase()).digest('hex');
    return action==='visits'?recordVisit(db,p,user,version,key):submitComment(db,p,version,key,body);
  });
  return json(res,result);
}
