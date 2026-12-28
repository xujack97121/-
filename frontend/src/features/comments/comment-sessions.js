import { buildAiCacheKey, deserializeAiCacheEntry, readAiReportCache, writeAiReportCache } from "../analytics/ai-analysis.js";
import { commentCacheOptions, commentInputKey, materializeNoteInsights } from "./comment-insights.js";

const SESSION_INDEX = "xhs-comment-analysis-sessions-v1";
const IN_PROGRESS = new Set(["queued", "running", "stopping"]);
const FINISHED = new Set(["complete", "cancelled", "interrupted", "error"]);

export function commentSessionKey(accountId, group) {
  return JSON.stringify([accountId, group.platform, group.id]);
}

export function analysisPending(session) {
  return IN_PROGRESS.has(session?.phase);
}

function restoreSessions(storage) {
  const sessions = new Map();
  try {
    const entries = JSON.parse(storage.getItem(SESSION_INDEX) || "[]");
    if (!Array.isArray(entries)) return sessions;
    for (const entry of entries) {
      if (!entry?.accountId || !entry.id || !entry.platform || !entry.inputKey || typeof entry.message !== "string") continue;
      if (analysisPending(entry)) {
        // A new renderer has no live IPC request. Never resubmit a paid request on startup.
        entry.phase = "interrupted";
        const { completedBatches, totalBatches } = entry.progress || {};
        const batches = completedBatches > 0 ? `，已完成 ${completedBatches} / ${totalBatches} 批` : "";
        entry.message = `上次分析已中断${batches}，可重新发起分析`;
      }
      if (!FINISHED.has(entry.phase)) continue;
      if (entry.result) {
        const { cacheKey, fingerprint } = entry.result;
        if (typeof cacheKey !== "string" || !cacheKey.startsWith("xhs-ai:") || !fingerprint || !storage.getItem(cacheKey)) {
          delete entry.result;
        } else entry.result = { cacheKey, fingerprint };
      }
      if (entry.phase === "complete" && !entry.result) continue;
      sessions.set(commentSessionKey(entry.accountId, entry), entry);
    }
  } catch { /* Older workspaces can still load their existing report cache. */ }
  return sessions;
}

export function readCommentInsights(analysis, result, settings, storage = globalThis.localStorage) {
  const { fingerprint } = analysis.dataset;
  try {
    let report;
    if (result?.fingerprint === fingerprint) {
      report = result.report || deserializeAiCacheEntry(storage.getItem(result.cacheKey), { cacheKey: result.cacheKey, fingerprint });
    }
    if (!report && settings?.model && settings.baseUrl) {
      report = readAiReportCache(storage, commentCacheOptions(fingerprint, settings));
    }
    return report ? materializeNoteInsights(report, analysis) : null;
  } catch { return null; }
}

