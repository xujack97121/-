import { useEffect, useRef, useState } from 'react';
import {
  IconArrowUp, IconBan, IconBox, IconBuildingStore, IconCheck, IconCircleCheck, IconDiamond,
  IconFileText, IconLoader2, IconMessage2, IconPalette, IconPencil, IconPlus, IconSettings,
  IconSparkles, IconSquareFilled, IconTargetArrow, IconTopologyStar3, IconTrash, IconUsersGroup, IconX,
} from '@tabler/icons-react';
import { brandFields, messageLimit, openingQuestion } from '../../../../backend/ai/brand-fields.mjs';
import { aiSettingsConfigured } from '../settings/SettingsDialog.jsx';
import './brand-profile.css';

const nodes = [
  { key: 'name', x: 50, y: 49, icon: IconBuildingStore, color: 'rose' },
  { key: 'intro', x: 50, y: 13, icon: IconFileText, color: 'rose', hint: '定位与品牌故事' },
  { key: 'audience', x: 18, y: 20, icon: IconUsersGroup, color: 'blue', hint: '目标人群与生活场景' },
  { key: 'needs', x: 15, y: 49, icon: IconTargetArrow, color: 'blue', hint: '痛点与购买动机' },
  { key: 'products', x: 82, y: 20, icon: IconBox, color: 'green', hint: '主要产品或服务' },
  { key: 'strengths', x: 85, y: 49, icon: IconDiamond, color: 'green', hint: '用户选择你的原因' },
  { key: 'tone', x: 18, y: 78, icon: IconMessage2, color: 'purple', hint: '语气与用词偏好' },
  { key: 'avoid', x: 50, y: 86, icon: IconBan, color: 'amber', hint: '需要避开的内容' },
  { key: 'visual', x: 82, y: 78, icon: IconPalette, color: 'purple', hint: '色彩与画面质感' },
];

function BrandGraph({ fields, onEdit, disabled }) {
  const count = Object.keys(fields).length;
  return <section className="brand-graph" aria-label="品牌关系图谱">
    <div className="brand-graph-heading">
      <h2><IconTopologyStar3 size={19} />品牌关系图谱</h2>
      <span aria-live="polite">已填写 {count} / {nodes.length} 项</span>
      <progress aria-label="档案完成度" value={count} max={nodes.length} />
    </div>
    <div className="brand-map">
      <svg className="brand-edges" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {nodes.slice(1).map(({ key, x, y, color }) => <path key={key} data-color={color} data-linked={Boolean(fields[key])}
          d={'M50,49 C50,' + (y + 49) / 2 + ' ' + x + ',' + (y + 49) / 2 + ' ' + x + ',' + y} />)}
        <path data-color="blue" data-linked={Boolean(fields.audience && fields.needs)} d="M18,20 Q15,32 15,49" />
        <path data-color="green" data-linked={Boolean(fields.products && fields.strengths)} d="M82,20 Q85,32 85,49" />
      </svg>
      {nodes.map(({ key, x, y, icon: Icon, color, hint }) => {
        const value = fields[key];
        const label = brandFields[key].label;
        return <button key={key} type="button" className={'brand-node' + (key === 'name' ? ' brand-center' : '')}
          data-field={key} data-color={color} data-linked={Boolean(value)} style={{ left: x + '%', top: y + '%' }}
          disabled={disabled} title={value || brandFields[key].question} aria-label={'编辑' + label + (value ? '，' + value : '')}
          onClick={() => onEdit(key)}>
          <span className="brand-node-head"><i><Icon size={17} stroke={1.8}/></i>{key === 'name' ? (value || '品牌名') : label}
            {value ? <IconPencil size={14} /> : <IconPlus size={15} />}
          </span>
          {key !== 'name' && <span className="brand-node-text">{value || hint}</span>}
        </button>;
      })}
    </div>
    <div className="brand-graph-foot"><IconPencil size={14} />点击节点查看或修改资料</div>
  </section>;
}

function FieldEditor({ field, brand, onClose }) {
  const dialog = useRef(null);
  const { label, limit, question } = brandFields[field];
  const original = brand.profile.fields[field] || '';
  const [value, setValue] = useState(original);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    element.querySelector('textarea').focus();
    return () => element.close();
  }, []);
  const submit = async event => {
    event.preventDefault();
    if (await brand.update('edit', { [field]: value })) onClose();
    else setFailed(true);
  };
  return <dialog ref={dialog} className="brand-editor" aria-labelledby="brand-field-title"
    onCancel={event => { event.preventDefault(); if (!brand.pending) onClose(); }}>
    <form onSubmit={submit}>
      <header><h2 id="brand-field-title">{label}</h2><button type="button" className="icon-button" aria-label="关闭编辑" onClick={onClose} disabled={!!brand.pending}><IconX size={17}/></button></header>
      <label htmlFor="brand-field-value">{question}</label>
      <textarea id="brand-field-value" rows={field === 'name' ? 2 : 6} maxLength={limit} aria-label={label} value={value}
        disabled={!!brand.pending} onChange={event => setValue(event.target.value)} />
      {failed && <p role="alert">{brand.error}</p>}
      <footer><small>{value.length} / {limit}</small>
        <button className="button" type="button" onClick={onClose} disabled={!!brand.pending}>取消</button>
        <button className="button primary" disabled={!!brand.pending || original === value.trim()}>{value.trim() ? '保存' : '清空此项'}</button>
      </footer>
    </form>
  </dialog>;
}

