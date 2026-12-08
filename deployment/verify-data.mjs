import { createHash } from 'node:crypto';
import { closeSync, createReadStream, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Run only against the private staging copy, before it becomes a selectable data directory.
const root = process.argv[2];
const databaseOnly = process.argv[3]==='--database-only';
function requiredFile(folder, name) {
  if (typeof name !== 'string' || !/^[a-z0-9_-][a-z0-9._-]*$/i.test(name)) throw new Error('数据库中含有无效的工作台文件名。');
  const path = join(root,folder,name);
  const entry = statSync(path,{throwIfNoEntry:false});
  if (!entry?.isFile() || !entry.size) throw new Error('源副本缺少完整文件：'+folder+'/'+name);
  return {path,size:entry.size};
}
// FFmpeg records the lengths of the movie and media-data boxes, even in fast-start MP4s.
// Seek across the boxes so a library with long films can be checked without decoding them.
function wholeMp4(fd,size) {
  const header=Buffer.alloc(16), found=new Set();
  for(let offset=0;offset<size;){
    if(readSync(fd,header,0,8,offset)!==8)return false;
    const type=header.toString('ascii',4,8);
    let length=header.readUInt32BE(0), headerSize=8;
    if(length===1){
      if(readSync(fd,header,8,8,offset+8)!==8)return false;
      length=Number(header.readBigUInt64BE(8));headerSize=16;
    }else if(length===0)length=size-offset;
    if(!Number.isSafeInteger(length) || length<headerSize || length>size-offset)return false;
    if(length>headerSize)found.add(type);
    offset+=length;
  }
  return found.has('ftyp') && found.has('moov') && found.has('mdat');
}

function wholeStepPdf(fd,size) {
  const head=Buffer.alloc(5),tail=Buffer.alloc(Math.min(1024,size));
  if(readSync(fd,head,0,head.length,0)!==5 || head.toString('ascii')!=='%PDF-')return false;
  if(readSync(fd,tail,0,tail.length,size-tail.length)!==tail.length)return false;
  const end=/startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail.toString('latin1'));
  return end!==null && Number(end[1])>0 && Number(end[1])<size;
}

const checkedMedia=new Set();
function checkMedia(name) {
  if(checkedMedia.has(name))return;
  const file=requiredFile('media',name);
  const check=/\.mp4$/i.test(name)?wholeMp4:/\.pdf$/i.test(name)?wholeStepPdf:null;
  if(check){
    const fd=openSync(file.path,'r');
    try{if(!check(fd,file.size))throw new Error('源副本中的文件不完整或格式有误：media/'+name);}
    finally{closeSync(fd);}
  }
  checkedMedia.add(name);
}

async function verify() {
  const db = new DatabaseSync(join(root,'sop.sqlite'),{readOnly:true,allowExtension:false});
  let state;
  try {
    db.exec('PRAGMA trusted_schema=OFF');
    if (!databaseOnly && db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('SQLite 完整性检查失败。');
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='demo_state'").get()) throw new Error('未找到工作台数据表。');
    state = JSON.parse(db.prepare('SELECT json FROM demo_state WHERE id=1').get()?.json ?? 'null');
    if (!state || !['projects','assets','uploads','jobs'].every(k=>state[k] && typeof state[k]==='object' && !Array.isArray(state[k])))
      throw new Error('缺少工作台账号或项目使用的数据结构。');
  } finally { db.close(); }
  if (databaseOnly) return;
  const hashes = new Map();
  for (const asset of Object.values(state.assets)) {
    if (!asset.deferredAssembly) {
      const file = requiredFile('uploads',asset.storageName);
      if (Number.isSafeInteger(asset.byteLength) && file.size !== asset.byteLength)
        throw new Error('源副本文件大小与数据库不符：uploads/'+asset.storageName);
      if (asset.sha256) {
        if (!hashes.has(file.path)) {
          const hash=createHash('sha256');
          for await (const chunk of createReadStream(file.path)) hash.update(chunk);
          hashes.set(file.path,hash.digest('hex'));
        }
        if (hashes.get(file.path)!==asset.sha256) throw new Error('源副本的文件校验失败：uploads/'+asset.storageName);
      }
    }
    if (asset.proxyName) checkMedia(asset.proxyName);
  }
  for (const job of Object.values(state.jobs)) if (job.status==='succeeded') checkMedia(job.fileName);
  for (const doc of Object.values(state.stepDocuments??{})) if (doc.status==='succeeded') checkMedia(doc.id+'.pdf');
}
try { await verify(); }
catch (error) { console.error(error.message); process.exitCode=1; }
