// Shared by the interview, the editable graph and the two generation prompts.
export const brandFields = {
  name: { label: '品牌名', limit: 80, question: '你的品牌叫什么？' },
  intro: { label: '品牌简介', limit: 1000, question: '你会怎样用一两句话介绍这个品牌？' },
  audience: { label: '用户画像', limit: 1000, question: '最希望吸引什么样的用户？说说他们的身份和生活场景吧。' },
  needs: { label: '用户需求', limit: 800, question: '用户在什么场景下会遇到哪些难题？' },
  products: { label: '产品与服务', limit: 1000, question: '你主要提供哪些产品或服务？' },
  strengths: { label: '核心卖点', limit: 800, question: '用户为什么会选择你的品牌？' },
  tone: { label: '文案语气', limit: 500, question: '希望笔记读起来是什么语气？' },
  visual: { label: '视觉风格', limit: 500, question: '配图偏好什么色彩、构图和质感？' },
  avoid: { label: '表达禁忌', limit: 500, question: '有什么内容、用词或画面需要避开？' },
};

export const messageLimit = 4000;

export function openingQuestion(fields) {
  if (!fields.name) return '你好，我来帮你整理品牌档案。先聊聊你的品牌叫什么，主要做什么？';
  const missing = Object.entries(brandFields).find(([key]) => !fields[key]);
  return missing ? missing[1].question : '档案已整理好。想补充或调整哪些内容？';
}

export function updateBrandFields(existing, changes, { manual = false } = {}) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('品牌资料格式有误，请重试');
  const fields = { ...existing };
  for (const [key, value] of Object.entries(changes)) {
    if (!Object.hasOwn(brandFields, key)) throw new Error('品牌资料包含无法识别的字段，请重试');
    if (!manual && value == null) continue;
    const { label, limit } = brandFields[key];
    if (typeof value !== 'string' || value.trim().length > limit) throw new Error(label + '应为 ' + limit + ' 字以内的文字');
    if (value.trim()) fields[key] = value.trim();
    else if (manual) delete fields[key];
  }
  return fields;
}
