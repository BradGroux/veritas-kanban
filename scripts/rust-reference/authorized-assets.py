"""Derive the expected browser bytes independently of the executable under test."""
from hashlib import sha256
import json
import re


def inputs(root):
    api = root / "crates/veritas-api"
    paths = ("build.rs", "chat/work.js", "chat/handoff.json", "pi/overrides.json", "pi/reply-export.js",
             "personal/overrides.json", "personal/personal-core.js", "personal/offline-retry.js",
             "library/overrides.json", "library/editors.js", "library/editors.css",
             "accessibility/overrides.json")
    return {name: sha256((api / name).read_bytes()).hexdigest() for name in paths}


def replace_once(data, before, after):
    if not before or data.count(before) != 1:
        raise ValueError("Ambiguous browser overlay")
    return data.replace(before, after, 1)


def apply(assets, name, patches):
    for before, after in patches:
        assets[name] = replace_once(assets[name], before.encode(), after.encode())


def overlay(root, files, wasm):
    # Only named browser changes may differ from the Node reference.
    for family, allowed in [
        ("pi", {"attempts.js", "settings.js", "session.js"}),
        ("personal", {"personal.js", "portable.js", "automation-editor.js"}),
        ("library", {"app.js", "automation-editor.js", "library.js", "sops.js"}),
        ("accessibility", {"app.js"}),
    ]:
        if family == "personal" and wasm is None:
            continue
        rules = json.loads((root / family / "overrides.json").read_bytes())
        if not rules.keys() <= allowed:
            raise ValueError("Unexpected browser overlay")
        for name, patches in rules.items():
            apply(files, name, patches)
    apply(files, "drawer.js", json.loads((root / "chat/handoff.json").read_bytes()))
    for name, suffix in [("library.js", "js"), ("style.css", "css")]:
        files[name] += (root / "library" / ("editors." + suffix)).read_bytes()
    files["chat.js"] = replace_once(
        files["chat.js"], b"if ((workspaceModelLabel(engine) ||",
        b"if (((engine && !macAgent()) || workspaceModelLabel(engine) ||",
    )
    hook = b'  const picker = dock.querySelector(".agent-choice");'
    bindings = b"  bindChatWork(dock, ctx);\n  bindPiReplyExports(dock, c);\n"
    files["chat.js"] = replace_once(files["chat.js"], hook, bindings + hook)
    completed = b'  if (result.status === "completed") {\n'
    push = b"    c.messages.push({"
    files["chat.js"] = replace_once(files["chat.js"], completed + push,
                                    completed + b"    rememberPiReplyExport(c, result);\n" + push)
    for asset in ("chat/work.js", "pi/reply-export.js"):
        files["chat.js"] += b"\n" + (root / asset).read_bytes()
    source = files["session.js"]
    start = source.index(b"async function prepareOffline() {")
    end = source.index(b"async function boot() {", start)
    files["session.js"] = source[:start] + (root / "personal/offline-retry.js").read_bytes() + source[end:]
    apply(files, "session.js", [
        ('if (new URLSearchParams(location.search).has("personal")) {',
         'if (location.pathname === "/personal/" || new URLSearchParams(location.search).has("personal")) {'),
        ('      prepareOffline();',
         '      if (location.pathname === "/") {\n'
         '        const target = new URL(location.href);\n'
         '        target.pathname = "/personal/";\n'
         '        location.replace(target.href);\n'
         '        return;\n'
         '      }\n'
         '      prepareOffline();'),
        ('script.src = "app.js";', 'script.src = "/app.js";'),
    ])
    tail = b"""' +
      btn("workspaces", "Switch workspace", "", "border")"""
    prefix = b'</p><div class="wrap">'
    button = (b"""<button type="button" class="border" data-offline-retry' """
              b"""+ (offlineRetry ? '' : ' hidden') + '>Retry offline update</button>""")
    files["team.js"] = replace_once(files["team.js"], prefix + tail, prefix + button + tail)
    if wasm is not None:
        if not wasm.is_absolute() or not wasm.is_file() or wasm.stat().st_size > 4 * 1024 * 1024:
            raise ValueError("Choose the absolute path of the built Personal module")
        files["personal-core.js"] = (root / "personal/personal-core.js").read_bytes()
        files["personal-core.wasm"] = wasm.read_bytes()
        if not files["personal-core.wasm"].startswith(b"\0asm\x01\0\0\0"):
            raise ValueError("Invalid Personal module")


def expected(root, wasm=None):
    public = root / "standalone/public"
    files = {p.name: p.read_bytes() for p in sorted(public.iterdir())
             if re.fullmatch(r"[a-z0-9-]+\.(?:css|html|js|png)", p.name)
             and p.is_file() and not p.is_symlink()}
    source = (root / "standalone/personal-worker.js").read_bytes()
    result = {}
    for engine in ("node", "native"):
        revision = sha256(source)
        if engine == "native":
            overlay(root / "crates/veritas-api", files, wasm)
            page = files["index.html"].replace(b'href="style.css"', b'href="/style.css"')
            page = page.replace(b'href="favicon.png"', b'href="/favicon.png"').replace(b'<script src="', b'<script src="/')
            scoped = replace_once(source, b'const prefix = "veritas-personal-shell-";',
                                  b'const prefix = "veritas-personal-path-shell-";')
            scoped = replace_once(scoped, b'const board = "/?personal";', b'const board = "/personal/";')
            scoped = replace_once(scoped, b'const path = url.pathname + url.search;\n  const navigation = request.mode === "navigate";',
                                  b'const navigation = request.mode === "navigate";\n  const path = navigation ? url.pathname : url.pathname + url.search;')
            revision.update(page)
            revision.update(scoped)
        names = [name for name in files if not name.endswith(".html")]
        for name in ["index.html", *names]:
            revision.update(name.encode())
            revision.update(files[name])
        paths = json.dumps(["/" + name for name in names], separators=(",", ":"))
        worker = f'const revision="{revision.hexdigest()}", assets={paths};\n'.encode()
        hashes = {"/" + name: sha256(data).hexdigest() for name, data in files.items()}
        hashes["/"] = hashes["/index.html"]
        hashes["/personal-worker.js"] = sha256(worker + source).hexdigest()
        if engine == "native":
            hashes["/personal/"] = sha256(page).hexdigest()
            hashes["/personal/worker.js"] = sha256(worker + scoped).hexdigest()
        result[engine] = hashes
    return result


def matches(case, outcomes, hashes, wire_shape):
    path = case["route"].removeprefix("GET ")
    mime = {".js": "text/javascript", ".css": "text/css", ".png": "image/png",
            ".wasm": "application/wasm", ".html": "text/html"}
    content = mime[".html"] if path in {"/", "/personal/"} else next(v for k, v in mime.items() if path.endswith(k))
    shapes = set()
    if set(outcomes) != {engine for engine in hashes if path in hashes[engine]}:
        return False
    for engine, (summary, payload, cookie) in outcomes.items():
        if (summary.get("status") != 200 or summary.get("Content-Type") != content
                or summary.get("Cache-Control") != "no-store" or cookie
                or summary.get("sha256") != hashes[engine][path]):
            return False
        # Compare the remaining wire fields only after validating each body.
        wire = {k: v for k, v in summary.items() if k != "sha256"}
        shapes.add(wire_shape((wire, payload, cookie)))
    return len(shapes) == 1
