import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { digest, detectIssues, get, id, need, now, usesNoteOverlay } from './state.mjs';
import {canTeach} from './accounts.mjs';
import { paintOverlay } from './cards.mjs';
import { editingVideo,exportSource } from './assembly.mjs';
import { makePlan, previewSize, render } from './media.mjs';
import { magnifies } from '../web/freeze-layout.mjs';
import { detailModel, prepareDetails } from './detail.mjs';

export function projectVisible(project, user) {
  return !project.deletedAt && (user.role === 'viewer' ? project.publication != null : canTeach(user));
}

export function projectAccess(state, projectId, user, allowed = ['admin','teacher']) {
  const project = get(state.projects, projectId);
  need(allowed.includes(user.role) && projectVisible(project, user),
    403, 'forbidden', '当前身份不能访问此项目资源');
  return project;
}

export function assetView(a) {
  if (!a) return null;
  const { framePtsMs, browserCompatible, storageName, proxyName, deferredAssembly, ...asset } = a;
  return { ...asset, url: '/api/media/assets/' + a.id };
}

export function projectView(state, project, user) {
  const { id, name, model, station, sourceId, manualIds, publication, createdAt } = project;
  return {
    id, name, model, station, createdAt, publishedVersionId: publication?.draftId ?? null,
    coverUrl: publication || sourceId ? '/api/projects/' + id + '/cover' : null,
    ...(user.role === 'viewer' ? { publication } : {
      canDelete: true, source: assetView(state.assets[sourceId]), manuals: manualIds.map(id => assetView(state.assets[id])), publication,
    }),
  };
}

export function jobView(job) {
  const { fileName, fingerprint, profile, plan, ...rest } = job;
  return { ...rest, mediaUrl: job.status === 'succeeded' ?
    '/api/media/' + (job.exportId ? 'exports/' + job.exportId : 'jobs/' + job.id) : null };
}

export function exportView(state, exp) {
  const job = get(state.jobs, exp.jobId);
  return { ...exp, status: job.status, url: job.status==='succeeded'?'/api/media/exports/'+exp.id:null };
}

export function draftView(state, draft, viewer = false) {
  const project = get(state.projects, draft.projectId);
  if (viewer) {
    return {
      id: draft.id, projectId: draft.projectId, version: draft.version, status: 'published',
      durationMs: draft.durationMs, frames: draft.frames, exportUrl: project.publication.url,
      publishedAt: project.publication.publishedAt,
    };
  }
  const { fingerprint, copyOf, lastProposalId, ...rest } = draft;
  const job = draft.jobId ? state.jobs[draft.jobId] : null;
  const exported = draft.latestExportId ? exportView(state, get(state.exports, draft.latestExportId)) : null;
  const status = project.publication?.draftId === draft.id ? 'published' : draft.approval ? 'approved' :
    !job ? 'editing' : job.status === 'succeeded' ? 'review' : job.status;
  return {
    ...rest, status, previewUrl: job ? jobView(job).mediaUrl : null, exportUrl: exported?.url ?? null,
    reviewStates: Object.fromEntries(draft.annotations.map(a => [a.id, reviewState(state, draft, a)])),
  };
}

export const holdModelFor = annotations => annotations.some(a => ['point','replay'].includes(a.kind) && a.box && Math.round(a.holdMs/40)>0) ? detailModel : null;
const activeCards = asset => (asset.preparation?.cards ?? []).filter(c=>c.enabled && c.items.length);
export const snapshotAnnotations = notes => notes.map(a=>usesNoteOverlay(a.kind) && a.magnify===undefined ? {...a,magnify:magnifies(a)} : a);
export const draftFingerprint = (asset, annotations, manuals, cards=activeCards(asset),muteOriginal=asset.muteOriginal) => digest([
  ...(muteOriginal?['mute-original']:[]),
  holdModelFor(annotations) ?? 'detail-inset-v1', 'circle-roi-v1',asset.voices??[],asset.showChapters?asset.clips:[],asset.id, asset.sha256, snapshotAnnotations(annotations), manuals, ...(cards.length || annotations.some(a=>usesNoteOverlay(a.kind)) ? ['frame-effects-v1',cards] : [])]);

