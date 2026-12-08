import {stepCards} from '../web/step-title.mjs';
import {prepareAssembly,installAssembly,clipsOf,audioMP4,editingVideo} from './assembly.mjs';
import {maxVideoBytes,mp4Filename} from '../web/video-files.mjs';
import {accountApi,readSession,canTeach,lanDeployment,localAccountHost,trustedHttps} from './accounts.mjs';
import {keyStatus,readKey,removeKey,saveKey} from './deepseek-key.mjs';
import {expired,expiresAt,sweepTrash} from './trash.mjs';
import {attachStepDocument,draftStepsView,handleStepDocuments,stepDocumentRunner} from './step-documents.mjs';
import {shareInfo,serveWatch} from './watch.mjs';
import {interactionApi,remoteInteractionPath} from './interactions.mjs';
import {dubbingView, editDubbing, takeOrigin} from './dubbing.mjs';
import {voicePlacements} from './narration.mjs';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { open, rm, truncate } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { isIPv4 } from 'node:net';
import { basename, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ApiError, annotationValues, detectIssues, digest, get, id, int, need, noteStyle, now, optionalText,
  requiredText, revisionProposal, stateStore } from './state.mjs';
import { ffmpegPath, makeCover, makePlaybackPlan, probe, recognize } from './media.mjs';
import { approvalBlockers, assetView, currentReview, draftFingerprint, draftView, exportView, holdModelFor, jobRunner, jobView,
  projectAccess, projectView, projectVisible, queueExport, queuePreview, snapshotAnnotations, snapshotDraft } from './workflow.mjs';

import { cardValues, canvasSize, paintOverlay } from './cards.mjs';
const app = fileURLToPath(new URL('../', import.meta.url));
const dir = resolve(process.env.SOP_DATA_DIR || join(app, 'data', lanDeployment ? 'lan' : 'demo'));
const web = resolve(app, 'web');
const port = Number(process.env.SOP_PORT || (lanDeployment ? 4320 : 4318));
const host = process.env.SOP_LISTEN_HOST || '::1';
const tlsOptions = lanDeployment && process.env.SOP_TLS_PFX ? {
  pfx: readFileSync(process.env.SOP_TLS_PFX), passphrase: process.env.SOP_TLS_PASSPHRASE || undefined,
} : null;
const publicBase = process.env.SOP_PUBLIC_URL ? new URL(process.env.SOP_PUBLIC_URL) : null;
if (lanDeployment && publicBase && publicBase.protocol !== (tlsOptions ? 'https:' : 'http:')) {
  throw new Error('SOP_PUBLIC_URL 的协议须与部署服务的 TLS 设置一致。');
}
const binary = ffmpegPath(app);
for (const name of ['uploads', 'media', 'temp']) mkdirSync(join(dir, name), { recursive: true });
const store = stateStore(join(dir, 'sop.sqlite'));
const documents = stepDocumentRunner(store,dir,binary);
const runner = jobRunner(store, dir, binary, process.env.SOP_FAIL_EXPORT_ONCE === '1', documents.kick);
sweepTrash(store,dir);
setInterval(()=>{
  try{sweepTrash(store,dir);}catch(error){console.error('回收站清理失败',error.message);}
},60000).unref();
const allRoles = ['admin', 'teacher', 'viewer'];
const covers = new Map();
const uploads = new Set();
const transcribing = new Set();
const maxSizes = { cardImage: 12 * 1024 ** 2, video: maxVideoBytes, recording: 30 * 1024 ** 2, manual: 60 * 1024 ** 2 };

function activateModel(state,name){
  const folders=state.modelFolders ??= [];
  const archived=state.deletedModels ?? [];
  const matches=m=>m && m.toLowerCase()===name.toLowerCase();
  const model=folders.find(matches) || Object.values(state.projects).map(p=>p.model).find(matches) || archived.find(m=>matches(m.name))?.name || name;
  if(!folders.includes(model))folders.push(model);
  state.deletedModels=archived.filter(m=>!matches(m.name));
  return model;
}

const webMime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.webp': 'image/webp',
};

function json(res, payload, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

async function readJson(req,limit=65536) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    need(size <= limit, 413, 'body_too_large', 'JSON 请求体超限');
    chunks.push(chunk);
  }
  if (!size) return {};
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ApiError(400, 'invalid_json', '无法读取 JSON 请求');
  }
  need(value && typeof value === 'object' && !Array.isArray(value), 400, 'invalid_json', 'JSON 请求需为对象');
  return value;
}

function streamFile(req, res, file, type, {name, download=false} = {}) {
  let size;
  try {
    const stat = statSync(file);
    if (stat.isFile()) size = stat.size;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  need(size != null, 404, 'file_missing', '文件不存在');
  const headers = {
    'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (name) {
    const encoded = encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    const fallback = type==='application/pdf' ? 'steps.pdf' : 'video.mp4';
    headers['Content-Disposition'] = (download?'attachment':'inline') + '; filename="'+fallback+'"; filename*=UTF-8\'\'' + encoded;
  }
  let start = 0;
  let end = size - 1;
  const range = req.headers.range;
  if (range) {
    const match = range.match(/^bytes=(\d*)-(\d*)$/);
    if (match && (match[1] || match[2]) && size) {
      if (match[1]) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
      } else start = Math.max(0, size - Number(match[2]));
    } else start = size;
    if (start > end || start >= size) {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + size });
      res.end();
      return;
    }
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  }
  headers['Content-Length'] = Math.max(0, end - start + 1);
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD' || size === 0) return res.end();
  const fileStream = createReadStream(file, { start, end });
  fileStream.on('error', error => res.destroy(error));
  res.on('close', () => fileStream.destroy());
  fileStream.pipe(res);
}

const uploadPath = upload => join(dir, 'uploads', upload.id + '.bin');
function offsetOf(file) {
  try { return statSync(file).size; }
  catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
}
const uploadView = (state, upload) => ({
  id: upload.id, uploadUrl: '/api/uploads/' + upload.id, offset: offsetOf(uploadPath(upload)),
  byteLength: upload.byteLength, kind: upload.kind, asset: assetView(state.assets[upload.completedId]),
});

async function withLock(lock, key, fn) {
  need(!lock.has(key), 409, 'in_progress', '资源正在处理，请稍后查询');
  lock.add(key);
  try { return await fn(); } finally { lock.delete(key); }
}

