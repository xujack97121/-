import { useEffect, useRef, useState } from 'react';
import { IconArrowLeft, IconSparkles, IconCopy, IconExternalLink, IconDownload, IconPhoto, IconArrowsExchange, IconRefresh, IconTrash, IconCheck, IconArrowUpRight, IconLoader2 } from '@tabler/icons-react';
import { draftText } from './drafts.js';
import { TaskMotion } from '../motion/TaskMotion.jsx';
import { useCover } from '../notes/note-cover.js';
import './note-clone.css';

function Asset({ accountId, sourceId, assetId, alt }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let disposed = false;
    let objectUrl;
    globalThis.collectorDesktop.noteClone.getAsset(accountId, sourceId, assetId).then(({ bytes, type }) => {
      if (disposed) return;
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/' + (type === 'jpg' ? 'jpeg' : type) }));
      setUrl(objectUrl);
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [accountId, sourceId, assetId]);
  if (failed) return <span>图片不可用，请重新生成</span>;
  return url ? <img alt={alt} src={url} onError={() => setFailed(true)} /> : <span>读取中…</span>;
}

const stages = { checking: '检查模型', reading: '读取原笔记', writing: '仿写文案', drawing: '生成配图', done: '已完成', stopped: '已暂停', partial: '部分完成', failed: '需要处理' };

function imageError(message) {
  if (message?.startsWith('图片请求失败（HTTP 503）')) return '图片请求失败（HTTP 503），服务暂时不可用，请稍后重试';
  return message;
}

function WritingProgress({ startedAt }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return <span aria-live="off">文案模型生成中，已用时 {seconds} 秒</span>;
}

function CoverPreview({ note, accountId }) {
  const container = useRef(null);
  const cover = useCover(accountId, note, container);
  return <div className="clone-cover" ref={container}>{cover.src
    ? <><img alt="原笔记封面" src={cover.src} onError={cover.failed} referrerPolicy="no-referrer"/><span>封面仅供预览</span></>
    : cover.missing && <span>暂无可用封面</span>}</div>;
}

function StageTrack({ stage, hasSource, generated }) {
  const steps = [
    { name: '同步原稿', complete: hasSource, current: stage === 'reading' },
    { name: '仿写文案', complete: generated, current: stage === 'writing' },
    { name: '生成配图', complete: stage === 'done', current: stage === 'drawing' },
  ];
  return <ol className="clone-steps" aria-label="复刻进度">{steps.map((step, index) =>
    <li key={step.name} className={step.current ? 'current' : step.complete ? 'complete' : ''} aria-current={step.current ? 'step' : undefined}>
      <span>{step.complete && !step.current ? <IconCheck size={12} stroke={2.7} aria-label="完成"/> : index + 1}</span>{step.name}
    </li>)}
  </ol>;
}

export function NoteClonePanel({ drafts, selectedId, sourceNote, onSelect, onChange, onDelete, onRead, readingId, onSource, onPublishPage, accountId, accountName, busy, onSearch, storageFailed, state, onConfigure, onGenerate, onCancel, brand, onBrand }) {
  const draft = drafts.find(item => item.sourceId === selectedId) || drafts[0];
  const [feedback, setFeedback] = useState('');
  const [exporting, setExporting] = useState(false);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [index, setIndex] = useState(0);
  const [compare, setCompare] = useState(false);
  const api = globalThis.collectorDesktop?.noteClone;
  const copy = async () => {
    try { await navigator.clipboard.writeText(draftText(draft)); setFeedback('已复制标题、正文和话题。'); }
    catch { setFeedback('未取得剪贴板权限，可以直接选中编辑框里的文案复制。'); }
  };
  const saveFiles = async () => {
    setExporting(true); setFeedback('');
    try {
      const result = await api.export(accountId, { sourceId: draft.sourceId, title: draft.title, author: draft.author, text: draftText(draft), images: draft.images });
      if (result) setFeedback(`文案、来源及 ${result.saved} 张图片已保存到 ${result.folder}${result.failed.length ? `；第 ${result.failed.join('、')} 张未导出，请检查图片后重试。` : ''}`);
    } catch (error) { setFeedback(`导出失败：${error.message}`); }
    finally { setExporting(false); }
  };
  const editing = (field, value) => onChange(draft.sourceId, current => ({ ...current, [field]: value, dirty: { ...current.dirty, [field]: true } }));
  const source = state?.source;
  const originals = source?.images ?? draft?.images ?? [];
  const generated = Boolean(state?.text);
  const hasBrand = brand && Object.keys(brand.fields).length > 0;
  const active = Boolean(state?.active);
  const slots = state?.slots ?? [];
  const slot = slots[index];
  const hasResult = generated || draft?.textRevision;
  const reading = readingId === draft?.sourceId;
  const completed = slots.filter(item => item.assetId && !item.error).length;
  const failedCount = slots.filter(item => item.error).length;
  const hasPending = slots.some(item => !item.assetId && !item.error);
  const drawing = active ? state.drawingIndices ?? [] : [];
  const drawingText = drawing.length ? `正在生成第 ${drawing.map(i => i + 1).join('、')} 张` : '正在准备配图…';
  const stage = reading ? 'reading' : state?.stage || 'idle';
  const retryWriting = (stage === 'failed' || stage === 'stopped') && source && !generated && !state.settingsTab;
  const legacyTimeout = retryWriting && state.notice === '请求超时，请核实服务商记录后手动重试';
  const notice = legacyTimeout ? '文案生成超时，请核实服务商记录后手动重试' : state?.notice;
  const previewOnly = Boolean(!originals.length && sourceNote?.coverUrl && !hasResult);
  const statusText = reading ? '正在左侧打开原笔记并读取图文…' : active
    ? stage === 'drawing' ? drawingText : '正在处理…'
    : notice || draft?.notice || '可编辑、复制或导出原稿。';
  const startLabel = retryWriting ? '从文案重试' : '开始复刻';
  useEffect(() => {
    if (index >= originals.length) setIndex(0);
  }, [index, originals.length]);
  const redraw = (field, position) => {
    const edited = field === 'copy' ? Object.values(draft.dirty).some(Boolean) : draft.dirty[field];
    if (edited && !window.confirm('重新生成将替换此处的手动修改，继续吗？')) return;
    setCompare(false);
    onGenerate('regenerate', { field, index: position });
  };
  const retry = target => {
    setCompare(false);
    onGenerate(state ? 'retry' : 'start', target);
  };
  const media = (position, thumbnail = false) => {
    const item = slots[position];
    const assetId = item?.assetId;
    if (compare || !hasResult) return <img alt={'参考图 ' + (position + 1)} referrerPolicy="no-referrer" src={originals[position]} loading="lazy" />;
    if (drawing.includes(position)) return <span className="clone-drawing"><IconLoader2 size={thumbnail ? 16 : 24} className="spin"/>{thumbnail ? position + 1 : '生成中'}</span>;
    if (assetId) return <Asset key={assetId} accountId={accountId} sourceId={draft.sourceId} assetId={assetId} alt={'生成图 ' + (position + 1)} />;
    if (thumbnail) return <span>{position + 1}{item?.error && <small>失败</small>}</span>;
    if (item?.error) return <span role="alert">{imageError(item.error)}</span>;
    return <span>{active ? '等待生成' : '图片待生成'}</span>;
  };
  return <section className="clone-panel" aria-label="AI 图文草稿">
    <header><button className="icon-button" onClick={onSearch} aria-label="返回采集" title="返回采集"><IconArrowLeft size={18}/></button>
      <h2>AI 草稿</h2><span className="library-count">{drafts.length}</span>
      {draft && <select aria-label="切换草稿" value={draft.sourceId} onChange={event => onSelect(event.target.value)}>{drafts.map(item => <option key={item.sourceId} value={item.sourceId}>{item.title || item.sourceTitle || '未命名草稿'}</option>)}</select>}
    </header>
    {!draft ? <div className="clone-empty"><TaskMotion stage="intro"/><strong>还没有草稿</strong><span>在笔记卡片上点「一键复刻」，生成可编辑的新图文。</span><button className="button primary" onClick={onSearch}>去采集笔记<IconArrowUpRight size={16}/></button></div> : <>
      {storageFailed && <div role="alert">本地工作区写入失败，请先复制或导出手动修改。</div>}
      <div className="clone-status" role="status" data-stage={stage}>
        <div className="clone-signal">
          <TaskMotion stage={stage}/>
          <div className="clone-stage-copy"><strong>{reading ? '同步原笔记' : stages[stage] || '本地草稿'}</strong>
            {stage === 'writing' && state.writingStartedAt
              ? <WritingProgress key={state.runId} startedAt={state.writingStartedAt} />
              : <span>{statusText}</span>}
            <StageTrack stage={stage} hasSource={Boolean(draft.detailRead || source)} generated={generated}/>
          </div>
        </div>
        <div className="clone-controls">
        {active ? <button className="button compact" onClick={onCancel}>停止生成</button> : <>
          {state?.settingsTab && <button className="button compact" onClick={() => onConfigure(state.settingsTab)}>配置{state.settingsTab === 'ai' ? '文案' : '生图'}模型</button>}
          {!api ? <span>AI 复刻仅在桌面版可用</span> : <>
            {generated && failedCount > 0 && <button className="button primary compact" disabled={reading || exporting} onClick={() => retry({ failedOnly: true })}><IconRefresh size={14}/>重试失败图片（{failedCount}）</button>}
            {(!generated || hasPending) && <button className={failedCount ? 'button compact' : 'button primary compact'} disabled={reading || exporting || busy && !source} onClick={() => retry()}><IconSparkles size={14}/>{!generated ? startLabel : failedCount ? '补齐全部缺图' : '继续生成'}</button>}
            {!hasResult && <button className="button compact" disabled={busy || reading} onClick={() => onRead(draft)}>补读详情</button>}
            {generated && slots.some(item => item.error?.includes('参考图过期')) && <button className="button compact" disabled={busy || reading || exporting} onClick={() => retry({ refresh: true, failedOnly: true })}>补读原图并重试</button>}
          </>}
        </>}
        </div>
      </div>
      <div className="clone-source"><span title={accountName}>原笔记 · {draft.author || '未知作者'} · {draft.sourceTitle || draft.sourceId}</span>
        {draft.link && !busy && !reading && <a href={draft.link} onClick={event => onSource(event, { id: draft.sourceId, title: draft.sourceTitle, link: draft.link })}>查看原笔记 <IconExternalLink size={13}/></a>}
      </div>
      {hasBrand && api && <div className="clone-brand">
        <button type="button" className="button quiet compact" onClick={onBrand} title="查看品牌档案">
          <span>{generated && state.brandRevision === brand.revision ? '文案已参考' : '当前品牌'} · {brand.fields.name || '品牌档案'}</span><IconArrowUpRight size={14}/>
        </button>
        {generated && <button type="button" className="button compact" disabled={active || reading || exporting || compare}
          title="按最新档案重新生成标题、正文和话题" onClick={() => redraw('copy')}><IconSparkles size={14}/>按品牌重写文案</button>}
      </div>}
      <div className="clone-layout">
        <section className="clone-media">
          <div className="clone-field-head"><b>{previewOnly ? '笔记封面' : hasResult && !compare ? `生成图片 ${completed}/${originals.length}` : `参考原图 ${originals.length}`}</b>
            {source && <button className="button compact quiet" aria-pressed={compare} onClick={() => setCompare(!compare)}><IconArrowsExchange size={15}/>{compare ? '返回编辑' : '对比原稿'}</button>}
          </div>
          <div className="clone-hero">{originals.length ? media(index) : previewOnly ? <CoverPreview note={sourceNote} accountId={accountId}/> : <span><IconPhoto size={28}/>{draft.video ? '视频笔记仅整理图文' : '暂无图片'}</span>}</div>
          {originals.length > 1 && <div className="clone-thumbs">{originals.map((url, position) => {
            const inProgress = drawing.includes(position);
            const failed = slots[position]?.error && !inProgress;
            return <button key={url + position} aria-label={'第 ' + (position + 1) + ' 张'} aria-pressed={position === index}
              aria-busy={inProgress} className={failed ? 'needs-retry' : ''} onClick={() => setIndex(position)}>{media(position, true)}</button>;
          })}</div>}
          {slot?.error && slot.assetId && !drawing.includes(index) && <p role="alert">{imageError(slot.error)}，已保留上次的图片。</p>}
          {generated && originals.length > 0 && <button className="button" disabled={active || reading || exporting} onClick={() => redraw('image', index)}><IconRefresh size={15}/>{slot?.error ? '重试这张图' : slot?.assetId ? '重新生成这张图' : '生成这张图'}</button>}
        </section>
        <section className="clone-copy">
          {['title', 'body', 'tags'].map(field => {
            const label = { title: '标题', body: '正文', tags: '话题' }[field];
            const value = (compare && source ? (field === 'tags' ? source.tags.join(' ') : source[field]) : draft[field]) ?? '';
            const attributes = { id: 'clone-' + field, readOnly: compare || active && state.stage !== 'drawing', value, placeholder: '填写' + label, onChange: event => editing(field, event.target.value) };
            return <div key={field}><div className="clone-field-head"><label htmlFor={attributes.id}>{compare ? '原' : ''}{label}</label>
              {generated && !compare && <button className="button quiet compact" disabled={active || reading} onClick={() => redraw(field)}><IconSparkles size={13}/>重写{label}</button>}</div>
              {field === 'body' ? <><textarea {...attributes} rows={6} maxLength={12000}/><small className="clone-length">{value.length.toLocaleString()} 字</small></> : <input {...attributes} maxLength={field === 'tags' ? 1000 : 300}/>}</div>;
          })}
        </section>
      </div>
      <div className="clone-actions"><button className="button primary" disabled={!draftText(draft) || compare} onClick={copy}><IconCopy size={15}/>复制文案</button>
        {api && <button className="button" disabled={exporting || reading || active || compare || !draftText(draft) || Boolean(hasResult && !generated)} onClick={saveFiles}><IconDownload size={15}/>{exporting ? '正在导出…' : '导出图文'}</button>}
        {onPublishPage && <button className="button" disabled={busy || active || reading} onClick={onPublishPage}>打开发布页<IconArrowUpRight size={15}/></button>}
        <span className="spacer"/>
        {!confirmRemoval ? <button className="button quiet" disabled={exporting || active || reading} onClick={() => setConfirmRemoval(true)}><IconTrash size={15}/>删除草稿</button> : <><button className="button danger" disabled={active || reading} onClick={() => onDelete(draft.sourceId)}>确认删除</button><button className="button quiet" onClick={() => setConfirmRemoval(false)}>取消</button></>}</div>
      <p>{draft.video ? '仅整理图文，不处理视频。' : ''}请使用有权使用的素材。生成按模型用量计费，发布前请手动检查并上传。</p>
      {feedback && <div className="clone-feedback" role="status">{feedback}</div>}
    </>}
  </section>;
}
