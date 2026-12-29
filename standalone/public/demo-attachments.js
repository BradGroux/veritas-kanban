import {offerTask,allowNewTask} from './guide-task.js';
import {guideCopy} from './collection.js';
import { teamStore } from './team-recordings.js';
import { hasLocalPath, renderChapters } from './clip-guide.js';
import { openRecordingStore } from './recording-store.js';
export async function attachments(root, id) {
  const board = session.workspace;
  const personal = !!session.personal;
  const allowed = (key, action) =>
    personal === !!session.personal &&
    board === session.workspace &&
    db.tasks.some((t) => t.id === key && taskLinks.visibleTask(db, t)) &&
    (!['link', 'unlink', 'save'].includes(action) || !cannotEditBoard());
  const section = document.createElement('section');
  section.className = 'section stack';
  root.querySelector('.library-form').prepend(section);
  section.innerHTML = `<h2>Task recordings</h2><small data-capacity></small><div class="stack" data-clips></div>
 <label class="field">Attach a local video<input type="file" accept="video/mp4,video/webm,.json" multiple data-clip disabled></label>
 <small>Select the MP4 and guide.json together to include chapters. For native Mac steps, attach a separate screen recording. Personal clips stay on this device. A recording does not approve a check.</small>
 <details class="project-guide"><summary>Recording backup ${I('ChevronDown')}</summary>
 <div class="stack"><p>Back up all visible task recordings separately. Restore links on this same board.</p><div class="wrap"><button type="button" class="border" data-backup disabled>Download backup</button></div>
 <label class="field">Restore a recording backup<input type="file" accept=".vkclips" data-restore disabled></label></div></details>
 <p role="status"></p>`;
  const input = section.querySelector('[data-clip]');
  const backup = section.querySelector('[data-backup]');
  const restore = section.querySelector('[data-restore]');
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'primary';
  save.textContent = 'Save to team';
  save.disabled = true;
  if (!personal) {
    section.querySelector('details').hidden = true;
    const hint = input.closest('label').nextElementSibling;
    hint.textContent =
      'Choose an MP4 or WebM up to 4 MiB and an optional guide.json. Saving shares them with everyone who can see this task. Keep a copy for backup.';
    input.closest('label').firstChild.textContent = 'Choose a video';
    const row = document.createElement('div');
    row.className = 'wrap';
    row.append(save);
    hint.after(row);
    input.onchange = () => {
      save.disabled = !input.files.length;
    };
    if (cannotEditBoard()) {
      row.hidden = hint.hidden = input.closest('label').hidden = true;
    }
  }
  const status = section.querySelector('[role=status]');
  const list = section.querySelector('[data-clips]');
  const urls = new Set();
  let store;
  const clean = () => {
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
  };
  const observer = new MutationObserver(() => {
    if (root.isConnected) return;
    observer.disconnect();
    clean();
    store?.close();
  });
  observer.observe(document.body, { subtree: true, childList: true });
  const download = (data, name) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(data);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  };
  const safe = (fn) => async (event) => {
    const el = event.currentTarget;
    el.disabled = true;
    status.textContent = '';
    try {
      await fn(el);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      el.disabled = false;
      if (el.type === 'file') el.value = '';
    }
  };
  async function refresh() {
    clean();
    list.replaceChildren();
    const refs = await store.list(id);
    for (const ref of refs) {
      const item = document.createElement('div');
      item.className = 'stack';
      item.innerHTML = `<div class="wrap"><span>${personal ? 'Local' : 'Team'} video · ${ref.id.slice(0, 8)}</span><button type="button" class="border" data-play>Play</button><button type="button" data-export>Download</button><button type="button" data-remove>Remove link</button></div>`;
      item.querySelector('[data-remove]').hidden = cannotEditBoard();
      const key = JSON.stringify(['clip-position', board, db.accounts[me].id, id, ref.id]);
      const play = item.querySelector('[data-play]');
      let startAt = null;
      if (ref.guide)
        renderChapters(item, ref.guide, async (time) => {
          try {
            await store.access(ref, 'seek');
            const player = item.querySelector('video');
            if (!player) {
              startAt = time;
              play.click();
              return;
            }
            if (time >= player.duration) throw Error('Check the chapter time.');
            player.currentTime = time;
            await player.play();
            player.focus();
          } catch (error) {
            status.textContent = error.message;
          }
        });
      play.onclick = safe(async () => {
        const data = await store.access(ref, 'play');
        const video = document.createElement('video');
        video.controls = true;
        video.style.maxWidth = '100%';
        video.src = URL.createObjectURL(data);
        urls.add(video.src);
        const deny = () => {
          video.pause();
          URL.revokeObjectURL(video.src);
          video.remove();
          moment.remove();
          play.hidden = false;
          status.textContent = 'Recording unavailable.';
        };
        video.onloadedmetadata = () => {
          let saved;
          try { saved=sessionStorage.getItem(key); } catch { /* Playback still works without tab storage. */ }
          const pos = startAt ?? Number(saved ?? ref.guide?.start ?? 0);
          startAt = null;
          if (pos > 0 && pos < video.duration) video.currentTime = pos;
        };
        video.onseeking = () => store.access(ref, 'seek').catch(deny);
        video.onplay = () => store.access(ref, 'seek').catch(deny);
        video.ontimeupdate = () => {
          if (!allowed(id, 'play')) return deny();
          try { sessionStorage.setItem(key, String(video.currentTime)); } catch { /* Position is optional. */ }
        };
        video.onerror = deny;
        const moment = document.createElement('div');
        moment.className = 'stack';
        moment.innerHTML = '<div><button type="button" class="border">Reference this moment</button></div>' +
          '<label hidden class="field">Review reference<input readonly></label>';
        const label = moment.querySelector('label'), input = moment.querySelector('input');
        moment.querySelector('button').onclick = safe(async () => {
          label.hidden = true;
          video.pause();
          const time = Math.floor(video.currentTime);
          await store.access(ref, 'seek');
          if (!video.isConnected || !allowed(id, 'seek')) return;
          const stamp = [Math.floor(time / 3600), Math.floor(time / 60) % 60, time % 60]
            .map(n => String(n).padStart(2,'0')).join(':');
          input.value = 'VK-' + id + ' · Video ' + ref.id.slice(0,8) + ' · ' + stamp;
          label.hidden = false;
          input.focus();
          input.select();
        });
        item.append(video, moment);
        play.hidden = true;
        await video.play();
      });
      item.querySelector('[data-export]').onclick = safe(async () => {
        const blob = await store.access(ref, 'export');
        download(blob, 'demo-' + ref.id.slice(0, 8) + '.' + blob.type.split('/')[1]);
      });
      item.querySelector('[data-remove]').onclick = safe(async () => {
        await store.access(ref, 'unlink');
        try { sessionStorage.removeItem(key); } catch { /* The link is already removed. */ }
        await refresh();
        status.textContent = 'Link removed.';
      });
      const destinations = db.tasks.filter((t) => t.id !== id && allowed(t.id, 'link'));
      if (allowed(id,'link')) {
        const link = document.createElement('details');
        link.className = 'project-guide';
        link.innerHTML = `<summary>Attach to another issue ${I('ChevronDown')}</summary><div class="stack">
        <label class="field">Destination task<select data-target><option value="">Choose a task</option></select></label>
        <label class="field">Start at<select data-moment><option value="">Beginning</option></select></label>
        <small>Everyone who can open the destination task can see this recording and its guide.</small>
        <div class="wrap"><button type="button" class="border">Attach recording</button></div></div>`;
        const target = link.querySelector('[data-target]'),
          moment = link.querySelector('[data-moment]');
        for (const t of destinations)
          target.add(
            new Option(taskLinks.destinationLabel(db, t), String(t.id))
          );
        moment.closest('label').hidden = !ref.guide;
        for (const step of ref.guide?.steps ?? [])
          moment.add(
            new Option(
              new Date(step.time * 1000).toISOString().slice(11, 19) + ' · ' + step.title,
              String(step.time)
            )
          );
        const creator=allowNewTask(target,db.tasks.find(t=>t.id===id)?.p);
        const attach=link.querySelector('button');
        target.onchange=()=>{attach.textContent=target.value==='new'?'Create task and attach':'Attach recording';};
        attach.onclick = safe(async () => {
          const draft=creator?.proposal();
          const time=moment.value === '' ? undefined : Number(moment.value);
          if(draft){
            await store.access(ref,'seek');
            const created=creator.create(draft);
            destinations.push(created);
            target.onchange();
            status.textContent='Saving VK-'+created.id+'…';
            persist(false);
            await savingDone;
            if(!link.isConnected || failed || !acknowledged.get(session)?.tasks.some(t=>t.id===created.id&&t.title===created.title&&t.p===created.p))
              throw Error('Check the saved task before attaching the recording.');
            if(target.value!==String(created.id))throw Error('Destination changed. Check the selected task.');
          }
          const dest = destinations.find((t) => String(t.id) === target.value);
          if (!dest || !allowed(dest.id, 'link')) throw Error('Choose an available destination.');
          try {await store.link(ref, dest.id, time);}
          catch(error){
            if(draft)throw Error('VK-'+dest.id+' was saved. Check the recording and retry the link. '+error.message);
            throw error;
          }
          status.textContent = 'Attached to VK-' + dest.id + '.';
        });
        item.append(link);
      }
      const origin = db.tasks.find((t) => t.id === id)?.importRef;
      if (origin?.origin === 'github' && allowed(id, 'export')) {
        const panel = document.createElement('details');
        panel.className = 'project-guide';
        panel.innerHTML = `<summary>Prepare GitHub update ${I('ChevronDown')}</summary><div class="stack" data-preview></div>`;
        const preview = panel.querySelector('[data-preview]');
        const recipient = () => {
          const src = db.tasks.find(t => t.id===id)?.importRef;
          if(!allowed(id,'export')||src?.origin!=='github'||src.repo!==origin.repo||src.externalId!==origin.externalId)
            throw Error('Reopen this task to check the destination.');
          return 'https://github.com/'+src.repo+'/issues/'+src.externalId;
        };
        let version=0;
        panel.ontoggle=async()=>{
          const token=++version;
          preview.replaceChildren();
          if(!panel.open)return;
          try{
            const destination=recipient();
            const seconds=item.querySelector('video')?.currentTime ?? ref.guide?.start ?? 0;
            const metadata = await store.access(ref, 'seek');
            // Older team servers return only an acknowledgement.
            const video = metadata?.type ? metadata : await store.access(ref, 'export');
            if(token!==version||!panel.isConnected||!panel.open)return;
            if(recipient()!==destination)throw Error('Check the destination again.');
            const base='demo-'+ref.id.slice(0,8);
            const movie=base+'.'+video.type.split('/')[1];
            const when=new Date(seconds*1000).toISOString().slice(11,19);
            preview.innerHTML='<p class="delivery-copy"></p><label class="field">Issue comment<textarea readonly rows="4"></textarea></label><div class="wrap"></div><small>Check the files before attaching them to the issue. Nothing has been sent.</small>';
            preview.querySelector('p').textContent=destination;
            const copy=preview.querySelector('textarea');
            copy.value='Watch '+movie+' at '+when+'.';
            copy.onfocus=()=>copy.select();
            const add=(name,make,action)=>{
              const button=document.createElement('button');
              button.type='button';
              button.className='border';
              button.textContent='Download '+name;
              button.onclick=safe(async()=>{
                const fresh=await store.access(ref,action);
                if(token!==version||!panel.open||!panel.isConnected||recipient()!==destination)return;
                download(make(fresh),name);
              });
              preview.querySelector('.wrap').append(button);
            };
            add(movie,file=>file,'export');
            if(ref.guide){
              const text=guideCopy({...ref.guide,steps:ref.guide.steps.map(step=>({...step,note:''}))});
              if(hasLocalPath(text)){
                const warning=document.createElement('small');
                warning.textContent='Check the guide for local paths before sharing it. Only the video is available here.';
                preview.append(warning);
              }else{
                const guide=base+'.txt';
                copy.value+=' Follow the steps in '+guide+'.';
                const label=document.createElement('label');
                label.className='field';
                label.innerHTML='Guide without notes<textarea readonly rows="6"></textarea>';
                label.querySelector('textarea').value=text;
                preview.querySelector('.wrap').before(label);
                add(guide,()=>new Blob([text],{type:'text/plain;charset=utf-8'}),'seek');
              }
            }
          }catch(error){
            if(token===version)preview.textContent=error.message;
          }
        };
        item.append(panel);
      }
      if (ref.guide) offerTask(item, () => guideCopy(ref.guide), id);
      list.append(item);
    }
    section.querySelector('[data-capacity]').textContent =
      Math.floor((await store.capacity()) / 1048576) +
      (personal ? ' MB available on this device.' : ' MB available for team recordings.');
  }
  try {
    store = personal ? await openRecordingStore(board, allowed) : teamStore(board, allowed);
    if (!root.isConnected) {
      store.close();
      return;
    }
    const attach = safe(async () => {
      const el = input;
      if (!el.files.length) return;
      const files = [...el.files];
      const video = files.find((f) => f.type.startsWith('video/'));
      const guide = files.find((f) => f.name === 'guide.json');
      if (!video || files.length !== (guide ? 2 : 1) || guide?.size > 1048576)
        throw Error('Choose one video and optionally its guide.json file.');
      let chapters;
      if (guide) {
        try {
          chapters = JSON.parse(await guide.text());
        } catch {
          throw Error('Choose the guide.json saved with this video.');
        }
      }
      await store.save(id, video, undefined, chapters);
      await refresh();
      el.value = '';
      status.textContent = 'Video attached.';
    });
    if (personal) input.onchange = attach;
    else
      save.onclick = async (event) => {
        input.disabled = true;
        try {
          await attach(event);
        } finally {
          input.disabled = false;
          save.disabled = !input.files.length;
        }
      };
    backup.onclick = safe(async () =>
      download(
        await store.backup(db.tasks.filter((t) => allowed(t.id, 'export')).map((t) => t.id)),
        'recordings.vkclips'
      )
    );
    restore.onchange = safe(async (el) => {
      if (!el.files.length) return;
      await store.restore(el.files[0]);
      await refresh();
      status.textContent = 'Recording links restored.';
    });
    await refresh();
    input.disabled = !personal && cannotEditBoard();
    if (personal) {
      backup.disabled = false;
      restore.disabled = false;
    }
  } catch {
    section.textContent = personal
      ? 'Could not open local recordings. Check browser storage and try again.'
      : 'Could not open team recordings. Check your connection and reopen the task.';
  }
}