async function putUpload(req, upload) {
  const file = uploadPath(upload);
  const offset = offsetOf(file);
  need(!upload.completedId, 409, 'upload_complete', '该会话已登记素材');
  const asked = Number(req.headers['upload-offset'] ?? 0);
  need(asked === offset, 409, 'upload_offset', '续传位置已变化', { offset });
  const remaining = upload.byteLength - offset;
  const declared = req.headers['content-length'];
  need(remaining > 0 && (declared == null || Number(declared) <= remaining), 422, 'upload_size', '上传字节超出会话大小');
  let received = 0;
  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      received += chunk.length;
      if (received <= remaining) callback(null, chunk);
      else callback(new ApiError(422, 'upload_size', '上传字节超出会话大小'));
    },
  });
  try {
    await pipeline(req, limiter, createWriteStream(file, { flags: 'a' }));
  } catch (error) {
    if (error instanceof ApiError) await truncate(file, offset);
    throw error;
  }
  return { id: upload.id, offset: offsetOf(file) };
}

async function fileSha(file) {
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(file)) sha.update(chunk);
  return sha.digest('hex');
}

async function manualMime(file) {
  const handle = await open(file, 'r');
  const head = Buffer.alloc(8);
  try { await handle.read(head); } finally { await handle.close(); }
  if (head.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (head.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg';
  if (head.equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  throw new ApiError(422, 'invalid_manual', '请上传 PDF、JPEG 或 PNG 手册');
}

async function completeUpload(upload, user) {
  if (upload.completedId) return assetView(get(store.read().assets, upload.completedId));
  const file = uploadPath(upload);
  need(offsetOf(file) === upload.byteLength, 409, 'upload_incomplete', '上传尚未完成', { offset: offsetOf(file) });
  const asset = {
    id: id('asset'), projectId: upload.projectId, kind: upload.kind, filename: upload.filename,
    byteLength: upload.byteLength, mimeType: upload.mimeType, sha256: await fileSha(file),
    createdAt: now(), createdBy: user.userId, storageName: basename(file),
  };
  if (asset.kind === 'video') {
    try {
      Object.assign(asset, await probe(binary, file), { mimeType: 'video/mp4' });
      await editingVideo(binary,dir,asset);
    } catch (error) {
      throw new ApiError(422, 'media_unreadable', '无法读取视频或生成轻量预览', { diagnostic: error.message });
    }
  } else if (asset.kind === 'cardImage') {
    asset.mimeType = await manualMime(file);
    need(asset.mimeType.startsWith('image/'),422,'invalid_image','实物图须为 JPEG 或 PNG');
  } else if (asset.kind === 'manual') {
    Object.assign(asset, { mimeType: await manualMime(file), label: upload.label, page: upload.page });
  } else {
    if(upload.libraryVoice){
      asset.proxyName=asset.id+'.mp4';
      try{asset.durationMs=await audioMP4(binary,file,join(dir,'media',asset.proxyName));}
      catch(e){await rm(join(dir,'media',asset.proxyName),{force:true});throw new ApiError(422,'recording','录音转换失败，请重试或更换音频文件');}
      asset.mimeType='audio/mp4';asset.libraryVoice=true;
      if(upload.takeOrigin)asset.takeOrigin=upload.takeOrigin;
    }
    Object.assign(asset, { assetId: upload.assetId, sourceMs: upload.sourceMs, confirmedText: null, transcription: null });
  }
  return store.change(state => {
    const saved = get(state.uploads, upload.id);
    const project = projectAccess(state, saved.projectId, user);
    state.assets[asset.id] = asset;
    saved.completedId = asset.id;
    if (asset.kind === 'video' && !upload.stageClip) {
      asset.version = ++project.sourceVersion;
      project.sourceId = asset.id;
    }
    if (asset.kind === 'manual') {
      asset.version = project.manualIds.length + 1;
      project.manualIds.push(asset.id);
    }
    return assetView(asset);
  });
}

function sameOrigin(req,externalPage) {
  if(externalPage)return;
  const origin=(trustedHttps(req)?'https://':'http://')+req.headers.host;
  need(req.headers['sec-fetch-site']!=='cross-site' && (!req.headers.origin || req.headers.origin===origin),
    403,'invalid_origin','请在工作台内操作。');
}

function checkLanOrigin(req, path) {
  const protocol = req.socket.encrypted ? 'https:' : 'http:';
  const address = req.socket.localAddress.replace(/^::ffff:/, '');
  const hostname = address.includes(':') ? '[' + address + ']' : address;
  const loopback = address === '127.0.0.1' || address === '::1';
  const forwarded = Object.keys(req.headers).some(k => k === 'forwarded' || k.startsWith('x-forwarded-'));
  const authority = req.headers.host?.toLowerCase();
  const defaultPort = req.socket.localPort === (req.socket.encrypted ? 443 : 80);
  const names = loopback ? ['localhost','127.0.0.1','[::1]'] : [hostname];
  const boundHost = names.some(name => authority === name + ':' + req.socket.localPort || (defaultPort && authority === name));
  const allowedHost = loopback ? boundHost && localAccountHost(req) : boundHost || (publicBase && authority === publicBase.host);
  need(!forwarded && allowedHost, 403, 'invalid_host', '请使用部署中心显示的访问地址。');
  const origin = new URL(protocol + '//' + authority).origin;
  const safe = req.method === 'GET' || req.method === 'HEAD';
  const documentLink = safe && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document' &&
    (path === '/' || path === '/login' || /^\/watch\/watch_[a-f0-9-]+$/.test(path));
  if (documentLink) return;
  const site = req.headers['sec-fetch-site'], source = req.headers.origin, referrer = req.headers.referer;
  let referrerOrigin;
  if (referrer) {
    try { referrerOrigin = new URL(referrer).origin; } catch { referrerOrigin = 'invalid'; }
  }
  need((site === undefined || site === 'same-origin' || site === 'none') &&
    (source === undefined || source === origin) && (!referrer || referrerOrigin === origin) &&
    (safe || source === origin || referrerOrigin === origin || site === 'same-origin'),
    403, 'invalid_origin', '请在工作台内操作。');
}

function matches(parts, expected) {
  return parts.length === expected.length && expected.every((value, i) => value === ':' || value === parts[i]);
}

function dated(media) {
  return existsSync(join(dir, 'media', media.fileName));
}

async function api(req, res, url, parts) {
  const method = req.method;
  const is = (...pattern) => matches(parts, pattern);
  if(parts[0]==='interactions')return interactionApi(req,res,url,parts,store,readJson,json);
  if(['session','accounts','auth','me'].includes(parts[0]))return accountApi(req,res,parts.join('/'),store,readJson,json);
  const state=store.read(),user=readSession(req,state);
  need(user,401,'unauthorized','请先登录。');
  if(await handleStepDocuments({req,res,url,parts,store,user,dir,binary,runner,documents,readJson,json,streamFile}))return;
  if (lanDeployment && user.role === 'viewer') {
    const projectRead = method === 'GET' && (is('projects') || is('projects', ':') || is('projects', ':', 'versions'));
    const publishedMedia = ['GET','HEAD'].includes(method) && (is('projects', ':', 'cover') || is('media', 'exports', ':'));
    need(projectRead || publishedMedia, 403, 'forbidden', '观看者只能读取已发布的视频。');
  }
  if (is('settings','deepseek') && ['GET','PUT','DELETE'].includes(method)) {
    need(user.role==='admin',403,'forbidden','请联系超级管理员设置 AI 密钥。');
    if (method==='PUT') await saveKey(dir,(await readJson(req)).apiKey);
    if (method==='DELETE') await removeKey(dir);
    return json(res,keyStatus(dir));
  }
  const key = parts[1];
  if (is('projects') && method === 'GET') {
    const projects = Object.values(state.projects)
      .filter(p => projectVisible(p, user))
      .reverse().map(p => projectView(state, p, user));
    const folders = canTeach(user) ? (state.modelFolders ?? []) : [];
    const models = [...new Set([...folders, ...projects.map(p => p.model)].filter(Boolean))];
    if(user.role === 'viewer') return json(res, { projects, models });
    const at=Date.now();
    const deletedProjects = Object.values(state.projects).filter(p => p.deletedAt && !expired(p,at))
      .map(({id,name,model,deletedAt}) => ({id,name,model,deletedAt})).sort((a,b) => b.deletedAt.localeCompare(a.deletedAt));
    const foldersInTrash=(state.deletedModels??[]).filter(m=>!expired(m,at));
    const nextExpiry=[...deletedProjects,...foldersInTrash].reduce((next,item)=>Math.min(next,expiresAt(item)),Infinity);
    return json(res, { projects, models, deletedProjects, deletedModels:foldersInTrash.map(m=>m.name),
      trashExpiresAt:Number.isFinite(nextExpiry)?nextExpiry:null });
  }
  if (is('projects', ':') && method === 'DELETE' || is('projects', ':', 'restore') && method === 'POST') {
    const result = store.change(s => {
      if(method==='POST')need(s.projects[key] && !expired(s.projects[key]),410,'gone','这条回收站记录已过期或已移除。');
      const p = get(s.projects, key);
      need(canTeach(user), 403, 'forbidden', '观看者无法管理项目。');
      if(method === 'DELETE'){
        if(!p.deletedAt){
          p.deletedAt=now();
          if(p.model && !(s.modelFolders ??= []).includes(p.model))s.modelFolders.push(p.model);
        }
      } else {
        delete p.deletedAt;
        if(p.model) activateModel(s,p.model);
      }
      return {id:p.id,deletedAt:p.deletedAt ?? null};
    });
    return json(res,result);
  }
  if(is('models') && method === 'DELETE'){
    need(canTeach(user),403,'forbidden','只有教学者可以管理机型');
    const model=requiredText((await readJson(req)).name,80,'机型');
    store.change(s=>{
      need(!Object.values(s.projects).some(p=>!p.deletedAt && p.model===model),409,'model_not_empty','该机型还有项目，请先移入回收站');
      if((s.deletedModels ??= []).some(m=>m.name===model))return;
      need((s.modelFolders ?? []).includes(model),404,'not_found','找不到机型');
      s.modelFolders=s.modelFolders.filter(m=>m!==model);
      s.deletedModels.push({name:model,deletedAt:now()});
    });
    return json(res,{model});
  }
  if ((is('models') || is('models','restore')) && method === 'POST') {
    need(canTeach(user), 403, 'forbidden', '仅教学者可管理机型');
    const input = await readJson(req);
    const name = requiredText(input.name, 80, '机型');
    const model = store.change(s => {
      if(is('models','restore'))need(s.deletedModels?.some(m=>m.name===name && !expired(m)),410,'gone','这条回收站记录已过期或已移除。');
      return activateModel(s,name);
    });
    return json(res, { model }, 201);
  }
  if (is('projects', ':', 'cover') && ['GET','HEAD'].includes(method)) {
    const project = projectAccess(state, key, user, allRoles);
    let input, source, fileId, duration;
    if (project.publication) {
      const exp = get(state.exports, project.publication.exportId);
      const job = get(state.jobs, exp.jobId);
      input = join(dir, 'media', job.fileName);
      fileId = exp.id;
      duration = job.plan.durationMs;
    } else {
      source = get(state.assets, project.sourceId);
      if (!source.deferredAssembly) input = join(dir,'uploads',source.storageName);
      fileId = source.id;
      duration = source.durationMs;
    }
    const output = join(dir, 'media', fileId + '-cover.jpg');
    if (!existsSync(output)) {
      if (!covers.has(fileId)) {
        const seconds = Math.max(0, Math.min(1, duration / 4000, (duration - 80) / 1000));
        const build = async () => makeCover(binary, input ?? await editingVideo(binary,dir,source,state.assets), output, seconds);
        covers.set(fileId, build().finally(() => covers.delete(fileId)));
      }
      await covers.get(fileId);
    }
    return streamFile(req, res, output, 'image/jpeg');
  }
  if (is('projects') && method === 'POST') {
    need(canTeach(user), 403, 'forbidden', '观看者无法创建项目');
    const input = await readJson(req);
    const project = {
      id: id('p'), name: requiredText(input.name, 100, '项目名'),
      model: optionalText(input.model, 80, '机型'), station: optionalText(input.station, 80, '工位'),
      createdAt: now(), createdBy: user.userId, members: [user.userId],
      sourceId: null, sourceVersion: 0, manualIds: [], publication: null, publications: [],
    };
    const result = store.change(state => {
      if(project.model)project.model=activateModel(state,project.model);
      state.projects[project.id] = project;
      return projectView(state, project, user);
    });
    return json(res, result, 201);
  }
  if (is('projects', ':') && method === 'GET') return json(res, projectView(state, projectAccess(state, key, user, allRoles), user));
  if (is('projects', ':', 'uploads') && method === 'POST') {
    const input = await readJson(req);
    const view = store.change(state => {
      const project = projectAccess(state, key, user);
      const { kind } = input;
      need(Object.hasOwn(maxSizes, kind), 422, 'invalid_kind', '请选择视频、录音或手册');
      if (kind==='video' && input.byteLength>maxVideoBytes) throw new ApiError(422,'video_too_large','每段视频最多 3 GB');
      const upload = {
        id: id('up'), projectId: key, kind, filename: requiredText(input.filename, 200, '文件名'),
        byteLength: int(input.byteLength, 1, maxSizes[kind], 'byteLength'), createdAt: now(),
        createdBy: user.userId, mimeType: 'application/octet-stream', completedId: null,
      };
      if(kind==='video')upload.stageClip=input.stageClip===true;
      if (kind === 'recording') {
        upload.libraryVoice=input.libraryVoice===true;
        const asset = get(state.assets, input.assetId ?? project.sourceId);
        need(asset.kind === 'video' && asset.projectId === key, 422, 'invalid_asset', '请选择本项目原片');
        const mimeType = String(input.mimeType ?? '').split(';')[0].toLowerCase();
        const supported = ['video/mp4','audio/x-m4a','audio/mp4a-latm','audio/webm', 'video/webm', 'audio/ogg', 'audio/mp4', 'audio/wav', 'audio/x-wav', 'audio/mpeg'];
        need(supported.includes(mimeType), 422, 'invalid_recording_type', '请选择 WAV、WebM、Ogg、MP4 或 MP3 录音');
        if(input.takeOrigin && upload.libraryVoice)upload.takeOrigin=takeOrigin(state,project,input.takeOrigin);
        Object.assign(upload, { assetId: asset.id, sourceMs: int(input.sourceMs, 0, asset.durationMs - 1, 'sourceMs'), mimeType });
      } else if (kind === 'manual') {
        upload.label = optionalText(input.label, 100, '手册名称') || upload.filename;
        upload.page = input.page == null ? null : int(input.page, 1, 10000, '页码');
      }
      state.uploads[upload.id] = upload;
      return uploadView(state, upload);
    });
    return json(res, view, 201);
  }
  if (parts[0] === 'uploads') {
    const upload = get(state.uploads, key);
    projectAccess(state, upload.projectId, user);
    if (is('uploads', ':') && method === 'GET') return json(res, uploadView(state, upload));
    if (is('uploads', ':') && method === 'PUT') {
      return json(res, await withLock(uploads, key, () => putUpload(req, get(store.read().uploads, key))));
    }
    if (is('uploads', ':', 'complete') && method === 'POST') {
      await readJson(req);
      return json(res, await withLock(uploads, key, () => completeUpload(get(store.read().uploads, key), user)));
    }
  }
  if(is('projects',':','assembly') && method==='POST'){
    const input=await readJson(req),p=projectAccess(state,key,user);
    need(input.sourceId===p.sourceId,409,'source_changed','原片已变化，请刷新');
    const src=await prepareAssembly(binary,dir,state,p,input.clips);
    store.change(fresh=>installAssembly(fresh,projectAccess(fresh,key,user),input.sourceId,src));
    return json(res,assetView(src));
  }
  if(is('projects',':','workspace') && method==='GET'){
    const p=projectAccess(state,key,user),src=state.assets[p.sourceId];
    const assets=Object.values(state.assets).filter(a=>a.projectId===key);
    return json(res,{sourceId:p.sourceId,rev:src?.workspaceRev??0,clips:clipsOf(src),videos:assets.filter(a=>a.kind==='video'&&!a.clips).map(assetView),
      recordings:assets.filter(a=>a.kind==='recording').map(assetView),voices:src?.voices??[],showChapters:!!src?.showChapters,muteOriginal:!!src?.muteOriginal});
  }
  if(is('projects',':','workspace') && method==='PATCH'){
    const input=await readJson(req);
    return json(res,store.change(fresh=>{
      const p=projectAccess(fresh,key,user),src=get(fresh.assets,p.sourceId);
      need(input.sourceId===src.id && input.rev===(src.workspaceRev??0),409,'conflict','设置有更新，请刷新后重试');
      if(input.voices!==undefined){
        const voices=voicePlacements(fresh,src,input.voices);
        const notes=Object.values(fresh.annotations).filter(n=>n.assetId===src.id&&!n.deleted);
        for(const v of voices.filter(v=>v.mode==='pause')){
          const prior=src.voices?.find(old=>old.id===v.id);
          const previous=prior?.annotationId&&notes.find(n=>n.id===prior.annotationId);
          if(previous && v.sourceMs!==prior.sourceMs){
            const moved={...previous,sourceMs:v.sourceMs,rev:previous.rev+1,updatedAt:now(),updatedBy:user.userId};
            fresh.annotations[moved.id]=moved;fresh.annotationHistory[moved.id].push(moved);
            notes[notes.indexOf(previous)]=moved;
          }
          const match=notes.find(n=>['pause','freezeZoom'].includes(n.kind)&&Math.round(n.sourceMs/40)===Math.round(v.sourceMs/40));
          if(match)v.annotationId=match.id;
        }
        makePlaybackPlan(src,notes,(src.preparation?.cards??[]).filter(c=>c.enabled&&c.items.length),voices);
        src.voices=voices;
      }
      if(input.showChapters!==undefined)src.showChapters=input.showChapters===true;
      if(input.muteOriginal!==undefined){
        need(typeof input.muteOriginal==='boolean',422,'invalid_mute','原声设置无效');
        src.muteOriginal=input.muteOriginal;
      }
      src.workspaceRev=(src.workspaceRev??0)+1;return {rev:src.workspaceRev,voices:src.voices??[]};
    }));
  }
  if(is('projects',':','polish') && method==='POST'){
    projectAccess(state,key,user);const input=await readJson(req),text=requiredText(input.text,140,'讲解词');
    const direction=optionalText(input.direction,200,'补充要求');
    const apiKey=await readKey(dir);
    need(apiKey,503,'ai_key','先填入 DeepSeek API Key，再点「AI 优化讲解词」。');
    const response=await fetch('https://api.deepseek.com/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},body:JSON.stringify({
      model:process.env.SOP_AI_MODEL||'deepseek-flash',messages:[{role:'system',content:'你是给车间新人写讲解词的师傅。仅用提供的事实写一到两句可直接念的中文讲解，保留顺序、名称和参数，不猜测规格或安全要求。只返回讲解词，最多140字。'},{role:'user',content:JSON.stringify({原话:text,补充要求:direction})}]})}).catch(()=>null);
    if(response?.status===401)throw new ApiError(422,'ai_key_invalid','DeepSeek 未接受这个 API Key，请检查后重新保存。');
    if(response?.status===402)throw new ApiError(422,'ai_balance','DeepSeek 账户余额不足，请充值后重试。');
    need(response?.ok,502,'ai_offline','AI 暂时无法响应，原文已保留，请重试。');
    const result=(await response.json()).choices?.[0]?.message?.content?.trim();
    return json(res,{text:requiredText(result,140,'AI 返回的讲解词')});
  }
  if(is('projects',':','share') && method==='GET'){
    const p=projectAccess(state,key,user);need(p.publication,409,'unpublished','请先发布培训片');
    const token=p.watchToken??store.change(fresh=>projectAccess(fresh,key,user).watchToken??=id('watch'));
    return json(res,await shareInfo(token,port));
  }
  if (parts[0]==='projects' && parts.length===3 && ['preparation','card-preview','note-image'].includes(parts[2]) && method==='POST') {
    const input=await readJson(req);
    const project=projectAccess(state,key,user);
    need(project.sourceId===input.assetId,409,'source_changed','原片已变化，请刷新页面');
    const asset=get(state.assets,project.sourceId);
    if (parts[2]==='preparation') {
      const result=store.change(fresh=>{
        const owner=projectAccess(fresh,key,user), src=get(fresh.assets,owner.sourceId);
        need(src.id===input.assetId && input.rev===(src.preparation?.rev ?? 0),409,'card_conflict','卡片已有更新，请刷新后重试');
        need(Array.isArray(input.cards) && input.cards.length<=100,422,'invalid_cards','步骤卡片过多');
        const cards=input.cards.map(c=>cardValues(fresh,src,c)).sort((a,b)=>a.sourceMs-b.sourceMs);
        cards.forEach((card,i)=>{card.pageId='page-'+i;});
        src.preparation={rev:input.rev+1,cards};
        return src.preparation;
      });
      return json(res,result);
    }
    const card=parts[2]==='card-preview';
    const step=card && input.type==='step' ? stepCards(asset.clips).find(c=>c.pageId===input.pageId) : null;
    const values=step ?? (card ? cardValues(state,asset,input) : {text:requiredText(input.text,140,'备注'),textStyle:noteStyle(input.textStyle)});
    if(card && !step)need(values.items.length,422,'empty_card','请至少添加一项实物');
    const png=await paintOverlay(dir,step?'step':card?'card':'note',asset,values,state.assets);
    const [w,h]=canvasSize(asset.displayAspect || asset.width/asset.height,1280);
    return json(res,{url:'data:image/png;base64,'+png.toString('base64'),width:png.readUInt32BE(16)/w,height:png.readUInt32BE(20)/h});
  }
  if (is('projects', ':', 'playback-plan') && method === 'GET') {
    const project=projectAccess(state,key,user);
    const asset=get(state.assets,project.sourceId);
    const notes=Object.values(state.annotations).filter(a=>a.projectId===key && a.assetId===asset.id && !a.deleted);
    const cards=(asset.preparation?.cards || []).filter(c=>c.enabled && c.items.length);
    return json(res,makePlaybackPlan(asset,notes,cards,asset.voices??[]));
  }
  if (is('projects', ':', 'annotations') && method === 'GET') {
    projectAccess(state, key, user);
    const includeDeleted = url.searchParams.get('includeDeleted') === '1';
    const assetId = url.searchParams.get('assetId');
    const annotations = Object.values(state.annotations).filter(a =>
      a.projectId === key && (includeDeleted || !a.deleted) && (!assetId || a.assetId === assetId))
      .sort((a, b) => a.sourceMs - b.sourceMs || a.label.localeCompare(b.label));
    return json(res, { annotations });
  }
  if (is('projects', ':', 'annotations') && method === 'POST') {
    const input = await readJson(req);
    const annotation = store.change(state => {
      const project = projectAccess(state, key, user);
      const values = annotationValues(state, project, input);
      need(!values.deleted, 422, 'invalid_annotation', '新批注不能从已删除状态创建');
      const existing = Object.values(state.annotations).filter(a => a.projectId === key && a.assetId === values.assetId);
      let label = values.label;
      if (!label) {
        let next = 1;
        const used = new Set(existing.map(a => a.label));
        while (used.has('A' + String(next).padStart(2, '0'))) next++;
        label = 'A' + String(next).padStart(2, '0');
      }
      need(!existing.some(a => a.label.toUpperCase() === label.toUpperCase()), 409, 'duplicate_label', '此原片已有相同标号');
      const result = { ...values, label, id: id('a'), projectId: key, rev: 1, updatedAt: now(), updatedBy: user.userId };
      state.annotations[result.id] = result;
      state.annotationHistory[result.id] = [result];
      return result;
    });
    return json(res, annotation, 201);
  }
  if (is('annotations', ':') && (method === 'PATCH' || method === 'DELETE')) {
    const input = method === 'PATCH' ? await readJson(req) : { rev: Number(url.searchParams.get('rev')), deleted: true };
    const annotation = store.change(state => {
      const current = get(state.annotations, key);
      const project = projectAccess(state, current.projectId, user);
      need(input.rev === current.rev, 409, 'revision_conflict', '批注已有更新，请重新读取后修改', { current });
      need(input.assetId == null || input.assetId === current.assetId, 422, 'invalid_asset', '批注不可改绑原片');
      const values = annotationValues(state, project, input, current);
      const label = values.label ?? current.label;
      need(!Object.values(state.annotations).some(a => a.id !== key && a.assetId === current.assetId &&
        a.label.toUpperCase() === label.toUpperCase()), 409, 'duplicate_label', '此原片已有相同标号');
      const updated = { ...current, ...values, label, rev: current.rev + 1, updatedAt: now(), updatedBy: user.userId };
      state.annotations[key] = updated;
      state.annotationHistory[key].push(updated);
      const src=state.assets[current.assetId];
      if(src.voices?.some(v=>v.annotationId===key)){
        src.voices=src.voices.map(v=>v.annotationId!==key?v:updated.deleted||!['pause','freezeZoom'].includes(updated.kind)?{...v,annotationId:null}:{...v,sourceMs:updated.sourceMs});
        src.workspaceRev=(src.workspaceRev??0)+1;
      }
      return updated;
    });
    return json(res, annotation);
  }
  if (parts[0] === 'recordings') {
    const recording = get(state.assets, key);
    need(recording.kind === 'recording', 404, 'not_found', '找不到录音');
    projectAccess(state, recording.projectId, user);
    if (is('recordings', ':', 'transcribe') && method === 'POST') {
      const input = await readJson(req);
      const result = await withLock(transcribing, key, async () => {
        const saved = get(store.read().assets, key);
        if (saved.transcription?.status === 'succeeded' && input.force !== true) return saved.transcription;
        const base = { engine: 'windows-system-speech', mode: 'local_asr', attemptedAt: now(),
          attempt: (saved.transcription?.attempt ?? 0) + 1 };
        let transcription;
        try {
          const output = await recognize(binary, join(dir, 'uploads', saved.storageName), join(dir, 'temp'), join(app, 'server', 'transcribe.ps1'));
          transcription = { ...base, status: 'succeeded', text: output.text, confidence: output.confidence, error: null };
        } catch (error) {
          transcription = { ...base, status: 'failed', text: '', error: error.message.slice(0, 1200) };
        }
        store.change(state => { get(state.assets, key).transcription = transcription; });
        return transcription;
      });
      return json(res, { id: key, transcription: result });
    }
    if (is('recordings', ':') && method === 'PATCH') {
      const input = await readJson(req);
      const result = store.change(state => {
        const saved = get(state.assets, key);
        saved.confirmedText = requiredText(input.confirmedText, 140, '确认文字');
        saved.confirmedBy = user.userId;
        saved.confirmedAt = now();
        return assetView(saved);
      });
      return json(res, result);
    }
  }
  if (is('projects', ':', 'drafts') && method === 'POST') {
    const input = await readJson(req);
    const result = store.change(state => {
      const project = projectAccess(state, key, user);
      let draft;
      let reusedDraft = true;
      if (input.draftId) {
        draft = get(state.drafts, input.draftId);
        need(draft.projectId === key, 422, 'invalid_draft', '请选择当前项目草稿');
        if(input.enhanceDetails===true && !draft.superResolution){
          need(holdModelFor(draft.annotations),422,'no_boxed_hold','该版本没有画框的定格');
          const original=draft,asset=get(state.assets,original.assetId);
          const reviewKey=digest(original.reviews ?? {});
          draft=Object.values(state.drafts).find(d=>d.parentId===original.id && d.enhancedFromReviews===reviewKey);
          if(!draft){
            reusedDraft=false;
            draft=snapshotDraft(state,project,asset,original.annotations,original.manualIds,user.userId,original);
            draft.enhancedFromReviews=reviewKey;
          }
        }
      } else {
        const asset = get(state.assets, input.assetId ?? project.sourceId);
        need(asset.projectId === key && asset.kind === 'video', 422, 'invalid_asset', '请选择项目原片');
        const annotations = Object.values(state.annotations).filter(a => a.assetId === asset.id && !a.deleted);
        need(asset.id, 422, 'empty_annotations', '请先保存批注或步骤卡片');
        const selected = input.manualIds ?? project.manualIds;
        need(Array.isArray(selected) && selected.every(id => project.manualIds.includes(id)), 422, 'invalid_manual', '请选择项目内手册');
        const manualIds = [...new Set([...selected, ...annotations.flatMap(a => a.manualId ? [a.manualId] : [])])].sort();
        const fingerprint = draftFingerprint(asset, annotations, manualIds);
        draft = Object.values(state.drafts).find(d =>
          d.projectId === project.id && !d.parentId && d.fingerprint === fingerprint);
        if (!draft) {
          reusedDraft = false;
          draft = snapshotDraft(state, project, asset, annotations, manualIds, user.userId);
        }
      }
      if (draft.approval) {
        return { draft: draftView(state, draft), job: jobView(get(state.jobs, draft.jobId)), reused: true };
      }
      const { job, reused } = queuePreview(state, draft);
      return { draft: draftView(state, draft), job: jobView(job), reused: reused && reusedDraft };
    });
    runner.kick();
    return json(res, result, 202);
  }
  if (is('projects', ':', 'versions') && method === 'GET') {
    const project = projectAccess(state, key, user, allRoles);
    const viewer = user.role === 'viewer';
    const current = project.publication?.draftId ?? null;
    const versions = Object.values(state.drafts).filter(d => d.projectId === key && (!viewer || d.id === current))
      .sort((a, b) => b.version - a.version).map(d => draftView(state, d, viewer));
    return json(res, { publishedVersionId: current, versions });
  }
  if (parts[0] === 'drafts') {
    const original = get(state.drafts, key);
    projectAccess(state, original.projectId, user);
    if(is('drafts',':','dubbing') && method==='GET')return json(res,dubbingView(state,original));
    if(is('drafts',':','dubbing') && method==='PATCH'){
      const command=await readJson(req);
      const result=store.change(fresh=>editDubbing(fresh,key,command,user.userId));
      runner.kick();return json(res,result);
    }
    if (is('drafts', ':') && method === 'GET') {
      const view=draftView(state,original);
      view.exportVariants=Object.values(state.exports).filter(exp=>exp.draftId===original.id &&
        exp.previewJobId===original.jobId && (exp.approvalId??null)===(original.approval?.id??null) && exp.profile==='1080p')
        .map(exp=>({...exportView(state,exp),error:state.jobs[exp.jobId]?.error}));
      return json(res,view);
    }
    const input = await readJson(req);
    if (is('drafts', ':', 'revisions') && method === 'POST') {
      const result = store.change(state => changeRevision(state, key, input, user));
      runner.kick();
      return json(res, result);
    }
    if (is('drafts', ':', 'reviews') && method === 'POST') {
      const result = store.change(state => writeReview(state, key, input, user));
      runner.kick();
      return json(res, result);
    }
    if (is('drafts', ':', 'exports') && method === 'POST') {
      const profile = input.profile ?? '1080p';
      need(input.showChapters===undefined||typeof input.showChapters==='boolean',422,'chapters','片段进度开关无效');
      need(profile === '1080p', 422, 'invalid_profile', '正式版请选择 1080p');
      const result = store.change(state => {
        const draft = get(state.drafts, key);
        const { exp, job, reused } = queueExport(state,draft,profile,input.showChapters??!!draft.chapters?.length);
        if (reused && job.status === 'succeeded' && !dated(job)) {
          Object.assign(job, { status: 'failed', stage: 'render', error: { code: 'file_missing', message: '正式文件缺失，可从批准版本重试' } });
        }
        return { export: exportView(state, exp), job: jobView(job), reused };
      });
      runner.kick();
      return json(res, result, 202);
    }
  }
  if (parts[0] === 'jobs') {
    const job = get(state.jobs, key);
    projectAccess(state, job.projectId, user);
    if (is('jobs', ':') && method === 'GET') return json(res, jobView(job));
    if (is('jobs', ':', 'retry') && method === 'POST') {
      await readJson(req);
      const result = store.change(state => {
        const job = get(state.jobs, key);
        if (job.status === 'failed') Object.assign(job, {
          status: 'queued', stage: 'probe', error: null, attempt: job.attempt + 1, finishedAt: null,
        });
        return jobView(job);
      });
      runner.kick();
      return json(res, result, 202);
    }
  }
  if (parts[0] === 'exports') {
    const exp = get(state.exports, key);
    projectAccess(state, exp.projectId, user);
    if (is('exports', ':') && method === 'GET') return json(res, exportView(state, exp));
    if (is('exports', ':', 'publish') && method === 'POST') {
      const request=await readJson(req);
      const publication = store.change(state => {
        const draft = get(state.drafts, exp.draftId);
        const job = get(state.jobs, exp.jobId);
        const project = get(state.projects, exp.projectId);
        const sameSnapshot = exp.approvalId ? draft.approval?.id === exp.approvalId : exp.previewJobId === draft.jobId;
        need(sameSnapshot && job.status === 'succeeded' && dated(job),
          409, 'export_required', '须从已批准版本成功导出后才能发布');
        const publisher=readSession(req,state);
        need(canTeach(publisher),403,'forbidden','发布需要有效的教学者或管理员账号。');
        projectAccess(state,exp.projectId,publisher);
        if(Object.hasOwn(request,'stepRevision')){
          const list=draftStepsView(state,draft.id,publisher);
          need(request.previewJobId===list.previewJobId && request.stepRevision===list.revision,409,'steps_changed','步骤清单已更新，请刷新后再发布。');
        }
        function attachVersion(pub){
          const ready=attachStepDocument(state,project,pub,dir);
          if(Object.hasOwn(request,'stepDocumentId'))need((ready.stepDocumentId??null)===request.stepDocumentId,
            409,'steps_changed','步骤 PDF 已更新，请刷新成片预览，核对下载内容后再发布。');
          return ready;
        }
        project.watchToken??=id('watch');
        if (project.publication?.exportId === exp.id) return attachVersion(project.publication);
        const published = {
          id: id('pub'), projectId: project.id, draftId: draft.id, exportId: exp.id,
          url: '/api/media/exports/'+exp.id, publishedAt: now(), publishedBy: user.userId,
        };
        project.publication = published;
        project.publications.push(published);
        return attachVersion(published);
      });
      return json(res, publication);
    }
  }
  if (is('media', ':', ':') && (method === 'GET' || method === 'HEAD')) {
    const mediaId = parts[2];
    if (key === 'assets') {
      const asset = get(state.assets, mediaId);
      projectAccess(state, asset.projectId, user);
      const file = asset.kind==='video' ? await editingVideo(binary,dir,asset,state.assets)
        : asset.proxyName ? join(dir,'media',asset.proxyName) : join(dir,'uploads',asset.storageName);
      return streamFile(req, res, file, asset.mimeType);
    }
    if (key === 'jobs') {
      const job = get(state.jobs, mediaId);
      projectAccess(state, job.projectId, user);
      need(!job.exportId && job.status === 'succeeded', 404, 'media_not_ready', '预览文件尚不可读');
      return streamFile(req, res, join(dir, 'media', job.fileName), 'video/mp4');
    }
    if (key === 'exports') {
      const exp = get(state.exports, mediaId);
      const project = projectAccess(state, exp.projectId, user, allRoles);
      if (user.role === 'viewer') need(project.publication?.exportId === mediaId, 403, 'forbidden', '只能观看此项目当前发布版');
      const job = get(state.jobs, exp.jobId);
      need(job.status === 'succeeded', 404, 'media_not_ready', '正式文件尚不可读');
      const download=url.searchParams.get('download')==='1';
      return streamFile(req, res, join(dir, 'media', job.fileName), 'video/mp4',
        {download, name:mp4Filename(download ? url.searchParams.get('name') : '',project.name)});
    }
  }
  throw new ApiError(404, 'not_found', '找不到接口');
}

