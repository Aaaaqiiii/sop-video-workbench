import {validSpeed} from '../web/playback-speed.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {createInteractionTables} from './interaction-tables.mjs';
import {magnifies} from '../web/freeze-layout.mjs';

export const id = prefix => prefix + '_' + randomUUID();
export const now = () => new Date().toISOString();
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export class ApiError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}
export function need(value, status, code, message, details) {
  if (!value) throw new ApiError(status, code, message, details);
}
export const get = (map, id) => {
  const value = Object.hasOwn(map, id ?? '') ? map[id] : null;
  need(value, 404, 'not_found', '找不到资源');
  return value;
};
export function requiredText(value, max, name) {
  need(typeof value === 'string' && value.trim() && value.length <= max && !value.includes('\0'),
    422, 'invalid_text', name + '须为 1～' + max + ' 字符的有效文本');
  return value.trim();
}
export function optionalText(value, max, name) {
  return value == null || value === '' ? '' : requiredText(value, max, name);
}
export function int(value, min, max, name) {
  need(Number.isSafeInteger(value) && value >= min && value <= max, 422, 'invalid_number',
    name + '须为 ' + min + '～' + max + ' 之间的整数');
  return value;
}
export function stateStore(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
  db.exec('CREATE TABLE IF NOT EXISTS demo_state (id INTEGER PRIMARY KEY CHECK (id=1), json TEXT NOT NULL)');
  createInteractionTables(db);
  const initial = Object.fromEntries(['projects', 'uploads', 'assets', 'annotations', 'annotationHistory',
    'drafts', 'jobs', 'exports', 'proposals', 'sessions'].map(key => [key, {}]));
  db.prepare('INSERT OR IGNORE INTO demo_state VALUES (1, ?)').run(JSON.stringify(initial));
  const query = db.prepare('SELECT json FROM demo_state WHERE id=1');
  const write = db.prepare('UPDATE demo_state SET json=? WHERE id=1');
  const read = () => JSON.parse(query.get().json);
  const transact = (writeMode,fn) => {
    db.exec(writeMode?'BEGIN IMMEDIATE':'BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const change = fn => transact(true,()=>{
    const state=read();
    const result=fn(state,db);
    write.run(JSON.stringify(state));
    return result;
  });
  const interact = (writeMode,fn) => transact(writeMode,()=>fn(read(),db));
  return { read, change, interact, close: () => db.close() };
}

export const usesNoteOverlay = kind => ['freezeZoom','slow','zoomRange','pause'].includes(kind);

