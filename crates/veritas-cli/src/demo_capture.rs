//! Record a fixed action using the bundled Personal Board with disposable data.
mod encoder;

use std::{ffi::OsString, time::Duration};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::{
    runtime::Builder,
    signal::unix::{SignalKind, signal},
};

use crate::rehearse::browser::Browser;

const USAGE: &str = "Usage: vk demo-capture review|skills light|dark";
const INTERRUPTED: &str = "Recording stopped before a clip was saved.";
const PREPARE: &str = "Could not open the fixed demo workspace.";
const RESULT: &str = "The demo did not reach its expected result.";
const PRIVACY: &str = "The demo opened a private field or extra page.";

#[derive(Clone, Copy)]
enum Scene {
    Review,
    Skills,
}

impl Scene {
    fn title(self) -> &'static str {
        match self {
            Self::Review => "Send the example task to review.",
            Self::Skills => "Open Skills in the Library.",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Review => "Send to review",
            Self::Skills => "Skills",
        }
    }

    fn outcome(self) -> &'static str {
        match self {
            Self::Review => "In review",
            Self::Skills => "New skill",
        }
    }
}

pub(crate) fn run(args: &[OsString]) -> Result<(), String> {
    let [scene, theme] = args else {
        return Err(USAGE.into());
    };
    let scene = match scene.to_str() {
        Some("review") => Scene::Review,
        Some("skills") => Scene::Skills,
        _ => return Err(USAGE.into()),
    };
    let dark = match theme.to_str() {
        Some("dark") => true,
        Some("light") => false,
        _ => return Err(USAGE.into()),
    };
    let runtime = Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| INTERRUPTED)?;
    let receipt = runtime.block_on(async {
        let mut term = signal(SignalKind::terminate()).map_err(|_| INTERRUPTED)?;
        let mut interrupt = signal(SignalKind::interrupt()).map_err(|_| INTERRUPTED)?;
        tokio::select! {
            result = tokio::time::timeout(Duration::from_secs(35), capture(scene, dark)) => {
                result.map_err(|_| INTERRUPTED)?
            }
            _ = term.recv() => Err(INTERRUPTED.into()),
            _ = interrupt.recv() => Err(INTERRUPTED.into()),
        }
    })?;
    println!("{receipt}");
    Ok(())
}

async fn capture(scene: Scene, dark: bool) -> Result<Value, String> {
    // Use a fresh browser for each pass. The recorded result cannot inherit
    // data or a completed action from the rehearsal.
    exercise(scene, dark, false).await?;
    let [before, after] = exercise(scene, dark, true)
        .await?
        .try_into()
        .map_err(|_| INTERRUPTED)?;
    let video = encoder::encode(&before, &after).await?;
    Ok(json!({
        "data": STANDARD.encode(&video),
        "type":"video/mp4",
        "guide":{
            "version":1,
            "video":format!("{:x}", Sha256::digest(&video)),
            "title":scene.title(),
            "audience":"Project members",
            "steps":[{
                "time":0,
                "title":scene.label(),
                "action":scene.title(),
                "outcome":scene.outcome(),
                "note":""
            }]
        }
    }))
}

async fn exercise(scene: Scene, dark: bool, recording: bool) -> Result<Vec<Vec<u8>>, String> {
    let mut browser = Browser::open_demo(dark).await?;
    prepare(&mut browser, scene).await?;
    let label = scene.label();
    let caption = scene.title();
    if !check(&mut browser, "focus", label).await? {
        return Err(PREPARE.into());
    }
    paint(&mut browser, label, caption).await?;
    let mut frames = Vec::with_capacity(2);
    if recording {
        frames.push(browser.capture_demo().await?);
    }
    if !check(&mut browser, "activate", label).await? {
        return Err(PREPARE.into());
    }
    wait(&mut browser, "result", scene.outcome(), RESULT).await?;
    paint(&mut browser, scene.outcome(), caption).await?;
    if recording {
        frames.push(browser.capture_demo().await?);
    }
    Ok(frames)
}

async fn prepare(browser: &mut Browser, scene: Scene) -> Result<(), String> {
    wait(browser, "selector", "header", PREPARE).await?;
    match scene {
        Scene::Review => {
            if !check(browser, "click-selector", "header [data-a=new]").await? {
                return Err(PREPARE.into());
            }
            wait(browser, "selector", ".screen [name=title]", PREPARE).await?;
            if !check(browser, "task-title", ".screen [name=title]").await?
                || !check(browser, "task-column", ".screen select[name=column]").await?
                || !check(browser, "click-selector", ".screen .primary").await?
            {
                return Err(PREPARE.into());
            }
            wait(browser, "button", "Task actions", PREPARE).await
        }
        Scene::Skills => {
            let _ = check(browser, "click-selector", "header [data-a=menu]").await?;
            wait(browser, "button", "Library", PREPARE).await?;
            if !check(browser, "click", "Library").await? {
                return Err(PREPARE.into());
            }
            wait(browser, "button", "Skills", PREPARE).await
        }
    }
}

