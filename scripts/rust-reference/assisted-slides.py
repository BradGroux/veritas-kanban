#!/usr/bin/env python3
"""Reopen the approved P09 exports from both hosts in a compatible local editor."""
import hashlib
import io
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from xml.etree import ElementTree as XML
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
CASE = "standalone/test/report-slides.test.js:16 local PowerPoint export in light and dark keeps private work out and author edits across refresh"
SANDBOX = ["/usr/bin/sandbox-exec", "-p",
           '(version 1)(allow default)(deny network-outbound)']
PRIVATE = ("PRIVATE OWNER INFORMATION", "Internal forecast", "PRIVATE USER NOTES")
PRESENTATION = "http://schemas.openxmlformats.org/presentationml/2006/main"
DRAWING = "http://schemas.openxmlformats.org/drawingml/2006/main"
DOCUMENT_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
CHART = "http://schemas.openxmlformats.org/drawingml/2006/chart"
SHEET = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(args, env, cwd=None):
    answer = subprocess.run([str(arg) for arg in args], cwd=cwd, env=env,
                            capture_output=True, check=False, timeout=120)
    if answer.returncode:
        raise RuntimeError(f"{Path(args[0]).name} failed: {answer.stderr.decode(errors='replace').strip()}")
    return answer.stdout


def read_deck(path):
    with ZipFile(path) as book:
        parsed = {entry: XML.fromstring(book.read(entry)) for entry in book.namelist()
                  if entry.endswith((".xml", ".rels"))}
        visible = [node.text or "" for root in parsed.values() for node in root.iter()]
        assert not any(secret in line for secret in PRIVATE for line in visible)
        presentation = parsed["ppt/presentation.xml"]
        links = {
            relation.attrib["Id"]: relation.attrib["Target"]
            for relation in parsed["ppt/_rels/presentation.xml.rels"]
        }
        slides = [
            posixpath.normpath(posixpath.join("ppt", links[item.get(f"{{{DOCUMENT_R}}}id")]))
            for item in presentation.iter(f"{{{PRESENTATION}}}sldId")
        ]
        texts = []
        chapter_links = 0
        for slide in slides:
            root = parsed[slide]
            anchored = set()
            texts.append([node.text for node in root.iter(f"{{{DRAWING}}}t") if node.text])
            for link in root.iter(f"{{{DRAWING}}}hlinkClick"):
                ref = link.get(f"{{{DOCUMENT_R}}}id")
                file = posixpath.join(posixpath.dirname(slide), "_rels", posixpath.basename(slide) + ".rels")
                relation = next((row for row in parsed.get(file, ()) if row.get("Id") == ref), None)
                assert relation is not None and relation.get("TargetMode") != "External"
                target = posixpath.normpath(posixpath.join(posixpath.dirname(slide), relation.get("Target")))
                anchored.add(target)
            expected = slides[0] if slide == slides[-1] else slides[-1]
            assert anchored == {expected}, (slide, anchored, expected)
            chapter_links += 1
        charts = []
        for name, root in parsed.items():
            if not name.startswith("ppt/charts/") or root.tag != f"{{{CHART}}}chartSpace":
                continue
            series = []
            for series_root in root.iter(f"{{{CHART}}}ser"):
                for values in series_root.iter(f"{{{CHART}}}val"):
                    series.extend(node.text for node in values.iter(f"{{{CHART}}}v"))
            assert series, name
            charts.append(series)
        workbook_values = []
        for name in book.namelist():
            if not name.endswith(".xlsx"):
                continue
            with ZipFile(io.BytesIO(book.read(name))) as worksheet:
                sheet = XML.fromstring(worksheet.read("xl/worksheets/sheet1.xml"))
                workbook_values.append([value.text for value in sheet.iter(f"{{{SHEET}}}v")])
        return {"text": texts, "charts": sorted(charts),
                "embeddedEditableWorkbooks": len(workbook_values), "sourceLinks": chapter_links}


