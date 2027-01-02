// Bundle the same public files and offline shell revision as standalone/server.js.
use sha2::{Digest, Sha256};
use std::{env, fs, path::PathBuf};

fn main() {
    // Cargo runs this script in the current package, even when another checkout built it.
    let root = PathBuf::from("../../standalone");
    let public = root.join("public");
    let worker = root.join("personal-worker.js");
    println!("cargo:rerun-if-changed={}", public.display());
    println!("cargo:rerun-if-changed={}", worker.display());
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let source = fs::read_to_string(worker).unwrap();
    let offline_retry = offline_retry_assets(&public, &out);
    chat_work_asset(&public, &out);
    handoff_asset(&public, &out);
    let pi_overlays = pi_assets(&public, &out);
    let personal_overlays = personal_assets(&public, &out);
    let library_overlays = library_assets(&public, &out, &personal_overlays);
    accessibility_asset(&out);
    let personal = !personal_overlays.is_empty();
    let mut digest = Sha256::new();
    digest.update(&source);
    let personal_index = fs::read_to_string(public.join("index.html"))
        .unwrap()
        .replace("href=\"style.css\"", "href=\"/style.css\"")
        .replace("href=\"favicon.png\"", "href=\"/favicon.png\"")
        .replace("<script src=\"", "<script src=\"/");
    fs::write(out.join("personal-index.html"), &personal_index).unwrap();
    digest.update(&personal_index);
    let personal_worker = scoped_personal_worker(&source);
    digest.update(&personal_worker);
    let mut names = Vec::new();
    for item in fs::read_dir(&public).unwrap() {
        let file = item.unwrap();
        if !file.file_type().unwrap().is_file() {
            continue;
        }
        let Ok(name) = file.file_name().into_string() else {
            continue;
        };
        if let Some((stem, "css" | "png" | "js" | "html")) = name.split_once('.')
            && !stem.is_empty()
            && stem
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        {
            names.push(name);
        }
    }
    names.sort();
    let mut assets = Vec::new();
    let mut code = String::from("match path {\n");
    digest.update("index.html");
    digest.update(fs::read(public.join("index.html")).unwrap());
    for name in names {
        let path = if matches!(name.as_str(), "chat.js" | "drawer.js")
            || offline_retry.contains(&name.as_str())
            || pi_overlays.contains(&name)
            || personal_overlays.contains(&name)
            || library_overlays.contains(&name)
        {
            out.join(&name)
        } else {
            public.join(&name)
        };
        let mime = match name.split_once('.').unwrap().1 {
            "html" => "text/html",
            "css" => "text/css",
            "png" => "image/png",
            "js" => "text/javascript",
            _ => unreachable!(),
        };
        if mime != "text/html" {
            assets.push(format!("/{name}"));
            digest.update(&name);
            digest.update(fs::read(&path).unwrap());
        }
        let asset = if path.starts_with(&out) {
            format!(r#"concat!(env!("OUT_DIR"), "/{name}")"#)
        } else {
            format!(r#"concat!(env!("CARGO_MANIFEST_DIR"), "/../../standalone/public/{name}")"#)
        };
        code.push_str(&format!(
            "{:?} => Some(({mime:?},include_bytes!({asset}))),\n",
            format!("/{name}")
        ));
    }
    if personal {
        for (name, mime) in [
            ("personal-core.js", "text/javascript"),
            ("personal-core.wasm", "application/wasm"),
        ] {
            let path = out.join(name);
            assets.push(format!("/{name}"));
            digest.update(name);
            digest.update(fs::read(&path).unwrap());
            code.push_str(&format!(
                "{:?} => Some(({mime:?},include_bytes!(concat!(env!(\"OUT_DIR\"), \"/{name}\")))),\n",
                format!("/{name}")
            ));
        }
    }
    fs::write(
        out.join("personal-enabled"),
        if personal { "1" } else { "0" },
    )
    .unwrap();
    let revision = digest.finalize();
    println!("cargo:rustc-env=VK_DEMO_REVISION={revision:x}");
    // Approved asset names contain only ASCII letters, digits, dash and dot.
    let assets = assets
        .iter()
        .map(|name| format!("{name:?}"))
        .collect::<Vec<_>>()
        .join(",");
    let worker_header = format!("const revision=\"{revision:x}\", assets=[{assets}];\n");
    fs::write(out.join("worker.js"), format!("{worker_header}{source}")).unwrap();
    fs::write(
        out.join("personal-path-worker.js"),
        format!("{worker_header}{personal_worker}"),
    )
    .unwrap();
    code.push_str("_ => None }");
    fs::write(out.join("public.rs"), code).unwrap();
}

fn scoped_personal_worker(reference: &str) -> String {
    let mut source = reference.to_owned();
    for (original, replacement) in [
        (
            "const prefix = \"veritas-personal-shell-\";",
            "const prefix = \"veritas-personal-path-shell-\";",
        ),
        (
            "const board = \"/?personal\";",
            "const board = \"/personal/\";",
        ),
        (
            "const path = url.pathname + url.search;\n  const navigation = request.mode === \"navigate\";",
            "const navigation = request.mode === \"navigate\";\n  const path = navigation ? url.pathname : url.pathname + url.search;",
        ),
    ] {
        assert_eq!(
            source.matches(original).count(),
            1,
            "Check the native Personal worker hook."
        );
        source = source.replacen(original, replacement, 1);
    }
    source
}

fn accessibility_asset(out: &std::path::Path) {
    let rules = PathBuf::from("accessibility/overrides.json");
    println!("cargo:rerun-if-changed={}", rules.display());
    let patches: std::collections::BTreeMap<String, Vec<[String; 2]>> =
        serde_json::from_slice(&fs::read(rules).unwrap()).expect("Read the accessibility patch.");
    let path = out.join("app.js");
    let mut app = fs::read_to_string(&path).unwrap();
    assert_eq!(patches.len(), 1);
    for [source, replacement] in &patches["app.js"] {
        assert!(
            !source.is_empty() && app.matches(source).count() == 1,
            "Check the task editor focus hook."
        );
        app = app.replacen(source, replacement, 1);
    }
    fs::write(path, app).unwrap();
}

fn pi_assets(public: &std::path::Path, out: &std::path::Path) -> Vec<String> {
    let rules = PathBuf::from("pi/overrides.json");
    println!("cargo:rerun-if-changed={}", rules.display());
    let patches: std::collections::BTreeMap<String, Vec<[String; 2]>> =
        serde_json::from_slice(&fs::read(rules).unwrap()).expect("Read the native Pi UI overlay.");
    for (name, replacements) in &patches {
        assert!(matches!(
            name.as_str(),
            "settings.js" | "attempts.js" | "session.js"
        ));
        let original = if name == "session.js" {
            out.join(name)
        } else {
            public.join(name)
        };
        let mut source = fs::read_to_string(original).unwrap();
        for [needle, replacement] in replacements {
            assert!(
                !needle.is_empty() && source.matches(needle).count() == 1,
                "Check the native Pi UI hook in {name}."
            );
            source = source.replacen(needle, replacement, 1);
        }
        fs::write(out.join(name), source).unwrap();
    }
    patches.into_keys().collect()
}

fn library_assets(
    public: &std::path::Path,
    out: &std::path::Path,
    personal: &[String],
) -> Vec<String> {
    let root = PathBuf::from("library");
    println!("cargo:rerun-if-changed={}", root.display());
    let rules: std::collections::BTreeMap<String, Vec<[String; 2]>> =
        serde_json::from_slice(&fs::read(root.join("overrides.json")).unwrap())
            .expect("Check the native Library overlay.");
    for (name, replacements) in &rules {
        assert!(matches!(
            name.as_str(),
            "app.js" | "automation-editor.js" | "library.js" | "sops.js"
        ));
        // Layer Library over the optional Personal Workflow editor hooks.
        let input = if personal.contains(name) { out } else { public };
        let mut source = fs::read_to_string(input.join(name)).unwrap();
        for [needle, replacement] in replacements {
            assert!(
                !needle.is_empty() && source.matches(needle).count() == 1,
                "The Library overlay hook changed in {name}."
            );
            source = source.replacen(needle, replacement, 1);
        }
        if name == "library.js" {
            source.push_str(&fs::read_to_string(root.join("editors.js")).unwrap());
        }
        fs::write(out.join(name), source).unwrap();
    }
    let mut styles = fs::read_to_string(public.join("style.css")).unwrap();
    styles.push_str(&fs::read_to_string(root.join("editors.css")).unwrap());
    fs::write(out.join("style.css"), styles).unwrap();
    rules.into_keys().chain(["style.css".to_owned()]).collect()
}

// The Node reference restarts a request on transfer. Rust keeps its executor.
fn handoff_asset(public: &std::path::Path, out: &std::path::Path) {
    let mut drawer = fs::read_to_string(public.join("drawer.js")).unwrap();
    let rules: Vec<[String; 2]> = serde_json::from_str(include_str!("chat/handoff.json"))
        .expect("Read native handoff instructions.");
    for [needle, replacement] in rules {
        assert_eq!(
            drawer.matches(&needle).count(),
            1,
            "Check the handoff control in drawer.js."
        );
        drawer = drawer.replacen(&needle, &replacement, 1);
    }
    fs::write(out.join("drawer.js"), drawer).unwrap();
}

// This entry uses the native host's existing local-owner worker and consent API.
fn chat_work_asset(public: &std::path::Path, out: &std::path::Path) {
    let addition = PathBuf::from("chat/work.js");
    let export = PathBuf::from("pi/reply-export.js");
    println!("cargo:rerun-if-changed={}", addition.display());
    println!("cargo:rerun-if-changed={}", export.display());
    let source = fs::read_to_string(public.join("chat.js")).unwrap();
    // All native server launches need the provider and control revisions
    // from a current preview, including task-linked loopback engines.
    let review = "if ((workspaceModelLabel(engine) ||";
    assert_eq!(
        source.matches(review).count(),
        1,
        "Check the Chat preview hook."
    );
    let source = source.replacen(
        review,
        "if (((engine && !macAgent()) || workspaceModelLabel(engine) ||",
        1,
    );
    let hook = r#"  const picker = dock.querySelector(".agent-choice");"#;
    assert_eq!(
        source.matches(hook).count(),
        1,
        "Check the Chat work control hook."
    );
    let source = source.replacen(
        hook,
        &format!("  bindChatWork(dock, ctx);\n  bindPiReplyExports(dock, c);\n{hook}"),
        1,
    );
    let completed = "  if (result.status === \"completed\") {\n    c.messages.push({";
    assert_eq!(
        source.matches(completed).count(),
        1,
        "Check the Pi reply export hook."
    );
    let source = source.replacen(
        completed,
        "  if (result.status === \"completed\") {\n    rememberPiReplyExport(c, result);\n    c.messages.push({",
        1,
    );
    let addition = fs::read_to_string(addition).unwrap();
    let export = fs::read_to_string(export).unwrap();
    fs::write(
        out.join("chat.js"),
        format!("{source}\n{addition}\n{export}"),
    )
    .unwrap();
}

// Keep the legacy offline entry, and move online native Personal boards to a
// path-based service-worker scope that survives a WebKit restart.
fn offline_retry_assets(public: &std::path::Path, out: &std::path::Path) -> [&'static str; 2] {
    let retry = PathBuf::from("personal/offline-retry.js");
    println!("cargo:rerun-if-changed={}", retry.display());
    let source = fs::read_to_string(&retry).unwrap();
    let mut session = fs::read_to_string(public.join("session.js")).unwrap();
    let start = session
        .find("async function prepareOffline() {")
        .expect("The Personal worker setup hook changed.");
    let end = session[start..]
        .find("async function boot() {")
        .expect("The Personal bootstrap hook changed.")
        + start;
    session.replace_range(start..end, &source);
    for (original, replacement) in [
        (
            "if (new URLSearchParams(location.search).has(\"personal\")) {",
            "if (location.pathname === \"/personal/\" || new URLSearchParams(location.search).has(\"personal\")) {",
        ),
        (
            "      prepareOffline();",
            concat!(
                "      if (location.pathname === \"/\") {\n",
                "        const target = new URL(location.href);\n",
                "        target.pathname = \"/personal/\";\n",
                "        location.replace(target.href);\n",
                "        return;\n",
                "      }\n",
                "      prepareOffline();"
            ),
        ),
        ("script.src = \"app.js\";", "script.src = \"/app.js\";"),
    ] {
        assert_eq!(
            session.matches(original).count(),
            1,
            "Check the native Personal page hook."
        );
        session = session.replacen(original, replacement, 1);
    }
    fs::write(out.join("session.js"), session).unwrap();

    let team = fs::read_to_string(public.join("team.js")).unwrap();
    let needle = concat!(
        "</p><div class=\"wrap\">' +
",
        "      btn(\"workspaces\", \"Switch workspace\", \"\", \"border\")"
    );
    let button = concat!(
        "</p><div class=\"wrap\"><button type=\"button\" class=\"border\" data-offline-retry' ",
        "+ (offlineRetry ? '' : ' hidden') + '>Retry offline update</button>' +
",
        "      btn(\"workspaces\", \"Switch workspace\", \"\", \"border\")"
    );
    assert_eq!(
        team.matches(needle).count(),
        1,
        "The Personal Access controls changed."
    );
    fs::write(out.join("team.js"), team.replacen(needle, button, 1)).unwrap();
    ["session.js", "team.js"]
}

// An opt-in native build packages the locally built WebAssembly module without
// changing the frozen standalone distribution.
fn personal_assets(public: &std::path::Path, out: &std::path::Path) -> Vec<String> {
    println!("cargo:rerun-if-env-changed=VERITAS_PERSONAL_WASM");
    let root = PathBuf::from("personal");
    println!("cargo:rerun-if-changed={}", root.display());
    let Some(path) = env::var_os("VERITAS_PERSONAL_WASM")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
    else {
        return Vec::new();
    };
    println!("cargo:rerun-if-changed={}", path.display());
    assert!(
        path.is_absolute(),
        "Choose an absolute path to the local Personal WASM."
    );
    let wasm = fs::read(&path).expect("Read the built Personal WASM.");
    assert!(
        wasm.starts_with(b"\0asm\x01\0\0\0") && wasm.len() <= 4 * 1024 * 1024,
        "Check the built Personal WASM."
    );
    let overlays: std::collections::BTreeMap<String, Vec<[String; 2]>> =
        serde_json::from_slice(&fs::read(root.join("overrides.json")).unwrap())
            .expect("Check the Personal bridge overlay.");
    for (name, rules) in &overlays {
        assert!(
            matches!(
                name.as_str(),
                "personal.js" | "portable.js" | "automation-editor.js"
            ),
            "Choose an approved Personal overlay asset."
        );
        let mut source = fs::read_to_string(public.join(name)).unwrap();
        for [needle, replacement] in rules {
            assert!(
                !needle.is_empty() && source.matches(needle).count() == 1,
                "The Personal bridge hook changed in {name}."
            );
            source = source.replacen(needle, replacement, 1);
        }
        fs::write(out.join(name), source).unwrap();
    }
    fs::copy(root.join("personal-core.js"), out.join("personal-core.js")).unwrap();
    fs::write(out.join("personal-core.wasm"), wasm).unwrap();
    overlays.into_keys().collect()
}
