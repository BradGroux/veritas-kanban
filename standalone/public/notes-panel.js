import { sections, locate, images, imageKey, noteError, threads } from './work-notes.js';
import { assignedReviewer } from './access.js';
import { productVersion } from './goals.js';

const field = (key, label) =>
  `<label class="field">${label}<textarea name="${key}" required maxlength="2000" rows="2"></textarea></label>`;
const button = (key, label, cls = 'border') =>
  `<button type="button" class="${cls}" data-note="${key}">${label}</button>`;
const labels = {
  comment: 'Leave feedback',
  mark: 'Mark an image',
  reply: 'Respond',
  resolve: 'Resolve',
  reopen: 'Reopen',
  decision: 'Record decision',
};
const decisionFields = {
  alternatives: 'Alternatives considered',
  evidence: 'Evidence',
  tradeoff: 'Tradeoff',
  reconsider: 'When to reconsider',
};
const prompts = {
  comment: 'Feedback',
  mark: 'Describe the location and what needs to change',
  reply: 'What changed?',
  resolve: 'How did you verify the change?',
  reopen: 'Why does this need another look?',
  decision: 'Choice',
};
const options = (items) =>
  items.map((s, i) => `<option value="${i}">${i + 1} · ${esc(s.slice(0, 100))}</option>`).join('');
