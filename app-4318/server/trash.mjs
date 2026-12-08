import {unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {editingFilename} from './assembly.mjs';
import {detailFilename,detailSar} from './detail.mjs';
import {previewSize} from './media.mjs';
import {purgeProjectInteractions} from './interaction-tables.mjs';

const week=7*24*60*60*1000;
export const expiresAt=item=>Date.parse(item.deletedAt)+week;
export const expired=(item,at=Date.now())=>expiresAt(item)<=at;

// Compare owners before unlinking. Several projects can use the same editing copy or detail image.
function ownedFiles(state,include){
  const files=new Set();
  const add=(folder,name)=>{
    if(typeof name==='string' && /^[a-z\d_-][a-z\d_.-]*$/i.test(name))files.add(folder+'/'+name);
  };
  for(const upload of Object.values(state.uploads))if(include(upload.projectId))add('uploads',upload.id+'.bin');
  for(const asset of Object.values(state.assets)){
    if(!include(asset.projectId))continue;
    add('uploads',asset.storageName);
    add('media',asset.proxyName);
    if(asset.kind==='video'){
      add('media',editingFilename(asset));
      add('media',asset.id+'-cover.jpg');
    }
  }
  for(const exp of Object.values(state.exports))if(include(exp.projectId))add('media',exp.id+'-cover.jpg');
  for(const doc of Object.values(state.stepDocuments??{}))if(include(doc.projectId))add('media',doc.id+'.pdf');
  for(const job of Object.values(state.jobs)){
    if(!include(job.projectId))continue;
    add('media',job.fileName);
    const asset=state.assets[state.drafts[job.draftId]?.assetId];
    if(!asset || !job.plan?.superResolution)continue;
    const [w,h]=previewSize(asset);
    for(const segment of job.plan.segments){
      // Older draft jobs used the original-resolution cache, too.
      add('detail-cache',detailFilename(asset,segment,detailSar(asset)));
      if(job.kind==='draft')add('detail-cache-preview',detailFilename(asset,segment,detailSar({width:w,height:h,displayAspect:w/h})));
    }
  }
  return files;
}

function needsSweep(s,at){
  return s.trashFilesToRetry?.length || Object.values(s.projects).some(p=>expired(p,at)) ||
    s.deletedModels?.some(m=>typeof m==='string' || expired(m,at));
}

export function sweepTrash(store,dir,at=Date.now()){
  if(!needsSweep(store.read(),at))return;
  store.change((s,db)=>{
    // Old folders had names but no deletion dates. Give them one full retention period.
    s.deletedModels=(s.deletedModels??[]).map(m=>typeof m==='string'?{name:m,deletedAt:new Date(at).toISOString()}:m)
      .filter(m=>!expired(m,at));
    const running=new Set(Object.values(s.jobs).filter(j=>j.status==='running').map(j=>j.projectId));
    for(const doc of Object.values(s.stepDocuments??{}))if(doc.status==='running')running.add(doc.projectId);
    const ids=new Set(Object.values(s.projects).filter(p=>expired(p,at) && !running.has(p.id)).map(p=>p.id));
    if(!ids.size && !s.trashFilesToRetry?.length)return;
    const remove=ownedFiles(s,id=>ids.has(id));
    for(const path of s.trashFilesToRetry??[])remove.add(path);
    for(const path of ownedFiles(s,id=>!ids.has(id)))remove.delete(path);
    for(const proposal of Object.values(s.proposals)){
      if(ids.has(s.drafts[proposal.draftId]?.projectId))delete s.proposals[proposal.id];
    }
    for(const table of ['uploads','assets','annotations','drafts','exports','jobs','stepDocuments']){
      for(const item of Object.values(s[table]??{})){
        if(!ids.has(item.projectId))continue;
        if(table==='annotations')delete s.annotationHistory[item.id];
        if(table==='drafts' && s.stepLists)delete s.stepLists[item.id];
        delete s[table][item.id];
      }
    }
    purgeProjectInteractions(db,ids);
    for(const id of ids)delete s.projects[id];
    const retry=[];
    for(const path of remove){
      if(!/^(?:uploads|media|detail-cache|detail-cache-preview)\/[a-z\d_-][a-z\d_.-]*$/i.test(path))continue;
      try{unlinkSync(join(dir,path));}
      catch(error){if(error.code!=='ENOENT')retry.push(path);}
    }
    if(retry.length)s.trashFilesToRetry=retry;
    else delete s.trashFilesToRetry;
  });
}
