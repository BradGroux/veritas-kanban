function studioPage(visibleControls, operation, args) {
  const { origin, control, expected, signature, value, action, caption, area, pointer } = args;
  if (location.origin !== origin) return { error: 'Return to the local page.' };
  const visible = element => element.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    && element.getClientRects().length > 0 && !element.closest('[inert],[aria-hidden=true]');
  const all = (selector, parent = document) => [...parent.querySelectorAll(selector)].filter(visible);
  const normalize = text => (text ?? '').trim().replace(/\s+/g, ' ');
  if (all('iframe,[data-private],input[type=password],[autocomplete=one-time-code]').length) {
    return { error: 'Remove private fields and embedded pages from the fixture.' };
  }
  const dialogs = all('dialog:modal');
  if (dialogs.length > 1) return { error: 'Close the extra dialog and rehearse again.' };
  const scope = dialogs[0] ?? document;
  const state = visibleControls(origin);
  const controls = state.controls;
  const url = location.href;
  if (operation === 'inspect') return { ...state, url };
  if (operation === 'ready') return { ready: controls.length > 0 };

  function result() {
    const candidate = all('*', scope).find(element => {
      if (element.matches('option,select') || normalize(element.innerText) !== expected) return false;
      return ![...element.children].some(child => visible(child) && normalize(child.innerText) === expected);
    });
    if (candidate) return candidate;
    return all('textarea,input,select', scope).find(element =>
      !element.matches('input[type=password],input[type=hidden],input[type=file]')
      && !/password|secret|token|passcode|api.?key/i.test([element.name, element.id, element.autocomplete].join(' '))
      && normalize(element.selectedOptions?.[0]?.label ?? element.value) === expected);
  }

  function bounds(element, text) {
    if (text && !element.matches('button,input,select,textarea,a,[role=button]')) {
      const node = [...element.childNodes].find(child =>
        child.nodeType === Node.TEXT_NODE && normalize(child.textContent) === text);
      if (node) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (rect.height && rect.width) return rect.toJSON();
      }
    }
    return element.getBoundingClientRect().toJSON();
  }

  if (operation === 'result') {
    const node = result();
    if (!node) return { found: false, url };
    node.scrollIntoView({ block: 'center', inline: 'nearest' });
    return { found: true, area: bounds(node, expected), url };
  }

  if (operation === 'hide') {
    document.getElementById('veritas-studio-overlay')?.remove();
    return { ready: true };
  }

  if (operation === 'paint' || operation === 'measure') {
    document.getElementById('veritas-studio-overlay')?.remove();
    const host = document.createElement('div');
    host.id = 'veritas-studio-overlay';
    host.style = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    const shadow = host.attachShadow({ mode: 'closed' });
    const dot = document.createElement('div');
    dot.style = 'position:absolute;width:16px;height:16px;background:#3559dc;border:2px solid white;border-radius:50%;transform:translate(-50%,-50%)';
    const label = document.createElement('div');
    label.style = 'position:absolute;left:50%;transform:translateX(-50%);width:max-content;max-width:85%;background:#191b21;color:white;padding:8px 12px;border-radius:8px;font:16px/1.4 system-ui;overflow-wrap:anywhere';
    label.textContent = caption;
    shadow.append(dot, label);
    (dialogs[0] ?? document.documentElement).append(host);
    dot.style.left = pointer.x + 'px';
    dot.style.top = pointer.y + 'px';
    const above = area.y - 12 - label.offsetHeight;
    const below = area.y + area.height + 12;
    const last = innerHeight - label.offsetHeight - 12;
    if (below > last && above < 12) {
      host.remove();
      return { error: 'Shorten the caption or choose a taller screen.' };
    }
    label.style.top = ((above >= 12 && (below > last || area.y + area.height / 2 > innerHeight / 2))
      ? 12 : Math.max(below, last - 72)) + 'px';
    if (operation === 'measure') host.remove();
    return { ready: true };
  }

  if (operation === 'prepare-example') {
    if (!all('header').length) return { ready: false };
    if (args.start === 'project') return { ready: true };
    if (args.start === 'library') {
      const menu = all('header [data-a=menu]')[0];
      if (menu) menu.click();
      const found = visibleControls(origin).controls.filter(row => row.name === 'Library');
      if (found.length !== 1 || found[0].disabled) return { ready: false };
      visibleControls(origin, 'Library').click();
      return { ready: true };
    }
    if (args.start !== 'task') return { error: 'Choose project, task or library as the starting page.' };
    if (controls.some(row => row.name === 'Task actions')) return { ready: true };
    const field = all('.screen [name=title]')[0];
    if (!field) {
      all('header [data-a=new]')[0]?.click();
      return { ready: false };
    }
    const column = all('.screen select[name=column]')[0];
    const submit = all('.screen .primary')[0];
    if (!column || column.options[1]?.label !== 'In progress' || !submit) return { ready: false };
    field.value = 'Check launch pricing';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    column.value = '1';
    column.dispatchEvent(new Event('change', { bubbles: true }));
    submit.click();
    return { ready: false };
  }

  const matches = controls.filter(row => row.name === control);
  if (matches.length !== 1 || matches[0].disabled || matches[0].action !== action) {
    return { error: 'The control changed before the action. Rehearse again.' };
  }
  const element = visibleControls(origin, control);
  if (!element) return { error: 'Control changed.' };
  const shape = [url, action, [element.tagName, element.type ?? null, element.getAttribute('href')]];
  if (signature && JSON.stringify(signature) !== JSON.stringify(shape)) {
    return { error: 'The control changed before the action. Rehearse again.' };
  }
  if (action === 'navigate' && (new URL(element.href).origin !== origin || element.hasAttribute('download')
      || !['', '_self'].includes(element.target))) {
    return { error: 'Choose an allowed destination in this tab.' };
  }
  if (action === 'select' && matches[0].choices.filter(choice => choice === value).length !== 1) {
    return { error: 'Choose one available option.' };
  }
  if (operation === 'target') {
    if (result()) return { error: 'Choose a result that appears only after this action.' };
    element.scrollIntoView({ block: 'center', inline: 'nearest' });
    return { area: bounds(element), signature: shape };
  }
  if (operation !== 'action') return { error: 'Check the demo plan.' };
  if (result() && !args.typing) return { error: 'Choose a result that appears only after this action.' };
  const rect = bounds(element);
  const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  if (!hit || !element.contains(hit)) return { error: 'The control is covered or unavailable.' };
  if (action === 'fill') {
    element.focus({ preventScroll: true });
    element.value = value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
    if (!element.isConnected || element.value !== value) return { error: 'The field changed the value.' };
  } else if (action === 'select') {
    element.selectedIndex = [...element.options].findIndex(option =>
      option.label === value && !option.matches(':disabled') && !option.closest('[hidden]'));
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    if (element.selectedOptions[0]?.label !== value) return { error: 'Check the selected option.' };
  } else if (action === 'check') {
    if (!element.checked) element.click();
    if (!element.checked) return { error: 'The control could not be checked.' };
  } else {
    element.click();
  }
  return { ready: true };
}
