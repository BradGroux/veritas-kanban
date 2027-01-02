use std::{
    collections::BTreeMap,
    env, fs,
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};

use super::{DESTINATION, PRIVACY};

const CHROME: &str =
    "Could not start local Chrome. Set VERITAS_CHROME to its absolute executable path.";
const OFFLINE: &str = "Could not inspect the offline test page.";
const INSPECT: &str = include_str!("inspect.js");
pub(crate) const DEMO_ORIGIN: &str = "http://127.0.0.1:7831";
const DEMO_ENTRY: &str = "http://127.0.0.1:7831/?personal";
const DEMO_CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const STUDIO_CSP: &str = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self' blob:; connect-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

struct Chrome {
    child: Child,
    profile: tempfile::TempDir,
    _closed_proxy: TcpListener,
}

impl Drop for Chrome {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn executable() -> Result<PathBuf, String> {
    if let Some(path) = env::var_os("VERITAS_CHROME").map(PathBuf::from) {
        if path.is_absolute() && path.is_file() {
            return Ok(path);
        }
        return Err(CHROME.into());
    }
    [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
    ]
    .into_iter()
    .map(Path::new)
    .find(|path| path.is_file())
    .map(Path::to_owned)
    .ok_or_else(|| CHROME.into())
}

impl Chrome {
    async fn launch(headless: bool) -> Result<(Self, String), String> {
        let profile = tempfile::tempdir().map_err(|_| CHROME)?;
        // Holding a listening socket with no handler makes every proxy request
        // fail closed. DevTools only connects to the browser's separate port.
        let sink = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| CHROME)?;
        let proxy = format!(
            "--proxy-server=http://{}",
            sink.local_addr().map_err(|_| CHROME)?
        );
        let path = profile.path().to_str().ok_or(CHROME)?;
        let mut command = Command::new(executable()?);
        command.arg(if headless {
            "--headless=new"
        } else {
            "--no-startup-window"
        });
        command
            .args([
                "--disable-gpu",
                "--disable-background-networking",
                "--disable-component-update",
                "--disable-sync",
                "--disable-extensions",
                "--no-first-run",
                "--no-default-browser-check",
                "--remote-debugging-port=0",
                "--remote-debugging-address=127.0.0.1",
                "--host-resolver-rules=MAP * ~NOTFOUND",
                "--proxy-bypass-list=<-loopback>",
                "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
                "--disable-crash-reporter",
                "--disable-dev-shm-usage",
            ])
            .arg(proxy)
            .arg(format!("--user-data-dir={path}"));
        if headless {
            command.arg("about:blank");
        }
        let child = command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| CHROME)?;
        let mut chrome = Self {
            child,
            profile,
            _closed_proxy: sink,
        };
        let started = Instant::now();
        loop {
            if let Ok(debug) = fs::read_to_string(chrome.profile.path().join("DevToolsActivePort"))
            {
                let mut rows = debug.lines();
                if let Some((port, path)) = rows.next().zip(rows.next())
                    && let Ok(port) = port.parse::<u16>()
                    && port != 0
                    && path
                        .strip_prefix("/devtools/browser/")
                        .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
                {
                    return Ok((chrome, format!("ws://127.0.0.1:{port}{path}")));
                }
            }
            // A first start on a busy computer can take more than five seconds.
            if started.elapsed() > Duration::from_secs(20)
                || chrome.child.try_wait().map_err(|_| CHROME)?.is_some()
            {
                return Err(CHROME.into());
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    }
}

enum Fixture {
    Single(Option<String>),
    Demo,
    Planner,
    Studio(Option<BTreeMap<String, Vec<u8>>>),
}

pub(crate) struct Browser {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
    next: u64,
    session: String,
    target_url: String,
    fixture: Fixture,
    context: Option<i64>,
    blocked: bool,
    closed: bool,
    _chrome: Chrome,
}

impl Browser {
    pub(super) async fn open(site: &str, snapshot: &str) -> Result<Self, String> {
        Self::open_fixture(
            format!("{site}/"),
            Fixture::Single(Some(STANDARD.encode(snapshot))),
            None,
        )
        .await
    }

    pub(crate) async fn open_demo(dark: bool) -> Result<Self, String> {
        Self::open_fixture(DEMO_ENTRY.into(), Fixture::Demo, Some((1180, 820, dark))).await
    }