function changeRevision(state, key, input, user) {
  const original = get(state.drafts, key);
  const project = get(state.projects, original.projectId);
  const asset = get(state.assets, original.assetId);
  if (input.action === 'copy') {
    const copyFingerprint=draftFingerprint(asset,original.annotations,original.manualIds,original.cards ?? [],!!original.muteOriginal);
    let draft = Object.values(state.drafts).find(d => d.copyOf === key && !d.jobId && d.fingerprint === copyFingerprint);
    const reused = Boolean(draft);
    if (!draft) {
      draft = snapshotDraft(state, project, asset, original.annotations, original.manualIds, user.userId, original);
      draft.copyOf = key;
    }
    return { draft: draftView(state, draft), reused };
  }
  if (input.action === 'propose') {
    const change = revisionProposal(original, input);
    const fingerprint = digest([key, original.fingerprint, change]);
    let proposal = Object.values(state.proposals).find(p => p.fingerprint === fingerprint);
    if (!proposal) {
      proposal = { ...change, id: id('r'), draftId: key, base: original.fingerprint, fingerprint,
        createdAt: now(), createdBy: user.userId, resultDraftId: null };
      state.proposals[proposal.id] = proposal;
    }
    const { base, fingerprint: ignored, ...view } = proposal;
    return { proposal: view };
  }
  need(input.action === 'confirm', 422, 'invalid_action', '请选择复制、提出修改或确认修改');
  const proposal = get(state.proposals, input.proposalId);
  need(proposal.draftId === key, 422, 'invalid_proposal', '建议不属于当前版本');
  if (proposal.resultDraftId) {
    const draft = get(state.drafts, proposal.resultDraftId);
    return { draft: draftView(state, draft), job: jobView(get(state.jobs, proposal.resultJobId)), reused: true };
  }
  need(proposal.base === original.fingerprint, 409, 'baseline_mismatch', '草稿已经变化，请重新预览差异');
  const items = original.annotations.map(a => a.id === proposal.annotationId ? { ...a, ...proposal.after } : a);
  let draft;
  if (original.copyOf && !original.jobId && !original.approval) {
    draft = original;
    draft.annotations = snapshotAnnotations(items);
    draft.detailInset = true;
    draft.superResolution = holdModelFor(items);
    draft.fingerprint = draftFingerprint(asset, items, original.manualIds, original.cards ?? [],!!original.muteOriginal);
    draft.issues = detectIssues(items);
  } else draft = snapshotDraft(state, project, asset, items, original.manualIds, user.userId, original);
  delete draft.reviews[proposal.annotationId];
  draft.mode = proposal.mode;
  draft.lastProposalId = proposal.id;
  draft.revision = { proposalId: proposal.id, annotationId: proposal.annotationId, label: proposal.label,
    before: proposal.before, after: proposal.after, text: proposal.text, mode: proposal.mode, confirmedBy: user.userId, confirmedAt: now() };
  if (original.id !== draft.id) draft.revision.baselineDraftId = original.id;
  proposal.resultDraftId = draft.id;
  const { job, reused } = queuePreview(state, draft);
  proposal.resultJobId = job.id;
  return { draft: draftView(state, draft), job: jobView(job), reused };
}

