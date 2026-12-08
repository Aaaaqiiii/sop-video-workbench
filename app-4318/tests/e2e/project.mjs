import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {copyFile, mkdtemp, realpath, rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {basename, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {openBrowser} from './browser.mjs';
import {ffmpeg, ffmpegPath} from '../../server/media.mjs';

export async function withVideoProject(run,{withAudio=false,sourceFile,micFile,projectName="工作台测试"}={}) {
  const root = process.env.SOP_TEST_APP_ROOT || fileURLToPath(new URL('../../', import.meta.url));
  const temp = await mkdtemp(join(tmpdir(), 'sop-editor-test-'));
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port, base = 'http://127.0.0.1:' + port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.execPath, ['server/index.mjs'], {cwd: root, windowsHide: true,
    env: {...process.env, SOP_PORT: String(port), SOP_DATA_DIR: temp, SOP_LISTEN_HOST:'127.0.0.1'}, stdio:['ignore','pipe','inherit']});
  let browser;
  try {
    await once(server.stdout, 'data');
    const video = join(temp, 'source.mp4');
    const binary = ffmpegPath(root);
    const audio=withAudio?['-f','lavfi','-i','sine=frequency=440','-c:a','aac']:[];
    if(sourceFile)await copyFile(sourceFile,video);
    else await ffmpeg(binary, ['-f','lavfi','-i','testsrc2=s=160x120:r=25',...audio,'-t','4','-c:v','libx264','-pix_fmt','yuv420p',video]);
    browser = await openBrowser({base, output:temp,wav:micFile});
    const {js, wait, click, files, goto, fill} = browser;
    await goto(base + '/login');
    await wait('!document.querySelector("#loginForm").hidden');
    await fill('#username','test-admin');
    await fill('#displayName','测试管理员');
    for (const field of ['#password','#repeat']) await fill(field,'test-setup-password');
    await click('#submit');
    await wait('!document.querySelector("#home").hidden');
    const project = await js("import('/common.js').then(m=>m.api('/projects','POST',{name:"+JSON.stringify(projectName)+"}))");
    const url = base + '/?p=' + project.id + '&tab=source';
    await goto(url);
    await wait('!document.querySelector("#source").hidden');
    await js('document.querySelector("#materials").open=true');
    await files('#file', video);
    await click('#upload');
    await wait('document.querySelector("#clipRows .clip-row")');
    await click('#assemble');
    await wait('!document.querySelector("#stepCards").hidden');
    await run({browser, project, url, temp, binary, video});
  } finally {
    if (browser) await browser.close();
    const closed = once(server, 'exit');
    server.kill();
    await closed;
    const target = await realpath(temp);
    assert.equal(dirname(target), await realpath(tmpdir()));
    assert(basename(target).startsWith('sop-editor-test-'));
    await rm(target, {recursive:true, force:true, maxRetries:3});
  }
}
