import { useEffect, useMemo, useRef, useState } from "react";
import { IconBrain, IconLoader2, IconMessageCircle, IconPlayerStop, IconSparkles, IconThumbUp } from "@tabler/icons-react";
import { ANALYSIS_STAGES, analysisStage, buildNoteAnalysis, COMMENT_SENTIMENTS, commentInputKey, rankCommentExamples } from "./comment-insights.js";
import { analysisPending, commentSessionKey, readCommentInsights } from "./comment-sessions.js";

const OPINION_LABELS = { overall: "整体判断", positives: "认可与共鸣", concerns: "争议与顾虑", demands: "用户诉求", response: "回应建议" };

function AnalysisProgress({ progress, stopping, message, hasPrevious, containerRef }) {
  const stage = analysisStage(progress.phase);
  const seconds = Math.max(0, Math.floor((Number(progress.elapsedMs) || 0) / 1000));
  return <div ref={containerRef} className="comment-ai-progress" role="status" aria-label="AI 分析进度">
    <div className="comment-ai-progress-heading"><IconLoader2 className="comment-ai-spinner" size={22} aria-hidden="true" />
      <strong>{stopping ? "正在停止分析" : "AI 正在分析评论"}</strong>
      <span>{seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${seconds} 秒`}</span>
    </div>
    <div className="comment-ai-activity" aria-hidden="true"><i /></div>
    <ol className="comment-ai-stages">{ANALYSIS_STAGES.map((label, index) => <li key={label} className={index === stage ? "is-active" : index < stage ? "is-done" : ""} aria-current={index === stage ? "step" : undefined}>{label}</li>)}</ol>
    <p>{message}</p>
    <small>{Number(progress.totalRecords) > 0 ? `已处理 ${Math.min(progress.analyzedRecords || 0, progress.totalRecords)} / ${progress.totalRecords} 条文本` : "正在准备评论文本"}
      {Number(progress.totalBatches) > 0 ? ` · 已完成 ${progress.completedBatches || 0} / ${progress.totalBatches} 批` : ""}</small>
    {hasPrevious && <small>下方保留上次完整结果，完成后更新</small>}
  </div>;
}

function OpinionSummary({ insights, analysis, comments }) {
  const opinion = insights?.report.publicOpinion;
  if (!insights) return null;
  return <section className="comment-opinion" aria-label="评论舆情总结">
    <div className="comment-section-heading"><h3><IconSparkles size={16} aria-hidden="true" />舆情总结</h3><span>AI 判断</span></div>
    {opinion?.status === "complete" ? <>
      {opinion.sections.map((section) => <div key={section.kind} className={`comment-opinion-section is-${section.kind}`}>
        <h4>{OPINION_LABELS[section.kind]}</h4><p>{section.summary}</p>
        <details><summary>评论依据 · {section.sourceIds.length} 条</summary>
          {section.sourceIds.map((id) => <blockquote key={id}>{comments[analysis.sourceIndexes.get(id)]?.content || "（无文本内容）"}</blockquote>)}
        </details>
      </div>)}
      <p className="comment-muted">基于已采评论的有限摘录和主题归纳，不代表全部用户；未判断传播趋势或事实真伪。</p>
    </> : <p className="comment-muted">舆情总结未生成，已有情绪分析仍可查看。可重新分析后重试。</p>}
  </section>;
}

function Examples({ title, items, coverage, total, metric, insights }) {
  return <section className="comment-examples" aria-label={title}>
    <div className="comment-section-heading"><h3>{title}</h3><span>{coverage} / {total} 条有指标</span></div>
    <p className="comment-muted">{metric === "replies" ? "按已采回复数排序" : "按已采点赞数排序"} · 前 3 条</p>
    {!items.length && <p className="comment-muted">{coverage ? "暂无非零指标评论" : "尚未采集该指标"}</p>}
    <ol>{items.map((item, position) => {
      const result = insights?.byIndex.get(item.index);
      const label = COMMENT_SENTIMENTS.find((entry) => entry.key === result?.label)?.label;
      return <li key={item.index}>
        <div className="comment-example-heading"><strong>#{position + 1} {item.comment.nickname || "匿名用户"}</strong>
          {label && <span className={`comment-sentiment-tag is-${result.label}`}>{label}</span>}
        </div>
        <blockquote>{item.comment.content || "（无文本内容）"}</blockquote>
        <div className="comment-engagement">
          <span><IconThumbUp size={14} />点赞 {item.likes == null ? "未采集" : item.likes.toLocaleString()}</span>
          <span><IconMessageCircle size={14} />回复 {item.replies == null ? "未采集" : item.replies.toLocaleString()}</span>
        </div>
        <p className="comment-example-reason"><b>分析：</b>{result?.reason || (insights ? "该条评论尚无有效分类。" : "尚未运行 AI 分析。")}{result?.mixed ? "（正负并存，归入中性）" : ""}</p>
        {result?.topic && <p className="comment-muted">讨论主题：{result.topic}</p>}
      </li>;
    })}</ol>
  </section>;
}

export function CommentInsights({ accountId, group, collecting, onConfigure, sessions, session, settingsRevision = 0 }) {
  const api = globalThis.collectorDesktop?.ai;
  const [settings, setSettings] = useState(null);
  const [settingsError, setSettingsError] = useState("");
  const progressRef = useRef(null);
  const analysis = useMemo(() => buildNoteAnalysis(accountId, group), [accountId, group]);
  const ranks = useMemo(() => rankCommentExamples(group.comments), [group.comments]);
  const configured = Boolean((settings?.hasApiKey || settings?.apiKeyRequired === false) && settings?.baseUrl && settings?.model);
  const current = useMemo(() => readCommentInsights(analysis, session?.result, settings), [analysis, session?.result, settings]);
  const busy = analysisPending(session);
  const { phase, progress } = session || {};
  const inputKey = useMemo(() => commentInputKey(group), [group]);
  const stale = session && session.inputKey !== inputKey;
  const message = stale && !busy ? "评论已更新，请重新分析" : session?.message || settingsError;
  useEffect(() => {
    if (!session && current && settings) sessions.remember(accountId, group, current, settings);
  }, [session, current, settings, sessions, accountId, group]);

  useEffect(() => {
    if (!busy) return;
    const frame = requestAnimationFrame(() => progressRef.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [busy]);

  useEffect(() => {
    let mounted = true;
    if (api?.getSettings) Promise.resolve(api.getSettings()).then((value) => {
      if (!mounted) return;
      setSettings(value || {});
      setSettingsError("");
    }).catch((error) => { if (mounted) setSettingsError(error.message || "无法读取 AI 设置"); });
    return () => { mounted = false; };
  }, [api, settingsRevision]);

  const run = () => {
    if (busy || collecting) return;
    if (!configured) { onConfigure?.(); return; }
    sessions.start(accountId, group, analysis, settings);
  };
  const cancel = () => sessions.cancel(commentSessionKey(accountId, group));

  return <div className="comment-insights">
    <div className="comment-ai-toolbar">
      <div className="comment-ai-title"><IconBrain size={20} aria-hidden="true" /><strong>AI 评论洞察</strong></div>
      {busy ? <button className="button comment-ai-stop" type="button" disabled={phase === "stopping"} onClick={cancel}><IconPlayerStop size={16} aria-hidden="true" />{phase === "queued" ? "取消排队" : "停止分析"}</button>
        : <button className="button primary comment-ai-run" type="button" disabled={!api?.analyze || !group.comments.length || collecting} title={collecting ? "请先停止采集再分析" : "分析本篇笔记的全部已采集评论及舆情"} onClick={run}><IconSparkles size={18} aria-hidden="true" />{configured ? current ? "重新分析" : "分析评论" : "前往设置"}</button>}
    </div>
    {phase === "queued" ? <p ref={progressRef} className="comment-analysis-status" role="status">{message}</p>
      : busy && <AnalysisProgress containerRef={progressRef} progress={progress} stopping={phase === "stopping"} message={message} hasPrevious={Boolean(current)} />}
    {!busy && message && <p className={`comment-analysis-status ${phase === "error" ? "is-error" : ""}`} role="status">{message}</p>}
    <section className="comment-sentiment" aria-label="评论情绪分析">
      <div className="comment-section-heading"><h3>评论情绪</h3></div>
      <div className="comment-sentiment-grid">{COMMENT_SENTIMENTS.map((item) => {
        const count = current?.counts[item.key];
        const share = current?.classified ? count / current.classified * 100 : 0;
        return <div key={item.key} className={`comment-sentiment-stat is-${item.key}`}>
          <span>{item.label}</span><strong>{current ? count : "—"}<small>条</small></strong>
          <span>{current?.classified ? `${share.toFixed(1)}%` : "—"}</span>
          <span className="comment-sentiment-track"><i style={{ width: `${share}%` }} /></span>
        </div>;
      })}</div>
      <p className="comment-muted">{current ? `已判定 ${current.classified} / ${group.comments.length} 条 · 比例按已判定评论计算` : busy ? "等待分析结果" : api ? "尚未分析" : "网页预览 · AI 分析需桌面版"}</p>
      {!!current?.mixed && <p className="comment-muted">中性包含 {current.mixed} 条正负并存评论</p>}
      {!!current?.unknown && <p className="comment-muted">{current.unknown} 条未明确判定，不归入中性</p>}
      {current && <p className="comment-muted">AI 判断仅供参考；反讽、梗和上下文可能影响结论。</p>}
    </section>
    <OpinionSummary insights={current} analysis={analysis} comments={group.comments} />
    <Examples title="高讨论评论" items={ranks.discussion} coverage={ranks.knownReplies} total={ranks.total} metric="replies" insights={current} />
    <Examples title="高点赞评论" items={ranks.liked} coverage={ranks.knownLikes} total={ranks.total} metric="likes" insights={current} />
  </div>;
}
