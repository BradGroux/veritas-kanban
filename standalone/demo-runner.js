import { visibleControls } from './public/demo-controls.js';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { inspectPage, propose, spec } from './demo-plan.js';
import { encode } from './demo-media.js';
const setup = spec.pick({
  start: true,
  environment: true,
  fixture: true,
  width: true,
  height: true,
});
const origin = 'http://127.0.0.1:7831';
const digest = (value) => createHash('sha256').update(value).digest('hex');
const hash = (value) => digest(JSON.stringify(value));
export function overlay() {
  const host = document.createElement('div');
  host.style = 'display:block;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
  const root = host.attachShadow({ mode: 'closed' });
  const dot = document.createElement('div'),
    label = document.createElement('div');
  dot.style =
    'position:absolute;width:16px;height:16px;background:#3559dc;border:2px solid white;border-radius:50%;transform:translate(-50%,-50%)';
  label.style =
    'position:absolute;left:50%;transform:translateX(-50%);width:max-content;max-width:85%;background:#191b21;color:white;padding:8px 12px;border-radius:8px;font:16px/1.4 system-ui;overflow-wrap:anywhere';
  root.append(dot, label);
  window.hideScene = () => {
    host.style.visibility = 'hidden';
  };
  window.paintScene = ({ x, y, caption, area, measure }) => {
    const layer = document.querySelector('dialog:modal') ?? document.documentElement;
    if (host.parentNode !== layer) layer.append(host);
    host.style.visibility = 'visible';
    dot.style.left = x + 'px';
    dot.style.top = y + 'px';
    label.textContent = caption;
    // Anchor the caption to the subject, not the moving pointer.
    const height = label.offsetHeight;
    const above = area.y - 12 - height;
    const below = area.y + area.height + 12;
    const last = innerHeight - height - 12;
    const canFitBelow = below <= last;
    const canFitAbove = above >= 12;
    if (!canFitAbove && !canFitBelow) throw Error('Shorten the caption or choose a taller screen.');
    const useTop = canFitAbove && (!canFitBelow || area.y + area.height / 2 > innerHeight / 2);
    label.style.top = (useTop ? 12 : Math.max(below, last - 72)) + 'px';
    if (measure) host.remove();
    return label.style.top;
  };
}
async function privacy(page) {
  if (
    await page
      .locator(
        'iframe:visible,input[type=password]:visible,[autocomplete=one-time-code]:visible,[data-private]:visible'
      )
      .count()
  )
    throw Error('Remove private fields and embedded pages from the fixture.');
}
async function result(page, text) {
  // Status text can sit directly beside a nested badge in the same row.
  const modal = page.locator('dialog:modal');
  const count = await modal.count();
  if (count > 1) throw Error('Close the extra dialog and rehearse again.');
  const scope = count ? modal : page;
  const found = scope
    .getByText(text, { exact: true })
    .or(scope.locator(':text-is(' + JSON.stringify(text) + ')'))
    .and(page.locator(':not(option):not(select)'))
    .filter({ visible: true });
  if (await found.count()) return found.first();
  const fields = scope.locator('input:visible,textarea:visible,select:visible');
  const index = await fields.evaluateAll(
    (els, t) =>
      els.findIndex(
        (e) => e.type !== 'password' && (e.selectedOptions?.[0]?.label ?? e.value) === t
      ),
    text
  );
  return index < 0 ? null : fields.nth(index);
}
// The author supplies an in-memory snapshot of a trusted static test app.
// Never use an existing profile or let a request reach a running server.
export function createRunner(browser, load) {
  let receipt,
    busy = false;
  async function execute(
    input,
    mode,
    { signal = new AbortController().signal, progress = () => {}, shelf, timeout = 4000 } = {}
  ) {
    if (busy) throw Error('Stop the current run first.');
    busy = true;
    let draft,
      context,
      dir,
      step = 0,
      state,
      expected,
      violation;
    const stop = () => context?.close().catch(() => {});
    try {
      signal.throwIfAborted();
      const inspect = mode === 'inspect';
      const record = mode === 'record';
      const plan = inspect ? setup.parse(input) : spec.parse(input);
      const fixture = await load(plan);
      const {
        files,
        entry,
        values,
        version,
        environment,
        start,
        fixture: name,
        theme = 'light',
      } = fixture;
      if (
        plan.start !== start ||
        plan.fixture !== name ||
        plan.environment !== environment ||
        new URL(entry, origin).origin !== origin ||
        !files.has(new URL(entry, origin).pathname)
      )
        throw Error('Choose the configured test page and data set.');
      if (inspect) receipt = null;
      const identity = {
        edition: hash(plan.steps ?? []),
        details: hash([plan.goal, plan.audience, environment, start, name, entry]),
        revision: hash([...files].map(([k, v]) => [k, digest(v)]).sort()),
        viewport: [plan.width, plan.height, theme].join(' × '),
        data: hash([version, values]),
      };
      if (record) {
        const changed = Object.keys(identity).filter((k) => identity[k] !== receipt?.[k]);
        if (changed.length) throw Error('Rehearse again. Check ' + changed.join(', ') + '.');
      }
      const previous = receipt;
      receipt = null;
      context = await browser.newContext({
        viewport: { width: plan.width, height: plan.height },
        colorScheme: theme,
        serviceWorkers: 'block',
        acceptDownloads: false,
        offline: true,
      });
      signal.addEventListener('abort', stop, { once: true });
      signal.throwIfAborted();
      await context.routeWebSocket('**/*', (ws) => {
        violation = 'Live connections are unavailable.';
        return ws.close();
      });
      await context.route('**/*', (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (req.method() !== 'GET' || url.origin !== origin || !files.has(url.pathname)) {
          if (url.pathname !== '/favicon.ico')
            violation = 'Use only files in the local test workspace.';
          return route.abort();
        }
        const type =
          {
            js: 'text/javascript',
            css: 'text/css',
            svg: 'image/svg+xml',
            png: 'image/png',
            json: 'application/json',
            woff2: 'font/woff2',
            html: 'text/html',
          }[url.pathname.split('.').at(-1)] || 'text/html';
        return route.fulfill({
          body: files.get(url.pathname),
          contentType: type + '; charset=utf-8',
        });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(timeout);
      context.on('page', (p) => {
        violation = 'Keep the demo in one tab.';
        p.close().catch(() => {});
      });
      page.on('dialog', (d) => {
        violation = 'Resolve the dialog in the fixture.';
        d.dismiss().catch(() => {});
      });
      page.on('download', () => {
        violation = 'Remove the download step.';
      });
      if (record) {
        draft = await shelf?.begin(identity);
        dir = draft?.dir ?? (await mkdtemp(join(tmpdir(), 'veritas-take-')));
      }
      if (!inspect) await page.addInitScript(overlay);
      await page.goto(origin + entry);
      await page.waitForSelector(
        'button:visible,input:visible,select:visible,textarea:visible,a:visible,[role=button]:visible'
      );
      await fixture.prepare?.(page);
      const frames = [],
        hashes = [],
        chapters = [],
        stills = [],
        actions = [],
        outcomes = [];
      let x = 24,
        y = 24;
      function guard() {
        signal.throwIfAborted();
        if (violation) throw Error(violation);
        if (new URL(page.url()).origin !== origin) throw Error('Return to the local page.');
      }
      if (inspect) {
        await privacy(page);
        const snapshot = await inspectPage(page, origin);
        guard();
        return snapshot;
      }
      let area;
      async function focus(subject, caption, resultText) {
        // A confirmation may be a text node directly inside a full-page container.
        area =
          resultText &&
          (await subject.evaluate((el, text) => {
            if (el.matches('button,input,select,textarea,a,[role=button]')) return null;
            const clean = (value) => value.trim().replace(/\s+/g, ' ');
            const node = [...el.childNodes].find(
              (n) => n.nodeType === Node.TEXT_NODE && clean(n.textContent) === clean(text)
            );
            if (!node) return null;
            const range = document.createRange();
            range.selectNodeContents(node);
            const rect = range.getBoundingClientRect();
            return rect.height ? rect.toJSON() : null;
          }, resultText));
        if (!area) area = await subject.boundingBox();
        if (!area) throw Error('The control or result disappeared.');
        if (!record)
          await page.evaluate((p) => window.paintScene(p), { x, y, caption, area, measure: true });
        return area;
      }
      async function frame(caption) {
        guard();
        await privacy(page);
        await page.evaluate((p) => window.paintScene(p), { x, y, caption, area });
        const bytes = await page.screenshot({ type: 'jpeg', quality: 90, caret: 'hide' });
        frames.push(performance.now());
        if (draft) hashes.push(digest(bytes));
        await writeFile(join(dir, frames.length - 1 + '.jpg'), bytes);
        return bytes;
      }
      async function glide(tx, ty, caption, count) {
        const left = x,
          top = y;
        let shot;
        for (let j = 1; j <= count; j++) {
          const t = (1 - Math.cos((Math.PI * j) / count)) / 2;
          x = left + (tx - left) * t;
          y = top + (ty - top) * t;
          await page.mouse.move(x, y);
          shot = await frame(caption);
        }
        return shot;
      }
      for (const [i, s] of plan.steps.entries()) {
        step = i + 1;
        expected = s.expected;
        guard();
        progress({ step, total: plan.steps.length, record });
        await privacy(page);
        state = await inspectPage(page, origin);
        const scene = propose({ ...plan, steps: [s] }, [state]).scenes[0];
        if (scene.problem) throw Error(scene.problem);
        const { action, caption } = scene;
        const value = Object.hasOwn(values, s.input) ? values[s.input] : undefined;
        const field = ['fill', 'select'].includes(action);
        if (
          field &&
          (typeof value !== 'string' || !value || value.length > 240 || /[\r\n]/.test(value))
        )
          throw Error('Choose a short fictional value.');
        if (!field && s.input) throw Error('Check the control type.');
        if (
          action === 'select' &&
          state.controls.find((c) => c.name === s.control).choices.filter((c) => c === value)
            .length !== 1
        )
          throw Error('Choose one available option.');
        const target = (
          await page.evaluateHandle(
            '(' +
              visibleControls.toString() +
              ')(' +
              JSON.stringify(origin) +
              ',' +
              JSON.stringify(s.control) +
              ')'
          )
        ).asElement();
        if (!target) throw Error('Control changed.');
        const signatureFor = async () =>
          hash([
            page.url(),
            action,
            await target.evaluate((el) => [el.tagName, el.type, el.getAttribute('href')]),
          ]);
        const signature = await signatureFor();
        if (record && previous.actions[i] !== signature)
          throw Error('The page or control changed.');
        actions.push(signature);
        await target.scrollIntoViewIfNeeded();
        await target.click({ trial: true });
        if (await result(page, expected))
          throw Error('Choose a result that appears only after this action.');
        const b = await focus(target, caption);
        if (record) {
          chapters.push({
            ...(s.sourceEdition ? { sourceEdition: s.sourceEdition } : {}),
            control: s.control,
            input: s.input,
            time: frames.length ? (performance.now() - frames[0]) / 1000 : 0,
            caption,
            expected,
          });
          await glide(b.x + b.width / 2, b.y + b.height / 2, caption, 12);
          await wait(300, null, { signal });
        }
        // A hover handler can change a control while the pointer is moving.
        guard();
        await privacy(page);
        const live = await inspectPage(page, origin);
        const matching = live.controls.filter((c) => c.name === s.control);
        if (
          matching.length !== 1 ||
          matching[0].disabled ||
          matching[0].action !== action ||
          (await signatureFor()) !== signature ||
          (action === 'select' && matching[0].choices.filter((c) => c === value).length !== 1)
        )
          throw Error('The control changed before the action. Rehearse again.');
        if (action === 'fill') {
          await target.fill('');
          await target.focus();
          if (record) {
            for (const c of value) {
              await page.keyboard.type(c);
              await frame(caption);
              await wait(45, null, { signal });
            }
          } else await page.keyboard.type(value);
          if ((await target.inputValue()) !== value) throw Error('The field changed the value.');
        } else if (action === 'select') {
          await target.selectOption({ label: value });
          if ((await target.evaluate((el) => el.selectedOptions[0]?.label)) !== value)
            throw Error('Check the selected option.');
        } else if (action === 'check') await target.check();
        else await target.click();
        const deadline = performance.now() + timeout;
        let found;
        do {
          await wait(75, null, { signal });
          guard();
          await privacy(page);
          found = await result(page, expected);
        } while (!found && performance.now() < deadline);
        if (!found) {
          state = await inspectPage(page, origin);
          throw Error('The expected result did not appear.');
        }
        const outcome = hash(page.url());
        if (record && outcome !== previous.outcomes[i])
          throw Error('The result appeared on a different page. Check the destination.');
        outcomes.push(outcome);
        await found.scrollIntoViewIfNeeded();
        await focus(found, caption, expected);
        if (record) {
          // Keep the marker in the gutter on narrow screens, away from adjacent controls.
          const beside = area.x >= 24 ? area.x - 13 : Math.max(10, area.x / 2);
          await glide(beside, Math.min(plan.height - 11, area.y + area.height / 2), caption, 8);
          // The written guide has its own caption. Preserve the entire visible result.
          await page.evaluate(() => window.hideScene());
          await privacy(page);
          stills.push(await page.screenshot({ type: 'jpeg', quality: 90, caret: 'hide' }));
          await wait(s.pause ? s.pause * 1000 : Math.max(1400, caption.length * 55), null, {
            signal,
          });
        }
        guard();
        await privacy(page);
        if (!(await result(page, expected))) throw Error('The result disappeared.');
        guard();
        if (hash(page.url()) !== outcome) throw Error('The destination changed during the result.');
        if (draft) await draft.checkpoint(frames, hashes, chapters, plan.steps.length);
      }
      const report = { ...identity, actions, outcomes, version, steps: step, source: 'Browser' };
      if (!record) {
        receipt = report;
        return structuredClone(report);
      }
      await context.close();
      const media = await encode(dir, frames, chapters, signal);
      signal.throwIfAborted();
      return {
        ...report,
        ...media,
        chapters,
        stills,
        recoveryId: draft?.id,
        name: 'demo-' + digest(media.video).slice(0, 16),
      };
    } catch (error) {
      receipt = null;
      if (signal.aborted) throw Error('Stopped. Rehearse again in a fresh workspace.');
      const reason =
        violation ||
        (error.name === 'TimeoutError'
          ? 'Action timed out.'
          : error.name === 'ZodError'
            ? 'Check the demo plan.'
            : error.message.split('\n')[0]);
      if (!step) throw Error(reason);
      throw Error(
        'Step ' +
          step +
          '. ' +
          reason +
          ' Expected “' +
          expected +
          '”. Visible controls included ' +
          (state?.controls
            .slice(0, 8)
            .map((c) => c.name)
            .join(', ') || 'none') +
          '. Correct the step and rehearse again.'
      );
    } finally {
      signal.removeEventListener('abort', stop);
      await stop();
      try {
        if (draft) await draft.finish();
        else if (dir) await rm(dir, { recursive: true, force: true });
      } finally {
        busy = false;
      }
    }
  }
  return {
    inspect: (settings, opts) => execute(settings, 'inspect', opts),
    rehearse: (plan, opts) => execute(plan, 'rehearse', opts),
    record: (plan, opts) => execute(plan, 'record', opts),
  };
}