    pub(crate) async fn open_planner() -> Result<Self, String> {
        Self::open_fixture(
            DEMO_ENTRY.into(),
            Fixture::Planner,
            Some((1280, 800, false)),
        )
        .await
    }

    pub(crate) fn planner_closed(&mut self) -> bool {
        self.closed
            || self
                ._chrome
                .child
                .try_wait()
                .is_ok_and(|exit| exit.is_some())
    }

    pub(crate) async fn open_studio(
        entry: &str,
        files: Option<&BTreeMap<String, Vec<u8>>>,
        width: u32,
        height: u32,
        dark: bool,
    ) -> Result<Self, String> {
        let entry_url = if let Some(files) = files {
            let total = files.values().map(Vec::len).sum::<usize>();
            if files.is_empty()
                || files.len() > 100
                || total > 20 * 1024 * 1024
                || !entry.ends_with(".html")
                || !files.contains_key(entry)
                || files.keys().any(|name| !studio_file(name))
            {
                return Err(DESTINATION.into());
            }
            format!("{DEMO_ORIGIN}/{entry}")
        } else {
            DEMO_ENTRY.to_owned()
        };
        Self::open_fixture(
            entry_url,
            Fixture::Studio(files.cloned()),
            Some((width, height, dark)),
        )
        .await
    }

