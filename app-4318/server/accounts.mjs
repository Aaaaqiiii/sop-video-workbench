import {createHash,randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {id,need,now,requiredText} from './state.mjs';

const derive=promisify(scrypt);
export const lanDeployment = process.env.SOP_LAN_DEPLOYMENT === '1';
export const canTeach=user=>user?.role==='teacher' || user?.role==='admin';
const roles=['admin','teacher','viewer'];
const shortSessionSeconds=12*60*60;
const personalSessionSeconds=30*24*60*60;
const cookieName=lanDeployment ? 'sop_lan_' + Number(process.env.SOP_PORT || 4320) + '_account' : 'sop_4318_account';
const hashToken=raw=>createHash('sha256').update(raw).digest('hex');
const accounts=s=>Object.values(s.accounts??{});
const publicUser=a=>({userId:a.id,username:a.username,displayName:a.displayName,role:a.role});
const publicAccount=a=>({...publicUser(a),enabled:a.enabled});
const passwordHash=async(value,salt)=>(await derive(value,salt,32,{N:32768,r:8,p:3,maxmem:64*1024*1024})).toString('hex');
function password(value){
  need(typeof value==='string' && value.length>=8 && value.length<=128,422,'password','密码长度须为 8 至 128 个字符。');
  return value;
}
async function makeHash(value){const salt=randomBytes(16).toString('hex');return {salt,hash:await passwordHash(password(value),salt)};}
async function verifies(value,a){
  const computed=await passwordHash(value,a?.salt??'sop-invalid-account');
  return !!a && timingSafeEqual(Buffer.from(computed,'hex'),Buffer.from(a.hash,'hex'));
}
const cookiePattern = new RegExp('(?:^|;\\s*)' + cookieName + '=([a-f0-9]{64})(?:;|$)');
function tokenOf(req){return req.headers.cookie?.match(cookiePattern)?.[1];}
function sessionKey(req){const raw=tokenOf(req);return raw?hashToken(raw):null;}
export function readSession(req,state){
  const key=sessionKey(req),session=key && state.sessions[key];
  const a=session && state.accounts?.[session.userId];
  return a?.enabled && session.expires>Date.now()?publicUser(a):null;
}
export function localAccountHost(req){
  return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) &&
    /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(req.headers.host??'') &&
    !Object.keys(req.headers).some(k=>k==='forwarded'||k.startsWith('x-forwarded-'));
}
export function trustedHttps(req){
  if(lanDeployment)return Boolean(req.socket.encrypted);
  const configured=process.env.SOP_PUBLIC_URL;
  if(!configured)return false;
  const base=new URL(configured);
  return base.protocol==='https:' && req.headers.host===base.host &&
    (req.socket.encrypted || (['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) && req.headers['x-forwarded-proto']==='https'));
}
function cookie(req,res,raw,age){res.setHeader('Set-Cookie',cookieName+'='+raw+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+age+(trustedHttps(req)?'; Secure':''));}
function grant(state,req,res,a,rememberDevice=false){
  const raw=randomBytes(32).toString('hex');
  const seconds=rememberDevice && trustedHttps(req) ? personalSessionSeconds : shortSessionSeconds;
  for(const [k,s] of Object.entries(state.sessions))if(s.expires<=Date.now() || !state.accounts?.[s.userId])delete state.sessions[k];
  delete state.sessions[sessionKey(req)];
  state.sessions[hashToken(raw)]={userId:a.id,expires:Date.now()+seconds*1000};
  cookie(req,res,raw,seconds);
  return publicUser(a);
}
function revoke(s,userId,keep){for(const [key,session] of Object.entries(s.sessions))if(session.userId===userId && key!==keep)delete s.sessions[key];}
function authorize(s,req){const a=readSession(req,s);need(a,401,'unauthorized','请先登录。');return a;}
function username(value){
  const name=requiredText(value,64,'登录账号').trim().toLowerCase();
  need(/^[\p{L}\p{N}_.@-]+$/u.test(name),422,'username','账号可用文字、数字、下划线、点、短横线或 @。');
  return name;
}
const findAccount=(s,name)=>accounts(s).find(a=>a.username===name);
const attempts=new Map();
function checkRate(req,name){
  const time=Date.now();
  for(const [k,v] of attempts)if(v.end<=time)attempts.delete(k);
  const ip='ip/'+req.socket.remoteAddress,login='user/'+name;
  for(const [key,limit] of [[ip,80],[login,12]])need((attempts.get(key)?.count??0)<limit,429,'login_limit','尝试次数过多，请 10 分钟后再试。');
  for(const key of [ip,login]){const row=attempts.get(key)??{count:0,end:time+600000};row.count++;attempts.set(key,row);}
  return ()=>{attempts.delete(login);const v=attempts.get(ip);if(v)v.count=Math.max(0,v.count-1);};
}
export async function accountApi(req,res,path,store,readJson,json){
  const method=req.method,state=store.read();
  if(path==='auth/status' && method==='GET')return json(res,{setupRequired:!accounts(state).length,local:localAccountHost(req),
    ...(lanDeployment ? {lanDeployment:true} : {}),...(trustedHttps(req) ? {rememberDeviceAvailable:true} : {})});
  if(path==='session' && method==='POST'){
    const data=await readJson(req),name=username(data.username);
    need(typeof data.password==='string' && data.password.length<=128,422,'credentials','请输入账号和密码。');
    const success=checkRate(req,name),a=findAccount(state,name),ok=await verifies(data.password,a);
    const view=store.change(s=>{
      const fresh=s.accounts?.[a?.id];
      need(ok && fresh?.enabled && fresh.hash===a.hash,401,'credentials','账号或密码不正确，或账号已停用。');
      return grant(s,req,res,fresh,data.rememberDevice===true);
    });
    success();return json(res,view);
  }
  const setup=path==='accounts/bootstrap' && method==='POST';
  if(setup || (path==='accounts' && method==='POST')){
    function creator(s){
      if(setup){need(localAccountHost(req) && !accounts(s).length,403,'setup_closed','请在服务器本机完成首次设置。已有账号后此入口关闭。');return null;}
      const u=authorize(s,req);need(canTeach(u),403,'forbidden','无权创建账号。');return u;
    }
    const by=creator(state),data=await readJson(req),name=username(data.username),displayName=requiredText(data.displayName,60,'姓名');
    const role=setup?'admin':data.role;
    need(roles.includes(role) && (setup || by.role==='admin' || role!=='admin'),403,'forbidden','无权创建这个角色。');
    const secret=await makeHash(data.password);
    const view=store.change(s=>{
      const actor=creator(s);
      need(setup || actor.role==='admin' || role!=='admin',403,'forbidden','无权创建超级管理员。');
      need(!findAccount(s,name),409,'duplicate','这个登录账号已被使用。');
      const a={id:id('u'),username:name,displayName,role,enabled:true,createdAt:now(),createdBy:actor?.userId??null,...secret};
      (s.accounts??={})[a.id]=a;
      return setup?grant(s,req,res,a):publicAccount(a);
    });return json(res,view,201);
  }
  const user=authorize(state,req);
  if(path==='session' && method==='GET')return json(res,user);
  if(path==='session' && method==='DELETE'){
    store.change(s=>{delete s.sessions[sessionKey(req)];});cookie(req,res,'',0);return json(res,{});
  }
  if(path==='me/password' && method==='PUT'){
    const data=await readJson(req),a=state.accounts[user.userId];
    need(typeof data.currentPassword==='string' && data.currentPassword.length<=128,422,'password','请输入当前密码。');
    const success=checkRate(req,a.username);
    need(await verifies(data.currentPassword,a),422,'password','当前密码不正确。');success();
    const secret=await makeHash(data.password);
    store.change(s=>{const me=authorize(s,req),live=s.accounts[me.userId];need(live.hash===a.hash,409,'changed','密码已经更改，请重新登录。');Object.assign(live,secret);revoke(s,me.userId,sessionKey(req));});
    return json(res,{});
  }
  need(user.role==='admin',403,'forbidden','只有超级管理员能管理已有账号。');
  if(path==='accounts' && method==='GET')return json(res,{accounts:accounts(state).map(publicAccount)});
  if(/^accounts\/u_[a-f\d-]+$/.test(path) && method==='PATCH'){
    const userId=path.split('/')[1],data=await readJson(req);
    const fields={};
    if('displayName' in data)fields.displayName=requiredText(data.displayName,60,'姓名');
    if('role' in data){need(roles.includes(data.role),422,'role','请选择有效角色。');fields.role=data.role;}
    if('enabled' in data){need(typeof data.enabled==='boolean',422,'enabled','无效的账号状态。');fields.enabled=data.enabled;}
    if('password' in data)Object.assign(fields,await makeHash(data.password));
    const view=store.change(s=>{
      const actor=authorize(s,req);need(actor.role==='admin',403,'forbidden','无权修改账号。');
      const a=s.accounts[userId];need(a,404,'account','找不到账号。');
      if(actor.userId===a.id)need(!fields.hash && fields.enabled!==false && (!fields.role || fields.role==='admin'),422,'self','请在「修改我的密码」改密。当前管理员不能停用自己或降低自己的角色。');
      const changed=fields.hash || (fields.role && fields.role!==a.role) || fields.enabled===false;
      Object.assign(a,fields);if(changed)revoke(s,a.id);return publicAccount(a);
    });return json(res,view);
  }
  need(false,404,'not_found','找不到接口。');
}