export function snapshotDraft(state, project, asset, annotations, manualIds, creator, parent = null) {
  annotations=snapshotAnnotations(annotations);
  const versions = Object.values(state.drafts).filter(draft => draft.projectId === project.id);
  const cards=parent ? parent.cards ?? [] : activeCards(asset);
  const muteOriginal=Boolean((parent??asset).muteOriginal);
  const fingerprint = draftFingerprint(asset, annotations, manualIds,cards,muteOriginal);
  const voices=parent?.voices??asset.voices??[],chapters=parent?parent.chapters??[]:asset.showChapters?(asset.clips??[]):[];
  const plan=makePlan(asset,annotations,cards,voices,chapters);
  const draft = {
    id: id('d'), projectId: project.id,
    version: Math.max(0, ...versions.map(version => version.version)) + 1,
    parentId: parent?.id ?? null, assetId: asset.id, creator, createdAt: now(),
    fingerprint,voices,chapters,muteOriginal,clipList:parent?.clipList??asset.clips??[],floating:true, circleRoi:true, detailInset: true, superResolution:holdModelFor(annotations),
    mode: 'local_rules', annotations, manualIds, cards, issues: detectIssues(annotations),
    reviews: { ...parent?.reviews }, approval: null, jobId: null, latestExportId: null,
    durationMs: plan.durationMs, frames: plan.frames, timeline: plan.timeline,
  };
  state.drafts[draft.id] = draft;
  return draft;
}

export function effectivePlan(state, draft,showChapters=!!draft.chapters?.length) {
  const included = draft.annotations.filter(a => currentReview(draft, a)?.decision !== 'skipped');
  const plan={ ...makePlan(get(state.assets, draft.assetId), included, draft.cards ?? [],(draft.voices??[]).filter(v=>!v.annotationId || included.some(n=>n.id===v.annotationId)),showChapters?draft.clipList??draft.chapters??[]:[]),floating:!!draft.floating, circleRoi:!!draft.circleRoi, detailInset: Boolean(draft.detailInset) };
  if(draft.splitFreezeZoom && included.some(a=>a.kind==='freezeZoom'))plan.splitFreezeZoom=true;
  if(draft.muteOriginal)plan.muteOriginal=true;
  if(draft.superResolution && holdModelFor(included))plan.superResolution=draft.superResolution;
  return plan;
}

export function queuePreview(state, draft) {
  const plan = effectivePlan(state, draft);
  const fingerprint = digest([draft.fingerprint, '720p', plan]);
  const { job, reused } = queue(state, draft, 'draft', '720p', plan, fingerprint);
  Object.assign(draft, { jobId: job.id, timeline: plan.timeline, frames: plan.frames, durationMs: plan.durationMs });
  return { job, reused };
}

function queue(state, draft, kind, profile, plan, fingerprint, exportId = null) {
  const old = Object.values(state.jobs).find(job => job.draftId === draft.id && job.kind === kind && job.fingerprint === fingerprint);
  if (old) return { job: old, reused: true };
  const jobId = id('j');
  const job = {
    id: jobId, kind, profile, fingerprint, projectId: draft.projectId, draftId: draft.id, exportId,
    status: 'queued', stage: 'probe', error: null, attempt: 1, createdAt: now(),
    fileName: (exportId ?? jobId) + '.mp4', plan,
  };
  state.jobs[job.id] = job;
  return { job, reused: false };
}

export function queueExport(state, draft, profile,showChapters=!!draft.chapters?.length) {
  const preview = state.jobs[draft.jobId];
  need(preview?.status === 'succeeded', 409, 'preview_required', '请先完成草稿生成');
  const approvalId = draft.approval?.id ?? null;
  const old = Object.values(state.exports).find(exp => exp.draftId === draft.id && exp.profile === profile &&
    !!exp.showChapters===showChapters && (exp.approvalId ?? null) === approvalId && exp.previewJobId===preview.id);
  if(old){draft.latestExportId=old.id;return {exp:old,job:get(state.jobs,old.jobId),reused:true};}
  const exp = {
    id: id('e'), projectId: draft.projectId, draftId: draft.id, profile,
    showChapters,approvalId, previewJobId: preview.id, createdAt: now(),
  };
  const plan = effectivePlan(state, draft,showChapters);
  const { job } = queue(state, draft, 'export', profile, plan, digest([preview.id, approvalId, profile, showChapters, plan]), exp.id);
  exp.jobId = job.id;
  state.exports[exp.id] = exp;
  draft.latestExportId = exp.id;
  return { exp, job, reused: false };
}

export function currentReview(draft, annotation) {
  const review = draft.reviews[annotation.id];
  return review && review.rev === annotation.rev && ['confirmed', 'returned', 'skipped'].includes(review.decision) ? review : null;
}

function reviewContext(draft, annotation) {
  const review = currentReview(draft, annotation);
  const issues = draft.issues.filter(issue => issue.annotationId === annotation.id);
  const resolved = review?.decision === 'confirmed' && review.resolved === true && typeof review.note === 'string' && Boolean(review.note.trim());
  const criticalPending = issues.some(issue => issue.critical) && !resolved;
  const issuesPending = criticalPending || (issues.length > 0 && review?.decision !== 'skipped' && !resolved);
  return { review, issues, criticalPending, issuesPending };
}

