use std::path::PathBuf;

use quire_lib::parsers::{self, SourceKind};

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

fn parse(name: &str, kind: SourceKind) -> quire_lib::models::ParsedDocument {
    let path = fixture(name);
    let doc_id = "doc-test";
    let pdfium = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    parsers::parse_file(kind, &path, doc_id, Some(&pdfium))
        .unwrap_or_else(|e| panic!("failed to parse {name}: {e}"))
}

fn as_json<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_string(value).expect("serializable")
}

#[test]
fn markdown_parses_headings_lists_and_tables() {
    let parsed = parse("sample.md", SourceKind::Text);
    assert_eq!(parsed.title.as_deref(), Some("The Art of Memory"));
    let sections = parsed.sections.expect("markdown sections");
    assert!(!sections.is_empty());
    let json = as_json(&sections);
    assert!(json.contains("memory palace"));
    assert!(json.contains("\"type\":\"list\""));
    assert!(json.contains("\"type\":\"table\""));
    assert!(json.contains("\"type\":\"quote\""));
}

#[test]
fn plain_text_parses_paragraphs() {
    let parsed = parse("sample.txt", SourceKind::Text);
    assert_eq!(parsed.title.as_deref(), Some("sample"));
    let sections = parsed.sections.expect("text sections");
    assert_eq!(sections.len(), 1);
    let blocks = sections[0]["blocks"].as_array().expect("blocks");
    assert_eq!(blocks.len(), 3);
    assert!(blocks[0]["text"].as_str().unwrap().contains("plain-text"));
}

#[test]
fn epub_parses_chapters_and_metadata() {
    let parsed = parse("sample.epub", SourceKind::Epub);
    assert_eq!(parsed.title.as_deref(), Some("The Memory Palace"));
    assert_eq!(parsed.authors, vec!["Ada Lovelace".to_string()]);
    assert_eq!(parsed.year, Some(2024));
    let sections = parsed.sections.expect("epub sections");
    assert_eq!(sections.len(), 2);
    let json = as_json(&sections);
    assert!(json.contains("Building Rooms"));
    assert!(json.contains("\"type\":\"list\""));
    assert!(json.contains("\"type\":\"table\""));
    assert!(parsed.cover_image.is_none(), "sample.epub has no embedded cover");
}

#[test]
fn epub_extracts_embedded_cover_image() {
    let parsed = parse("sample-cover.epub", SourceKind::Epub);
    assert_eq!(parsed.title.as_deref(), Some("Cover Test Book"));
    let cover = parsed.cover_image.expect("cover image extracted from EPUB");
    assert!(
        cover.starts_with("data:image/png;base64,"),
        "unexpected cover data URL: {}",
        &cover[..cover.len().min(48)]
    );
    assert!(cover.len() > 64, "cover payload should contain image bytes");
}

#[test]
fn docx_parses_sections_lists_and_tables() {
    let parsed = parse("sample.docx", SourceKind::Docx);
    assert_eq!(parsed.title.as_deref(), Some("Field Notes on Memory"));
    assert_eq!(parsed.authors, vec!["Grace Hopper".to_string()]);
    let sections = parsed.sections.expect("docx sections");
    assert_eq!(sections.len(), 2);
    let json = as_json(&sections);
    assert!(json.contains("single observation"));
    assert!(json.contains("\"type\":\"list\""));
    assert!(json.contains("\"type\":\"table\""));
    assert!(json.contains("Observe"));
}

#[test]
fn pptx_parses_slides_bullets_notes_and_tables() {
    let parsed = parse("sample.pptx", SourceKind::Pptx);
    assert_eq!(parsed.title.as_deref(), Some("A Deck About Attention"));
    assert_eq!(parsed.authors, vec!["Quire Studio".to_string()]);
    let slides = parsed.slides.expect("pptx slides");
    assert_eq!(slides.len(), 3);
    assert_eq!(slides[0]["layout"], "title");

    let bullets = slides[1]["bullets"].as_array().expect("bullets");
    assert_eq!(bullets.len(), 3);
    assert_eq!(bullets[0]["id"], "doc-test-sl2-b0");
    assert_eq!(slides[1]["speakerNotesBlockId"], "doc-test-sl2-notes");
    assert!(slides[1]["speakerNotes"]
        .as_str()
        .unwrap()
        .contains("reload cost"));

    let table = slides[2]["table"].as_object().expect("slide table");
    assert_eq!(table["headers"].as_array().unwrap().len(), 2);
    assert_eq!(table["rows"].as_array().unwrap().len(), 2);
}

#[test]
fn xlsx_parses_sheets_values_formulas_and_styles() {
    let parsed = parse("sample.xlsx", SourceKind::Xlsx);
    let sheets = parsed.sheets.expect("xlsx sheets");
    assert_eq!(sheets.len(), 2);
    let sheet = &sheets[0];
    assert_eq!(sheet["name"], "Budget");
    assert_eq!(sheet["columns"].as_array().unwrap().len(), 4);
    let rows = sheet["rows"].as_array().unwrap();
    assert_eq!(rows[0][0]["value"], "Category");
    assert_eq!(rows[0][0]["highlight"], "header");
    assert_eq!(rows[1][0]["value"], "Books");
    assert_eq!(rows[1][1]["align"], "right");
    assert!(rows[1][3]["formula"]
        .as_str()
        .unwrap_or_default()
        .to_lowercase()
        .contains("b2"));
    assert_eq!(sheets[1]["name"], "Notes");
}