// One queue belongs to the workbench window, independently of which card or account is visible.
export function createCommentSessions(api, storage = globalThis.localStorage) {
  let sessions = restoreSessions(storage);
  const listeners = new Set();
  const jobs = new Map();
  let running = null;

  function publish(persist = true) {
    if (persist) {
      try {
        // Full reports use the existing AI cache. Progress never includes source text or model streams.
        const entries = Array.from(sessions.values(), ({ result, message, ...session }) => ({
          ...session, result: result?.report ? undefined : result,
          message: session.phase === "error" ? "上次分析失败，请重试" : message,
        }));
        storage.setItem(SESSION_INDEX, JSON.stringify(entries));
      } catch { /* Keep the live session available if the workspace is out of disk space. */ }
    }
    for (const listener of listeners) listener();
  }

  function update(key, patch, persist = true) {
    sessions = new Map(sessions).set(key, { ...sessions.get(key), ...patch });
    publish(persist);
  }

  // Index reports saved before per-card sessions were introduced, when their card is first opened.
  function remember(accountId, group, insights, settings) {
    const key = commentSessionKey(accountId, group);
    if (sessions.has(key)) return;
    const { fingerprint } = insights;
    update(key, {
      accountId, platform: group.platform, id: group.id, inputKey: commentInputKey(group),
      phase: "complete", message: "分析完成", finishedAt: insights.report.generatedAt,
      result: { fingerprint, cacheKey: buildAiCacheKey(commentCacheOptions(fingerprint, settings)) },
    });
  }

  function removeReport(cacheKey) {
    if (!cacheKey) return;
    try { storage.removeItem(cacheKey); } catch { /* The runtime entry is still removed. */ }
  }

  function progress(event) {
    if (!running || event.requestId !== running.requestId || jobs.get(running.key) !== running) return;
    const { key } = running;
    const session = sessions.get(key);
    if (session?.phase !== "running") return;
    const previous = session.progress;
    const next = {
      phase: event.phase || previous.phase,
      elapsedMs: event.elapsedMs ?? previous.elapsedMs,
      totalRecords: event.totalRecords ?? previous.totalRecords,
      analyzedRecords: event.analyzedRecords ?? previous.analyzedRecords,
      totalBatches: event.totalBatches ?? previous.totalBatches,
      completedBatches: event.completedBatches ?? previous.completedBatches,
    };
    const checkpoint = next.phase !== previous.phase || next.analyzedRecords !== previous.analyzedRecords
      || next.totalBatches !== previous.totalBatches || next.completedBatches !== previous.completedBatches;
    if (!checkpoint && event.streamDelta && (!event.message || event.message === session.message)) return;
    update(key, { progress: next, message: event.message || session.message }, checkpoint);
  }

  function finish(job, phase, message, result) {
    if (jobs.get(job.key) !== job) return;
    jobs.delete(job.key);
    update(job.key, { phase, message, finishedAt: Date.now(), ...(result && { result }) });
  }

  function release(job) {
    if (running !== job) return;
    running = null;
    runNext();
  }

  async function runNext() {
    if (running || !jobs.size) return;
    const job = jobs.values().next().value;
    running = job;
    const { key, requestId, analysis, settings, platform } = job;
    const { records, fingerprint } = analysis.dataset;
    update(key, { phase: "running", message: "正在准备评论文本" });
    try {
      const raw = await api.analyze({
        requestId, scopeLabel: platform === "douyin" ? "单个公开视频评论分析" : "单篇笔记评论分析",
        fingerprint, records, includePublicOpinion: true,
      });
      if (jobs.get(key) !== job) return;
      const insights = materializeNoteInsights(raw, analysis);
      const options = commentCacheOptions(fingerprint, { ...settings, ...raw.provider });
      const result = { cacheKey: buildAiCacheKey(options), fingerprint };
      const saved = writeAiReportCache(storage, options, insights.report);
      const previousKey = sessions.get(key).result?.cacheKey;
      if (saved && previousKey !== result.cacheKey) removeReport(previousKey);
      if (!saved) result.report = insights.report;
      const message = insights.unknown ? `${insights.unknown} 条未明确判定，未计入三类比例` : "分析完成";
      finish(job, "complete", saved ? message : "分析完成，本地空间不足，结果仅在本次运行中可用", result);
    } catch (error) {
      if (sessions.get(key)?.phase === "stopping") finish(job, "cancelled", "分析已取消");
      else finish(job, "error", error?.message || "分析失败，请重试");
    } finally {
      release(job);
    }
  }

  function start(accountId, group, analysis, settings) {
    const key = commentSessionKey(accountId, group);
    if (!api?.analyze || jobs.has(key) || !group.comments.length) return;
    const requestId = `comment-${crypto.randomUUID()}`;
    jobs.set(key, { key, requestId, platform: group.platform, analysis, settings });
    update(key, {
      accountId, platform: group.platform, id: group.id, inputKey: commentInputKey(group),
      requestId, startedAt: Date.now(), finishedAt: null, phase: "queued", message: "等待前一篇评论分析完成",
      progress: { phase: "preparing", totalRecords: analysis.dataset.records.length, analyzedRecords: 0, elapsedMs: 0 },
    });
    runNext();
  }

  function cancel(key) {
    const job = jobs.get(key);
    if (!job || sessions.get(key)?.phase === "stopping") return;
    if (running !== job) return finish(job, "cancelled", "分析已取消");
    update(key, { phase: "stopping", message: "正在停止分析" });
    return stop(job);
  }

  async function stop(job) {
    const { key } = job;
    try {
      const response = await api.cancel(job.requestId);
      if (response?.cancelled) {
        finish(job, "cancelled", "分析已取消");
        release(job);
      } else if (jobs.get(key) === job) update(key, { phase: "running", message: "分析正在收尾" });
    } catch (error) {
      if (jobs.get(key) === job) update(key, { phase: "running", message: error?.message || "停止失败，请重试" });
    }
  }

  function remove(accountId, noteId = null) {
    const next = new Map(sessions);
    let removedJob;
    for (const [key, session] of sessions) {
      if (session.accountId !== accountId || (noteId !== null && session.id !== noteId)) continue;
      if (running && jobs.get(key) === running && session.phase !== "stopping") removedJob = running;
      jobs.delete(key);
      next.delete(key);
      removeReport(session.result?.cacheKey);
    }
    if (next.size === sessions.size) return;
    sessions = next;
    publish();
    // A detached request still occupies the desktop slot until it finishes or acknowledges cancellation.
    if (removedJob) return stop(removedJob);
  }

  return {
    connect: () => api?.onProgress?.(progress),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => sessions,
    remember, start, cancel, remove,
  };
}