function changedFromBaseline(state, draft, annotation) {
  for (let version = draft; version;) {
    if (version.revision?.annotationId === annotation.id) return true;
    const parent = state.drafts[version.parentId];
    if (!parent || parent.projectId !== version.projectId || parent.version >= version.version) return false;
    const before = parent.annotations.find(item => item.id === annotation.id);
    if (!before) return false;
    if (before.rev !== annotation.rev) return true;
    version = parent;
  }
  return false;
}

function reviewState(state, draft, annotation) {
  const { review, criticalPending, issuesPending } = reviewContext(draft, annotation);
  let status = 'unconfirmed';
  if (review?.decision === 'returned' || review?.decision === 'skipped') status = review.decision;
  else if (review?.decision === 'confirmed' && !criticalPending) status = 'verified';
  else if (draft.reviews[annotation.id] || changedFromBaseline(state, draft, annotation)) status = 'needs_review';
  return { status, criticalPending, issuesPending, reviewCurrent: Boolean(review) };
}

export function approvalBlockers(draft) {
  return draft.annotations.flatMap(a => {
    const { review, issues, criticalPending, issuesPending } = reviewContext(draft, a);
    const blocker = { annotationId: a.id, label: a.label, issues };
    if (!review) return [{ ...blocker, reason: 'pending_review' }];
    if (review.decision === 'returned') return [{ ...blocker, reason: 'returned' }];
    if (criticalPending) return [{ ...blocker, reason: 'critical_unresolved' }];
    if (issuesPending) return [{ ...blocker, reason: 'unresolved' }];
    return [];
  });
}

export function jobRunner(store, dir, binary, injectOnce, onSettled) {
  let scheduled = false;
  let running = false;
  let failNextExport = injectOnce;
  let closed = false;
  store.change(state => {
    for (const job of Object.values(state.jobs).filter(j => j.status === 'running')) {
      Object.assign(job, { status: 'failed', error: { code: 'interrupted', message: '本地服务重启中断任务，可从原版本重试' } });
    }
  });
  function kick() {
    if (closed || scheduled || running) return;
    scheduled = true;
    setImmediate(() => void drain().catch(error => console.error('Job scheduler:', error)));
  }
  async function drain() {
    scheduled = false;
    if (closed || running) return;
    const next = Object.values(store.read().jobs).find(job => job.status === 'queued');
    if (!next) return;
    running = true;
    try {
      const asset = store.change(state => {
        const job = get(state.jobs, next.id);
        const draft = get(state.drafts, job.draftId);
        const asset = get(state.assets, draft.assetId);
        Object.assign(job, { status: 'running', stage: 'probe', startedAt: now(), finishedAt: null });
        return asset;
      });
      const assets=store.read().assets;
      const isDraft=next.kind==='draft';
      const input=await (isDraft ? editingVideo : exportSource)(binary,dir,asset,assets);
      if (!existsSync(input)) throw new Error('项目原片在磁盘上不存在');
      if(next.plan.superResolution)store.change(state => {state.jobs[next.id].stage='enhance';});
      const [width,height]=isDraft ? previewSize(asset) : [asset.width,asset.height];
      const detailAsset=isDraft ? {...asset,width,height,displayAspect:width/height} : asset;
      const details=await prepareDetails(binary,input,detailAsset,next.plan,join(dir,isDraft?'detail-cache-preview':'detail-cache'));
      store.change(state => { state.jobs[next.id].stage = 'render'; });
      const inject = failNextExport && next.kind === 'export';
      if (inject) failNextExport = false;
      const overlay=(kind,data)=>paintOverlay(dir,kind,asset,data,assets);
      await render(binary, input, join(dir, 'media', next.fileName), next.plan, next.profile, asset.hasAudio, inject,details,overlay,rid=>{const a=get(assets,rid);return a.proxyName?join(dir,'media',a.proxyName):join(dir,'uploads',a.storageName);});
      store.change(state => {
        Object.assign(state.jobs[next.id], { status: 'succeeded', stage: 'done', finishedAt: now(), error: null });
      });
    } catch (error) {
      store.change(state => {
        Object.assign(state.jobs[next.id], { status: 'failed', finishedAt: now(),
          error: { code: 'render_failed', message: error.message } });
      });
    } finally {
      running = false;
      onSettled?.();
      kick();
    }
  }
  kick();
  return { kick, close: () => { closed = true; } };
}
