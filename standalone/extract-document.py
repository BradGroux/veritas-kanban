"""Local, read-only document preview for vk. No network, macros or formula evaluation."""
import csv
import hashlib
import io
import json
from pathlib import Path
import posixpath
import re
import signal
import subprocess
import sys
import zipfile
from xml.etree import ElementTree as ET

LIMIT = 8 * 1024 * 1024
parts = []
warnings = []
remaining = 160000


def require(condition, message):
    if not condition:
        raise ValueError(message)


def add(location, text):
    global remaining
    text = text.strip()
    if not text:
        warnings.append(location + ' has no readable text. Check for a scan.')
        return
    require(len(location) <= 200 and len(parts) < 1000 and len(text) <= remaining,
            'Too much text. Choose a smaller section.')
    parts.append(dict(location=location, text=text))
    remaining -= len(text)


def office(data, slides):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        files = archive.infolist()
        require(len(files) < 2000 and sum(f.file_size for f in files) <= 4 * LIMIT
                and len(set(archive.namelist())) == len(files),
                'Use a smaller file with unique entries.')

        def xml(path):
            raw = archive.read(path)
            require(len(raw) <= LIMIT and b'<!' not in raw and b'\x00' not in raw,
                    'Unsupported document markup.')
            return ET.fromstring(raw)

        folder, title = ('ppt', 'presentation') if slides else ('xl', 'workbook')
        root = xml(folder + '/' + title + '.xml')
        rels = xml(folder + '/_rels/' + title + '.xml.rels')
        paths = {e.get('Id'): posixpath.normpath(posixpath.join(folder, e.get('Target'))).lstrip('/')
                 for e in rels if not e.get('TargetMode')}
        strings = []
        if not slides and 'xl/sharedStrings.xml' in archive.namelist():
            strings = [''.join(t.text or '' for t in item.findall('.//{*}t'))
                       for item in xml('xl/sharedStrings.xml')]
        items = root.findall('.//{*}sldId' if slides else './/{*}sheet')
        require(0 < len(items) <= 200, 'Select a file with 1 to 200 slides or sheets.')
        for i, entry in enumerate(items, 1):
            name = 'Slide ' + str(i) if slides else 'Sheet ' + entry.get('name', str(i))
            if entry.get('state', 'visible') != 'visible':
                warnings.append('Skipped a hidden sheet.')
                continue
            try:
                path = paths[next(v for k,v in entry.items() if k.endswith('}id'))]
                require(path.startswith(folder + ('/slides/' if slides else '/worksheets/')),
                        'Unknown section.')
                section = xml(path)
                if slides:
                    if section.get('show') in ('0','false'):
                        warnings.append('Skipped a hidden slide.')
                        continue
                    add(name, '\n'.join(''.join(t.text or '' for t in p.findall('.//{*}t'))
                                        for p in section.findall('.//{*}p')))
                    continue
                if section.find('{*}sheetProtection') is not None:
                    warnings.append(name + ' is protected.')
                    continue
                before = len(parts)
                hidden = [(int(c.get('min')),int(c.get('max'))) for c in section.findall('.//{*}col')
                          if c.get('hidden') in ('1','true')]
                skipped = bool(hidden)
                for row in section.findall('.//{*}sheetData/{*}row'):
                    if row.get('hidden') in ('1','true'):
                        skipped = True
                        continue
                    cells = []
                    for cell in row.findall('{*}c'):
                        address = cell.attrib['r']
                        column = re.fullmatch(r'([A-Z]{1,3})[1-9][0-9]{0,6}',address)[1]
                        index = 0
                        for letter in column:
                            index = index*26+ord(letter)-64
                        if any(a<=index<=b for a,b in hidden) or cell.find('{*}f') is not None:
                            skipped = True
                            continue
                        value = cell.findtext('{*}v') or ''
                        if cell.get('t') == 's':
                            require(value.isdecimal(), 'Missing shared string.')
                            value = strings[int(value)]
                        if cell.get('t') == 'inlineStr':
                            value = ''.join(t.text or '' for t in cell.findall('.//{*}t'))
                        if value:
                            cells.append((address,value))
                    if cells:
                        add(name+' · '+cells[0][0]+':'+cells[-1][0],
                            '\n'.join(k+' = '+v for k,v in cells))
                if skipped:
                    warnings.append(name + ' omits hidden cells or formulas.')
                if len(parts)==before:
                    warnings.append(name + ' has no readable cells.')
            except (KeyError, IndexError, TypeError, ET.ParseError, StopIteration, ValueError):
                warnings.append(name + ' could not be read in full. Check the original.')


def extract(path):
    with path.open('rb') as stream:
        data = stream.read(LIMIT+1)
    require(0<len(data)<=LIMIT,'Choose a nonempty file up to 8 MiB.')
    ext = path.suffix.lower()
    if ext in ('.pptx','.xlsx'):
        office(data,ext=='.pptx')
    elif ext == '.pdf':
        import tempfile
        with tempfile.TemporaryFile() as out:
            subprocess.run(['pdftotext','-layout','-f','1','-l','201','-','-'],input=data,
                           stdout=out,stderr=subprocess.DEVNULL,timeout=6,check=True)
            require(out.tell()<=LIMIT,'Select a smaller PDF.')
            out.seek(0)
            pages = out.read().decode().split('\f')
            if pages and not pages[-1].strip():
                pages.pop()
            require(len(pages)<=200,'Choose a PDF with up to 200 pages.')
            for n,page in enumerate(pages,1):
                add('Page '+str(n),page)
    elif ext in ('.txt','.md','.csv'):
        text = data.decode('utf-8-sig')
        require('\x00' not in text, 'Choose a UTF-8 text file.')
        rows = csv.reader(io.StringIO(text),strict=True) if ext=='.csv' else text.splitlines()
        for n,row in enumerate(rows,1):
            if row:
                add('Record '+str(n) if ext=='.csv' else 'Line '+str(n),
                    json.dumps(row,ensure_ascii=False) if ext=='.csv' else row)
    else:
        raise ValueError('Select PDF, XLSX, PPTX, CSV, TXT or Markdown.')
    return dict(format='veritas-extract-1',name=path.name,edition=hashlib.sha256(data).hexdigest(),
                parts=parts,warnings=warnings)


if __name__ == '__main__':
    import resource
    signal.alarm(10)
    resource.setrlimit(resource.RLIMIT_FSIZE,(LIMIT,LIMIT))
    try:
        print(json.dumps(extract(Path(sys.argv[1])),ensure_ascii=False))
    except (ValueError,UnicodeError,zipfile.BadZipFile,RuntimeError,ET.ParseError,
            csv.Error,OSError,subprocess.SubprocessError,KeyError,TypeError):
        sys.exit('Cannot read this file. Check the format, size and protection. PDF requires pdftotext.')