def compare_pdf(path, expected_pages, env, tool):
    xml = XML.fromstring(run([tool, "-bbox", path, "-"], env))
    pages = list(xml.iter("{http://www.w3.org/1999/xhtml}page"))
    assert len(pages) == expected_pages
    for page in pages:
        width, height = float(page.get("width")), float(page.get("height"))
        words = list(page)
        assert words
        for word in words:
            x1, y1, x2, y2 = (float(word.get(field)) for field in ("xMin", "yMin", "xMax", "yMax"))
            assert 0 <= x1 < x2 <= width and 0 <= y1 < y2 <= height, word.attrib
    return len(pages)


def main(args):
    reuse = args[:1] == ["--reuse-browser"]
    paths = args[1:] if reuse else args
    if len(paths) != 3 or not all(Path(value).is_absolute() for value in paths):
        raise ValueError("Usage: assisted-slides.py [--reuse-browser] ABSOLUTE_VK ABSOLUTE_SOFFICE PRIVATE_DIRECTORY")
    vk, editor, output = map(Path, paths)
    if sys.platform != "darwin":
        raise ValueError("This fixture requires the macOS offline browser runner and editor sandbox.")
    os.umask(0o077)
    result = output / "browser.jsonl"
    decks = output / "decks"
    if not reuse:
        output.mkdir()
        run(["node", ROOT / "scripts/rust-reference/client-cases-run.mjs", "--native", vk,
             "--case", CASE, "--slides", decks, "--output", result], os.environ.copy(), ROOT)
    browser = [json.loads(line) for line in result.read_text().splitlines()]
    assert [observation["event"] for observation in browser] == ["start", "case", "end"]
    assert browser[0]["nativeSha256"] == digest(vk)
    assert browser[1]["id"] == CASE and browser[1]["result"] == "pass" and browser[2]["exitCode"] == 0
    editor_runs = Path(tempfile.mkdtemp(prefix="editor-", dir=output))
    records = []
    poppler = shutil.which("pdftotext")
    if not poppler:
        raise ValueError("Install the local Poppler pdftotext utility before qualifying rendered pages.")
    version = None
    for host in ("reference", "native"):
        for profile in ("offline", "team"):
            source = decks / host / f"{profile}.pptx"
            converted = editor_runs / host / profile
            converted.mkdir(mode=0o700, parents=True)
            before = read_deck(source)
            assert before["text"][-1][1] == "Source and definitions"
            assert before["sourceLinks"] == len(before["text"])
            assert before["embeddedEditableWorkbooks"] == len(before["charts"]) > 0
            assert any("Confirm the revised schedule" in slide for slide in before["text"])
            with tempfile.TemporaryDirectory(prefix="vk-pptx-editor-") as scratch:
                base = Path(scratch)
                home = base / "home"
                home.mkdir()
                env = {"PATH": "/usr/bin:/bin", "HOME": str(home), "CFFIXED_USER_HOME": str(home),
                       "TMPDIR": str(base), "LANG": "en_US.UTF-8"}
                if version is None:
                    version = run([*SANDBOX, editor, "--version"], env).decode().strip()
                command = [*SANDBOX, editor, f"-env:UserInstallation={home.as_uri()}",
                           "--headless", "--norestore", "--convert-to"]
                run([*command, "pdf", "--outdir", converted, source], env)
                run([*command, "pptx:Impress MS PowerPoint 2007 XML", "--outdir", converted, source], env)
                pages = compare_pdf(converted / f"{profile}.pdf", len(before["text"]), env, poppler)
            resaved = converted / f"{profile}.pptx"
            after = read_deck(resaved)
            assert before["text"] == after["text"], (host, profile, before["text"], after["text"])
            assert before["charts"] == after["charts"], (host, profile, before["charts"], after["charts"])
            assert before["sourceLinks"] == after["sourceLinks"], (host, profile, before, after)
            records.append({"host": host, "board": profile, "pages": pages,
                            "source": digest(source), "editorCopy": digest(resaved),
                            "editableChartSeries": after["charts"], "sourceLinks": after["sourceLinks"]})
    report = {"editor": version, "candidateSha256": browser[0]["nativeSha256"],
              "inventoryId": browser[0]["inventoryId"], "case": CASE, "records": records,
              "limits": ["No Microsoft PowerPoint was opened.", "Text bounds are a structural layout check."]}
    (editor_runs / "result.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (AssertionError, OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
        sys.exit(str(error) or "Slide round-trip evidence did not match.")
