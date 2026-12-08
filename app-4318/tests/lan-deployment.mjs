import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readFile, realpath, rm} from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {networkInterfaces, tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import test from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {ffmpeg, ffmpegPath} from '../server/media.mjs';

const root = process.env.SOP_TEST_APP_ROOT || fileURLToPath(new URL('../', import.meta.url));
const ip = Object.values(networkInterfaces()).flat().find(n => n.family === 'IPv4' && !n.internal)?.address;
const credential = username => ({username, displayName: username, password: 'test-only-' + username});

async function fixture(t, {tls = false, lan = true} = {}) {
  assert.ok(ip, '测试需要一个已启用的非回环 IPv4 网卡');
  const temp = await mkdtemp(join(tmpdir(), 'sop-lan-test-'));
  t.after(async () => {
    const target = await realpath(temp);
    assert.equal(dirname(target), await realpath(tmpdir()));
    assert.ok(basename(target).startsWith('sop-lan-test-'));
    await rm(target, {recursive:true, force:true, maxRetries:5});
  });
  const reservation = net.createServer();
  reservation.listen(0, '0.0.0.0');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const base = (tls ? 'https://' : 'http://') + ip + ':' + port;
  const local = 'http://127.0.0.1:' + port;
  const env = {...process.env, SOP_DATA_DIR:temp, SOP_LISTEN_HOST:ip, SOP_PORT:String(port),
    SOP_LAN_DEPLOYMENT:lan ? '1' : '0', SOP_PUBLIC_URL:base, SOP_TLS_PFX:'', SOP_TLS_PASSPHRASE:''};
  let ca;
  if (tls) {
    env.SOP_TLS_PFX = join(temp, 'test.pfx');
    env.SOP_TLS_PASSPHRASE = 'temporary-test-password';
    // Generate a temporary certificate in memory, without touching Windows certificate stores.
    execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command', `
      $ErrorActionPreference='Stop'
      $rsa=[System.Security.Cryptography.RSA]::Create(2048)
      $req=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=SOP LAN test',$rsa,'SHA256',[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
      $san=[System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
      $san.AddIpAddress([ipaddress]::Parse($env:SOP_LISTEN_HOST))
      $req.CertificateExtensions.Add($san.Build())
      $cert=$req.CreateSelfSigned([datetimeoffset]::UtcNow.AddMinutes(-2),[datetimeoffset]::UtcNow.AddHours(1))
      [io.file]::WriteAllBytes($env:SOP_TLS_PFX,$cert.Export('Pfx',$env:SOP_TLS_PASSPHRASE))
      [io.file]::WriteAllBytes(($env:SOP_TLS_PFX+'.cer'),$cert.Export('Cert'))
    `], {env, windowsHide:true});
    const der = await readFile(env.SOP_TLS_PFX + '.cer');
    ca = '-----BEGIN CERTIFICATE-----\n' + der.toString('base64') + '\n-----END CERTIFICATE-----\n';
  }
  const child = spawn(process.execPath, ['server/index.mjs'], {cwd:root, env, windowsHide:true, stdio:['ignore','pipe','pipe']});
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', b => { log += b; });
  try {
    for (let i = 0; i < 120 && !log.includes('data='); i++) {
      assert.equal(child.exitCode, null, log);
      await sleep(50);
    }
    assert.ok(log.includes('data='), log);
    return {base, local, temp, ca, port, stop};
  } catch (e) { await stop(); throw e; }
  async function stop() {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'close');
      child.kill();
      await stopped;
    }
  }
}

function client(base, ca) {
  let cookie = '';
  return async (path, method = 'GET', data, expected = 200, extra = {}) => {
    const headers = {Origin:base, ...extra};
    if (cookie) headers.Cookie = cookie;
    let body = data;
    if (data !== undefined && !Buffer.isBuffer(data)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(data);
    }
    if (body !== undefined) headers['Content-Length'] = Buffer.byteLength(body);
    const response = await new Promise((resolve, reject) => {
      const transport = base.startsWith('https:') ? https : http;
      const req = transport.request(base + path, {method, headers, ca}, resolve);
      req.on('error', reject);
      req.end(body);
    });
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    assert.equal(response.statusCode, expected, method + ' ' + path + ' ' + bytes.toString().slice(0,240));
    if (response.headers['set-cookie']) cookie = response.headers['set-cookie'][0].split(';')[0];
    const json = response.headers['content-type']?.includes('application/json') ? JSON.parse(bytes) : null;
    return {json, bytes, headers:response.headers};
  };
}

test('未启用部署模式时，非回环连接仍只提供扫码观看入口', async t => {
  const f = await fixture(t, {lan:false});
  try {
    const remote = client(f.base);
    await remote('/login');
    await remote('/', 'GET', undefined, 403);
    await remote('/api/projects', 'GET', undefined, 403);
  } finally { await f.stop(); }
});

test('真实局域网连接上的登录、制作、发布、只读观看与会话撤销', async t => {
  const f = await fixture(t);
  try {
    const guest = client(f.base), admin = client(f.local), teacher = client(f.base), viewer = client(f.base);
    const status = (await guest('/api/auth/status')).json;
    assert.deepEqual(status, {setupRequired:true, local:false, lanDeployment:true});
    assert.equal((await admin('/api/auth/status')).json.local, true);
    await guest('/api/accounts/bootstrap', 'POST', credential('outsider'), 403);
    await guest('/api/projects', 'GET', undefined, 401);
    const setup = await admin('/api/accounts/bootstrap', 'POST', credential('admin'), 201);
    assert.match(setup.headers['set-cookie'][0], new RegExp('^sop_lan_' + f.port + '_account='));
    await admin('/api/accounts/bootstrap', 'POST', credential('late-admin'), 403);
    await admin('/api/accounts', 'POST', {...credential('teacher'), role:'teacher'}, 201);
    const reader = (await admin('/api/accounts', 'POST', {...credential('viewer'), role:'viewer'}, 201)).json;
    await teacher('/api/session', 'POST', credential('teacher'));
    const shortLogin = await viewer('/api/session', 'POST', {...credential('viewer'), rememberDevice:true});
    assert.match(shortLogin.headers['set-cookie'][0], /; Max-Age=43200(?:;|$)/);
    await teacher('/api/accounts', 'GET', undefined, 403);
    await teacher('/api/settings/deepseek', 'GET', undefined, 403);
    await teacher('/api/projects', 'POST', {name:'wrong origin'}, 403, {Origin:f.local});
    await teacher('/api/projects', 'POST', {name:'missing origin'}, 403, {Origin:''});
    await teacher('/api/projects', 'GET', undefined, 403, {'Sec-Fetch-Site':'same-site'});
    await guest('/api/auth/status', 'GET', undefined, 403, {Host:'unconfigured.test:' + f.port});
    const project = (await teacher('/api/projects', 'POST', {name:'训练视频', model:'测试机型'}, 201)).json;
    const p = '/api/projects/' + project.id;
    await viewer('/api/projects', 'POST', {name:'只读'}, 403);
    await viewer(p, 'GET', undefined, 403);
    assert.deepEqual((await viewer('/api/projects')).json.projects, []);
    await teacher(p, 'DELETE');
    await teacher(p + '/restore', 'POST', {});
    const videoPath = join(f.temp, 'source.mp4');
    await ffmpeg(ffmpegPath(root), ['-f','lavfi','-i','testsrc2=s=160x120:r=25','-t','0.4','-pix_fmt','yuv420p',videoPath]);
    const video = await readFile(videoPath);
    const upload = (await teacher(p + '/uploads', 'POST', {kind:'video', filename:'source.mp4', byteLength:video.length}, 201)).json;
    await teacher(upload.uploadUrl, 'PUT', video);
    const asset = (await teacher(upload.uploadUrl + '/complete', 'POST', {})).json;
    const note = (await teacher(p + '/annotations', 'POST', {kind:'point', sourceMs:0, holdMs:0, text:'调整前'}, 201)).json;
    await teacher('/api/annotations/' + note.id, 'PATCH', {rev:note.rev, text:'调整后'});
    const preview = (await teacher(p + '/drafts', 'POST', {}, 202)).json;
    async function finished(id) {
      for (let n = 0; n < 300; n++) {
        const job = (await teacher('/api/jobs/' + id)).json;
        if (job.status === 'succeeded') return;
        assert.notEqual(job.status, 'failed', job.error?.message);
        await sleep(200);
      }
      assert.fail('视频处理超时');
    }
    await finished(preview.job.id);
    const draft = '/api/drafts/' + preview.draft.id;
    const exp = (await teacher(draft + '/exports', 'POST', {}, 202)).json;
    await finished(exp.job.id);
    await viewer('/api/media/exports/' + exp.export.id, 'GET', undefined, 403);
    await teacher('/api/exports/' + exp.export.id + '/publish', 'POST', {});
    const library = (await viewer('/api/projects')).json;
    assert.equal(library.projects.length, 1);
    assert.equal(library.projects[0].id, project.id);
    assert.ok(!('source' in library.projects[0]));
    const versions = (await viewer(p + '/versions')).json.versions;
    assert.equal(versions.length, 1);
    assert.ok(!('annotations' in versions[0]));
    await viewer(versions[0].exportUrl, 'GET', undefined, 206, {Range:'bytes=0-31'});
    await viewer(p + '/cover');
    for (const path of [draft, p + '/workspace', p + '/annotations', asset.url, upload.uploadUrl,
      '/api/jobs/' + preview.job.id, '/api/media/jobs/' + preview.job.id]) await viewer(path, 'GET', undefined, 403);
    await viewer(p, 'DELETE', undefined, 403);
    await viewer(p + '/uploads', 'POST', {}, 403);
    await viewer(draft + '/exports', 'POST', {}, 403);
    const watch = new URL((await teacher(p + '/share')).json.url);
    assert.equal(watch.origin, f.base);
    await guest(watch.pathname, 'GET', undefined, 303);
    await viewer(watch.pathname + '/video.mp4', 'GET', undefined, 206, {Range:'bytes=0-31'});
    await teacher(p, 'DELETE');
    await viewer(watch.pathname + '/video.mp4', 'GET', undefined, 404);
    await viewer(versions[0].exportUrl, 'GET', undefined, 403);
    await admin('/api/accounts/' + reader.userId, 'PATCH', {enabled:false});
    await viewer('/api/projects', 'GET', undefined, 401);
  } finally { await f.stop(); }
});

test('PFX 为内网连接提供已校验证书的 HTTPS，首次管理仅用回环 HTTP', {skip:process.platform !== 'win32'}, async t => {
  const f = await fixture(t, {tls:true});
  try {
    const remote = client(f.base, f.ca), local = client(f.local);
    assert.equal((await remote('/api/auth/status')).json.lanDeployment, true);
    await remote('/api/accounts/bootstrap', 'POST', credential('external'), 403);
    await local('/api/accounts/bootstrap', 'POST', credential('admin'), 201);
    await local('/api/accounts', 'POST', {...credential('viewer'), role:'viewer'}, 201);
    const login = await remote('/api/session', 'POST', credential('viewer'));
    assert.match(login.headers['set-cookie'][0], /; Secure(?:;|$)/);
    assert.match(login.headers['set-cookie'][0], /; HttpOnly(?:;|$)/);
    assert.match(login.headers['set-cookie'][0], /; Max-Age=43200(?:;|$)/);
    const personal = await remote('/api/session', 'POST', {...credential('viewer'), rememberDevice:true});
    assert.match(personal.headers['set-cookie'][0], /; Max-Age=2592000(?:;|$)/);
    assert.match(personal.headers['set-cookie'][0], /; Secure(?:;|$)/);
    assert.equal((await remote('/api/session')).json.username, 'viewer');
    await remote('/api/session', 'DELETE');
    await remote('/api/session', 'GET', undefined, 401);
    const reused = client(f.base, f.ca);
    await reused('/api/session','GET',undefined,401,{Cookie:personal.headers['set-cookie'][0].split(';')[0]});
  } finally { await f.stop(); }
});

test('未另设分享域名时，二维码使用部署所选地址、端口和 TLS 协议', () => {
  const selected = '192.0.2.35';
  const url = execFileSync(process.execPath, ['--input-type=module', '-e',
    "import {shareInfo} from './server/watch.mjs'; process.stdout.write((await shareInfo('watch_123', 4321)).url)"],
    {cwd:root, windowsHide:true, encoding:'utf8', env:{...process.env, SOP_LAN_DEPLOYMENT:'1',
      SOP_PUBLIC_URL:'', SOP_LISTEN_HOST:selected, SOP_TLS_PFX:'configured.pfx'}});
  assert.equal(url, 'https://' + selected + ':4321/watch/watch_123');
});
