export function visibleControls(expected, target) {
  if (location.origin !== expected) throw Error('Page changed.');
  const controls = [];
  // The browser makes controls behind a modal inert without adding an inert attribute.
  const dialogs = document.querySelectorAll('dialog:modal');
  if (dialogs.length > 1) throw Error('Close the extra dialog and rehearse again.');
  const scope = dialogs[0] ?? document;
  for (const el of scope.querySelectorAll('button,input,select,textarea,a[href],[role=button]')) {
    if (
      !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
      !el.getClientRects().length ||
      el.closest('[inert],[aria-hidden=true]')
    )
      continue;
    if (
      el.matches('input[type=password],input[type=hidden],input[type=file]') ||
      /password|secret|token|one-time-code|api.?key/i.test(
        [el.name, el.autocomplete, el.id].join(' ')
      )
    )
      continue;
    const labelled = el
      .getAttribute('aria-labelledby')
      ?.split(/\s+/)
      .map((id) => document.getElementById(id)?.innerText)
      .join(' ');
    const caption = el.labels?.[0]?.cloneNode(true);
    caption?.querySelectorAll('input,textarea,select,button').forEach((c) => c.remove());
    const name = (
      labelled ||
      el.getAttribute('aria-label') ||
      caption?.textContent ||
      (el.matches('button,a,[role=button]') ? el.innerText : '') ||
      el.title ||
      ''
    )
      .trim()
      .replace(/\s+/g, ' ');
    if (!name || /password|passcode|token|api.?key|secret/i.test(name)) continue;
    const action = el.matches('a')
      ? 'navigate'
      : el.matches('select')
        ? 'select'
        : el.matches('input[type=checkbox],input[type=radio]')
          ? 'check'
          : el.matches('input:not([type=submit],[type=button]),textarea')
            ? 'fill'
            : 'click';
    if (target === name) return el;
    controls.push({
      name,
      action,
      required: !!el.required || el.getAttribute('aria-required') === 'true',
      disabled: el.matches(':disabled,[aria-disabled=true]'),
      choices: el.matches('select')
        ? [...el.options]
            .filter((o) => !o.matches(':disabled') && !o.closest('[hidden]'))
            .map((o) => o.label)
        : [],
    });
  }
  return { width: innerWidth, height: innerHeight, controls };
}