export function noteStyle(value={}) {
  need(value && typeof value==='object' && !Array.isArray(value),422,'invalid_style','文字样式无效');
  const color=value.color ?? '#ffffff';
  need(typeof color==='string' && /^#[0-9a-f]{6}$/i.test(color),422,'invalid_color','请从调色盘中选择颜色');
  return {color:color.toLowerCase(),sizePercent:int(value.sizePercent ?? 100,50,200,'字号百分比')};
}

export function annotationValues(state, project, input, current) {
  const fields = { ...current, ...input };
  const asset = get(state.assets, fields.assetId ?? project.sourceId);
  need(asset.projectId === project.id && asset.kind === 'video', 422, 'invalid_asset', '请选择项目内的视频原片');
  const sourceMs = int(fields.sourceMs, 0, asset.durationMs - 1, 'sourceMs');
  const kind = fields.kind ?? 'point';
  const moving = ['slow','zoomRange'].includes(kind);
  const modern=usesNoteOverlay(kind);
  need(modern || kind==='point' || kind==='replay', 422, 'invalid_kind', '请选择批注效果');
  const range = moving || kind === 'replay' ? fields.range : null;
  if (moving || kind === 'replay') {
    need(range && typeof range === 'object', 422, 'invalid_range', '动作回放需要起点及终点');
    int(range.startMs, 0, asset.durationMs - 1, 'range.startMs');
    int(range.endMs, range.startMs + 1, asset.durationMs, 'range.endMs');
    need(Math.round(range.endMs / 40) > Math.round(range.startMs / 40), 422, 'invalid_range', '动作至少跨一个成片帧');
    need(sourceMs >= range.startMs && sourceMs < range.endMs, 422, 'invalid_range', '原片锚点须落在回放区间内');
  }
  let box = null;
  if (fields.box != null) {
    const { x, y, w, h } = fields.box;
    need([x, y, w, h].every(Number.isFinite) && x >= 0 && y >= 0 && w > 0 && h > 0 &&
      x + w <= 1 + 1e-9 && y + h <= 1 + 1e-9, 422, 'invalid_box', '选框须完整落在有效视频画面内');
    box = { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
  }
  if(modern && fields.magnify!==undefined)need(typeof fields.magnify==='boolean',422,'invalid_magnify','缩放选项无效');
  if(fields.muteOriginal!==undefined)need(typeof fields.muteOriginal==='boolean',422,'invalid_mute','片段原声设置无效');
  const speed = moving ? fields.speed ?? (kind === 'slow' ? 0.5 : 1) : 1;
  need(validSpeed(speed),422,'invalid_speed','播放倍数可填 0.25 到 4，最多两位小数');
  if (moving) {
    need(sourceMs === range.startMs, 422, 'invalid_range', '片段位置须与起点一致');
    if (!fields.deleted) need(!Object.values(state.annotations).some(a => !a.deleted && a.id !== current?.id &&
      a.assetId === asset.id && ['slow','zoomRange'].includes(a.kind) &&
      a.range.startMs < range.endMs && a.range.endMs > range.startMs), 422, 'overlap', '两个片段效果不能重叠。放大和慢放可在同一条片段中设置');
  }
  const inset=fields.inset ?? null;
  if(inset)need([inset.x,inset.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1),422,'invalid_position','放大窗须在画面内');
  if(inset?.size!==undefined)need(Number.isFinite(inset.size)&&inset.size>0&&inset.size<=1,422,'invalid_size','放大窗尺寸须在画面内');
  const position = fields.position ?? {x:0.5,y:0.93};
  need([position.x,position.y].every(n=>Number.isFinite(n) && n>=0 && n<=1),422,'invalid_position','备注须在画面内');
  let recordingId = fields.recordingId ?? null;
  let text = optionalText(fields.text, 140, '批注');
  if (recordingId) {
    const recording = get(state.assets, recordingId);
    need(recording.kind === 'recording' && recording.projectId === project.id && (recording.assetId === asset.id || current?.recordingId===recording.id),
      422, 'invalid_recording', '录音须属于该项目和原片');
    if (current?.recordingId !== recording.id) {
      need(recording.sourceMs === sourceMs, 422, 'invalid_recording', '请沿用开始录音时的原片位置');
    }
    need(recording.confirmedText, 422, 'unconfirmed_recording', '请先确认录音文字');
    text = text || recording.confirmedText;
  }
  const manualId = fields.manualId ?? null;
  if (manualId) {
    const manual = get(state.assets, manualId);
    need(manual.kind === 'manual' && manual.projectId === project.id, 422, 'invalid_manual', '请选择本项目手册');
  }
  const issue = fields.issue == null ? null : {
    message: requiredText(fields.issue.message, 300, '疑点'), critical: fields.issue.critical === true,
  };
  const holdMs=moving ? 0 : int(fields.holdMs ?? 2000, kind==='freezeZoom' || kind==='pause' ? 40 : 0, 15000, 'holdMs');
  if(kind==='pause')need(holdMs===current?.holdMs || holdMs%100===0,422,'invalid_hold','暂停时间按 0.1 秒填写');
  return {
    label: fields.label == null || fields.label === '' ? null : requiredText(fields.label, 24, '批注标号'),
    assetId: asset.id, sourceMs, locked: fields.locked === true, kind,
    range: range ? { startMs: range.startMs, endMs: range.endMs } : null, box, text,
    ...(modern ? {speed,...(moving && fields.customSpeed===true?{customSpeed:true}:{}),inset:inset&&{x:inset.x,y:inset.y,...(inset.size===undefined?{}:{size:inset.size})},magnify:magnifies(fields),position:{x:position.x,y:position.y},textStyle:noteStyle(fields.textStyle)} : {}),
    ...(moving ? {muteOriginal:fields.muteOriginal===true} : {}),
    holdMs, recordingId, manualId, issue,
    deleted: fields.deleted === true,
  };
}

export function detectIssues(annotations) {
  const issues = annotations.flatMap(a => {
    const findings = [];
    if (a.issue) findings.push({ annotationId: a.id, code: 'reported', ...a.issue });
    if (!a.manualId && /(?:压力|扭矩|温度|公差|流量|转速|合格|上限|下限)/u.test(a.text) &&
      /\d|合格|上限|下限/u.test(a.text)) {
      findings.push({ annotationId: a.id, code: 'process_evidence', critical: true, message: '含工艺参数或合格判据，请核实依据' });
    }
    if (/看不清|被遮挡|待核实|待确认|手册冲突/u.test(a.text)) {
      findings.push({ annotationId: a.id, code: 'evidence_gap', critical: true, message: '师傅原话指出画面或依据待核实' });
    }
    return findings;
  });
  const replays = annotations.filter(a => a.range);
  for (const [i, a] of replays.entries()) {
    for (const b of replays.slice(i + 1)) {
      if (Math.max(a.range.startMs, b.range.startMs) >= Math.min(a.range.endMs, b.range.endMs)) continue;
      for (const [one, other] of [[a, b], [b, a]]) {
        issues.push({ annotationId: one.id, code: 'overlap', critical: true, otherId: other.id,
          message: '回放区间与 ' + other.label + ' 重叠。请核实两段应保留的顺序或调整区间。' });
      }
    }
  }
  return issues;
}

const chineseNumber = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const number = text => (/^\d+$/u.test(text) ? Number(text) : chineseNumber[text]);
export function revisionProposal(draft, input) {
  const candidates = draft.annotations.map(({ id, label, sourceMs }) => ({ id, label, sourceMs }));
  const text = requiredText(input.text ?? (input.changes ? '手动调整' : null), 300, '修改意见');
  const labels = [...text.matchAll(/\bA\d+\b/giu)].map(match => match[0].toUpperCase());
  const positions = [...text.matchAll(/第(\d+|[一二两三四五六七八九十])(?:处|条|个)/gu)];
  const ordered = [...candidates].sort((a, b) => a.sourceMs - b.sourceMs || a.label.localeCompare(b.label));
  const mentions = [...labels.map(label => candidates.filter(c => c.label.toUpperCase() === label)),
    ...positions.map(match => [ordered[number(match[1]) - 1]].filter(Boolean))];
  const explicit = input.annotationId ? candidates.find(item => item.id === input.annotationId) : undefined;
  if (input.annotationId) need(explicit, 422, 'choose_target', '请选择这个版本中的批注', { candidates });
  const matched = new Set(mentions.flat().map(item => item.id));
  const ambiguous = mentions.some(group => group.length !== 1) || matched.size > 1 ||
    (!explicit && matched.size !== 1) || (explicit && matched.size === 1 && !matched.has(explicit.id));
  need(!ambiguous, 422, 'choose_target', '请选择要改的一个批注，并确保文字只指向该条', { candidates });
  const annotation = draft.annotations.find(item => item.id === (explicit?.id ?? [...matched][0]));
  const before = {};
  const after = {};
  const declare = (key, value) => {
    if (annotation[key] !== value) {
      before[key] = annotation[key];
      after[key] = value;
    }
  };
  if (input.changes != null) {
    need(typeof input.changes === 'object' && !Array.isArray(input.changes) &&
      Object.keys(input.changes).length && Object.keys(input.changes).every(k => k === 'holdMs' || k === 'text'),
      422, 'manual_required', '请填写新的定格秒数或字幕');
    if (Object.hasOwn(input.changes, 'holdMs')) declare('holdMs', int(input.changes.holdMs, 0, 15000, 'holdMs'));
    if (Object.hasOwn(input.changes, 'text')) declare('text', optionalText(input.changes.text, 140, '字幕'));
  } else {
    const clean = text.replace(/\bA\d+\b/giu, '').replace(/第(?:\d+|[一二两三四五六七八九十])(?:处|条|个)/gu, '').replace(/\s/g, '');
    const seconds = /(\d+(?:\.\d+)?|[零一二两三四五六七八九十])/u;
    const parseSeconds = str => Math.round((/^\d/u.test(str) ? Number(str) : number(str)) * 1000);
    const change = clean.match(new RegExp('^把?(?:末帧)?(?:定格|停留)?' + seconds.source +
      '秒(?:改为|改成|改到|改)' + seconds.source + '秒[。！!]?$', 'u'));
    const to = clean.match(new RegExp('^把?(?:末帧)?(?:定格|停留|停)(?:时长)?(?:改为|改成|改到|改|设为|到)' +
      seconds.source + '秒[。！!]?$', 'u'));
    const by = clean.match(new RegExp('^(?:末帧)?(再停|多停|少停|增加|减少|延长|缩短)' + seconds.source +
      '秒(?:定格)?[。！!]?$', 'u'));
    need(change || to || by, 422, 'manual_required', '本地规则无法确定完整修改，请指定时长或字幕', { candidates });
    if (change) {
      need(annotation.holdMs === parseSeconds(change[1]), 409, 'baseline_mismatch', '意见中的原时长与当前版本不同',
        { currentHoldMs: annotation.holdMs });
    }
    const next = change ? parseSeconds(change[2]) : to ? parseSeconds(to[1]) :
      annotation.holdMs + (/少停|减少|缩短/u.test(by[1]) ? -1 : 1) * parseSeconds(by[2]);
    declare('holdMs', int(next, 0, 15000, 'holdMs'));
  }
  if (Object.hasOwn(after,'holdMs')) need(!['slow','zoomRange'].includes(annotation.kind) &&
    (annotation.kind!=='freezeZoom' || after.holdMs>=40) &&
    (annotation.kind!=='pause' || (after.holdMs>=100 && after.holdMs%100===0)),422,'invalid_hold','这项效果无法使用该定格时长');
  need(Object.keys(after).length, 422, 'no_change', '修改与现有内容相同');
  return { annotationId: annotation.id, label: annotation.label, before, after, text,
    mode: input.changes != null ? 'manual' : 'local_rules' };
}