function writeReview(state, key, input, user) {
  const draft = get(state.drafts, key);
  if (input.action === 'approve' && draft.approval) return draftView(state, draft);
  need(!draft.approval && !draft.latestExportId, 409, 'approved_readonly', '已批准版本只读，请复制后修改');
  if (input.action === 'approve') {
    const blockers = approvalBlockers(draft);
    need(!blockers.length, 409, 'review_blocked', '仍有未处置批注或待核实疑点', { blockers });
    const job = draft.jobId ? get(state.jobs, draft.jobId) : null;
    need(job?.status === 'succeeded' && dated(job), 409, 'preview_required', '请先完成该版本草稿渲染');
    draft.approval = { id: id('ap'), approvedAt: now(), approvedBy: user.userId,
      fingerprint: digest([draft.fingerprint, draft.reviews, job.fingerprint]) };
  } else {
    need(input.action === 'item', 422, 'invalid_action', '请选择逐条审核或批准整片');
    const item = draft.annotations.find(a => a.id === input.annotationId);
    need(item, 422, 'invalid_annotation', '请选择此版本的批注');
    const { decision } = input;
    need(['confirmed', 'returned', 'skipped'].includes(decision), 422, 'invalid_decision', '请选择确认、退回或跳过');
    const note = optionalText(input.note, 500, '审核依据');
    need((decision === 'confirmed' && input.resolved !== true) || note, 422, 'review_note_required', '请记录处置理由或核实依据');
    const wasSkipped = currentReview(draft, item)?.decision === 'skipped';
    draft.reviews[item.id] = {
      decision, note, resolved: decision === 'confirmed' && input.resolved === true, at: now(), by: user.userId, rev: item.rev,
    };
    const skipped = decision === 'skipped';
    if (draft.jobId && wasSkipped !== skipped) queuePreview(state, draft);
  }
  return draftView(state, draft);
}

