"""Read-only browser observation script.

Element IDs are snapshot-local CSS selectors. They are never accepted without the
revision that produced them. The script intentionally does not alter remote DOM.
"""

CONTROL_SURFACE_SCRIPT = r"""
const controlSurface = (el) => {
  if (!['radio', 'checkbox'].includes(el.type)) return {node: el, labelTarget: null};
  const label = Array.from(el.labels || []).find(node => {
    const r = node.getBoundingClientRect(), s = getComputedStyle(node);
    return node.control === el && r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
  });
  if (!label) return {node: el, labelTarget: null};
  const parts = [];
  for (let node = label; node && node.nodeType === 1; node = node.parentElement) {
    if (node.id) { parts.unshift(node.localName + '#' + CSS.escape(node.id)); break; }
    let index = 1;
    for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      if (sibling.localName === node.localName) index++;
    }
    parts.unshift(node.localName + ':nth-of-type(' + index + ')');
  }
  return {node: label, labelTarget: parts.join(' > ')};
};
"""

OBSERVE_SCRIPT = r"""
(() => {
""" + CONTROL_SURFACE_SCRIPT + r"""
  const selector = (node) => {
    const parts = [];
    for (let current = node; current && current.nodeType === 1; current = current.parentElement) {
      const tag = current.localName;
      if (current.id) {
        parts.unshift(tag + '#' + CSS.escape(current.id));
        break;
      }
      let index = 1;
      for (let sibling = current.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.localName === tag) index++;
      }
      parts.unshift(tag + ':nth-of-type(' + index + ')');
    }
    return parts.join(' > ');
  };
  const names = (el) => {
    const labelledBy = el.getAttribute('aria-labelledby');
    const fromIds = labelledBy ? labelledBy.split(/\s+/).map(id => el.ownerDocument.getElementById(id)?.textContent || '').join(' ').trim() : '';
    const label = el.labels ? Array.from(el.labels).map(x => x.textContent || '').join(' ').trim() : '';
    return (el.getAttribute('aria-label') || fromIds || label || el.getAttribute('placeholder') || el.getAttribute('title') || el.textContent || '').trim();
  };
  const selectorSet = 'a[href],button,input,select,textarea,[contenteditable="true"],[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="combobox"],[role="textbox"],[role="option"],[role="menuitem"],[tabindex]:not([tabindex="-1"])';
  const entries = [];
  const frames = [];
  const seen = new WeakSet();
  const collect = (root, prefix, dx, dy) => {
    if (!root || seen.has(root)) return;
    seen.add(root);
    for (const el of root.querySelectorAll(selectorSet)) entries.push({el, prefix, dx, dy});
    for (const host of root.querySelectorAll('*')) {
      if (host.shadowRoot) collect(host.shadowRoot, prefix + selector(host) + '>>>', dx, dy);
    }
    for (const frame of root.querySelectorAll('iframe,frame')) {
      const r = frame.getBoundingClientRect();
      const offsetX = dx + r.x;
      const offsetY = dy + r.y;
      let accessible = false;
      try {
        if (frame.contentDocument) {
          accessible = true;
          collect(frame.contentDocument, prefix + selector(frame) + '::', offsetX, offsetY);
        }
      } catch (_) { /* Cross-origin frames are separately reported. */ }
      frames.push({id: prefix + selector(frame), src: frame.getAttribute('src'), title: frame.getAttribute('title'),
        rect: {x:offsetX,y:offsetY,width:r.width,height:r.height}, accessible});
    }
  };
  collect(document, '', 0, 0);
  const candidates = [];
  const used = new Set();
  const addCandidate = (text, method) => {
    const normalized = String(text || '').trim();
    if (normalized && !used.has(normalized)) { used.add(normalized); candidates.push({text:normalized, method}); }
  };
  for (const el of document.querySelectorAll('.job-description,[data-testid="job-description"],[class*="job-details"],article')) {
    addCandidate(el.innerText || el.textContent, 'Observed job description');
  }
  let structuredJob = null;
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const decoded = JSON.parse(script.textContent || '');
      const objects = Array.isArray(decoded) ? decoded : [decoded];
      structuredJob = objects.find(x => x && (x['@type'] === 'JobPosting' || x['@type']?.includes?.('JobPosting'))) || structuredJob;
      if (structuredJob) break;
    } catch (_) { /* Invalid structured data is ignored. */ }
  }
  if (structuredJob?.description) addCandidate(structuredJob.description, 'Observed JobPosting structured data');
  addCandidate(document.body?.innerText, 'Rendered page text');
  const overviewLink = Array.from(document.querySelectorAll('a[href]')).find(el => /overview|job details|full job/i.test(el.textContent || ''));
  let overviewUrl = null;
  try {
    const url = overviewLink ? new URL(overviewLink.getAttribute('href'), location.href) : null;
    if (url && url.origin === location.origin && /^https?:$/.test(url.protocol)) overviewUrl = url.href;
  } catch (_) { /* Invalid links are ignored. */ }
  const elements = entries.map(({el, prefix, dx, dy}) => {
    const surface = controlSurface(el);
    const local = surface.node.getBoundingClientRect();
    const rect = {x:local.x+dx,y:local.y+dy,width:local.width,height:local.height};
    const style = getComputedStyle(surface.node);
    const centerX = rect.x + rect.width / 2;
    const centerY = rect.y + rect.height / 2;
    const within = centerX >= 0 && centerY >= 0 && centerX < innerWidth && centerY < innerHeight;
    const hit = within && !prefix.includes('::') && !prefix.includes('>>>') ? document.elementFromPoint(centerX, centerY) : null;
    const visible = rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
    const type = (el.getAttribute('type') || '').toLowerCase();
    const question = (el.closest('fieldset')?.querySelector('legend, :scope > label')?.textContent || el.closest('label')?.textContent || el.closest('[role="group"]')?.getAttribute('aria-label') || '').trim();
    const sensitiveText = [names(el), question, el.getAttribute('name'), el.getAttribute('placeholder'), el.getAttribute('autocomplete')].join(' ');
    const sensitive = ['password', 'hidden'].includes(type) || /pass(word)?|api[ -]?key|access[ -]?token|secret|verification[ -]?code|one[ -]?time[ -]?code|\botp\b|security[ -]?code/i.test(sensitiveText);
    const value = sensitive ? null : ('value' in el ? String(el.value || '') : (el.isContentEditable ? el.textContent || '' : null));
    const jobSignal = [el.getAttribute('data-job-id'), el.getAttribute('data-occludable-job-id'), el.getAttribute('data-entity-urn'), el.getAttribute('componentkey'), el.getAttribute('href')].filter(Boolean).join(' ');
    const linkedInJobId = jobSignal.match(/(?:jobPosting:|\/jobs\/view\/|currentJobId=|\bjob[-_]?id[=:])([0-9]{4,})/i)?.[1] || (/^[0-9]{4,}$/.test(jobSignal) ? jobSignal : null);
    return {
      id: prefix + selector(el), frameId: prefix.includes('::') ? prefix.split('::').slice(0,-1).join('::') : 'top',
      tag: el.localName, role: el.getAttribute('role'), type,
      contentEditable: el.isContentEditable,
      label: names(el), text: (el.innerText || '').trim(),
      name: el.getAttribute('name'), href: el.getAttribute('href'),
      linkedInJobId,
      value, checked: 'checked' in el ? !!el.checked : null,
      focused: el.ownerDocument.activeElement === el || el.getRootNode()?.activeElement === el,
      draggable: el.draggable === true || el.getAttribute('aria-grabbed') === 'true',
      maxLength: typeof el.maxLength === 'number' ? el.maxLength : -1,
      minLength: typeof el.minLength === 'number' ? el.minLength : -1,
      pattern: el.getAttribute('pattern') || '',
      invalid: !!(el.validity && !el.validity.valid) || el.getAttribute('aria-invalid') === 'true',
      selectedText: el.localName === 'select' ? (el.selectedOptions?.[0]?.textContent || '') : null,
      files: type === 'file' ? Array.from(el.files || []).map(file => file.name) : null,
      formIndex: el.form ? Array.from(el.ownerDocument.forms).indexOf(el.form) : -1,
      formAction: el.form?.action || null, formMethod: el.form?.method || null,
      required: !!el.required || el.getAttribute('aria-required') === 'true',
      disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
      rect: {x: rect.x, y: rect.y, width: rect.width, height: rect.height},
      documentRect: {x: rect.x + scrollX, y: rect.y + scrollY, width: rect.width, height: rect.height},
      visible, inViewport: within, occluded: !!(hit && hit !== surface.node && !surface.node.contains(hit)),
      labelTarget: surface.labelTarget,
      options: el.localName === 'select' ? Array.from(el.options).map(x => ({value: x.value, text: x.textContent || '', disabled: x.disabled})) : null,
      question
    };
  });
  const pageMaxScrollY = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0) - innerHeight;
  const scrollBounds = {canUp: scrollY > 1, canDown: scrollY < pageMaxScrollY - 1};
  for (let node = document.elementFromPoint(innerWidth / 2, innerHeight / 2); node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (!/(auto|scroll|overlay)/.test(style.overflowY) || node.scrollHeight <= node.clientHeight + 1) continue;
    scrollBounds.canUp ||= node.scrollTop > 1;
    scrollBounds.canDown ||= node.scrollTop < node.scrollHeight - node.clientHeight - 1;
  }
  return {
    url: location.href, title: document.title,
    viewport: {width: innerWidth, height: innerHeight, scrollX, scrollY},
    scrollBounds,
    pageText: document.body?.innerText || '',
    jobContent: {
      title: String(structuredJob?.title || document.querySelector('h1')?.textContent || document.title || '').trim(),
      company: String(structuredJob?.hiringOrganization?.name || document.querySelector('[data-testid="company-name"],.company-name,.job-company')?.textContent || '').trim(),
      candidates, overviewUrl
    },
    elements, frames,
    completeness: {topDocument: true, nestedFrames: frames.every(frame => frame.accessible), shadowRoots: true,
      note: frames.some(frame => !frame.accessible) ? 'Cross-origin frame controls require separate CDP observation' : 'Open shadow roots and same-origin frames included'}
  };
})()
"""

