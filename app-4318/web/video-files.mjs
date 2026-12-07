export const maxVideoBytes = 3 * 1024 ** 3;
const extensions = ['mp4','mov','mkv','webm','avi','m4v'];
export const videoAccept = ['video/*', ...extensions.map(ext => '.' + ext)].join(',');
export const videoFormatHint = '支持 MP4、MOV、MKV、WebM、AVI、M4V，每段最多 3 GB。';
export function acceptsVideo(file) {
  return file.type.startsWith('video/') || extensions.includes(file.name.split('.').pop().toLowerCase());
}

export function mp4Filename(name, project = '成片') {
  function clean(value) {
    return Array.from(String(value || '').trim().replace(/\.mp4$/i, '').replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_'))
      .slice(0,100).join('').replace(/[. ]+$/g, '').trim();
  }
  const base = clean(name) || clean(project) || '成片';
  return (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(base) ? '_' : '') + base + '.mp4';
}
