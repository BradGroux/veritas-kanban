// Only isolated live chat rehearsals. The operator approves each initial request.
const provider = viaCodex ? 'ChatGPT via Codex' : 'OpenAI';
const q = s => document.querySelector(s);
const pause = () => new Promise(resolve => setTimeout(resolve, 100));
async function wait(check) {
  for (let i = 0; i < 1200; i++) {
    if (check()) return true;
    await pause();
  }
  return false;
}
const code = crypto.randomUUID().slice(0, 8);
const name = 'Launch rehearsal ' + code;
q('[data-a=new]').click();
if (!await wait(() => q('.screen [name=title]'))) return 'Missing form';
const title = q('.screen [name=title]');
title.value = name;
title.dispatchEvent(new Event('input', { bubbles: true }));
q('.screen .primary').click();
if (!await wait(() => !saving && !queued && db.tasks.some(t => t.title === name))) return 'Save failed';
const target = db.tasks.find(t => t.title === name);
const before = JSON.stringify(target);
go('settings');
if (!viaCodex && (!await manageCloud('configure') || !await cloudControl('ready'))) return 'Setup cancelled';
function chooseProvider() {
  const picker = q('.agent-choice');
  picker.value = provider;
  picker.dispatchEvent(new Event('change', { bubbles: true }));
  return engine === provider && chatTask === target.id;
}
async function send(text) {
  const form = q('[data-form=chat]');
  form.elements.text.value = text;
  form.elements.text.dispatchEvent(new Event('input', { bubbles: true }));
  const preview = form.querySelector('.cloud-preview');
  preview.open = true;
  if (!await wait(() => preview.textContent.includes(text) && preview.textContent.includes(name))) return false;
  form.requestSubmit();
  return wait(() => {
    const chat = selectedChat();
    return chat && !chat.pending && chat.messages.some(m => m.body === text) &&
      (chat.notice || chat.messages.at(-1).role === 'assistant');
  });
}
openTask(target.id);
switchSection('Run');
q('[data-a=askTask]').click();
if (!chooseProvider()) return 'Wrong provider';
for (const [i, text] of [
  'Return only the exact title of the linked task.',
  'Copy the complete identifier after "Launch rehearsal " in the linked task title. Return only that identifier.',
].entries()) {
  if (!await send(text)) return 'No response';
  const chat = selectedChat();
  if (chat.notice) return chat.notice.match(/HTTP [0-9]{3}/)?.[0] || 'Provider unavailable or cancelled';
  await savingDone;
  const state = await api('state');
  const saved = state.shared.chats.find(c => c.id === chat.id);
  if (!saved) return 'Saved conversation missing';
  const replies = saved.messages.filter(m => m.role === 'assistant');
  if (replies.length !== i + 1) return 'Incorrect saved reply count';
  if (replies.at(-1).body !== chat.messages.at(-1).body) return 'Saved reply differs from displayed reply';
  if (!replies.at(-1).body.includes(i ? code : name))
    return i ? 'Provider omitted the full task identifier' : 'Provider omitted the full task title';
}
const original = selectedChat().id;
q('[data-a=chatClose]').click();
openPersonalAgent();
if (selectedChat()?.id !== original) return 'Conversation changed';
if (!chooseProvider() || !await send('Cancel this verification request.')) return 'Close and reopen failed';
const chat = selectedChat();
if (chat.notice !== 'Request cancelled.' || chat.messages.filter(m => m.role === 'assistant').length !== 2)
  return 'Cancellation failed';
if (JSON.stringify(task()) !== before) return 'Task changed';
if ((!viaCodex && !await manageCloud('disconnect')) || await cloudControl('ready')) return 'Disconnect failed';
return 'verified';
