function (origin, control, expected, position, approved) {
  const normalized = (text) => (text ?? '').trim().replace(/\s+/g, ' ');
  const visible = (element) => element.checkVisibility({visibilityProperty: true, opacityProperty: true})
    && element.getClientRects().length > 0 && !element.closest('[inert],[aria-hidden=true]');
  if (location.href.split('#')[0] !== origin) return {blocked: true};
  const all = (selector, target = document) => [...target.querySelectorAll(selector)].filter(visible);
  const label = (element) => {
    const labelled = element.getAttribute('aria-labelledby')?.split(/\s+/)
      .map((id) => document.getElementById(id)?.innerText ?? '').join(' ');
    return normalized(labelled || element.getAttribute('aria-label') || element.innerText || element.value || element.title);
  };
  const buttons = 'button,[role=button],input[type=button],input[type=submit]';
  if (all('iframe,[data-private],input[type=password],[autocomplete=one-time-code]').length
      || all(buttons).some((element) => /^(?:sign in|log in)$/i.test(label(element)))) {
    return {private: true};
  }
  const dialogs = all('dialog:modal');
  if (dialogs.length > 1) return {ambiguous: true};
  const scope = dialogs[0] || document.body;
  const elements = all(buttons + ',a[href],select,textarea,input', scope).filter((element) =>
    !element.matches('input[type=password],input[type=hidden],input[type=file]')
      && !/password|secret|token|one-time-code|api.?key/i.test([element.name, element.autocomplete, element.id].join(' '))
      && label(element) === control);
  const matches = all('*', scope).filter((element) => normalized(element.innerText) === expected)
    .filter((element) => ![...element.children].some((child) => visible(child) && normalized(child.innerText) === expected));
  const direct = normalized(scope.innerText) === expected && matches.length === 0 ? 1 : 0;
  const matching = elements.map((element) => ({
    click: element.matches(buttons),
    disabled: element.matches(':disabled,[aria-disabled=true]'),
  }));
  const result = {matching, expected: matches.length + direct};
  if (position && elements.length === 1 && matching[0].click && !matching[0].disabled) {
    const element = elements[0];
    element.scrollIntoView({block:'center', inline:'center'});
    const bounds = element.getBoundingClientRect();
    const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
    if (element.contains(document.elementFromPoint(x, y)) && element.isConnected) {
      result.position = {x, y};
      if (approved && x === approved.x && y === approved.y && result.expected === 0) {
        HTMLElement.prototype.click.call(element);
        result.clicked = true;
      }
    }
  }
  return result;
}
