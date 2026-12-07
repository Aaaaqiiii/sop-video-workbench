import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {readFile,rename,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {ApiError,need} from './state.mjs';

const keyFile=dir=>join(dir,'deepseek.key');
export function keyStatus(dir) {
  return {source:existsSync(keyFile(dir))?'saved':process.env.DEEPSEEK_API_KEY?.trim()?'environment':'none'};
}

// Use the Windows user's DPAPI key. Only stdin carries the credential.
function windowsKey(bytes,protect) {
  const operation=protect?'Protect':'Unprotect';
  const command="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; "+
    "$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); "+
    "[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::"+operation+
    "($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))";
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(new ApiError(500,'ai_key_storage','无法访问本机加密密钥，请重新保存。'));
    const child=execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],
      {windowsHide:true,timeout:15000},(error,stdout)=>error?fail():resolve(Buffer.from(stdout,'base64')));
    child.stdin.on('error',fail);
    child.stdin.end(bytes.toString('base64'));
  });
}

export async function saveKey(dir,value) {
  const key=typeof value==='string'?value.trim():'';
  need(/^[!-~]{1,512}$/.test(key),422,'invalid_key','请粘贴完整的 API Key，密钥中不能有空格。');
  const file=keyFile(dir),temp=file+'.'+randomUUID()+'.tmp';
  const bytes=Buffer.from(key);
  const stored=process.platform==='win32'?await windowsKey(bytes,true):bytes;
  try {
    await writeFile(temp,stored,{mode:0o600,flag:'wx'});
    await rename(temp,file);
  } finally {await rm(temp,{force:true});}
}

export async function readKey(dir) {
  let bytes;
  try {bytes=await readFile(keyFile(dir));}
  catch(error){if(error.code==='ENOENT')return process.env.DEEPSEEK_API_KEY?.trim(); throw error;}
  return (process.platform==='win32'?await windowsKey(bytes,false):bytes).toString('utf8');
}

export const removeKey=dir=>rm(keyFile(dir),{force:true});
