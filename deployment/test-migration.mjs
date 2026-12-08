import { DatabaseSync } from 'node:sqlite';
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const deploy = dirname(fileURLToPath(import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'PumpSop-migration-'));
const source = join(scratch, '离线 副本');
const node = process.execPath, verifier = join(deploy, 'verify-data.mjs');
function run(exe, args) { return spawnSync(exe,args,{encoding:'utf8',windowsHide:true}); }
function verify(dir) { return run(node,[verifier,dir]); }
try {
  const original = join(scratch,'original');
  for (const dir of ['uploads','media']) mkdirSync(join(original,dir),{recursive:true});
  const ffmpeg=join(deploy,'../work/lib_nodes/decoder/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v9.0.2.exe');
  const sample=join(scratch,'sample.mp4');
  const made=run(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','color=s=64x64:r=25','-t','0.4','-movflags','+faststart',sample]);
  assert.equal(made.status,0,made.stderr);
  const bytes=readFileSync(sample);
  const pdfPath=join(original,'media','pdf_sample.pdf');
  const python=join(deploy,'../work/realesrnet/python/python.exe');
  const pdf=run(python,['-c',"from PIL import Image, JpegImagePlugin; import sys; Image.new('RGB',(32,32),'white').save(sys.argv[1])",pdfPath]);
  assert.equal(pdf.status,0,pdf.stderr);
  writeFileSync(join(original,'uploads','upload_1.bin'),bytes);
  writeFileSync(join(original,'media','export_1.mp4'),bytes);
  const fixture = new DatabaseSync(join(original,'sop.sqlite'));
  fixture.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE demo_state(id INTEGER PRIMARY KEY, json TEXT);');
  fixture.prepare('INSERT INTO demo_state VALUES(1,?)').run(JSON.stringify({projects:{},assets:{},jobs:{},uploads:{}}));
  fixture.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const state = {projects:{p:{id:'p'}},uploads:{},assets:{a:{storageName:'upload_1.bin',byteLength:bytes.length}},
    jobs:{j:{status:'succeeded',fileName:'export_1.mp4'}},accounts:{a:{id:'a',username:'old-admin'}}};
  state.stepDocuments={pdf_sample:{id:'pdf_sample',status:'succeeded'}};
  fixture.prepare('UPDATE demo_state SET json=?').run(JSON.stringify(state));
  cpSync(original,source,{recursive:true}); fixture.close();
  writeFileSync(join(source,'host.lock'),'');
  writeFileSync(join(source,'unrelated.txt'),'do not import');
  const checked = verify(source);
  assert.equal(checked.status,0,'A complete legacy WAL snapshot should be recognized: '+checked.stderr);
  for(const [name,originalBytes] of [['export_1.mp4',bytes],['pdf_sample.pdf',readFileSync(pdfPath)]]){
    const file=join(source,'media',name);
    writeFileSync(file,originalBytes.subarray(0,Math.floor(originalBytes.length*0.7)));
    const partial=verify(source);
    assert.equal(partial.status,1,'Partial '+name+' was accepted');
    assert.ok(partial.stderr.includes(name),partial.stderr);
    writeFileSync(file,originalBytes);
  }
  const dest = join(scratch,'protected');
  mkdirSync(dest);
  const csc = join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  const exe = join(scratch,'TestMigration.exe');
  const files = ['Controller.cs','HostService.cs','LanCertificate.cs','DataMigration.cs','TestMigration.cs'];
  const refs = ['System.Windows.Forms','System.Drawing','System.ServiceProcess','System.Xml.Linq','System.Security','Microsoft.CSharp','System.Management'];
  const built=run(csc,['/nologo','/platform:x64','/codepage:65001','/main:TestMigration','/out:'+exe,...refs.map(x=>'/r:'+x+'.dll'),...files.map(x=>join(deploy,x))]);
  assert.equal(built.status,0,built.stdout+built.stderr);
  function migrate(action, folder=dest) { return run(exe,[action,source,folder,node,verifier]); }
  function fails(result,pattern) { assert.equal(result.status,1,result.stdout+result.stderr); assert.match(result.stderr,pattern); }
  for(const action of ['locked','locked-db']){
    fails(migrate(action),/下线|关闭/);
    assert.deepEqual(readdirSync(dest),[]);
  }
  const imported = migrate('import');
  assert.equal(imported.status,0,imported.stderr);
  const data=join(dest,'data');
  assert.deepEqual(readFileSync(join(data,'media','export_1.mp4')),bytes);
  assert.deepEqual(readFileSync(join(data,'uploads','upload_1.bin')),bytes);
  assert.equal(existsSync(join(data,'unrelated.txt')),false);
  const restored=new DatabaseSync(join(data,'sop.sqlite'),{readOnly:true});
  assert.deepEqual(JSON.parse(restored.prepare('SELECT json FROM demo_state WHERE id=1').get().json),state); restored.close();
  writeFileSync(join(data,'protected.txt'),'keep');
  fails(migrate('import'),/已存在/);
  assert.equal(readFileSync(join(data,'protected.txt'),'utf8'),'keep');
  const bad = join(scratch,'incomplete'); mkdirSync(bad);
  rmSync(join(source,'media','export_1.mp4'));
  fails(migrate('import',bad),/export_1\.mp4/);
  assert.deepEqual(readdirSync(bad),[]);
  writeFileSync(join(source,'media','export_1.mp4'),bytes);
  linkSync(join(source,'unrelated.txt'),join(source,'uploads','hard-link.bin'));
  fails(migrate('import',bad),/链接/);
  unlinkSync(join(source,'uploads','hard-link.bin'));
  symlinkSync(original,join(source,'uploads','junction'),'junction');
  fails(migrate('import',bad),/链接/);
  assert.deepEqual(readdirSync(bad),[]);
  unlinkSync(join(source,'uploads','junction'));
  rmSync(join(source,'sop.sqlite'));
  fails(migrate('select'),/sop\.sqlite/);
  for (const name of ['deepseek.key','host.log','host.log.1','detail-cache','workbench.initialized']) {
    const folder=join(scratch,'partial-'+name); mkdirSync(folder);
    writeFileSync(join(folder,name),'legacy');
    fails(run(exe,['select',folder]),/sop\.sqlite/);
  }
  const emptyDb=join(scratch,'empty-db'); mkdirSync(emptyDb);
  writeFileSync(join(emptyDb,'sop.sqlite'),'');
  fails(run(exe,['select',emptyDb]),/sop\.sqlite.*空/);
  const runtimeRoot=join(scratch,'run'), fresh=join(scratch,'first-run');
  mkdirSync(runtimeRoot); mkdirSync(fresh);
  symlinkSync(dirname(node),join(runtimeRoot,'runtime'),'junction');
  for(const folder of ['work','app-4318']) symlinkSync(join(deploy,'..',folder),join(runtimeRoot,folder),'junction');
  cpSync(verifier,join(runtimeRoot,'verify-data.mjs'));
  fails(run(exe,['registered',fresh]),/sop\.sqlite/);
  fails(run(exe,['busy-port',fresh,runtimeRoot]),/端口/);
  const retry=run(exe,['startup',fresh,runtimeRoot]); assert.equal(retry.status,0,retry.stderr);
  assert.ok(existsSync(join(fresh,'workbench.initialized')));
  const restarted=run(exe,['startup',fresh,runtimeRoot]); assert.equal(restarted.status,0,restarted.stderr);
  rmSync(join(fresh,'sop.sqlite'));
  fails(run(exe,['startup',fresh,runtimeRoot]),/sop\.sqlite/);
  assert.equal(existsSync(join(fresh,'sop.sqlite')),false);
  if (existsSync(join(fresh,'sop.sqlite-wal'))) rmSync(join(fresh,'sop.sqlite-wal'));
  if (existsSync(join(fresh,'sop.sqlite-shm'))) rmSync(join(fresh,'sop.sqlite-shm'));
  const unrelated=new DatabaseSync(join(fresh,'sop.sqlite'));
  unrelated.exec('CREATE TABLE unrelated(id INTEGER)'); unrelated.close();
  fails(run(exe,['startup',fresh,runtimeRoot]),/工作台数据表/);
  const stillUnrelated=new DatabaseSync(join(fresh,'sop.sqlite'),{readOnly:true});
  assert.equal(stillUnrelated.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='demo_state'").get().n,0);
  stillUnrelated.close();
  console.log('PASS: legacy WAL, media, exclusive source, links, partial backups, no overwrite, fresh install port retry, restart and registered database guards.');
} finally { rmSync(scratch,{recursive:true,force:true}); }
