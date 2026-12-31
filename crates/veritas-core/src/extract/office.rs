use std::{
    collections::HashMap,
    io::{Cursor, Read},
};

use roxmltree::{Document, Node, ParsingOptions};
use zip::ZipArchive;

use super::*;

type OfficeZip<'a> = ZipArchive<Cursor<&'a [u8]>>;
const INVALID: Error =
    Error("Cannot read this spreadsheet or presentation. Check its format and protection.");
const MARKUP: Error = Error("Unsupported document markup.");
const TOO_MANY: Error = Error("Use a smaller file with unique entries.");

fn xml_bytes(archive: &mut OfficeZip<'_>, path: &str) -> Result<String, Error> {
    let entry = archive.by_name(path).map_err(|_| INVALID)?;
    if entry.size() > INPUT_LIMIT as u64 || entry.encrypted() || !entry.is_file() {
        return Err(MARKUP);
    }
    let mut raw = Vec::new();
    entry
        .take((INPUT_LIMIT + 1) as u64)
        .read_to_end(&mut raw)
        .map_err(|_| INVALID)?;
    if raw.len() > INPUT_LIMIT || raw.contains(&0) || raw.windows(2).any(|bytes| bytes == b"<!") {
        return Err(MARKUP);
    }
    String::from_utf8(raw).map_err(|_| MARKUP)
}

fn xml(text: &str) -> Result<Document<'_>, Error> {
    Document::parse_with_options(
        text,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 250_000,
            ..ParsingOptions::default()
        },
    )
    .map_err(|_| MARKUP)
}

fn tag(node: Node<'_, '_>, name: &str) -> bool {
    node.is_element() && node.tag_name().name() == name
}

fn target(folder: &str, value: &str) -> Option<String> {
    if value.contains(['\\', '\0', ':']) {
        return None;
    }
    let mut path = if value.starts_with('/') {
        Vec::new()
    } else {
        vec![folder]
    };
    for item in value.split('/') {
        match item {
            "" | "." => {}
            ".." => {
                path.pop()?;
            }
            item => path.push(item),
        }
    }
    Some(path.join("/"))
}

fn source_id<'a>(node: Node<'a, '_>) -> Option<&'a str> {
    node.attributes()
        .find(|attr| attr.name() == "id" && attr.namespace().is_some())
        .map(|attr| attr.value())
}

pub(super) fn read(
    data: &[u8],
    slides: bool,
    result: &mut Excerpt,
    remaining: &mut usize,
) -> Result<(), Error> {
    let mut archive = ZipArchive::new(Cursor::new(data)).map_err(|_| INVALID)?;
    if archive.len() >= 2000
        || archive
            .decompressed_size()
            .is_none_or(|size| size > (4 * INPUT_LIMIT) as u128)
        || archive.has_duplicate_names()
    {
        return Err(TOO_MANY);
    }
    let has_shared = archive
        .file_names_raw()
        .any(|name| name == b"xl/sharedStrings.xml");
    let (folder, stem) = if slides {
        ("ppt", "presentation")
    } else {
        ("xl", "workbook")
    };
    let root = xml_bytes(&mut archive, &format!("{folder}/{stem}.xml"))?;
    let root = xml(&root)?;
    let rels = xml_bytes(&mut archive, &format!("{folder}/_rels/{stem}.xml.rels"))?;
    let rels = xml(&rels)?;
    let links = rels
        .root_element()
        .children()
        .filter_map(|node| {
            if node.attribute("TargetMode").is_some() {
                return None;
            }
            Some((
                node.attribute("Id")?,
                target(folder, node.attribute("Target")?)?,
            ))
        })
        .collect::<HashMap<_, _>>();
    let shared = if !slides && has_shared {
        let data = xml_bytes(&mut archive, "xl/sharedStrings.xml")?;
        let strings = xml(&data)?;
        strings
            .root_element()
            .children()
            .filter(|node| tag(*node, "si"))
            .map(collect_fragments)
            .collect()
    } else {
        Vec::new()
    };
    let entry = if slides { "sldId" } else { "sheet" };
    let sections = root
        .descendants()
        .filter(|node| tag(*node, entry))
        .take(201)
        .collect::<Vec<_>>();
    if !(1..=200).contains(&sections.len()) {
        return Err(Error("Select a file with 1 to 200 slides or sheets."));
    }
    let group = if slides {
        "ppt/slides/"
    } else {
        "xl/worksheets/"
    };
    for (i, section) in sections.into_iter().enumerate() {
        if section
            .attribute("state")
            .is_some_and(|state| state != "visible")
        {
            result.warn("Skipped a hidden sheet.")?;
            continue;
        }
        let name = if slides {
            format!("Slide {}", i + 1)
        } else {
            format!(
                "Sheet {}",
                section
                    .attribute("name")
                    .map_or((i + 1).to_string(), str::to_owned)
            )
        };
        let data = source_id(section)
            .and_then(|id| links.get(id))
            .filter(|path| path.starts_with(group))
            .ok_or(INVALID)
            .and_then(|path| xml_bytes(&mut archive, path));
        let outcome = data
            .as_ref()
            .map_err(|_| INVALID)
            .and_then(|text| xml(text));
        match outcome {
            Ok(doc) if slides => slide(doc.root_element(), name, result, remaining)?,
            Ok(doc) => sheet(doc.root_element(), &name, &shared, result, remaining)?,
            Err(_) => result.warn(format!(
                "{name} could not be read in full. Check the original."
            ))?,
        }
    }
    Ok(())
}

