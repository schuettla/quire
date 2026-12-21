use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};
use zip::ZipArchive;

use crate::models::{ParsedDocument, ParsedMetadata};

pub mod docx;
pub mod epub;
pub mod pdf;
pub mod pptx;
pub mod text;
pub mod xlsx;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceKind {
    Text,
    Epub,
    Pdf,
    Docx,
    Pptx,
    Xlsx,
    Csv,
}

pub fn detect_kind(path: &Path) -> Result<SourceKind, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "epub" => Ok(SourceKind::Epub),
        "pdf" => Ok(SourceKind::Pdf),
        "docx" => Ok(SourceKind::Docx),
        "pptx" => Ok(SourceKind::Pptx),
        "xlsx" | "xls" | "ods" | "xlsb" => Ok(SourceKind::Xlsx),
        "csv" => Ok(SourceKind::Csv),
        "txt" | "md" | "markdown" | "text" => Ok(SourceKind::Text),
        "doc" => Err(
            "Legacy .doc files are not supported. Save the document as .docx and import it again."
                .to_string(),
        ),
        "ppt" => Err(
            "Legacy .ppt files are not supported. Save the presentation as .pptx and import it again."
                .to_string(),
        ),
        other => Err(format!(
            "Unsupported file type “.{other}”. Supported formats: EPUB, PDF, DOCX, PPTX, XLSX/XLS/ODS, CSV, TXT and Markdown."
        )),
    }
}

pub fn format_for_kind(kind: SourceKind) -> &'static str {
    match kind {
        SourceKind::Text | SourceKind::Epub => "epub",
        SourceKind::Pdf => "pdf",
        SourceKind::Docx => "docx",
        SourceKind::Pptx => "pptx",
        SourceKind::Xlsx | SourceKind::Csv => "xlsx",
    }
}

pub fn parse_file(
    kind: SourceKind,
    path: &Path,
    doc_id: &str,
    pdfium_dir: Option<&Path>,
) -> Result<ParsedDocument, String> {
    match kind {
        SourceKind::Text => text::parse_file(path, doc_id),
        SourceKind::Epub => epub::parse(path, doc_id),
        SourceKind::Pdf => pdf::parse(path, doc_id, pdfium_dir),
        SourceKind::Docx => docx::parse(path, doc_id),
        SourceKind::Pptx => pptx::parse(path, doc_id),
        SourceKind::Xlsx => xlsx::parse(path, doc_id),
        SourceKind::Csv => xlsx::parse_csv(path, doc_id),
    }
}

pub fn parse_text(text: &str, doc_id: &str) -> ParsedDocument {
    text::parse_str(text, doc_id)
}

pub fn probe_metadata(path: &Path) -> ParsedMetadata {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "epub" => epub::read_metadata(path).unwrap_or_default(),
        "docx" | "pptx" | "xlsx" | "xls" | "ods" | "xlsb" => {
            read_office_core_properties(path).unwrap_or_default()
        }
        _ => ParsedMetadata::default(),
    }
}

pub fn file_stem(path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled Document")
        .replace(['-', '_'], " ")
        .trim()
        .to_string()
}

pub fn human_size(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    let b = bytes as f64;
    if b >= MB {
        format!("{:.1} MB", b / MB)
    } else if b >= KB {
        format!("{:.0} KB", (b / KB).ceil())
    } else {
        format!("{bytes} B")
    }
}

pub fn normalize_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut last_was_space = false;
    for ch in raw.chars() {
        if ch.is_whitespace() {
            if !last_was_space {
                out.push(' ');
                last_was_space = true;
            }
        } else {
            out.push(ch);
            last_was_space = false;
        }
    }
    out.trim().to_string()
}

pub fn heading_block(id: String, level: u8, text: &str) -> Value {
    json!({
        "id": id,
        "type": "heading",
        "level": level.clamp(1, 3),
        "text": normalize_text(text),
    })
}

