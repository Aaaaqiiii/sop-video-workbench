import {circleBox} from '../web/freeze-layout.mjs';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,open,rename,rm,rmdir} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {ffmpeg} from './media.mjs';

export const detailModel='realesrnet-x4plus-v1';
const exec=promisify(execFile);
const runtime=fileURLToPath(new URL('../../work/realesrnet/',import.meta.url));
const worker=fileURLToPath(new URL('enhance_detail.py',import.meta.url));

async function completePng(path){
  let file;
  try {
    file=await open(path,'r');
    const {size}=await file.stat();
    if(size<45)return false;
    const end=Buffer.alloc(12);
    await file.read(end,0,12,size-12);
    return end.equals(Buffer.from('0000000049454e44ae426082','hex'));
  }catch(error){
    if(error.code==='ENOENT')return false;
    throw error;
  }finally{await file?.close();}
}

export function detailFilename(asset,segment,sar){
  const box=segment.item?.box;
  if(segment.kind!=='hold' || !['point','replay'].includes(segment.item.kind) || !box)return null;
  return createHash('sha256').update(JSON.stringify([detailModel,asset.sha256 || asset.id,
    segment.frame,box.x,box.y,box.w,box.h,sar])).digest('hex')+'.png';
}
export const detailSar=asset=>asset.displayAspect>0 && asset.width>0 && asset.height>0
  ? asset.displayAspect*asset.height/asset.width : 1;
export async function prepareDetails(binary,source,asset,plan,cache){
  const details=new Map();
  if(!plan.superResolution)return details;
  if(plan.superResolution!==detailModel)throw new Error('当前本地超分模型与草稿不匹配');
  const sar=detailSar(asset);
  await mkdir(cache,{recursive:true});
  for(const [index,segment] of plan.segments.entries()){
    const region=segment.item?.box;
    const box=plan.circleRoi && region?circleBox(region,asset.width*sar,asset.height):region;
    const file=detailFilename(asset,box===region?segment:{...segment,item:{...segment.item,box}},sar);
    if(!file)continue;
    const png=join(cache,file);
    if(!await completePng(png)){
      const temp=await mkdtemp(join(cache,'work-'));
      const frame=join(temp,'source.png'),output=join(temp,'detail.png');
      try{
        await ffmpeg(binary,['-loglevel','error','-i',source,'-map','0:v:0','-vf',
          'select=eq(n\\,'+segment.frame+')','-frames:v','1','-threads','1',frame]);
        await exec(join(runtime,'python','python.exe'),[worker,frame,output,JSON.stringify(box),String(sar)],
          {cwd:runtime,windowsHide:true,timeout:600_000});
        if(!await completePng(output))throw new Error('超分图像不完整');
        await rename(output,png);
      }catch(error){
        const cause=error.stderr?.trim().split(/\r?\n/).at(-1) || error.code || error.message;
        throw new Error('批注 '+segment.item.label+' 本地超分失败，可重试（'+cause+'）');
      }finally{
        await rm(frame,{force:true});await rm(output,{force:true});await rmdir(temp).catch(()=>{});
      }
    }
    details.set(index,{png,sar});
  }
  return details;
}
