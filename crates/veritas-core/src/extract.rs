//! Local document excerpts with stable citations and bounded output.
//! Extraction reads selected bytes. It does not execute document content.
mod office;
mod text;

use lopdf::{Document, LoadOptions};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fmt;

pub const INPUT_LIMIT: usize = 8 * 1024 * 1024;
const TEXT_LIMIT: usize = 160_000;

#[derive(Debug, PartialEq, Eq)]
pub struct Error(pub &'static str);

impl fmt::Display for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.0)
    }
}

impl std::error::Error for Error {}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Part {
    pub location: String,
    pub text: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Excerpt {
    pub format: &'static str,
    pub name: String,
    pub edition: String,
    pub parts: Vec<Part>,
    pub warnings: Vec<String>,
}

impl Excerpt {
    fn add(&mut self, location: String, text: &str, remaining: &mut usize) -> Result<(), Error> {
        let text = text.trim();
        if text.is_empty() {
            self.warn(format!(
                "{location} has no readable text. Check for a scan."
            ))?;
            return Ok(());
        }
        let size = text.chars().count();
        if location.chars().count() > 200 || self.parts.len() >= 1000 || size > *remaining {
            return Err(Error("Too much text. Choose a smaller section."));
        }
        *remaining -= size;
        self.parts.push(Part {
            location,
            text: text.to_owned(),
        });
        Ok(())
    }

    fn warn(&mut self, warning: impl Into<String>) -> Result<(), Error> {
        if self.warnings.len() >= 1000 {
            return Err(Error(
                "Too many unreadable sections. Choose a smaller section.",
            ));
        }
        self.warnings.push(warning.into());
        Ok(())
    }
}

pub fn document(name: &str, data: &[u8]) -> Result<Excerpt, Error> {
    if data.is_empty() || data.len() > INPUT_LIMIT {
        return Err(Error("Choose a nonempty file up to 8 MiB."));
    }
    if name.is_empty() || name.contains(['/', '\\', '\0', '\r', '\n']) {
        return Err(Error("Choose a document with a valid filename."));
    }
    let mut output = Excerpt {
        format: "veritas-extract-1",
        name: name.to_owned(),
        edition: format!("{:x}", Sha256::digest(data)),
        parts: Vec::new(),
        warnings: Vec::new(),
    };
    let extension = name
        .rsplit_once('.')
        .map(|(_, suffix)| suffix.to_ascii_lowercase())
        .unwrap_or_default();
    let mut remaining = TEXT_LIMIT;
    match extension.as_str() {
        "txt" | "md" => text::lines(data, &mut output, &mut remaining)?,
        "csv" => text::csv(data, &mut output, &mut remaining)?,
        "xlsx" | "pptx" => office::read(data, extension == "pptx", &mut output, &mut remaining)?,
        "pdf" => pdf(data, &mut output, &mut remaining)?,
        _ => return Err(Error("Select PDF, XLSX, PPTX, CSV, TXT or Markdown.")),
    }
    Ok(output)
}

fn pdf(data: &[u8], output: &mut Excerpt, remaining: &mut usize) -> Result<(), Error> {
    let doc = Document::load_mem_with_options(
        data,
        LoadOptions {
            max_decompressed_size: Some(INPUT_LIMIT),
            strict: true,
            ..LoadOptions::default()
        },
    )
    .map_err(|_| Error("Cannot read this PDF. Check its format and protection."))?;
    if doc.is_encrypted() || doc.was_encrypted() {
        return Err(Error("This PDF is protected."));
    }
    let count = doc.page_iter().take(201).count();
    if count == 0 || count > 200 {
        return Err(Error("Choose a PDF with 1 to 200 pages."));
    }
    for page in 1..=count as u32 {
        let location = format!("Page {page}");
        match doc.extract_text_with_limit(&[page], INPUT_LIMIT) {
            Ok(text) => output.add(location, &text, remaining)?,
            Err(_) => output.warn(format!(
                "{location} could not be read in full. Check the original."
            ))?,
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