INTERACTIVE_SELECTOR = 'a[href],button,input,select,textarea,[contenteditable="true"],[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="combobox"],[role="textbox"],[role="option"],[role="menuitem"],[tabindex]:not([tabindex="-1"])'

TARGET_SEMANTICS_SCRIPT = CONTROL_SURFACE_SCRIPT + r"""
const el = this;
const labelledBy = el.getAttribute('aria-labelledby');
const fromIds = labelledBy ? labelledBy.split(/\s+/).map(id => el.ownerDocument.getElementById(id)?.textContent || '').join(' ').trim() : '';
const label = el.labels ? Array.from(el.labels).map(x => x.textContent || '').join(' ').trim() : '';
const name = (el.getAttribute('aria-label') || fromIds || label || el.getAttribute('placeholder') || el.getAttribute('title') || el.textContent || '').trim();
const question = (el.closest('fieldset')?.querySelector('legend, :scope > label')?.textContent || el.closest('label')?.textContent || el.closest('[role="group"]')?.getAttribute('aria-label') || '').trim();
const type = (el.getAttribute('type') || '').toLowerCase();
const sensitiveText = [name, question, el.getAttribute('name'), el.getAttribute('placeholder'), el.getAttribute('autocomplete')].join(' ');
const sensitive = ['password', 'hidden'].includes(type) || /pass(word)?|api[ -]?key|access[ -]?token|secret|verification[ -]?code|one[ -]?time[ -]?code|\botp\b|security[ -]?code/i.test(sensitiveText);
return {
  tag: el.localName, role: el.getAttribute('role'), type, label: name,
  labelTarget: controlSurface(el).labelTarget,
  name: el.getAttribute('name'), href: el.getAttribute('href'), question,
  value: sensitive ? null : ('value' in el ? String(el.value || '') : (el.isContentEditable ? el.textContent || '' : null)),
  checked: 'checked' in el ? !!el.checked : null,
  focused: el.ownerDocument.activeElement === el || el.getRootNode()?.activeElement === el,
  draggable: el.draggable === true || el.getAttribute('aria-grabbed') === 'true',
  required: !!el.required || el.getAttribute('aria-required') === 'true',
  disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
  options: el.localName === 'select' ? Array.from(el.options).map(x => ({value:x.value,text:x.textContent || '',disabled:x.disabled})) : null
};
"""

