// Build on x64 Windows with the project's Node executable and .NET Framework 4.8.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const deploy = join(root, 'deployment'), stage = join(root, 'work', 'installer-build');
const toolsRoot = join(root, 'work', 'installer-tools');
const wix = process.env.WIX3_BIN || join(toolsRoot, 'wix314');
const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const version = '1.1.1', packageName = '工序教学视频制作工作台';
const icon = join(deploy, 'Workbench.ico');
const msi = join(stage, 'PumpSopWorkbench.msi'), output = join(root, 'outputs', packageName + '-' + version + '-主机安装.exe');
mkdirSync(stage, { recursive:true }); mkdirSync(dirname(output), {recursive:true});
function run(bin, args) {
  const res = spawnSync(bin, args, {cwd:stage, windowsHide:true, stdio:'inherit'});
  if (res.error || res.status !== 0) throw new Error(bin + ' failed: ' + (res.error || res.status));
}
function sha(value) { return createHash('sha256').update(value).digest('hex'); }
async function fileHash(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
function guid(path) {
  const h = sha('PumpSopWorkbench/windows-installation/' + path.toLowerCase());
  return [h.slice(0,8),h.slice(8,12),'5'+h.slice(13,16),'a'+h.slice(17,20),h.slice(20,32)].join('-');
}
function xml(value) {
  return value.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}
async function download(url, path, expected) {
  if (existsSync(path) && await fileHash(path) === expected) return;
  mkdirSync(dirname(path), {recursive:true});
  run('curl.exe', ['--fail','--silent','--show-error','--location','--retry','2',url,'--output',path]);
  if (await fileHash(path) !== expected) throw new Error('下载内容校验失败：' + path);
}
if (!existsSync(join(wix,'candle.exe'))) {
  const zip = join(toolsRoot,'wix314-binaries.zip');
  await download('https://github.com/wixtoolset/wix3/releases/download/wix3141rtm/wix314-binaries.zip',
    zip,'6ac824e1642d6f7277d0ed7ea09411a508f6116ba6fae0aa5f2c7daa2ff43d31');
  mkdirSync(wix,{recursive:true});
  run('tar.exe',['-xf',zip,'-C',wix]);
}
const font = join(toolsRoot,'fonts','NotoSansSC.ttf');
await download('https://raw.githubusercontent.com/google/fonts/main/ofl/notosanssc/NotoSansSC%5Bwght%5D.ttf',
  font,'a3041811a78c361b1de50f953c805e0244951c21c5bd412f7232ef0d899af0da');
const bin = join(stage,'SopHost.exe');
run(csc,['/nologo','/target:winexe','/platform:x64','/optimize+','/utf8output','/codepage:65001',
  '/win32manifest:'+join(deploy,'application.manifest'), '/win32icon:'+icon, '/out:'+bin,
  ...['System.Windows.Forms','System.Drawing','System.ServiceProcess','System.Xml.Linq','System.Security','Microsoft.CSharp','System.Management'].map(x=>'/r:'+x+'.dll'),
  ...['Controller.cs','HostService.cs','LanCertificate.cs','DataMigration.cs'].map(x=>join(deploy,x))]);

const files = new Map();
function file(dest,source) {
  if (files.has(dest) || !existsSync(source)) throw new Error('重复或缺少安装文件：'+dest);
  files.set(dest,source);
}
function tree(dest,src,skip=()=>false) {
  for (const d of readdirSync(src,{withFileTypes:true})) {
    const to=dest+'/'+d.name, from=join(src,d.name);
    if (skip(d,to)) continue;
    if (d.isDirectory()) tree(to,from,skip); else if (d.isFile()) file(to,from);
    else throw new Error('安装清单包含特殊文件：'+from);
  }
}
const app = join(root,'app-4318');
for (const name of ['interactions.mjs','interaction-tables.mjs','step-documents.mjs','step_pdf.py','accounts.mjs','assembly.mjs','cards.mjs','deepseek-key.mjs','detail.mjs','dubbing.mjs','enhance_detail.py','index.mjs','media.mjs','narration.mjs','overlays.py','package.json','package-lock.json','state.mjs','transcribe.ps1','trash.mjs','watch.mjs','workflow.mjs'])
  file('app-4318/server/'+name,join(app,'server',name));
tree('app-4318/server/node_modules',join(app,'server','node_modules'),d=>['.bin','.package-lock.json','.github','test','tests','example','examples'].includes(d.name));
tree('app-4318/web',join(app,'web'),(d,path)=>path.includes('/pixel-toggle/') && !['PixelToggleEngine.js','vanilla.js','README.md','demo.js','index.html','demo.html'].includes(d.name));
file('SopHost.exe',bin);
file('verify-data.mjs',join(deploy,'verify-data.mjs'));
file('runtime/node.exe',process.execPath);
file('runtime/fonts/NotoSansSC.ttf',font);
tree('licenses',join(deploy,'licenses'));
file('主机使用说明.txt',join(deploy,'主机使用说明.txt'));
const media = 'work/lib_nodes/decoder/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v9.0.2.exe';
file(media,join(root,...media.split('/')));
const model='work/realesrnet';
for (const name of ['Real-ESRGAN-LICENSE.txt','SOURCES.txt','realesrnet-x4plus.bin','realesrnet-x4plus.param'])
  file(model+'/'+name,join(root,'work','realesrnet',name));
tree(model+'/python',join(root,'work','realesrnet','python'),d=>['__pycache__','tests','.pytest_cache'].includes(d.name) || d.name.endsWith('.pyc'));

const dirs=new Map([['','INSTALLFOLDER']]);
const dests=[...files.keys()].sort();
for (const name of dests) {
  for (let p=posix.dirname(name);p!=='.';p=posix.dirname(p))
    if (!dirs.has(p)) dirs.set(p,'D'+sha(p).slice(0,24));
}
function parent(p) { const value=posix.dirname(p); return value==='.'?'':value; }
function directory(p) {
  return [...dirs.keys()].filter(d=>d && parent(d)===p).sort().map(d=>
    '<Directory Id="'+dirs.get(d)+'" Name="'+xml(posix.basename(d))+'">'+directory(d)+'</Directory>').join('\n');
}
function component(path) {
  const id=sha(path).slice(0,24), source=files.get(path);
  const host=path==='SopHost.exe';
  return '<DirectoryRef Id="'+dirs.get(parent(path))+'"><Component Id="C'+id+'" Guid="'+guid(path)+'" Win64="yes">'+
    '<File Id="'+(host?'SopHost':'F'+id)+'" Name="'+xml(posix.basename(path))+'" Source="'+xml(source)+'" KeyPath="yes" DiskId="'+(path.startsWith('work/')||path.startsWith('runtime/')?2:1)+'">'+
    (host?'<Shortcut Id="StartLink" Directory="ProgramMenuFolder" Name="工序教学视频制作工作台" WorkingDirectory="INSTALLFOLDER" Advertise="yes" Icon="Workbench.exe" IconIndex="0"/><Shortcut Id="DesktopLink" Directory="DesktopFolder" Name="工序教学视频制作工作台" WorkingDirectory="INSTALLFOLDER" Advertise="yes" Icon="Workbench.exe" IconIndex="0"/>':'')+'</File>'+
    '</Component></DirectoryRef>';
}
const source='<?xml version="1.0" encoding="utf-8"?><Wix xmlns="http://schemas.microsoft.com/wix/2006/wi"><Product Id="'+guid('release/'+version)+'" Name="'+packageName+'" Manufacturer="工序教学视频制作工作台" Version="'+version+'" Language="2052" Codepage="936" UpgradeCode="6970943e-11ca-4be9-b817-be9549c7241b">'+
  '<Package InstallerVersion="500" Compressed="yes" InstallScope="perMachine" InstallPrivileges="elevated" Platform="x64" SummaryCodepage="936"/>'+
  '<MajorUpgrade DowngradeErrorMessage="电脑上已经装有更高版本。" Schedule="afterInstallInitialize"/>'+
  '<Media Id="1" Cabinet="application.cab" EmbedCab="yes" CompressionLevel="mszip"/><Media Id="2" Cabinet="runtime.cab" EmbedCab="yes" CompressionLevel="mszip"/>'+
  '<Property Id="MSIRESTARTMANAGERCONTROL" Value="DisableShutdown"/>'+
  '<Icon Id="Workbench.exe" SourceFile="'+xml(icon)+'"/><Property Id="ARPPRODUCTICON" Value="Workbench.exe"/>'+
  '<Property Id="SOP_WINDOWS_MAJOR"><RegistrySearch Id="WindowsMajor" Root="HKLM" Key="SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion" Name="CurrentMajorVersionNumber" Type="raw" Win64="yes"/></Property>'+
  '<Condition Message="需要 64 位 Windows 10、Windows 11 或兼容的 64 位 Windows Server 系统。">Installed OR (VersionNT64 AND SOP_WINDOWS_MAJOR)</Condition>'+
  '<Directory Id="TARGETDIR" Name="SourceDir"><Directory Id="ProgramFiles64Folder"><Directory Id="INSTALLFOLDER" Name="PumpSopWorkbench">'+directory('')+'</Directory></Directory><Directory Id="ProgramMenuFolder"/><Directory Id="DesktopFolder"/></Directory>'+
  dests.map(component).join('\n')+
  '<CustomAction Id="CleanupHost" FileKey="SopHost" ExeCommand="--remove-service" Execute="deferred" Impersonate="no" Return="check"/>'+
  '<InstallExecuteSequence><Custom Action="CleanupHost" Before="RemoveFiles">REMOVE="ALL"</Custom></InstallExecuteSequence>'+
  '<Feature Id="Main" Title="工序教学视频制作工作台 · 主机" Level="1">'+dests.map(p=>'<ComponentRef Id="C'+sha(p).slice(0,24)+'"/>').join('')+'</Feature></Product></Wix>';
writeFileSync(join(stage,'app.wxs'),source);
run(join(wix,'candle.exe'),['-nologo','-arch','x64','-out',join(stage,'app.wixobj'),join(stage,'app.wxs')]);
run(join(wix,'light.exe'),['-nologo','-sval','-spdb','-out',msi,join(stage,'app.wixobj')]);
const hash=(await fileHash(msi)).toUpperCase();
writeFileSync(join(stage,'PayloadInfo.cs'),'internal static class PayloadInfo { internal const string Hash = "'+hash+'"; }');
run(csc,['/nologo','/target:winexe','/platform:x64','/optimize+','/utf8output','/codepage:65001','/win32manifest:'+join(deploy,'application.manifest'),
  '/out:'+output,'/win32icon:'+icon,'/resource:'+msi+',PumpSopWorkbench.msi','/r:System.Drawing.dll','/r:System.Windows.Forms.dll',join(stage,'PayloadInfo.cs'),join(deploy,'Setup.cs')]);
writeFileSync(join(stage,'inventory.json'), JSON.stringify(Object.fromEntries(dests.map(p=>[p,files.get(p)])),null,2));
console.log(dests.length+' files. SHA-256 '+(await fileHash(output))+'\n'+output);