    async fn open_fixture(
        target_url: String,
        fixture: Fixture,
        display: Option<(u32, u32, bool)>,
    ) -> Result<Self, String> {
        let (chrome, socket) = Chrome::launch(!matches!(fixture, Fixture::Planner)).await?;
        let (socket, _) = connect_async(socket).await.map_err(|_| CHROME)?;
        let mut browser = Self {
            socket,
            next: 0,
            session: String::new(),
            target_url,
            fixture,
            context: None,
            blocked: false,
            closed: false,
            _chrome: chrome,
        };
        let isolated = browser
            .command(
                "Target.createBrowserContext",
                json!({"disposeOnDetach":true}),
                false,
            )
            .await?;
        let context = isolated["browserContextId"].as_str().ok_or(OFFLINE)?;
        browser
            .command(
                "Browser.setDownloadBehavior",
                json!({"behavior":"deny","browserContextId":context,"eventsEnabled":true}),
                false,
            )
            .await?;
        let mut destination = json!({"url":"about:blank","browserContextId":context});
        if matches!(browser.fixture, Fixture::Planner) {
            destination["newWindow"] = json!(true);
        }
        let created = browser
            .command("Target.createTarget", destination, false)
            .await?;
        let target = created["targetId"].as_str().ok_or(OFFLINE)?;
        let attached = browser
            .command(
                "Target.attachToTarget",
                json!({"targetId":target,"flatten":true}),
                false,
            )
            .await?;
        browser.session = attached["sessionId"].as_str().ok_or(OFFLINE)?.to_owned();
        for method in ["Page.enable", "Network.enable", "Log.enable"] {
            browser.command(method, json!({}), true).await?;
        }
        browser
            .command(
                "Page.setInterceptFileChooserDialog",
                json!({"enabled":true}),
                true,
            )
            .await?;
        browser
            .command("ServiceWorker.disable", json!({}), true)
            .await?;
        browser
            .command(
                "Network.emulateNetworkConditions",
                json!({"offline":true,"latency":0,"downloadThroughput":0,"uploadThroughput":0}),
                true,
            )
            .await?;
        browser
            .command(
                "Fetch.enable",
                json!({"patterns":[{"urlPattern":"*","requestStage":"Request"}]}),
                true,
            )
            .await?;
        if let Some((width, height, dark)) = display {
            if matches!(
                browser.fixture,
                Fixture::Demo | Fixture::Planner | Fixture::Studio(None)
            ) {
                // The packaged sample stays on its established offline fallback
                // even if the build also embeds the optional WASM binding.
                browser
                    .command(
                        "Page.addScriptToEvaluateOnNewDocument",
                        json!({"source":"Object.defineProperty(globalThis, 'WebAssembly', {value:undefined});"}),
                        true,
                    )
                    .await?;
            }
            browser
                .command(
                    "Emulation.setDeviceMetricsOverride",
                    json!({"width":width,"height":height,"deviceScaleFactor":1,"mobile":false}),
                    true,
                )
                .await?;
            browser
                .command(
                    "Emulation.setEmulatedMedia",
                    json!({"features":[
                        {"name":"prefers-color-scheme","value":if dark { "dark" } else { "light" }},
                        {"name":"prefers-reduced-motion","value":"reduce"},
                    ]}),
                    true,
                )
                .await?;
        }
        // The app writes its current screen after the #. Everything before it must match.
        let location = browser.target_url.clone();
        let nav = browser
            .command("Page.navigate", json!({"url":location}), true)
            .await?;
        if nav.get("errorText").is_some() {
            return Err(DESTINATION.into());
        }
        let frame = nav["frameId"].as_str().ok_or(OFFLINE)?;
        for _ in 0..40 {
            let probe = browser
                .command(
                    "Runtime.evaluate",
                    json!({
                        "expression":"[location.href.split('#')[0], document.readyState]","returnByValue":true
                    }),
                    true,
                )
                .await?;
            let value = &probe["result"]["value"];
            if browser.blocked {
                return Err(DESTINATION.into());
            }
            if value[0] == location && value[1] == "complete" {
                let world = browser
                    .command(
                        "Page.createIsolatedWorld",
                        json!({"frameId":frame,"worldName":"veritas-fixture"}),
                        true,
                    )
                    .await?;
                browser.context = world["executionContextId"].as_i64();
                if browser.context.is_none() {
                    return Err(OFFLINE.into());
                }
                return Ok(browser);
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        Err(DESTINATION.into())
    }

    async fn send(&mut self, method: &str, params: Value, session: bool) -> Result<u64, String> {
        self.next += 1;
        let mut wire = json!({"id":self.next,"method":method,"params":params});
        if session {
            wire["sessionId"] = json!(self.session);
        }
        self.socket
            .send(Message::Text(wire.to_string().into()))
            .await
            .map_err(|_| OFFLINE)?;
        Ok(self.next)
    }

    async fn command(
        &mut self,
        method: &str,
        params: Value,
        session: bool,
    ) -> Result<Value, String> {
        let id = self.send(method, params, session).await?;
        while let Some(message) = self.socket.next().await {
            let message = message.map_err(|_| OFFLINE)?;
            if let Message::Text(text) = message {
                let value: Value = serde_json::from_str(&text).map_err(|_| OFFLINE)?;
                if value["id"] == id {
                    if value.get("error").is_some() {
                        #[cfg(test)]
                        eprintln!("CDP {method}: {}", value["error"]);
                        return Err(OFFLINE.into());
                    }
                    return Ok(value["result"].clone());
                }
                self.event(&value).await?;
            }
        }
        self.closed = true;
        Err(OFFLINE.into())
    }

    async fn event(&mut self, event: &Value) -> Result<(), String> {
        let params = &event["params"];
        match event["method"].as_str().unwrap_or("") {
            "Target.detachedFromTarget" if params["sessionId"] == self.session => {
                self.closed = true;
            }
            "Inspector.detached" if event["sessionId"] == self.session => self.closed = true,
            "Fetch.requestPaused" => {
                let id = &params["requestId"];
                if let Some((body, mime, policy)) = self.fixture_response(params) {
                    self.send("Fetch.fulfillRequest",json!({"requestId":id,"responseCode":200,"body":body,
                        "responseHeaders":[{"name":"Content-Type","value":mime},
                            {"name":"Content-Security-Policy","value":policy},{"name":"Referrer-Policy","value":"no-referrer"},
                            {"name":"Permissions-Policy","value":"microphone=(), camera=(), geolocation=(), clipboard-read=(), clipboard-write=()"}]
                    }),true).await?;
                } else {
                    // Chrome may request the optional site icon on a fictional page.
                    // It still gets no response and never leaves the browser.
                    if !matches!(self.fixture, Fixture::Studio(_))
                        || params["request"]["url"] != format!("{DEMO_ORIGIN}/favicon.ico")
                    {
                        self.blocked = true;
                    }
                    self.send(
                        "Fetch.failRequest",
                        json!({"requestId":id,"errorReason":"BlockedByClient"}),
                        true,
                    )
                    .await?;
                }
            }
            "Page.javascriptDialogOpening" => {
                self.blocked = true;
                self.send("Page.handleJavaScriptDialog", json!({"accept":false}), true)
                    .await?;
            }
            "Page.windowOpen"
            | "Page.fileChooserOpened"
            | "Network.webSocketCreated"
            | "Browser.downloadWillBegin"
            | "Page.downloadWillBegin" => self.blocked = true,
            "Log.entryAdded" if params["entry"]["source"] == "security" => self.blocked = true,
            "Page.frameRequestedNavigation" if params["url"] != self.target_url => {
                let allowed = matches!(&self.fixture, Fixture::Studio(Some(files))
                    if params["url"].as_str().and_then(studio_path)
                        .is_some_and(|name| name.ends_with(".html") && files.contains_key(name)));
                if !allowed {
                    self.blocked = true;
                }
            }
            "Page.frameAttached" if matches!(self.fixture, Fixture::Studio(_)) => {
                self.blocked = true;
            }
            _ => {}
        }
        Ok(())
    }

    fn fixture_response(&mut self, params: &Value) -> Option<(String, &'static str, &'static str)> {
        if params["request"]["method"] != "GET" {
            return None;
        }
        let url = params["request"]["url"].as_str()?;
        match &mut self.fixture {
            Fixture::Single(snapshot)
                if url == self.target_url && params["resourceType"] == "Document" =>
            {
                Some((snapshot.take()?, "text/html; charset=utf-8", CSP))
            }
            Fixture::Single(_) => None,
            Fixture::Demo | Fixture::Planner | Fixture::Studio(None)
                if url == DEMO_ENTRY && params["resourceType"] == "Document" =>
            {
                let (_, bytes) = veritas_api::demo_asset("/")?;
                let html = std::str::from_utf8(bytes).ok()?.replacen(
                    "<html lang=",
                    "<html data-personal-offline lang=",
                    1,
                );
                Some((STANDARD.encode(html), "text/html; charset=utf-8", DEMO_CSP))
            }
            Fixture::Demo | Fixture::Planner | Fixture::Studio(None)
                if params["resourceType"] != "Document" =>
            {
                let path = url.strip_prefix(DEMO_ORIGIN)?.strip_prefix('/')?;
                let (mime, bytes) = veritas_api::demo_asset(&format!("/{path}"))?;
                Some((STANDARD.encode(bytes), mime, DEMO_CSP))
            }
            Fixture::Demo | Fixture::Planner | Fixture::Studio(None) => None,
            Fixture::Studio(Some(files)) => {
                let name = studio_path(url)?;
                if params["resourceType"] == "Document" && !name.ends_with(".html") {
                    return None;
                }
                Some((
                    STANDARD.encode(files.get(name)?),
                    studio_mime(name)?,
                    STUDIO_CSP,
                ))
            }
        }
    }

    pub(crate) async fn studio_evaluate(&mut self, expression: &str) -> Result<Value, String> {
        self.require_studio()?;
        let tree = self.command("Page.getFrameTree", json!({}), true).await?;
        let frame = tree["frameTree"]["frame"]["id"].as_str().ok_or(OFFLINE)?;
        let world = self
            .command(
                "Page.createIsolatedWorld",
                json!({"frameId":frame,"worldName":"veritas-studio"}),
                true,
            )
            .await?;
        let id = world["executionContextId"].as_i64().ok_or(OFFLINE)?;
        let response = self
            .command(
                "Runtime.evaluate",
                json!({"expression":expression,"returnByValue":true,"contextId":id}),
                true,
            )
            .await?;
        self.require_studio()?;
        if response.get("exceptionDetails").is_some() {
            #[cfg(test)]
            eprintln!("Studio evaluation: {}", response["exceptionDetails"]);
            return Err(OFFLINE.into());
        }
        Ok(response["result"]["value"].clone())
    }

    pub(crate) async fn studio_pointer(&mut self, x: f64, y: f64) -> Result<(), String> {
        self.require_studio()?;
        self.command(
            "Input.dispatchMouseEvent",
            json!({"type":"mouseMoved","x":x,"y":y}),
            true,
        )
        .await?;
        self.require_studio()
    }

    fn require_studio(&self) -> Result<(), String> {
        if !matches!(self.fixture, Fixture::Studio(_)) || self.blocked {
            return Err(DESTINATION.into());
        }
        Ok(())
    }

    pub(crate) async fn evaluate_demo(&mut self, expression: &str) -> Result<Value, String> {
        if !matches!(self.fixture, Fixture::Demo | Fixture::Planner) || self.blocked || self.closed
        {
            return Err(DESTINATION.into());
        }
        let mut arguments = json!({"expression":expression,"returnByValue":true});
        if matches!(self.fixture, Fixture::Demo) {
            arguments["contextId"] = json!(self.context);
        }
        let result = self.command("Runtime.evaluate", arguments, true).await?;
        if self.blocked || self.closed || result.get("exceptionDetails").is_some() {
            return Err(OFFLINE.into());
        }
        Ok(result["result"]["value"].clone())
    }

    pub(crate) async fn capture_demo(&mut self) -> Result<Vec<u8>, String> {
        if !matches!(self.fixture, Fixture::Demo | Fixture::Studio(_)) || self.blocked {
            return Err(DESTINATION.into());
        }
        let result = self
            .command(
                "Page.captureScreenshot",
                json!({"format":"jpeg","quality":82,"captureBeyondViewport":false}),
                true,
            )
            .await?;
        if self.blocked {
            return Err(DESTINATION.into());
        }
        let data = result["data"]
            .as_str()
            .filter(|text| text.len() < 2_000_000)
            .ok_or(OFFLINE)?;
        STANDARD.decode(data).map_err(|_| OFFLINE.into())
    }

    async fn scan(
        &mut self,
        control: &str,
        expected: &str,
        position: bool,
        approved: Option<&Value>,
    ) -> Result<Value, String> {
        let args: Vec<_> = [
            json!(self.target_url),
            json!(control),
            json!(expected),
            json!(position),
            json!(approved),
        ]
        .into_iter()
        .map(|value| json!({"value":value}))
        .collect();
        let inspected = self
            .command(
                "Runtime.callFunctionOn",
                json!({
                    "functionDeclaration":INSPECT,"executionContextId":self.context.ok_or(OFFLINE)?,
                    "arguments":args,"returnByValue":true
                }),
                true,
            )
            .await?;
        if inspected.get("exceptionDetails").is_some() {
            return Err(OFFLINE.into());
        }
        let shape = inspected["result"]["value"].clone();
        if self.blocked || shape["blocked"] == true {
            return Err(DESTINATION.into());
        }
        if shape["private"] == true {
            return Err(PRIVACY.into());
        }
        if shape["ambiguous"] == true {
            return Err("Close the extra dialog and rehearse again.".into());
        }
        Ok(shape)
    }

    pub(super) async fn inspect(&mut self, control: &str, expected: &str) -> Result<Value, String> {
        self.scan(control, expected, false, None).await
    }

    pub(super) async fn prepare(&mut self, control: &str, expected: &str) -> Result<Value, String> {
        let shape = self.scan(control, expected, true, None).await?;
        if shape["expected"] != 0
            || shape["position"]["x"].as_f64().is_none()
            || shape["position"]["y"].as_f64().is_none()
        {
            return Err("Choose one visible button.".into());
        }
        Ok(shape["position"].clone())
    }

    pub(super) async fn click(
        &mut self,
        at: &Value,
        control: &str,
        expected: &str,
    ) -> Result<(), String> {
        // Check and activate the same live element in one browser operation.
        // A changed target or newly visible result leaves the receipt pending.
        if self.scan(control, expected, true, Some(at)).await?["clicked"] != true {
            return Err(DESTINATION.into());
        }
        for _ in 0..30 {
            let check = self.inspect(control, expected).await?;
            if check["expected"] == 1 {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        Err("Check the destination receipt.".into())
    }
}

fn studio_path(url: &str) -> Option<&str> {
    let name = url.strip_prefix(DEMO_ORIGIN)?.strip_prefix('/')?;
    let name = name.split(['?', '#']).next()?;
    studio_file(name).then_some(name)
}

fn studio_file(name: &str) -> bool {
    name.as_bytes()
        .first()
        .is_some_and(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
        && studio_mime(name).is_some()
}

fn studio_mime(name: &str) -> Option<&'static str> {
    match name.rsplit_once('.')?.1 {
        "html" => Some("text/html; charset=utf-8"),
        "js" => Some("text/javascript; charset=utf-8"),
        "css" => Some("text/css; charset=utf-8"),
        "svg" => Some("image/svg+xml"),
        "png" => Some("image/png"),
        "woff2" => Some("font/woff2"),
        _ => None,
    }
}
