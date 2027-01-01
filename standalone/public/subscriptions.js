export const types = {
  'agent.completed': 'Agent completion shared',
  'agent.failed': 'Agent failure shared',
  'approval.requested': 'Brief submitted for approval',
  'project.blocked': 'Work blocked in project',
  'document.ready': 'Approved document added to gallery',
  'demo.ready': 'Approved demo guide added to gallery',
  'task.created': 'Task created',
  'task.completed': 'Task completed',
  'review.requested': 'Review requested',
  'review.changed': 'Review changed',
};
const labels = { task: 'Task number', revision: 'Board revision' };
const checks = (values, name) =>
  Object.entries(values)
    .map(
      ([key, text]) =>
        `<label class="check"><input type="checkbox" name="${name}" value="${key}"><span>${text}</span></label>`
    )
    .join('');
export function subscribe(form, save) {
  const area = document.createElement('section');
  area.className = 'stack resource-links';
  area.innerHTML =
    '<h3>Events</h3>' +
    checks(types, 'events') +
    '<h3>Optional fields</h3>' +
    checks(labels, 'fields') +
    '<p>Once enabled, the app can read these events without asking again for up to 15 minutes or until it reaches the notification limit. It cannot change tasks. Share the code only with this app.</p><p role="alert"></p>';
  form.querySelector('[name=project]').closest('label').after(area);
  form.onsubmit = (e) => {
    e.preventDefault();
    const data = new FormData(form),
      events = data.getAll('events');
    if (!events.length) {
      area.querySelector('[role=alert]').textContent = 'Choose at least one event.';
      return;
    }
    save({
      events,
      policy: {
        caller: data.get('caller'),
        project: data.get('project'),
        action: 'events.read',
        edition: '1',
        fields: data.getAll('fields'),
        maxRequests: Number(data.get('limit')),
        maxConcurrent: 1,
        maxMillis: 15000,
        maxCents: 0,
        expires: Date.now() + 900000,
        approval: true,
      },
    });
  };
}
export function history(parent, app, button, resend) {
  const records = app.subscription.history;
  const filters = document.createElement('div');
  filters.className = 'wrap';
  filters.innerHTML =
    '<label class="field">Outcome<select><option value="">All</option><option>pending</option><option>delivered</option><option>quarantined</option><option>unavailable</option></select></label><label class="field">Since<input type="datetime-local"></label><label class="field">Receipt<input type="search"></label>';
  const results = document.createElement('div');
  results.className = 'stack';
  parent.replaceChildren(filters, results);
  const [state, since, receipt] = filters.querySelectorAll('input,select');
  function draw() {
    const pending = records.filter((r) => r.status === 'pending');
    const oldest = pending.reduce((at, r) => Math.min(at, r.at), Date.now());
    const minutes = Math.floor((Date.now() - oldest) / 60000);
    const age = minutes ? minutes + (minutes === 1 ? " minute" : " minutes") : "less than a minute";
    const list = records.filter(
      (r) =>
        (!state.value || state.value === r.status) &&
        (!since.value || r.at >= new Date(since.value).getTime()) &&
        (app.grantId + '.' + r.seq).includes(receipt.value.trim())
    );
    results.replaceChildren();
    const count = document.createElement('p');
    count.setAttribute('role', 'status');
    count.textContent =
      list.length +
      ' shown · ' +
      pending.length +
      ' awaiting confirmation' +
      (pending.length ? ' · Oldest event created ' + age + ' ago' : '') +
      '. This list covers events the app has requested.';
    results.append(count);
    const canRetry = app.state === 'active' && !app.pausedAll && app.expires > Date.now();
    for (const r of list.toReversed()) {
      const card = document.createElement('details');
      card.className = 'project-guide';
      const title = document.createElement('summary');
      title.textContent = r.types.map((t) => types[t]).join(', ') + ' · ' + r.status;
      card.append(title);
      const info = document.createElement('div');
      info.className = 'stack';
      const fields =
        app.fields.map((f) => labels[f] + ' ' + r[f]).join(', ') || 'No optional fields';
      for (const text of [
        'Receipt ' + app.grantId + '.' + r.seq,
        new Date(r.at).toLocaleString() + ' · ' + r.origin,
        fields,
        r.attempts + (r.attempts === 1 ? ' attempt' : ' attempts') + ' · No charge',
        r.firstFailure !== null
          ? 'First failure · ' + new Date(r.firstFailure).toLocaleString()
          : '',
        r.status === 'pending' && canRetry
          ? r.next > Date.now()
            ? 'Next request after ' + new Date(r.next).toLocaleString()
            : 'Waiting for ' + app.caller + ' to request the notification again.'
          : '',
        r.status === 'quarantined' || r.status === 'pending'
          ? app.state === 'revoked'
            ? 'Access revoked. This connection cannot deliver notifications.'
            : app.expires <= Date.now()
              ? 'Access expired. The owner can set up a new connection.'
              : !canRetry
                ? 'Delivery is paused. The owner can resume it in Connections.'
                : r.status === 'pending'
                  ? ''
                  : (r.manual || 0) >= 3
                    ? 'The owner has used all three retries.'
                    : pending.length
                      ? 'The owner can retry after the current notification finishes.'
                      : 'The owner can retry this notification.'
          : '',
      ]) {
        if (!text) continue;
        const line = document.createElement('p');
        line.style.overflowWrap = 'anywhere';
        line.textContent = text;
        info.append(line);
      }
      if (r.status === 'quarantined' && !pending.length && canRetry && (r.manual || 0) < 3) {
        const row = document.createElement('div');
        row.className = 'wrap';
        info.append(row);
        button(row, 'Preview retry', async () => {
          row.replaceChildren();
          const message = document.createElement('p');
          message.textContent =
            'Offer the same notification to ' +
            app.caller +
            ' on its next request. The task stays unchanged. Receipt ' +
            app.grantId + '.' + r.seq + ' · ' + fields + '.';
          message.style.overflowWrap = 'anywhere';
          row.append(message);
          button(row, 'Retry notification', () => resend(r));
          button(row, 'Cancel', async () => draw(), '');
        });
      }
      card.append(info);
      results.append(card);
    }
    if (list.length) {
      const row = document.createElement('div');
      row.className = 'wrap';
      results.append(row);
      button(row, 'Export shown history', async () => {
        const link = document.createElement('a');
        const data = list.map(
          ({ seq, types, status, attempts, at, firstFailure, next, origin }) => ({
            receipt: app.grantId + '.' + seq,
            types,
            status,
            attempts,
            at,
            firstFailure,
            next: status === 'pending' && canRetry ? next : null,
            origin,
          })
        );
        link.href = URL.createObjectURL(
          new Blob([JSON.stringify(data)], { type: 'application/json' })
        );
        link.download = 'notifications.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      });
    }
  }
  filters.oninput = draw;
  draw();
}
