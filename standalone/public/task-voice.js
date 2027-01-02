// Speech stays on this device. Never switch to a remote engine or install a language pack.
customElements.define(
  'vk-task-voice',
  class extends HTMLElement {
    connectedCallback() {
      const form = this.closest('form');
      const recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (
        (form && (!recognition?.available || !('processLocally' in recognition.prototype))) ||
        (!form && !window.speechSynthesis)
      ) {
        this.hidden = true;
        return;
      }
      this.hidden = false;
      this.innerHTML =
        '<div class="wrap"><button type="button"></button><small role="status"></small></div>';
      const button = this.querySelector('button'),
        status = this.querySelector('small');
      const label = form ? 'Dictate title' : 'Read status aloud';
      button.innerHTML = (form ? '' : icons.Play) + label;
      let active, timer, updates;
      const finish = (message, abort = true) => {
        const previous = active;
        active = null;
        clearTimeout(timer);
        button.innerHTML = (form ? '' : icons.Play) + label;
        status.textContent = message;
        if (abort) previous?.stop?.();
      };
      const leave = () => finish('Stopped.');
      const prevent = (e) => {
        if (active) {
          e.preventDefault();
          e.stopImmediatePropagation();
          status.textContent = 'Finish or cancel dictation before creating the task.';
          button.focus();
        }
      };
      form?.addEventListener('submit', prevent, true);
      const hide = () => {
        if (document.hidden && active) leave();
      };
      document.addEventListener('visibilitychange', hide);
      window.addEventListener('pagehide', leave);
      this.cleanup = () => {
        document.removeEventListener('visibilitychange', hide);
        window.removeEventListener('pagehide', leave);
        form?.removeEventListener('submit', prevent, true);
        updates?.abort();
        leave();
      };
      button.onclick = async () => {
        if (active) return leave();
        updates?.abort();
        updates = new AbortController();
        const run = (active = {});
        const valid = () => this.isConnected && active === run;
        timer = setTimeout(() => finish('Stopped. Try again or use text.'), 30000);
        try {
          if (!form) {
            const item = task();
            if (
              !item ||
              Number(this.dataset.task) !== item.id ||
              !taskLinks.visibleTask(db, item) ||
              failed ||
              saving ||
              queued
            )
              return finish('Wait for the task to save and try again.');
            const voice = speechSynthesis
              .getVoices()
              .find((v) => v.localService && /^en[-_]/i.test(v.lang));
            if (!voice || speechSynthesis.speaking || speechSynthesis.pending)
              return finish('Local speech is unavailable. Read the status beside the task title.');
            const message =
              'VK-' + item.id + ' · ' + (item.bin === 'backlog' ? 'Backlog' : stages[item.s]);
            const utterance = new SpeechSynthesisUtterance(message);
            utterance.voice = voice;
            utterance.lang = voice.lang;
            utterance.onend = () => {
              if (valid()) finish(message, false);
            };
            utterance.onerror = () => {
              if (valid()) finish('Stopped. ' + message, false);
            };
            run.stop = () => speechSynthesis.cancel();
            button.innerHTML = icons.Square + 'Stop reading';
            status.textContent = message;
            speechSynthesis.speak(utterance);
            return;
          }
          const title = form.elements.namedItem('title');
          const original = title.value;
          const lang = 'en-US';
          status.textContent = 'Checking on-device dictation…';
          button.textContent = 'Cancel dictation';
          const support = await recognition.available({ langs: [lang], processLocally: true });
          if (!valid()) return;
          if (support !== 'available') {
            // Reading permission never prompts for access or installs a language pack.
            let denied = false;
            try {
              denied = (await navigator.permissions.query({ name: 'microphone' })).state === 'denied';
            } catch {
              // Some browsers expose speech recognition without a microphone permission query.
            }
            if (!valid()) return;
            return finish(denied ? 'Microphone access denied. Type the title instead.'
              : 'On-device English dictation is unavailable. Type the title instead.');
          }
          const listener = new recognition();
          listener.lang = lang;
          listener.processLocally = true;
          if (!listener.processLocally) return finish('Type the title instead.');
          listener.continuous = false;
          listener.interimResults = false;
          run.stop = () => listener.abort();
          listener.onstart = () => {
            if (valid()) status.textContent = 'Listening for a task title…';
          };
          listener.onerror = (e) => {
            if (valid())
              finish(
                e.error === 'not-allowed'
                  ? 'Microphone access denied. Type the title instead.'
                  : 'No title captured. Try again or type it.',
                false
              );
          };
          listener.onend = () => {
            if (valid()) finish('No title captured. Try again or type it.', false);
          };
          listener.onresult = (e) => {
            if (!valid()) return;
            const result = e.results[0];
            const text = result?.[0]?.transcript.trim();
            if (!result?.isFinal || !text)
              return finish('What should the task say? Type the title or try again.');
            if (title.value !== original)
              return finish('You edited the title. Your changes are still here.');
            const next = [original.trim(), text].filter(Boolean).join(' ');
            if (next.length > 500) return finish('The title is too long. Try a shorter title.');
            const owner = form.elements.namedItem('assignee');
            const review = result[0].confidence >= 0.75 ? 'Review the title.' : 'Is this the right title?';
            const update = () => {
              const name = owner?.selectedOptions[0]?.textContent;
              status.textContent = review + (session.personal ? '' : name && owner.value !== '-1'
                ? ' Should ' + name + ' own this task?'
                : ' Who should own this task? Choose an owner in Properties or leave it unassigned.');
            };
            finish('');
            update();
            if (owner) owner.addEventListener('change', update, { signal: updates.signal });
            title.value = next;
            title.dispatchEvent(new Event('input', { bubbles: true }));
            title.focus();
          };
          status.textContent = 'Waiting for the microphone…';
          listener.start();
        } catch {
          if (valid()) finish('On-device speech is unavailable. Use text instead.');
        }
      };
    }
    disconnectedCallback() {
      this.cleanup?.();
    }
  }
);