async fn wait(
    browser: &mut Browser,
    action: &str,
    name: &str,
    message: &str,
) -> Result<(), String> {
    for _ in 0..50 {
        if check(browser, action, name).await? {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(60)).await;
    }
    Err(message.into())
}

async fn check(browser: &mut Browser, action: &str, name: &str) -> Result<bool, String> {
    operation(browser, action, name, "").await
}

async fn paint(browser: &mut Browser, name: &str, caption: &str) -> Result<(), String> {
    if !operation(browser, "paint", name, caption).await? {
        return Err(PREPARE.into());
    }
    Ok(())
}

async fn operation(
    browser: &mut Browser,
    action: &str,
    name: &str,
    caption: &str,
) -> Result<bool, String> {
    let value = browser
        .evaluate_demo(&format!(
            "({PAGE})({}, {}, {})",
            json!(action),
            json!(name),
            json!(caption),
        ))
        .await?;
    if value == "private" {
        return Err(PRIVACY.into());
    }
    Ok(value == true)
}

const PAGE: &str = r##"function (action, name, caption) {
    const visible = el => el.checkVisibility({visibilityProperty:true, opacityProperty:true})
        && el.getClientRects().length > 0 && !el.closest('[inert], [aria-hidden=true]');
    const visibleAll = (selector, root = document) =>
        [...root.querySelectorAll(selector)].filter(visible);
    const label = el => (el.getAttribute('aria-label') || el.innerText || '').trim().replace(/\s+/g, ' ');
    const dialogs = visibleAll('dialog:modal');
    if (dialogs.length > 1 ||
        visibleAll('iframe, input[type=password], [autocomplete=one-time-code], [data-private]').length)
        return 'private';
    const scope = dialogs[0] || document.body;
    const buttons = () => visibleAll('button, [role=button]', scope).filter(el => label(el) === name);
    const result = () => [
        ...visibleAll('*', scope).filter(el => !el.matches('select, option')
            && label(el) === name && ![...el.children].some(child => visible(child) && label(child) === name)),
        ...visibleAll('select[aria-label=Status]', scope).filter(el => el.selectedOptions[0]?.label === name),
    ];
    if (action === 'selector') return visibleAll(name).length === 1;
    if (action === 'button') return buttons().length === 1;
    if (action === 'result') return result().length > 0;
    if (action === 'task-title') {
        const fields = visibleAll(name);
        if (fields.length !== 1 || fields[0].type !== 'text') return false;
        const field = fields[0];
        field.value = 'Check launch pricing';
        field.dispatchEvent(new Event('input', {bubbles:true}));
        return true;
    }
    if (action === 'task-column') {
        const fields = visibleAll(name);
        if (fields.length !== 1 || fields[0].options[1]?.label !== 'In progress') return false;
        fields[0].value = '1';
        fields[0].dispatchEvent(new Event('change', {bubbles:true}));
        return true;
    }
    if (action === 'focus' || action === 'activate') {
        const found = buttons();
        if (found.length !== 1 || found[0].matches(':disabled,[aria-disabled=true]')) return false;
        const target = found[0];
        if (action === 'focus') {
            target.scrollIntoView({block:'center', inline:'nearest'});
            target.focus({preventScroll:true});
            return document.activeElement === target;
        }
        const area = target.getBoundingClientRect();
        const hit = document.elementFromPoint(area.x + area.width / 2, area.y + area.height / 2);
        if (document.activeElement !== target || !target.contains(hit)) return false;
        target.click();
        return true;
    }
    if (action === 'click' || action === 'click-selector') {
        const found = action === 'click' ? buttons() : visibleAll(name, scope);
        if (found.length !== 1 || found[0].matches(':disabled,[aria-disabled=true]')) return false;
        found[0].click();
        return true;
    }
    if (action !== 'paint') return false;
    const matches = buttons();
    const subject = (matches.length === 1 ? matches : result())[0];
    if (!subject) return false;
    subject.scrollIntoView({block:'center', inline:'nearest'});
    const area = subject.getBoundingClientRect();
    document.getElementById('veritas-fixed-demo-caption')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'veritas-fixed-demo-caption';
    overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    const text = document.createElement('div');
    text.textContent = caption;
    text.style.cssText = 'position:absolute;left:50%;transform:translateX(-50%);padding:10px 16px;' +
        'border-radius:8px;background:#191b21;color:#fff;font:16px/1.4 system-ui;white-space:nowrap';
    if (area.bottom < innerHeight - 90) text.style.bottom = '24px';
    else text.style.top = '24px';
    const outline = document.createElement('div');
    outline.style.cssText = 'position:absolute;box-sizing:border-box;border:2px solid #5368f5;border-radius:5px';
    Object.assign(outline.style, {
        left: (area.left - 3) + 'px', top: (area.top - 3) + 'px',
        width: (area.width + 6) + 'px', height: (area.height + 6) + 'px'
    });
    overlay.append(outline, text);
    (dialogs[0] || document.documentElement).append(overlay);
    return true;
}"##;