pub fn paragraph_block(id: String, text: &str) -> Value {
    json!({
        "id": id,
        "type": "paragraph",
        "text": normalize_text(text),
    })
}

pub fn quote_block(id: String, text: &str, attribution: Option<&str>) -> Value {
    let mut block = json!({
        "id": id,
        "type": "quote",
        "text": normalize_text(text),
    });
    if let Some(a) = attribution.map(normalize_text).filter(|a| !a.is_empty()) {
        block["attribution"] = Value::String(a);
    }
    block
}

pub fn callout_block(id: String, label: &str, text: &str, tone: &str) -> Value {
    json!({
        "id": id,
        "type": "callout",
        "label": label,
        "text": normalize_text(text),
        "tone": tone,
    })
}

pub fn list_block(id: String, ordered: bool, items: Vec<String>, prefix: &str) -> Value {
    let items: Vec<Value> = items
        .into_iter()
        .enumerate()
        .map(|(i, t)| json!({ "id": format!("{prefix}-li{i}"), "text": normalize_text(&t) }))
        .collect();
    json!({
        "id": id,
        "type": "list",
        "ordered": ordered,
        "items": items,
    })
}

pub fn table_block(id: String, headers: Vec<String>, rows: Vec<Vec<String>>, caption: Option<&str>) -> Value {
    let headers: Vec<String> = headers.into_iter().map(|h| normalize_text(&h)).collect();
    let rows: Vec<Vec<String>> = rows
        .into_iter()
        .map(|r| r.into_iter().map(|c| normalize_text(&c)).collect())
        .collect();
    let mut data = json!({ "headers": headers, "rows": rows });
    if let Some(c) = caption.map(normalize_text).filter(|c| !c.is_empty()) {
        data["caption"] = Value::String(c);
    }
    json!({
        "id": id,
        "type": "table",
        "data": data,
    })
}

pub fn section(
    doc_id: &str,
    index: usize,
    label: &str,
    title: &str,
    blocks: Vec<Value>,
) -> Value {
    json!({
        "id": format!("{doc_id}-s{index}"),
        "label": label,
        "title": if title.trim().is_empty() { label } else { title.trim() },
        "pageNumber": index + 1,
        "blocks": blocks,
    })
}

pub fn code_cell(value: &str) -> Value {
    if value.is_empty() {
        json!({ "value": "" })
    } else {
        json!({ "value": value })
    }
}

/// Shared budget and reader for images embedded in Office archives.
pub struct EmbedImageBudget {
    pub remaining: usize,
    pub count: usize,
    pub max_count: usize,
}

impl EmbedImageBudget {
    pub fn new(max_total: usize, max_count: usize) -> Self {
        Self {
            remaining: max_total,
            count: 0,
            max_count,
        }
    }
}

fn image_mime_for(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".bmp") {
        "image/bmp"
    } else {
        "image/jpeg"
    }
}

/// Resolve a relationship target (which may use `../`) against a base directory.
pub fn resolve_zip_href(base_dir: &str, href: &str) -> String {
    let mut parts: Vec<String> = base_dir
        .split('/')
        .filter(|p| !p.is_empty() && *p != ".")
        .map(|p| p.to_string())
        .collect();
    for part in href.replace('\\', "/").split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other.to_string()),
        }
    }
    parts.join("/")
}

/// Read an image from the archive as a data URL, respecting the budget.
pub fn zip_image_data_url(
    archive: &mut ZipArchive<File>,
    path: &str,
    budget: &mut EmbedImageBudget,
) -> Option<String> {
    if budget.count >= budget.max_count {
        return None;
    }
    let bytes = read_zip_bytes(archive, path)?;
    if bytes.is_empty() || bytes.len() > 1_500_000 || bytes.len() > budget.remaining {
        return None;
    }
    budget.remaining -= bytes.len();
    budget.count += 1;
    use base64::Engine as _;
    Some(format!(
        "data:{};base64,{}",
        image_mime_for(path),
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    ))
}

