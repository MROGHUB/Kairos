const SVG_NS = 'http://www.w3.org/2000/svg';

function build(node, props, children) {
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'text') node.textContent = value;
    else if (key === 'value') continue;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  // Assigned after children so <select> values resolve.
  if (props?.value !== undefined) node.value = props.value;
  return node;
}

/** All text goes through textContent or text nodes; innerHTML is never used. */
export const h = (tag, props, ...children) => build(document.createElement(tag), props, children);
export const s = (tag, props, ...children) => build(document.createElementNS(SVG_NS, tag), props, children);

export function announce(message) {
  const region = document.getElementById('announcer');
  if (region) region.textContent = message;
}

export function toast(message, kind = 'info') {
  const host = document.getElementById('toasts');
  if (!host) return;
  const node = h('div', { class: `toast ${kind}`, text: message });
  host.append(node);
  setTimeout(() => node.remove(), 6000);
}

export function download(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  h('a', { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Runs a UI action and reports failures instead of leaving an unhandled rejection. */
export const guard = (fn) => async (event) => {
  event?.preventDefault?.();
  try { await fn(event); } catch (err) { toast(err.message, 'error'); }
};

export function openModal(title, ...content) {
  const dialog = document.getElementById('modal');
  dialog.replaceChildren(
    h('div', { class: 'device-head' }, h('h2', { text: title }), h('button', { onclick: () => dialog.close(), text: 'Close' })),
    ...content,
  );
  if (!dialog.open) dialog.showModal();
  return dialog;
}

export const field = (label, control) => h('label', { class: control.type === 'checkbox' ? 'field check' : 'field' },
  ...(control.type === 'checkbox' ? [control, label] : [label, control]));
export const select = (options, value, props = {}) => h('select', { ...props, value },
  options.map((o) => (Array.isArray(o) ? h('option', { value: o[0], text: o[1] }) : h('option', { value: o, text: o }))));