async function handleRequest(req, res) {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = decodeURIComponent(url.pathname);
    const local=localAccountHost(req);
    const remoteAccount=['/login','/login.js','/account.css','/mayi-ui.css','/api/session','/api/auth/status'].includes(path) || remoteInteractionPath(path);
    if(lanDeployment)checkLanOrigin(req, path);
    if(!lanDeployment && !local && publicBase?.protocol==='https:' && !trustedHttps(req) &&
        (path.startsWith('/watch/') || remoteAccount)){
      if(['GET','HEAD'].includes(req.method) && req.headers.host!==publicBase.host){
        res.writeHead(303,{Location:publicBase.origin+url.pathname+url.search,'Cache-Control':'no-store'});return res.end();
      }
      need(false,403,'https_required','请通过已配置的 HTTPS 地址登录。');
    }
    if(path.startsWith('/watch/'))return serveWatch(req,res,path,store,dir,streamFile);
    need(lanDeployment || local || remoteAccount,403,'local_editor','此地址仅提供已发布视频的观看页');
    const externalPage=['GET','HEAD'].includes(req.method) && req.headers['sec-fetch-mode']==='navigate' &&
      req.headers['sec-fetch-dest']==='document' && (path==='/login' || (path==='/' && url.searchParams.get('tab')==='published'));
    if(!lanDeployment)sameOrigin(req,externalPage);
    if (path === '/api' || path.startsWith('/api/')) {
      const parts = path.slice(5).split('/').filter(Boolean);
      return await api(req, res, url, parts);
    }
    need(req.method === 'GET' || req.method === 'HEAD', 405, 'invalid_method', '此路径只支持 GET 或 HEAD');
    const file = resolve(web, path === '/' ? 'index.html' : path==='/login'?'login.html':path==='/account'?'account.html':'.'+path);
    need(file.startsWith(web + sep), 404, 'not_found', '找不到页面');
    if (path === '/' && !existsSync(file)) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('泵类 SOP 本地接口已启动。前端入口为 app/web/index.html。');
    }
    streamFile(req, res, file, webMime[extname(file).toLowerCase()] ?? 'application/octet-stream');
  } catch (error) {
    if (res.headersSent || res.destroyed) return;
    if (!(error instanceof ApiError)) console.error(error);
    json(res, { error: {
      code: error.code && error instanceof ApiError ? error.code : 'internal_error',
      message: error instanceof ApiError ? error.message : '本地服务处理失败',
      details: error.details ?? {},
    } }, error.status ?? 500);
  }
}
function listen(server, address, number) {
  server.requestTimeout = 600_000;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(number, address, () => { server.off('error', reject); resolve(server.address().port); });
  });
}
const server = tlsOptions ? createHttpsServer(tlsOptions, handleRequest) : createServer(handleRequest);
const boundPort = await listen(server, host, port);
// A certificate for the LAN address need not cover localhost. Keep bootstrap local to the server.
if (lanDeployment && isIPv4(host) && host !== '0.0.0.0' && !host.startsWith('127.')) {
  try { await listen(createServer(handleRequest), '127.0.0.1', boundPort); }
  catch (error) { server.close(); throw error; }
}
console.log('SOP ' + (tlsOptions ? 'https://' : 'http://') + (host.includes(':')?'['+host+']':host) + ':' + boundPort + '/  data=' + dir);