# PyDoll routes iframe.query() into cross-origin frames. Evaluate only on the
# resulting observed element; no page-provided selectors or scripts are used.
FRAME_ELEMENT_SCRIPT = CONTROL_SURFACE_SCRIPT + r"""
const el = this;
const parts = [];
for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
  const tag = node.localName;
  if (node.id) { parts.unshift(tag + '#' + CSS.escape(node.id)); break; }
  let index = 1;
  for (let sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
    if (sibling.localName === tag) index++;
  }
  parts.unshift(tag + ':nth-of-type(' + index + ')');
}
const surface = controlSurface(el);
const r = surface.node.getBoundingClientRect();
const type = (el.getAttribute('type') || '').toLowerCase();
const labelledBy = el.getAttribute('aria-labelledby');
const fromIds = labelledBy ? labelledBy.split(/\s+/).map(id => el.ownerDocument.getElementById(id)?.textContent || '').join(' ').trim() : '';
const labels = el.labels ? Array.from(el.labels).map(x => x.textContent || '').join(' ').trim() : '';
const label = (el.getAttribute('aria-label') || fromIds || labels || el.getAttribute('placeholder') || el.getAttribute('title') || el.textContent || '').trim();
const question = (el.closest('fieldset')?.querySelector('legend, :scope > label')?.textContent || el.closest('label')?.textContent || el.closest('[role="group"]')?.getAttribute('aria-label') || '').trim();
const sensitiveText = [label, question, el.getAttribute('name'), el.getAttribute('placeholder'), el.getAttribute('autocomplete')].join(' ');
const sensitive = ['password','hidden'].includes(type) || /pass(word)?|api[ -]?key|access[ -]?token|secret|verification[ -]?code|one[ -]?time[ -]?code|\botp\b|security[ -]?code/i.test(sensitiveText);
const jobSignal = [el.getAttribute('data-job-id'), el.getAttribute('data-occludable-job-id'), el.getAttribute('data-entity-urn'), el.getAttribute('componentkey'), el.getAttribute('href')].filter(Boolean).join(' ');
const linkedInJobId = jobSignal.match(/(?:jobPosting:|\/jobs\/view\/|currentJobId=|\bjob[-_]?id[=:])([0-9]{4,})/i)?.[1] || (/^[0-9]{4,}$/.test(jobSignal) ? jobSignal : null);
const style = getComputedStyle(surface.node);
return {
  id: parts.join(' > '), tag: el.localName, role: el.getAttribute('role'), type,
  contentEditable: el.isContentEditable,
  label,
  text: (el.innerText || '').trim(), name: el.getAttribute('name'),
  href: el.getAttribute('href'), value: sensitive ? null : ('value' in el ? String(el.value || '') : null),
  linkedInJobId,
  checked: 'checked' in el ? !!el.checked : null,
  maxLength: typeof el.maxLength === 'number' ? el.maxLength : -1,
  minLength: typeof el.minLength === 'number' ? el.minLength : -1,
  pattern: el.getAttribute('pattern') || '',
  invalid: !!(el.validity && !el.validity.valid) || el.getAttribute('aria-invalid') === 'true',
  selectedText: el.localName === 'select' ? (el.selectedOptions?.[0]?.textContent || '') : null,
  files: type === 'file' ? Array.from(el.files || []).map(file => file.name) : null,
  formIndex: el.form ? Array.from(el.ownerDocument.forms).indexOf(el.form) : -1,
  formAction: el.form?.action || null, formMethod: el.form?.method || null,
  required: !!el.required || el.getAttribute('aria-required') === 'true',
  disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
  rect: {x:r.x,y:r.y,width:r.width,height:r.height},
  visible: r.width > 0 && r.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0',
  labelTarget: surface.labelTarget,
  options: el.localName === 'select' ? Array.from(el.options).map(x => ({value:x.value,text:x.textContent || '',disabled:x.disabled})) : null,
  question
};
"""