function BrandInterview({ brand, onConfigure, settingsRevision }) {
  const { input, setInput, pending, error, profile, update, canChat } = brand;
  const [settings, setSettings] = useState(undefined);
  const chat = useRef(null);
  const composer = useRef(null);
  const configured = aiSettingsConfigured(settings);
  const sending = pending === 'chat';
  const entries = profile.messages.length ? profile.messages : [{ role: 'assistant', content: openingQuestion(profile.fields) }];
  useEffect(() => {
    if (!canChat) return;
    let current = true;
    globalThis.collectorDesktop.ai.getSettings().then(result => {
      if (current) setSettings(result);
    }).catch(() => { if (current) setSettings(null); });
    return () => { current = false; };
  }, [canChat, settingsRevision]);
  useEffect(() => {
    chat.current.scrollTop = chat.current.scrollHeight;
  }, [profile.revision, sending]);
  const send = async event => {
    event.preventDefault();
    if (!canChat || !configured || !input.trim() || pending) return;
    await update('chat', input.trim());
    composer.current?.focus();
  };
  const starter = (label, text) => <button type="button" onClick={() => { setInput(text); composer.current.focus(); }}>{label}</button>;
  return <section className="brand-interview" aria-label="AI 品牌访谈">
    <header><h2><IconSparkles size={18} />AI 访谈</h2>
      {canChat && <button type="button" className="button quiet compact" onClick={onConfigure} title="设置 LLM 文案模型">
        <span>{configured ? settings.model : '配置文案模型'}</span><IconSettings size={15} />
      </button>}
    </header>
    <div className="brand-chat" ref={chat} role="log" aria-label="访谈记录">
      {entries.map(({ role, content }, index) => <div key={index} className={'brand-message ' + role}>
        {role === 'assistant' && <span aria-label="AI 助手"><IconSparkles size={17} /></span>}
        <p>{content}</p>
      </div>)}
      {!profile.messages.length && canChat && !input && !pending && <div className="brand-starters">
        {starter('介绍品牌', '我的品牌叫')}
        {starter('描述用户', '我们主要服务的人群是')}
        {starter('介绍产品', '我们的主打产品是')}
      </div>}
      {sending && <><div className="brand-message user"><p>{input}</p></div>
        <div className="brand-message assistant"><span><IconSparkles size={17} /></span><p><IconLoader2 className="spin" size={15} />正在整理品牌资料…</p></div></>}
    </div>
    <div className="brand-compose-area">
      {error && <p role="alert">{error}</p>}
      {!canChat ? <div className="brand-setup">AI 访谈在桌面版可用。你也可以直接点击图谱节点填写资料。</div> : <>
        {settings !== undefined && !configured && <div className="brand-setup">访谈需要连接 LLM 文案模型。<button type="button" onClick={onConfigure}>去配置</button></div>}
        <form className="brand-composer" onSubmit={send}>
          <textarea aria-label="品牌访谈消息" rows={3} ref={composer} maxLength={messageLimit} readOnly={!!pending}
            placeholder="介绍你的品牌，或粘贴已有资料…" value={sending ? '' : input}
            onChange={event => setInput(event.target.value)} onKeyDown={event => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                event.currentTarget.form.requestSubmit();
              }
            }}/>
          <footer><small>{input.length > 3000 ? input.length + ' / ' + messageLimit : 'Enter 发送 · Shift + Enter 换行'}</small>
            {sending ? <button key="stop" type="button" className="button compact" onClick={brand.cancel}><IconSquareFilled size={11}/>停止</button>
              : <button key="send" className="button primary compact" disabled={!configured || !input.trim() || !!pending}><IconArrowUp size={16}/>发送</button>}
          </footer>
        </form>
      </>}
    </div>
  </section>;
}

export default function BrandProfilePanel({ brand, accountName, onConfigure, settingsRevision, storageFailed }) {
  const [editing, setEditing] = useState('');
  const { profile, pending, loading, loadError } = brand;
  const hasBrand = Object.keys(profile.fields).length > 0;
  const reset = () => {
    if (window.confirm('确定清空当前账号的品牌档案和访谈记录吗？')) brand.update('reset');
  };
  if (loadError) return <div className="account-required" role="alert">{loadError}<button className="button" onClick={brand.reload}>重新载入</button></div>;
  if (loading) return <div className="account-required" role="status">正在读取品牌档案…</div>;
  return <section className="brand-page" aria-label="品牌档案">
    <header className="brand-toolbar">
      <h1>品牌档案</h1><span className="brand-owner" title={accountName}>{accountName}</span>
      <div className="brand-usage">
        {storageFailed ? <span role="alert">本地保存失败</span> : hasBrand ? <><IconCircleCheck size={16}/>一键复刻将参考此档案</> : <><IconCheck size={15}/>填写后自动保存并用于一键复刻</>}
      </div>
      {(hasBrand || profile.messages.length > 0) && <button type="button" className="icon-button" aria-label="清空品牌档案" title="清空品牌档案和访谈记录" disabled={!!pending} onClick={reset}><IconTrash size={16}/></button>}
    </header>
    <div className="brand-body">
      <BrandInterview brand={brand} onConfigure={onConfigure} settingsRevision={settingsRevision}/>
      <BrandGraph fields={profile.fields} disabled={!!pending} onEdit={setEditing}/>
    </div>
    {editing && <FieldEditor field={editing} brand={brand} onClose={() => setEditing('')}/>}
  </section>;
}
