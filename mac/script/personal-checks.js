// Fixed personal-board workflow. Intercept only the generated plan, never write to disk.
const checks = [];
const need = (value, label) => { if (!value) throw Error(label); };
const wait = async (fn, label) => {
  for (let i = 0; i < 100; i++) {
    const result = fn();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw Error(label);
};
const find = selector => wait(() => document.querySelector(selector), selector);
const click = async selector => (await find(selector)).click();
const choose = async name => {
  const button = await wait(() => [...document.querySelectorAll('button, summary')].find(el =>
    (el.getAttribute('aria-label') || el.textContent).trim() === name &&
    !el.disabled && el.getClientRects().length), name);
  button.click();
};
const fill = async (name, value) => {
  const input = await find('.screen [name=' + name + ']');
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const settled = () => wait(() => !saving && !queued && !failed, 'save');
const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  value => value.toString(16).padStart(2, '0')).join('');
const title = 'Check checkout';
const proposal = 'Check price';
const source = () => db.tasks.find(t => t.title === title);
need(session.personal && !cannotEditBoard(), 'personal board');
if (!resume) {
  if (isDark(db) !== dark) action('theme');
  await settled();
  need(!source(), 'fresh board');
  await click('header [data-a=new]');
  await fill('title', title);
  await click('.screen button.primary');
  await settled();
  await choose('Prepare a brief');
  for (const [field, value] of Object.entries({
    audience: 'Buyers', promise: 'See the total', label: 'Check total', proof: 'Verify units', verifier: 'Sam',
  })) await fill(field, value);
  await choose('Link or propose work');
  await fill('proposal', proposal);
  await choose('Save edition');
  await settled();
  await choose('Preview work');
  await choose('Submit brief');
  await settled();
  await fill('reason', 'Checked the total');
  await choose('Record personal self-check');
  await settled();
  await click('[data-plan-row]');
  await choose('Apply selected work');
  await wait(() => source()?.planReceipts?.length === 1, 'applied');
  await settled();
}
need(document.body.classList.contains('dark') === dark, 'theme');
const taskRow = source();
const { briefs, planReceipts } = taskRow;
need(briefs.map(b => b.kind).join() === 'draft,submit,self' &&
  briefs.every(b => b.edition === 1 && b.actor === me && b.workspace === session.workspace) &&
  briefs[0].outcomes[0].proposal === proposal, 'edition');
checks.push('brief');
need(briefs[2].reason === 'Checked the total', 'personal self-check');
checks.push('self');
const receipt = planReceipts[0];
const matches = db.tasks.filter(t => t.title === proposal && !t.bin);
need(planReceipts.length === 1 && receipt.edition === 1 && receipt.actor === me &&
  receipt.rows.length === 1 && receipt.rows[0].created && matches.length === 1 &&
  matches[0].id === receipt.rows[0].task && !taskRow.planUndos?.length, 'receipt');
checks.push('apply');
const state = () => JSON.stringify([source().briefs, source().planReceipts, db.accounts[me].role]);
const history = await digest(new TextEncoder().encode(state()));
openTask(matches[0].id);
const planner = async () => {
  await choose('Task actions');
  await choose('Record demo');
  const input = await find('[data-clip]');
  need(input.multiple && !window.demoStudio && !document.querySelector('[data-plan=record],[data-plan=rehearse]')
    && document.querySelector('.screen').innerText.includes('separate local studio'), 'planner boundary');
};
await planner();
checks.push('planner');
await fill('goal', 'Send a task to review');
await fill('audience', 'Project owners');
await choose('Suggest steps');
await find('[data-scenes] [name=control]');
const original = HTMLAnchorElement.prototype.click;
const createURL = URL.createObjectURL;
const links = new Map();
let blob;
try {
  URL.createObjectURL = data => {
    const url = createURL.call(URL, data);
    links.set(url, data);
    return url;
  };
  HTMLAnchorElement.prototype.click = function () {
    need(this.download === 'veritas-demo-plan.json' && this.protocol === 'blob:', 'plan download');
    blob = links.get(this.href);
  };
  await choose('Download plan');
} finally {
  HTMLAnchorElement.prototype.click = original;
  URL.createObjectURL = createURL;
}
need(blob?.size && blob.type === 'application/json', 'missing plan file');
const plan = JSON.parse(await blob.text());
need(plan.start === 'task' && plan.steps.length === 1 && plan.steps[0].control === 'Send to review' &&
  plan.steps[0].expected === 'In review' && plan.steps[0].caption === 'Send the task to review.', 'plan export');
checks.push('plan-export');
await choose('Cancel');
await planner();
const picker = await find('[data-load-plan]');
const transfer = new DataTransfer();
transfer.items.add(new File([blob], 'veritas-demo-plan.json', { type: 'application/json' }));
picker.files = transfer.files;
picker.dispatchEvent(new Event('change', { bubbles: true }));
await wait(() => document.querySelector('[data-plan-status]')?.textContent.startsWith('Plan opened'), 'plan import');
for (const field of ['control', 'expected', 'caption'])
  need((await find('[data-scenes] [name=' + field + ']')).value === plan.steps[0][field], field);
need(history === await digest(new TextEncoder().encode(state())), 'plan changed history');
checks.push('plan-import');
return { history, plan: await digest(await blob.arrayBuffer()), planBytes: blob.size, checks };
