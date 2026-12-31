use std::io::{Cursor, Write};

use lopdf::{Object, Stream, dictionary};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

use super::*;

fn office(files: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, data) in files {
        zip.start_file(*name, options).unwrap();
        zip.write_all(data.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

fn pdf_fixture(text: &str) -> Vec<u8> {
    let mut doc = Document::with_version("1.5");
    let pages = doc.new_object_id();
    let font = doc.add_object(
        dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" },
    );
    let content = doc.add_object(Stream::new(
        dictionary! {},
        format!("BT /F1 14 Tf 0 24 Td ({text}) Tj ET").into_bytes(),
    ));
    let resources = doc.add_object(dictionary! { "Font" => dictionary! { "F1" => font } });
    let plane = doc.add_object(
        dictionary! {"Type"=>"Page","Parent"=>pages,"Contents"=>content,"Resources"=>resources},
    );
    let blank_stream = doc.add_object(Stream::new(dictionary! {}, b"q Q".to_vec()));
    let blank = doc.add_object(dictionary!{"Type"=>"Page","Parent"=>pages,"Contents"=>blank_stream,"Resources"=>resources});
    doc.objects.insert(
        pages,
        Object::Dictionary(
            dictionary! {"Type"=>"Pages","Kids"=>vec![plane.into(),blank.into()],
            "Count"=>2,"MediaBox"=>vec![0.into(),0.into(),600.into(),800.into()]},
        ),
    );
    let root = doc.add_object(dictionary! {"Type"=>"Catalog","Pages"=>pages});
    doc.trailer.set("Root", root);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    bytes
}

#[test]
fn text_and_csv_preserve_original_lines_rows_and_inert_text() {
    let bytes = b"\xef\xbb\xbfOne\r\n\r\n<button>Two</button>\n";
    for name in ["test.txt", "test.md"] {
        let result = document(name, bytes).unwrap();
        assert_eq!(result.parts[0].location, "Line 1");
        assert_eq!(
            result.parts[1],
            Part {
                location: "Line 3".into(),
                text: "<button>Two</button>".into()
            }
        );
        assert!(result.warnings.is_empty());
    }
    let data = b"name,price\r\n\r\n\"Price, retail\r\nUSD\",=2+2";
    let result = document("price.CSV", data).unwrap();
    assert_eq!(
        result.parts[1],
        Part {
            location: "Record 3".into(),
            text: r#"["Price, retail\r\nUSD", "=2+2"]"#.into()
        }
    );
    assert!(document("bad.csv", b"\"Unmatched").is_err());
    assert!(document("bad.txt", b"Invalid\0").is_err());
    assert!(document("bad.txt", &vec![b'x'; INPUT_LIMIT + 1]).is_err());
    assert!(document("bad.txt", &vec![b'x'; TEXT_LIMIT + 1]).is_err());
}

#[test]
fn worksheet_preview_preserves_visible_ranges_and_names_exclusions() {
    let bytes = office(&[
        (
            "xl/workbook.xml",
            r#"<root xmlns:r="urn:rel"><sheet name="Price" r:id="src"/><sheet name="Private" state="hidden" r:id="secret"/><sheet name="Protected" r:id="guard"/></root>"#,
        ),
        (
            "xl/_rels/workbook.xml.rels",
            r#"<rels><rel Id="src" Target="worksheets/sheet1.xml"/><rel Id="secret" Target="https://example.invalid/input" TargetMode="External"/><rel Id="guard" Target="/xl/worksheets/sheet3.xml"/></rels>"#,
        ),
        (
            "xl/sharedStrings.xml",
            r#"<sst><si><r><t>North</t></r><r><t> region</t></r></si></sst>"#,
        ),
        (
            "xl/worksheets/sheet1.xml",
            r#"<sheet><cols><col min="2" max="2" hidden="1"/></cols><sheetData>
          <row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>private</v></c><c r="C1"><f>4+4</f><v>8</v></c><c r="D1"><v>9</v></c></row>
          <row hidden="1"><c r="A2"><v>private</v></c></row></sheetData></sheet>"#,
        ),
        (
            "xl/worksheets/sheet3.xml",
            r#"<sheet><sheetProtection/><sheetData><row><c r="A1"><v>private</v></c></row></sheetData></sheet>"#,
        ),
    ]);
    let result = document("sheet.xlsx", &bytes).unwrap();
    assert_eq!(
        result.parts,
        [Part {
            location: "Sheet Price · A1:D1".into(),
            text: "A1 = North region\nD1 = 9".into()
        }]
    );
    assert_eq!(
        result.warnings,
        [
            "Sheet Price omits hidden cells or formulas.",
            "Skipped a hidden sheet.",
            "Sheet Protected is protected."
        ]
    );
}

#[test]
fn slides_preserve_positions_and_refuse_oversized_internal_members() {
    let summary = r#"<root xmlns:r="urn:rel"><sldId r:id="source"/><sldId r:id="hidden"/></root>"#;
    let rels = r#"<rels><rel Id="source" Target="slides/slide2.xml"/><rel Id="hidden" Target="slides/slide3.xml"/></rels>"#;
    let paths = [
        ("ppt/presentation.xml", summary),
        ("ppt/_rels/presentation.xml.rels", rels),
    ];
    let mut archive = paths.to_vec();
    archive.extend([
        (
            "ppt/slides/slide2.xml",
            "<root><p><t>Price</t><t> list</t></p></root>",
        ),
        (
            "ppt/slides/slide3.xml",
            "<root show=\"0\"><p><t>Secret note</t></p></root>",
        ),
    ]);
    let result = document("deck.pptx", &office(&archive)).unwrap();
    assert_eq!(
        result.parts,
        [Part {
            location: "Slide 1".into(),
            text: "Price list".into()
        }]
    );
    assert_eq!(result.warnings, ["Skipped a hidden slide."]);
    let too_large = " ".repeat(INPUT_LIMIT + 1);
    let mut archive = paths.to_vec();
    archive.push(("ppt/slides/slide2.xml", &too_large));
    let result = document("deck.pptx", &office(&archive)).unwrap();
    assert!(result.parts.is_empty());
    assert!(result.warnings[0].contains("could not be read"));
    assert!(document("deck.pptx", b"not ZIP").is_err());
}

#[test]
fn pdf_text_and_blank_page_keep_the_same_source_page_numbers() {
    let data = pdf_fixture("Price list");
    let result = document("offer.pdf", &data).unwrap();
    assert_eq!(
        result.parts,
        [Part {
            location: "Page 1".into(),
            text: "Price list".into()
        }]
    );
    assert_eq!(
        result.warnings,
        ["Page 2 has no readable text. Check for a scan."]
    );
    assert!(document("offer.pdf", b"not PDF").is_err());
}