/// Cover art embedded by Office applications (`docProps/thumbnail.jpeg`).
pub fn office_thumbnail(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut archive = ZipArchive::new(file).ok()?;
    for name in [
        "docProps/thumbnail.jpeg",
        "docProps/thumbnail.jpg",
        "docProps/thumbnail.png",
    ] {
        let Ok(mut entry) = archive.by_name(name) else {
            continue;
        };
        let mut bytes = Vec::new();
        if entry.read_to_end(&mut bytes).is_err()
            || bytes.is_empty()
            || bytes.len() > 900_000
        {
            continue;
        }
        use base64::Engine as _;
        return Some(format!(
            "data:{};base64,{}",
            image_mime_for(name),
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        ));
    }
    None
}

pub fn read_zip_bytes(archive: &mut ZipArchive<File>, name: &str) -> Option<Vec<u8>> {
    let mut file = archive.by_name(name).ok()?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    Some(buf)
}

pub fn read_zip_text(archive: &mut ZipArchive<File>, name: &str) -> Option<String> {
    let mut file = archive.by_name(name).ok()?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn read_office_core_properties(path: &Path) -> Result<ParsedMetadata, String> {
    let file = File::open(path).map_err(|e| format!("Could not open file: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Not a valid Office file: {e}"))?;
    let raw = read_zip_text(&mut archive, "docProps/core.xml").ok_or("Missing document properties")?;
    let doc = roxmltree::Document::parse(&raw).map_err(|e| e.to_string())?;
    let mut meta = ParsedMetadata::default();
    for node in doc.descendants().filter(|n| n.is_element()) {
        let name = node.tag_name().name();
        let text = node.text().map(normalize_text).unwrap_or_default();
        if text.is_empty() {
            continue;
        }
        match name {
            "title" if meta.title.is_none() => meta.title = Some(text),
            "creator" => meta.authors.push(text),
            "publisher" if meta.publisher.is_none() => meta.publisher = Some(text),
            "date" if meta.year.is_none() => meta.year = extract_year(&text),
            _ => {}
        }
    }
    Ok(meta)
}

/// File extension and MIME type for an image data URL's media type.
fn image_kind_for_mime(mime: &str) -> Option<(&'static str, &'static str)> {
    match mime.to_ascii_lowercase().as_str() {
        "image/png" => Some(("png", "image/png")),
        "image/jpeg" | "image/jpg" => Some(("jpg", "image/jpeg")),
        "image/gif" => Some(("gif", "image/gif")),
        "image/webp" => Some(("webp", "image/webp")),
        "image/svg+xml" => Some(("svg", "image/svg+xml")),
        "image/bmp" => Some(("bmp", "image/bmp")),
        _ => None,
    }
}

pub fn mime_for_asset_name(name: &str) -> Option<&'static str> {
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        "bmp" => Some("image/bmp"),
        _ => None,
    }
}

/// Decode a base64 image data URL into raw bytes plus its file extension.
pub fn decode_image_data_url(raw: &str) -> Option<(Vec<u8>, &'static str)> {
    let rest = raw.strip_prefix("data:")?;
    let (meta, encoded) = rest.split_once(',')?;
    if !meta.to_ascii_lowercase().ends_with(";base64") {
        return None;
    }
    let mime = meta.split(';').next()?;
    let (ext, _) = image_kind_for_mime(mime)?;
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.trim())
        .ok()?;
    if bytes.is_empty() {
        return None;
    }
    Some((bytes, ext))
}

/// Write an inline data URL into the document's asset folder and return the
/// lightweight `asset:<file>` reference that replaces it in content JSON.
fn externalize_data_url(raw: &str, dir: &Path, counter: &mut usize) -> Option<String> {
    let (bytes, ext) = decode_image_data_url(raw)?;
    std::fs::create_dir_all(dir).ok()?;
    let name = format!("img-{counter}.{ext}");
    *counter += 1;
    std::fs::write(dir.join(&name), bytes).ok()?;
    Some(format!("asset:{name}"))
}

