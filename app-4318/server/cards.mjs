import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { get, int, need, optionalText, requiredText } from './state.mjs';

const python = process.env.SOP_IMAGE_PYTHON || fileURLToPath(new URL('../../work/realesrnet/python/python.exe',import.meta.url));
const painter = fileURLToPath(new URL('overlays.py',import.meta.url));
const exec = promisify(execFile);

export function cardValues(state,asset,input) {
  const stepName=requiredText(input.stepName,50,'步骤名称');
  const sourceMs=int(input.sourceMs,0,asset.durationMs-1,'步骤开始时间');
  const durationMs=int(input.durationMs,400,30000,'卡片显示时长');
  need(Array.isArray(input.items) && input.items.length<=6,422,'card_items','每张卡最多放 6 项');
  const items=input.items.map(row=>{
    need(['material','tool'].includes(row.category),422,'invalid_category','请选择材料或工具');
    const name=requiredText(row.name,40,'名称'), spec=optionalText(row.spec,80,'型号或规格');
    const photo=row.imageId?get(state.assets,row.imageId):null;
    need(!photo || photo.kind==='cardImage' && photo.projectId===asset.projectId,422,'invalid_image','请选择本项目的实物图');
    return {category:row.category,name,spec,imageId:photo?.id??null};
  });
  return {stepName,sourceMs,durationMs,enabled:input.enabled===true,items};
}

export function canvasSize(aspect,longSide,alignment=4) {
  const aligned=n=>Math.max(alignment,Math.round(n/alignment)*alignment);
  return aspect>=1 ? [aligned(longSide),aligned(longSide/aspect)] : [aligned(longSide*aspect),aligned(longSide)];
}

export async function paintOverlay(dir,kind,asset,data,assets) {
  const temp=await mkdtemp(join(dir,'temp','overlay-'));
  try {
    const [width,height]=canvasSize(asset.displayAspect || asset.width/asset.height,1280);
    const items=data.items?.map(item=>({...item,path:item.imageId?join(dir,'uploads',get(assets,item.imageId).storageName):null}));
    const input=join(temp,'input.json'), output=join(temp,'overlay.png');
    await writeFile(input,JSON.stringify({...data,items,kind,width,height}));
    await exec(python,[painter,input,output],{windowsHide:true,timeout:45000});
    return await readFile(output);
  } finally {await rm(temp,{recursive:true,force:true});}
}