function mark(container, file, x, y, edit) {
  const image = container.querySelector('img');
  image.alt = file.name;
  image.src =
    'data:image/' +
    (/\.png$/i.test(file.name) ? 'png' : /\.webp$/i.test(file.name) ? 'webp' : 'jpeg') +
    ';base64,' +
    file.bytes;
  const point = container.querySelector('span');
  const draw = () => {
    point.style.left = x.value + '%';
    point.style.top = y.value + '%';
  };
  draw();
  if (edit) {
    x.oninput = y.oninput = draw;
    image.onclick = (e) => {
      const r = image.getBoundingClientRect();
      x.value = Math.round((100 * (e.clientX - r.left)) / r.width);
      y.value = Math.round((100 * (e.clientY - r.top)) / r.height);
      draw();
    };
  }
}
const picture = '<div class="note-image"><img alt=""><span aria-hidden="true"></span></div>';
const words = (body) => '<p class="delivery-copy">' + esc(body) + '</p>';
// Retain in-flight responses across local re-renders, scoped to the author and original thread.
const draftReplies = new Map();
customElements.define(
  'vk-notes',
  class extends HTMLElement {
    connectedCallback() {
      const id = Number(this.dataset.task),
        t = db.tasks.find((t) => t.id === id);
      if (!t || !taskLinks.visibleTask(db, t) || t.bin) return;
      const workspace = session.workspace,
        actor = db.accounts[me].id,
        reviewer = assignedReviewer(t, me, db.accounts);
      const canEdit = !cannotEditBoard(),
        decide = reviewer || (canEdit && (me === t.owner || db.accounts[me].role === 'owner'));
      const groups = threads(db.workNotes, id),
        parts = sections(t),
        files = images(t);
      const history = this.hasAttribute('data-history');
      if (
        !groups.length &&
        (history || (!canEdit && !reviewer) || (!parts.length && !files.length && !decide))
      )
        return;
      const current = () =>
        this.isConnected && workspace === session.workspace && actor === db.accounts[me]?.id;
      const revision = session.revision;
      const actions = history
        ? ''
        : [
            (canEdit || reviewer) && parts.length ? button('comment', labels.comment) : '',
            (canEdit || reviewer) && files.length ? button('mark', labels.mark) : '',
            decide ? button('decision', labels.decision) : '',
          ].join('');
      this.innerHTML = `<section class="stack section"><h2>Feedback and decisions</h2>${actions ? '<div class="wrap">' + actions + '</div>' : ''}<div data-compose></div><div class="stack" data-notes></div><p role="status"></p></section>`;
      const list = this.querySelector('[data-notes]'),
        status = this.querySelector('[role=status]');
      const key = (first) => JSON.stringify([workspace, actor, id, first.id]);
      for (const chain of groups) {
        const first = chain[0],
          latest = chain.at(-1),
          decision = first.kind === 'decision';
        const section = document.createElement('details');
        section.className = 'project-guide';
        const title = decision
          ? latest.body
          : latest.kind === 'resolve'
            ? 'Resolved'
            : latest.kind === 'reply'
              ? 'Response ready'
              : 'Open feedback';
        section.innerHTML = `<summary>${esc(title)} · ${latest.edition ? 'Edition ' + latest.edition : 'Before first edition'} ${I('ChevronDown')}</summary><div class="stack"><div data-anchor></div></div>`;
        list.append(section);
        const body = section.querySelector('.stack'),
          anchor = section.querySelector('[data-anchor]');
        if (first.kind === 'comment') {
          const i = locate(t, first);
          anchor.innerHTML =
            '<h3>Original text</h3>' +
            words(first.original) +
            words(
              i === undefined
                ? 'Check the location. This section changed, disappeared or now appears twice.'
                : 'Current section ' + (i + 1)
            );
        } else if (first.kind === 'mark') {
          anchor.innerHTML = words(
            first.original + ' · ' + first.x + '% from left, ' + first.y + '% from top'
          );
          const file = files.find((f) => f.name === first.original);
          Promise.resolve(file && imageKey(file.bytes)).then((hash) => {
            if (!current()) return;
            if (hash !== first.hash) {
              anchor.insertAdjacentHTML(
                'beforeend',
                words('The image changed or was removed. Check the original location.')
              );
              return;
            }
            anchor.insertAdjacentHTML('beforeend', picture);
            mark(anchor, file, { value: first.x }, { value: first.y }, false);
          });
        }
        for (const n of chain) {
          const item = document.createElement('section');
          item.className = 'stack section';
          item.dataset.noteId = n.id;
          item.tabIndex = -1;
          const who = db.accounts.find((a) => a.id === n.actor)?.name || 'Former member';
          item.innerHTML =
            `<small>${esc(who)} · ${esc(new Date(n.at).toLocaleString())} · ${n.edition ? 'Edition ' + n.edition : 'Before first edition'}</small>` +
            (n.replacement ? '<h3>Replacement</h3>' + words(n.replacement) : '') +
            '<h3>' +
            esc(n.kind === 'decision' && n.previous ? 'Revised choice' : prompts[n.kind]) +
            '</h3>' +
            words(n.body) +
            (decision
              ? Object.entries(decisionFields)
                  .map(([k, label]) => '<strong>' + label + '</strong>' + words(n[k]))
                  .join('')
              : '');
          body.append(item);
        }
        const row = document.createElement('div');
        row.className = 'wrap';
        if (decision && decide) row.innerHTML = button('decision', 'Replace decision');
        if (!decision) {
          if (canEdit && latest.kind !== 'resolve' && (parts.length || files.length))
            row.innerHTML = button('reply', 'Respond');
          if (reviewer && latest.kind === 'reply') row.innerHTML += button('resolve', 'Resolve');
          if (reviewer && latest.kind === 'resolve') row.innerHTML += button('reopen', 'Reopen');
          if (canEdit && draftReplies.has(key(first))) {
            section.open = true;
            body.insertAdjacentHTML(
              'beforeend',
              '<h3>Your unsaved response</h3>' +
                words(draftReplies.get(key(first))) +
                button('discard', 'Discard draft', '')
            );
          }
        }
        const editor = document.createElement('div');
        body.append(row, editor);
        section.onclick = (e) => {
          const op = e.target.closest('[data-note]')?.dataset.note;
          if (!op) return;
          e.stopPropagation();
          if (op === 'discard') {
            draftReplies.delete(key(first));
            this.connectedCallback();
            return;
          }
          compose(editor, op, chain);
        };
      }
      this.onclick = (e) => {
        const op = e.target.closest('[data-note]')?.dataset.note;
        if (op) compose(this.querySelector('[data-compose]'), op);
      };
      const compose = (area, kind, chain = []) => {
        const choices =
          kind === 'mark'
            ? files.map((f) => f.name)
            : kind === 'reply'
              ? [...parts, ...files.map((f) => f.name)]
              : parts;
        const form = document.createElement('form');
        form.className = 'stack';
        const previous = chain.at(-1)?.id ?? null;
        form.innerHTML =
          (['comment', 'mark', 'reply'].includes(kind)
            ? `<label class="field">${kind === 'mark' ? 'Image' : kind === 'reply' ? 'Replacement' : 'Section'}<select name="index">${options(choices)}</select></label><div data-selected></div>`
            : '') +
          (kind === 'mark'
            ? picture +
              '<div class="wrap"><label class="field">From left (%)<input name="x" type="number" min="0" max="100" required value="50"></label><label class="field">From top (%)<input name="y" type="number" min="0" max="100" required value="50"></label></div>'
            : '') +
          field('body', prompts[kind]) +
          (kind === 'decision'
            ? Object.entries(decisionFields)
                .map(([k, label]) => field(k, label))
                .join('')
            : '') +
          '<div class="wrap"><button class="primary">Save</button><button type="button">Cancel</button></div><p role="alert"></p>';
        area.replaceChildren(form);
        const box = form.elements.namedItem('body'),
          select = form.querySelector('select'),
          error = form.querySelector('[role=alert]');
        const replyKey = kind === 'reply' && key(chain[0]);
        if (replyKey) {
          box.value = draftReplies.get(replyKey) ?? '';
          box.oninput = () => draftReplies.set(replyKey, box.value);
        }
        if (select) {
          select.onchange = () => {
            if (kind === 'mark')
              mark(form, files[select.selectedIndex], form.elements.x, form.elements.y, true);
            else
              form.querySelector('[data-selected]').innerHTML = words(
                choices[select.selectedIndex]
              );
          };
          select.onchange();
        }
        (select || box).focus();
        form.querySelector('button[type=button]').onclick = () => {
          if (replyKey) draftReplies.delete(replyKey);
          area.replaceChildren();
        };
        form.onsubmit = async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const saveButton = form.querySelector('.primary');
          if (saveButton.disabled) return;
          saveButton.disabled = true;
          try {
            const values = Object.fromEntries(new FormData(form)),
              index = Number(values.index);
            const n = {
              kind,
              actor,
              task: id,
              previous,
              edition: productVersion(t),
              id: crypto.randomUUID(),
              at: Date.now(),
              body: values.body.trim(),
            };
            if (kind === 'mark' || kind === 'comment')
              Object.assign(n, { index, original: choices[index] });
            if (kind === 'mark')
              Object.assign(n, {
                hash: await imageKey(files[index].bytes),
                x: Number(values.x),
                y: Number(values.y),
              });
            if (kind === 'reply') n.replacement = choices[index];
            if (kind === 'decision')
              for (const k of Object.keys(decisionFields)) n[k] = values[k].trim();
            const state = await api('state');
            if (!current() || !form.isConnected) return;
            if (
              saving ||
              failed ||
              queued ||
              workspace !== state.workspace ||
              state.revision !== revision ||
              session.revision !== revision
            ) {
              const newer =
                chain.length &&
                threads(state.shared?.workNotes, id)
                  .find((group) => group[0].id === chain[0].id)
                  ?.at(-1);
              error.textContent =
                'The board changed. Keep your draft and reopen History.' +
                (newer && newer.id !== previous ? ' Newer response: ' + newer.body : '');
              return;
            }
            const workNotes = [...(db.workNotes ?? []), n];
            const issue = noteError(db, { ...db, workNotes }, db.accounts, actor, (bytes) =>
              bytes === files[index]?.bytes ? n.hash : null
            );
            if (issue) throw Error(issue);
            db.workNotes = workNotes;
            save(false, undefined, () => {
              if (replyKey && draftReplies.get(replyKey)?.trim() === n.body)
                draftReplies.delete(replyKey);
              if (current()) {
                this.connectedCallback();
                const rows = this.querySelectorAll('[data-notes] details');
                const updated = threads(db.workNotes, id).findIndex(
                  (group) => group.at(-1).id === n.id
                );
                if (rows[updated]) {
                  rows[updated].open = true;
                  rows[updated].querySelector('summary').focus();
                }
              }
            });
          } catch (err) {
            error.textContent = err.message;
          } finally {
            saveButton.disabled = false;
          }
        };
      };
    }
  }
);