fn externalize_value_assets(value: &mut Value, dir: &Path, counter: &mut usize) -> usize {
    match value {
        Value::String(text) => {
            if text.starts_with("data:image/") {
                if let Some(token) = externalize_data_url(text, dir, counter) {
                    *text = token;
                    return 1;
                }
            }
            0
        }
        Value::Array(items) => items
            .iter_mut()
            .map(|item| externalize_value_assets(item, dir, counter))
            .sum(),
        Value::Object(map) => map
            .iter_mut()
            .map(|(_, item)| externalize_value_assets(item, dir, counter))
            .sum(),
        _ => 0,
    }
}

/// Move inline base64 images out of parsed sections/slides into asset files.
pub fn externalize_parsed_assets(doc: &mut ParsedDocument, dir: &Path) -> Result<usize, String> {
    let mut counter = 0usize;
    let mut count = 0usize;
    if let Some(sections) = &mut doc.sections {
        for section in sections {
            count += externalize_value_assets(section, dir, &mut counter);
        }
    }
    if let Some(slides) = &mut doc.slides {
        for slide in slides {
            count += externalize_value_assets(slide, dir, &mut counter);
        }
    }
    if let Some(sheets) = &mut doc.sheets {
        for sheet in sheets {
            count += externalize_value_assets(sheet, dir, &mut counter);
        }
    }
    Ok(count)
}

/// Move inline base64 images out of a stored content JSON blob into `dir`.
pub fn externalize_content_json(raw: &str, dir: &Path) -> Result<(String, usize), String> {
    let mut value: Value =
        serde_json::from_str(raw).map_err(|e| format!("Invalid content JSON: {e}"))?;
    let mut counter = 0usize;
    let count = externalize_value_assets(&mut value, dir, &mut counter);
    let json = serde_json::to_string(&value).map_err(|e| e.to_string())?;
    Ok((json, count))
}

pub fn extract_year(text: &str) -> Option<i64> {
    let mut digits = String::new();
    for ch in text.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
            if digits.len() == 4 {
                if let Ok(year) = digits.parse::<i64>() {
                    if (1000..=2999).contains(&year) {
                        return Some(year);
                    }
                }
                digits.clear();
            }
        } else {
            digits.clear();
        }
    }
    None
}

pub fn excerpt(text: &str, limit: usize) -> String {
    let normalized = normalize_text(text);
    if normalized.chars().count() <= limit {
        normalized
    } else {
        let mut out: String = normalized.chars().take(limit).collect();
        out.push('…');
        out
    }
}

pub fn first_paragraph(doc: &ParsedDocument) -> Option<String> {
    if let Some(sections) = &doc.sections {
        for section in sections {
            if let Some(Value::Array(blocks)) = section.get("blocks") {
                for block in blocks {
                    let kind = block.get("type").and_then(Value::as_str).unwrap_or("");
                    if matches!(kind, "paragraph" | "quote" | "callout" | "abstract") {
                        if let Some(text) = block.get("text").and_then(Value::as_str) {
                            if !text.trim().is_empty() {
                                return Some(text.to_string());
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(slides) = &doc.slides {
        for slide in slides {
            if let Some(subtitle) = slide.get("subtitle").and_then(Value::as_str) {
                if !subtitle.trim().is_empty() {
                    return Some(subtitle.to_string());
                }
            }
        }
    }
    None
}

pub fn pdfium_library_path(dirs: &[PathBuf]) -> Option<PathBuf> {
    let file_name = if cfg!(target_os = "windows") {
        "pdfium.dll"
    } else if cfg!(target_os = "macos") {
        "libpdfium.dylib"
    } else {
        "libpdfium.so"
    };
    for dir in dirs {
        let candidate = dir.join(file_name);
        if candidate.exists() {
            return Some(candidate);
        }
    }
    None
}
