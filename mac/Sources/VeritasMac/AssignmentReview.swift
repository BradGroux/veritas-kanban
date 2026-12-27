import WebKit

/// Only the local Personal Board hosts this review. The page can dismiss a review,
/// but can't call the approval handler or supply the repository or command.
@MainActor enum AssignmentReview {
  static let world = WKContentWorld.world(name: "VERITAS.AssignmentReview")
  static let present = """
    const panel = document.querySelector('[data-preview]');
    if (!panel || !panel.querySelector('#coding-progress')) return false;
    const host = document.createElement('div');
    const root = host.attachShadow({mode:'closed'});
    // Inherit the board's font and palette. Share its actual component styles.
    for (const sheet of document.querySelectorAll('head style')) {
      root.append(sheet.cloneNode(true));
    }
    const add = (parent, tag, cls, text) => {
      const node = document.createElement(tag);
      node.className = cls;
      node.textContent = text;
      parent.append(node);
      return node;
    };
    const content = add(root,'div','stack','');
    content.setAttribute('role','region');
    content.setAttribute('aria-label','Review assignment');
    content.tabIndex = -1;
    content.style.outline = 'none';
    const info = add(content,'div','note','');
    for (const [label,value] of [['Agent',agent],['Repository',repository],['Commit',revision],['Test',command]]) {
      const row = add(info,'div','prop','');
      row.style.margin = '0';
      add(row,'span','',label);
      const detail = add(row,'span','',value);
      detail.style.color = 'var(--ink)';
      detail.dir = 'auto';
    }
    const instructions = add(info,'div','field','');
    const toggle = add(instructions,'button','','Task instructions');
    toggle.type = 'button';
    toggle.style.cssText = 'justify-self:start;gap:4px;padding:0 8px;margin-left:-8px';
    const chevron = document.querySelector('.task-tools [data-a="taskSections"] svg')?.cloneNode(true);
    if (chevron) toggle.append(chevron);
    const body = add(instructions,'p','',task);
    body.id = 'assignment-instructions';
    body.dir = 'auto';
    body.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere';
    toggle.setAttribute('aria-controls',body.id);
    const expand = open => {
      body.hidden = !open;
      toggle.setAttribute('aria-expanded',String(open));
      if (chevron) chevron.style.transform = open ? 'rotate(180deg)' : '';
    };
    expand(false);
    toggle.onclick = () => expand(body.hidden);
    add(content,'p','muted',agent + ' gets the task and a copy of the code at this commit. The agent and tests run outside the app sandbox with your Mac permissions. Your provider may charge for this run.');
    const actions = add(content,'div','wrap','');
    const run = add(actions,'button','primary','Assign and run');
    const cancel = add(actions,'button','border','Cancel');
    run.type = cancel.type = 'button';
    const original = [...panel.childNodes];
    panel.replaceChildren(host);
    const peers = [...panel.parentElement.children].filter(node =>
      ['VK-HELPERS','VK-ATTEMPTS','VK-TRANSFER'].includes(node.tagName) && !node.hidden);
    peers.forEach(node => { node.hidden = true; });
    content.focus({preventScroll:true});
    host.style.scrollMarginBlock = '24px';
    host.scrollIntoView({block:'nearest'});
    return await new Promise(resolve => {
      const finish = approved => {
        observer.disconnect();
        document.removeEventListener('keydown',escape,true);
        delete globalThis.dismissAssignment;
        const current = host.isConnected && host.parentNode === panel;
        peers.forEach(node => { node.hidden = false; });
        if (current) panel.replaceChildren(...original);
        resolve(current && approved);
      };
      const escape = event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopImmediatePropagation();
        finish(false);
      };
      const observer = new MutationObserver(() => {
        if (!host.isConnected || host.parentNode !== panel) finish(false);
      });
      observer.observe(document.body,{subtree:true,childList:true});
      globalThis.dismissAssignment = () => finish(false);
      document.addEventListener('keydown',escape,true);
      cancel.onclick = () => finish(false);
      run.onclick = event => { if (event.isTrusted) finish(true); };
    });
    """
}
