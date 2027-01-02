// Connections for apps on another computer. An owner turns their address on first.
const DAY = 86_400_000;

/** Add the choice of where the app runs. Returns how to apply it to a policy. */
export function hostedChoice(form, host, refresh) {
  if (host === undefined) return (policy) => policy;
  const place = document.createElement('label');
  place.className = 'field';
  place.textContent = 'Where the app runs';
  const choice = document.createElement('select');
  choice.name = 'place';
  choice.add(new Option('This computer', 'local'));
  choice.add(new Option('Hosted app', 'hosted'));
  place.append(choice);
  const days = document.createElement('label');
  days.className = 'field';
  days.textContent = 'Days of access';
  const count = Object.assign(document.createElement('input'), {
    name: 'days', type: 'number', min: 1, max: 90, value: 30, required: true,
  });
  days.append(count);
  const note = document.createElement('p');
  form.elements.caller.closest('label').after(place, days, note);
  const limit = form.elements.limit;
  const submit = form.querySelector('button[type=submit]');
  const apply = () => {
    const hosted = choice.value === 'hosted';
    const ready = hosted && Boolean(host);
    days.hidden = count.disabled = !ready;
    note.hidden = !hosted;
    note.replaceChildren(host
      ? 'The app connects to https://' + host + ' with its own key. It can only do what you choose here.'
      : 'Hosted apps need their own address first. ');
    if (!host) {
      const guide = Object.assign(document.createElement('a'), {
        className: 'blue', target: '_blank', rel: 'noopener noreferrer', textContent: 'Set up the address',
        href: 'https://github.com/BradGroux/veritas-kanban/blob/main/docs/v7/HOSTED-APPS.md',
      });
      note.append(guide);
    }
    submit.disabled = hosted && !host;
    limit.max = ready ? 1000 : 100;
    limit.value = ready ? 100 : 5;
    const demo = [...(form.elements.action?.options ?? [])].find((o) => o.value === 'demo.record');
    if (demo) {
      demo.disabled = ready;
      if (ready && demo.selected) form.elements.action.value = 'task.create';
    }
    // The form decides which other choices this place allows.
    if (form.elements.action) form.elements.action.dispatchEvent(new Event('change'));
    else refresh();
  };
  choice.addEventListener('change', apply);
  count.addEventListener('input', () => refresh());
  apply();
  return (policy) =>
    choice.value === 'hosted'
      ? { ...policy, hosted: true, expires: Date.now() + Number(count.value) * DAY }
      : policy;
}

/** How long access lasts, in the words for the chosen place. */
export function accessLength(form) {
  const { place, days } = form.elements;
  if (place?.value !== 'hosted') return '15 minutes';
  return days.value === '1' ? '1 day' : (days.value || '30') + ' days';
}

export const keyNote = (grant) =>
  'Give the key only to ' + grant.caller + '. It works until ' +
  new Date(grant.expires).toLocaleString() +
  ', even after you sign out. Pausing stops it until you resume. Replacing the key, revoking access or changing your password ends it.';

/** Save an OpenAPI file that Power Automate and similar services can import. */
export function saveConnector(definition, caller) {
  const name = caller.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
  const url = URL.createObjectURL(new Blob([JSON.stringify(definition, null, 2)], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: 'veritas-' + name + '.swagger.json' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