fn collect_fragments(node: Node<'_, '_>) -> String {
    node.descendants()
        .filter(|node| tag(*node, "t"))
        .filter_map(|part| part.text())
        .collect()
}

fn slide(
    node: Node<'_, '_>,
    name: String,
    result: &mut Excerpt,
    remaining: &mut usize,
) -> Result<(), Error> {
    if matches!(node.attribute("show"), Some("0" | "false")) {
        return result.warn("Skipped a hidden slide.");
    }
    let mut text = String::new();
    for paragraph in node.descendants().filter(|node| tag(*node, "p")) {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&collect_fragments(paragraph));
        if text.len() > TEXT_LIMIT * 4 {
            return Err(Error("Too much text. Choose a smaller section."));
        }
    }
    result.add(name, &text, remaining)
}

fn hidden(node: Node<'_, '_>) -> bool {
    matches!(node.attribute("hidden"), Some("1" | "true"))
}

fn column(address: &str) -> Option<usize> {
    let prefix = address.bytes().take_while(u8::is_ascii_uppercase).count();
    if !(1..=3).contains(&prefix) {
        return None;
    }
    let row = &address[prefix..];
    if !(1..=7).contains(&row.len())
        || row.starts_with('0')
        || !row.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    Some(
        address[..prefix]
            .bytes()
            .fold(0, |sum, b| sum * 26 + usize::from(b - b'A' + 1)),
    )
}

fn sheet(
    node: Node<'_, '_>,
    name: &str,
    shared: &[String],
    result: &mut Excerpt,
    remaining: &mut usize,
) -> Result<(), Error> {
    if node.children().any(|node| tag(node, "sheetProtection")) {
        return result.warn(format!("{name} is protected."));
    }
    let ranges = node
        .descendants()
        .filter(|node| tag(*node, "col") && hidden(*node))
        .map(|node| {
            Some((
                node.attribute("min")?.parse::<usize>().ok()?,
                node.attribute("max")?.parse::<usize>().ok()?,
            ))
        })
        .collect::<Option<Vec<_>>>();
    let Some(ranges) = ranges else {
        return result.warn(format!(
            "{name} could not be read in full. Check the original."
        ));
    };
    let before = result.parts.len();
    let mut skipped = !ranges.is_empty();
    for row in node
        .children()
        .filter(|node| tag(*node, "sheetData"))
        .flat_map(|node| node.children().filter(|node| tag(*node, "row")))
    {
        if hidden(row) {
            skipped = true;
            continue;
        }
        let mut text = String::new();
        let mut first = None;
        let mut last = None;
        for cell in row.children().filter(|node| tag(*node, "c")) {
            let Some((address, col)) = cell
                .attribute("r")
                .and_then(|addr| column(addr).map(|col| (addr, col)))
            else {
                return result.warn(format!(
                    "{name} could not be read in full. Check the original."
                ));
            };
            if ranges
                .iter()
                .any(|(start, end)| (*start..=*end).contains(&col))
                || cell.children().any(|node| tag(node, "f"))
            {
                skipped = true;
                continue;
            }
            let stored = cell
                .children()
                .find(|node| tag(*node, "v"))
                .and_then(|node| node.text())
                .unwrap_or("");
            let inline;
            let value = match cell.attribute("t") {
                Some("s") => {
                    let Some(string) = stored.parse::<usize>().ok().and_then(|idx| shared.get(idx))
                    else {
                        return result.warn(format!(
                            "{name} could not be read in full. Check the original."
                        ));
                    };
                    string.as_str()
                }
                Some("inlineStr") => {
                    inline = collect_fragments(cell);
                    &inline
                }
                _ => stored,
            };
            if value.is_empty() {
                continue;
            }
            if first.is_none() {
                first = Some(address);
            } else {
                text.push('\n');
            }
            last = Some(address);
            text.push_str(address);
            text.push_str(" = ");
            text.push_str(value);
            if text.len() > TEXT_LIMIT * 4 {
                return Err(Error("Too much text. Choose a smaller section."));
            }
        }
        if let Some((first, last)) = first.zip(last) {
            result.add(format!("{name} · {first}:{last}"), &text, remaining)?;
        }
    }
    if skipped {
        result.warn(format!("{name} omits hidden cells or formulas."))?;
    }
    if result.parts.len() == before {
        result.warn(format!("{name} has no readable cells."))?;
    }
    Ok(())
}
