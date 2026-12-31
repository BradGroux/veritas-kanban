// Bundle the same public files and offline shell revision as standalone/server.js.
use sha2::{Digest, Sha256};
use std::{env, fs, path::PathBuf};

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../standalone");
    let public = root.join("public");
    let worker = root.join("personal-worker.js");
    println!("cargo:rerun-if-changed={}", public.display());
    println!("cargo:rerun-if-changed={}", worker.display());
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let source = fs::read_to_string(worker).unwrap();
    let mut digest = Sha256::new();
    digest.update(&source);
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
        let path = public.join(&name);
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
        code.push_str(&format!(
            "{:?} => Some(({mime:?},include_bytes!({path:?}))),\n",
            format!("/{name}")
        ));
    }
    let revision = digest.finalize();
    // Approved asset names contain only ASCII letters, digits, dash and dot.
    let assets = assets
        .iter()
        .map(|name| format!("{name:?}"))
        .collect::<Vec<_>>()
        .join(",");
    fs::write(
        out.join("worker.js"),
        format!("const revision=\"{revision:x}\", assets=[{assets}];\n{source}"),
    )
    .unwrap();
    code.push_str("_ => None }");
    fs::write(out.join("public.rs"), code).unwrap();
}
