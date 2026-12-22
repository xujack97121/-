async function operateOnLoadedNote(context, actions) {
  const config = {
    like: Boolean(actions?.like),
    collect: Boolean(actions?.collect),
    comment: String(actions?.comment || "").trim().slice(0, 2000),
  };
  return context.view.webContents.executeJavaScript(`(async () => {
    const config = ${JSON.stringify(config)};
    const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
    const visible = (element) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const firstVisible = (selectors) => {
      for (const selector of selectors) {
        const match = Array.from(document.querySelectorAll(selector)).find(visible);
        if (match) return match;
      }
      return null;
    };
    const isActive = (element) => {
      if (!element) return false;
      const inspected = [element, ...element.querySelectorAll('*')].slice(0, 40);
      return inspected.some((node) => {
        const className = typeof node.className === 'string' ? node.className : node.getAttribute?.('class') || '';
        const ariaPressed = node.getAttribute?.('aria-pressed');
        const state = node.getAttribute?.('data-state') || '';
        const fill = node.getAttribute?.('fill') || '';
        const color = getComputedStyle(node).color || '';
        return ariaPressed === 'true'
          || /(^|[-_ ])(active|selected|liked|collected)([-_ ]|$)/i.test(className)
          || /^(active|checked|on)$/i.test(state)
          || /#ff2442|rgb\\(255,\\s*36,\\s*66\\)/i.test(fill + color);
      });
    };
    const runToggle = async (enabled, selectors, label) => {
      if (!enabled) return { status: 'skipped', message: '未启用' };
      const element = firstVisible(selectors);
      if (!element) return { status: 'missing', message: '页面中未找到' + label + '控件' };
      if (isActive(element)) return { status: 'already', message: '原本已' + label };
      element.scrollIntoView({ block: 'center', behavior: 'auto' });
      element.click();
      await wait(950);
      return isActive(element)
        ? { status: 'done', message: label + '成功' }
        : { status: 'unconfirmed', message: '已触发' + label + '，页面状态未能确认' };
    };
    const runComment = async (text) => {
      if (!text) return { status: 'skipped', message: '未启用' };
      const editor = firstVisible([
        '#content-textarea',
        '.note-detail-mask textarea[placeholder*="说"]',
        '.note-detail-mask [contenteditable="true"]',
        '#noteContainer textarea[placeholder*="说"]',
        '#noteContainer [contenteditable="true"]',
        'textarea[placeholder*="说点什么"]',
        '[contenteditable="true"][data-placeholder*="说"]'
      ]);
      if (!editor) return { status: 'missing', message: '页面中未找到评论输入框' };
      editor.scrollIntoView({ block: 'center', behavior: 'auto' });
      editor.focus();
      if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
        const prototype = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
        if (setter) setter.call(editor, text);
        else editor.value = text;
      } else {
        const selection = getSelection();
        const range = document.createRange();
        range.selectNodeContents(editor);
        selection.removeAllRanges();
        selection.addRange(range);
        document.execCommand('insertText', false, text);
      }
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(350);
      const container = editor.closest('.comment-input, .input-container, .bottom-container, form') || editor.parentElement?.parentElement || document;
      let submit = firstVisible([
        '.note-detail-mask button.submit',
        '.note-detail-mask button[class*="submit"]',
        '#noteContainer button.submit',
        '#noteContainer button[class*="submit"]'
      ]);
      if (!submit) submit = Array.from(container.querySelectorAll('button,[role="button"]')).find((element) => visible(element) && /^发送$/.test((element.textContent || '').trim()));
      if (!submit) return { status: 'missing', message: '评论已填入，但未找到发送按钮' };
      if (submit.disabled || submit.getAttribute('aria-disabled') === 'true') return { status: 'unconfirmed', message: '发送按钮当前不可用，请检查登录或评论限制' };
      submit.click();
      const commentIsVisible = () => Array.from(document.querySelectorAll([
        '#noteContainer .comment-item',
        '.note-detail-mask .comment-item',
        '[class*="comment-item"]',
        '[class*="comment-list"] [class*="content"]'
      ].join(','))).some((element) => element !== editor && visible(element) && (element.textContent || '').trim().includes(text));
      const successNoticeIsVisible = () => Array.from(document.querySelectorAll('[role="alert"],[class*="toast"],[class*="message"]'))
        .some((element) => visible(element) && /(评论|发布|发送).*(成功|完成)|成功.*(评论|发布|发送)/.test((element.textContent || '').trim()));
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await wait(400);
        const remaining = editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement ? editor.value : editor.textContent;
        if (!String(remaining || '').trim() || commentIsVisible() || successNoticeIsVisible()) {
          return { status: 'done', message: '评论已发送并完成页面确认' };
        }
      }
      return { status: 'unconfirmed', message: '已点击发送，页面状态未能确认' };
    };

    await wait(700);
    const like = await runToggle(config.like, [
      '#noteContainer .like-wrapper',
      '.note-detail-mask .like-wrapper',
      '.engage-bar .like-wrapper',
      '[class*="engage-bar"] [class*="like-wrapper"]'
    ], '点赞');
    const collect = await runToggle(config.collect, [
      '#noteContainer .collect-wrapper',
      '.note-detail-mask .collect-wrapper',
      '.engage-bar .collect-wrapper',
      '[class*="engage-bar"] [class*="collect-wrapper"]'
    ], '收藏');
    const comment = await runComment(config.comment);
    return { like, collect, comment, pageUrl: location.href, title: document.title };
  })()`, true);
}

module.exports = { operateOnLoadedNote };