#[test]
fn csv_parses_semicolon_delimited_files() {
    let parsed = parse("sample.csv", SourceKind::Csv);
    let sheets = parsed.sheets.expect("csv sheets");
    assert_eq!(sheets.len(), 1);
    assert_eq!(sheets[0]["columns"].as_array().unwrap().len(), 3);
    let rows = sheets[0]["rows"].as_array().unwrap();
    assert_eq!(rows[0][0]["value"], "Client");
    assert_eq!(rows[1][0]["value"], "Northwind");
    assert_eq!(rows[1][1]["value"], "Library audit");
}

#[test]
fn pdf_extracts_text_and_metadata() {
    let parsed = parse("sample.pdf", SourceKind::Pdf);
    assert_eq!(
        parsed.title.as_deref(),
        Some("Attention and the Reading Desk")
    );
    assert_eq!(parsed.authors, vec!["Quire Research".to_string()]);
    let sections = parsed.sections.expect("pdf sections");
    assert_eq!(sections.len(), 2);
    let json = as_json(&sections).to_lowercase();
    assert!(json.contains("attention and the reading desk"));
    assert!(json.contains("margin"));
}

#[test]
fn pdf_renders_cover_and_page_canvas() {
    let resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    let library = parsers::pdfium_library_path(&[resources]).expect("bundled pdfium library");
    let parsed = parsers::parse_file(
        SourceKind::Pdf,
        &fixture("sample.pdf"),
        "doc-test",
        Some(&library),
    )
    .expect("pdf parses");
    let cover = parsed.cover_image.expect("first page rendered as cover");
    assert!(cover.starts_with("data:image/jpeg;base64,"));
    assert!(cover.len() > 500, "cover JPEG should contain a rendered page");

    let rendered = parsers::pdf::render_page(&fixture("sample.pdf"), 0, 320, Some(&library))
        .expect("page renders on demand");
    assert!(rendered.starts_with("data:image/jpeg;base64,"));
    assert!(rendered.len() > 500);
    let queued = parsers::pdf::render_page_queued(
        &fixture("sample.pdf"),
        0,
        320,
        Some(&library),
        true,
    )
    .expect("queued page render works");
    assert!(queued.starts_with("data:image/jpeg;base64,"));
    assert!(
        parsers::pdf::render_page(&fixture("sample.pdf"), 99, 320, Some(&library)).is_err(),
        "out-of-range page must be rejected"
    );
}

#[test]
fn inline_images_externalize_to_asset_files() {
    let mut parsed = parse("sample-images.docx", SourceKind::Docx);
    let before = as_json(&parsed.sections);
    assert!(before.contains("data:image/"), "fixture should have inline images");

    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "quire-assets-test-{}-{nanos}",
        std::process::id()
    ));
    let count = parsers::externalize_parsed_assets(&mut parsed, &dir).expect("externalize");
    assert!(count > 0);
    let after = as_json(&parsed.sections);
    assert!(!after.contains("data:image/"), "data URLs should be replaced");
    assert!(after.contains("asset:img-0."), "asset reference missing");
    let files = std::fs::read_dir(&dir).unwrap().count();
    assert_eq!(files, count);
    assert!(parsers::mime_for_asset_name("img-0.png").is_some());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn epub_extracts_inline_images() {
    let parsed = parse("sample-images.epub", SourceKind::Epub);
    let json = as_json(&parsed.sections.expect("sections"));
    assert!(json.contains("\"type\":\"image\""), "image block missing");
    assert!(json.contains("data:image/png;base64,"), "image payload missing");
    assert!(json.contains("threshold room"), "figcaption should remain text");
    assert!(parsed.cover_image.is_some(), "cover still extracted");
}

#[test]
fn docx_extracts_inline_images() {
    let parsed = parse("sample-images.docx", SourceKind::Docx);
    let json = as_json(&parsed.sections.expect("sections"));
    assert!(json.contains("\"type\":\"image\""), "docx image block missing");
    assert!(json.contains("data:image/png;base64,"), "docx image payload missing");
}

#[test]
fn pptx_extracts_slide_images() {
    let parsed = parse("sample-images.pptx", SourceKind::Pptx);
    let json = as_json(&parsed.slides.expect("slides"));
    assert!(json.contains("\"images\""), "slide image list missing");
    assert!(json.contains("data:image/png;base64,"), "pptx image payload missing");
}

#[test]
fn pdf_loads_bundled_library_by_exact_path() {
    let resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    let library = parsers::pdfium_library_path(&[resources]).expect("bundled pdfium library");
    assert!(library.is_file(), "expected a pdfium file at {library:?}");
    let parsed = parsers::parse_file(
        SourceKind::Pdf,
        &fixture("sample.pdf"),
        "doc-test",
        Some(&library),
    )
    .expect("pdf parses with the resolved library path");
    assert!(!parsed.sections.expect("pdf sections").is_empty());
}

#[test]
fn multiple_pdfs_parse_in_one_process() {
    // pdfium can only be bound once per process; a library scan opens many PDFs
    // in a row, which used to fail with PdfiumLibraryBindingsAlreadyInitialized.
    let resources = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
    let library = parsers::pdfium_library_path(&[resources]).expect("bundled pdfium library");
    for attempt in 0..3 {
        let parsed = parsers::parse_file(
            SourceKind::Pdf,
            &fixture("sample.pdf"),
            &format!("doc-test-{attempt}"),
            Some(&library),
        )
        .unwrap_or_else(|e| panic!("PDF {attempt} failed: {e}"));
        assert!(!parsed.sections.expect("pdf sections").is_empty());
    }
}

#[test]
fn legacy_office_formats_are_rejected_with_guidance() {
    let doc = parsers::detect_kind(std::path::Path::new("old.doc")).unwrap_err();
    assert!(doc.contains(".docx"));
    let ppt = parsers::detect_kind(std::path::Path::new("old.ppt")).unwrap_err();
    assert!(ppt.contains(".pptx"));
}
