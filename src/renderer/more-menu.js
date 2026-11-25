'use strict';

/**
 * 「更多」菜单浮层（v1.20.1）。
 *
 * 主进程把「有哪些项、每项叫什么」推过来（文案由外壳按当前语言算好，这里不碰 i18n），
 * 这个脚本只负责画出来、键盘走得动、点一下把 kind 发回去。
 *
 * 高度自适应：画完量一次内容高度，让主进程把窗口调到刚好——
 * 固定高度写死，早晚会被某一门语言的长句子撑出滚动条。
 */

(function () {
  const panel = document.getElementById('mm-panel');
  const api = window.moreMenu;

  let data = { items: [], extensions: [] };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function buildItem(spec) {
    const button = el('button', 'more-item');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.dataset.kind = spec.kind;
    if (spec.extId) button.dataset.extId = spec.extId;

    const icon = el('span', 'more-item-icon', spec.icon || '·');
    icon.setAttribute('aria-hidden', 'true');
    if (spec.iconImage) {
      icon.textContent = '';
      const img = document.createElement('img');
      img.src = spec.iconImage;
      img.alt = '';
      icon.appendChild(img);
    }

    const text = el('span', 'more-item-text');
    text.appendChild(el('strong', '', spec.title || ''));
    if (spec.hint) text.appendChild(el('small', '', spec.hint));

    button.appendChild(icon);
    button.appendChild(text);
    button.addEventListener('click', () => {
      api.pick({ kind: spec.kind, extId: spec.extId || '' });
    });
    return button;
  }

  function render(payload) {
    data = {
      items: Array.isArray(payload && payload.items) ? payload.items : [],
      extensions: Array.isArray(payload && payload.extensions) ? payload.extensions : [],
    };
    panel.textContent = '';

    if (data.extensions.length) {
      const group = el('div', 'more-ext');
      for (const ext of data.extensions) {
        group.appendChild(
          buildItem({
            kind: 'extension',
            extId: ext.id,
            icon: (ext.title || '?').slice(0, 1).toUpperCase(),
            iconImage: ext.icon || '',
            title: ext.title || ext.name || '',
            hint: ext.hint || '',
          }),
        );
      }
      panel.appendChild(group);
    }

    for (const item of data.items) panel.appendChild(buildItem(item));

    const first = panel.querySelector('.more-item');
    if (first) first.focus();

    // 量高度交给主进程：窗口刚好裹住面板，多一点少一点都是黑边
    const height = Math.ceil(panel.getBoundingClientRect().height) + 8;
    if (api && typeof api.resize === 'function') api.resize({ height });
  }

  function focusStep(delta) {
    const items = Array.from(panel.querySelectorAll('.more-item'));
    if (!items.length) return;
    const active = document.activeElement;
    const index = items.indexOf(active);
    const next = index < 0 ? (delta > 0 ? 0 : items.length - 1) : (index + delta + items.length) % items.length;
    items[next].focus();
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (api && typeof api.close === 'function') api.close();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusStep(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusStep(-1);
    }
  });

  if (api && typeof api.onData === 'function') api.onData(render);
  // 首帧先画个空面板，避免窗口闪一下白底
  render({ items: [], extensions: [] });
})();
