use std::fs::File;
use std::path::{Component, Path, PathBuf};

use percent_encoding::percent_decode_str;
use scraper::{ElementRef, Html, Selector};
use serde_json::{json, Value};

use super::{
    extract_year, heading_block, list_block, normalize_text, paragraph_block, quote_block,
    read_zip_text, section, table_block, ParsedDocument,
};
use crate::models::ParsedMetadata;
use zip::ZipArchive;

pub fn read_metadata(path: &Path) -> Result<ParsedMetadata, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid EPUB: {e}"))?;
    let (_, opf_raw) = read_opf(&mut archive)?;
    let opf = roxmltree::Document::parse(&opf_raw)
        .map_err(|e| format!("Invalid EPUB package document: {e}"))?;
    let mut meta = ParsedMetadata::default();
    if let Some(metadata) = opf
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "metadata")
    {
        for node in metadata.children().filter(|n| n.is_element()) {
            let text = normalize_text(&node_text(&node));
            if text.is_empty() {
                continue;
            }
            match node.tag_name().name() {
                "title" if meta.title.is_none() => meta.title = Some(text),
                "creator" => meta.authors.push(text),
                "publisher" if meta.publisher.is_none() => meta.publisher = Some(text),
                "date" if meta.year.is_none() => meta.year = extract_year(&text),
                _ => {}
            }
        }
    }
    Ok(meta)
}

pub fn parse(path: &Path, doc_id: &str) -> Result<ParsedDocument, String> {
    let file = File::open(path).map_err(|e| format!("Could not open EPUB: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid EPUB archive: {e}"))?;
    let (opf_path, opf_raw) = read_opf(&mut archive)?;
    let opf = roxmltree::Document::parse(&opf_raw)
        .map_err(|e| format!("Invalid EPUB package document: {e}"))?;

    let mut title: Option<String> = None;
    let mut authors: Vec<String> = Vec::new();
    let mut publisher: Option<String> = None;
    let mut year: Option<i64> = None;
    let mut description: Option<String> = None;

    if let Some(metadata) = opf
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "metadata")
    {
        for node in metadata.children().filter(|n| n.is_element()) {
            let text = normalize_text(&node_text(&node));
            if text.is_empty() {
                continue;
            }
            match node.tag_name().name() {
                "title" if title.is_none() => title = Some(text),
                "creator" => authors.push(text),
                "publisher" if publisher.is_none() => publisher = Some(text),
                "date" if year.is_none() => year = extract_year(&text),
                "description" if description.is_none() => description = Some(text),
                _ => {}
            }
        }
    }

    let mut manifest: std::collections::HashMap<String, (String, String, String)> =
        std::collections::HashMap::new();
    if let Some(node) = opf
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "manifest")
    {
        for item in node.children().filter(|n| n.is_element() && n.tag_name().name() == "item") {
            let id = item.attribute("id").unwrap_or("").to_string();
            let href = item.attribute("href").unwrap_or("").to_string();
            let media_type = item.attribute("media-type").unwrap_or("").to_string();
            let properties = item.attribute("properties").unwrap_or("").to_string();
            if !id.is_empty() && !href.is_empty() {
                manifest.insert(id, (href, media_type, properties));
            }
        }
    }

    let mut spine: Vec<String> = Vec::new();
    if let Some(node) = opf
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "spine")
    {
        for itemref in node
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "itemref")
        {
            if let Some(idref) = itemref.attribute("idref") {
                spine.push(idref.to_string());
            }
        }
    }

    // Locate the cover image: EPUB 3 marks it with properties="cover-image",
    // EPUB 2 points at it with <meta name="cover" content="item-id"/>.
    let mut cover_item_id: Option<String> = None;
    if let Some(node) = opf
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "metadata")
    {
        for meta in node
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "meta")
        {
            if meta.attribute("name") == Some("cover") {
                cover_item_id = meta.attribute("content").map(|s| s.to_string());
            }
        }
    }
    let cover_href: Option<(String, String)> = manifest
        .values()
        .find(|(_, media, props)| {
            media.starts_with("image/") && props.split_whitespace().any(|p| p == "cover-image")
        })
        .or_else(|| {
            cover_item_id
                .as_ref()
                .and_then(|id| manifest.get(id))
                .filter(|(_, media, _)| media.starts_with("image/"))
        })
        .map(|(href, media, _)| (href.clone(), media.clone()));

    let opf_dir = zip_parent_dir(&opf_path);
    let cover_image = cover_href.and_then(|(href, media)| {
        let clean = clean_href(&href)?;
        let path = resolve_zip_path(&opf_dir, &clean);
        let bytes = super::read_zip_bytes(&mut archive, &path)?;
        // Keep covers that are actually usable as a thumbnail and not huge.
        if bytes.is_empty() || bytes.len() > 2_500_000 {
            return None;
        }
        use base64::Engine as _;
        Some(format!(
            "data:{media};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        ))
    });
    let mut sections: Vec<Value> = Vec::new();
    let mut first_heading: Option<String> = None;
    let mut seen_chapter = 0usize;
    let mut image_budget = ImageBudget {
        remaining: MAX_EPUB_IMAGE_TOTAL,
        count: 0,
    };

    for idref in spine {
        let Some((href, media_type, properties)) = manifest.get(&idref) else {
            continue;
        };
        // EPUB 3 navigation documents are reading-system chrome, not book content.
        if properties.split_whitespace().any(|p| p == "nav") {
            continue;
        }
        let media = media_type.to_ascii_lowercase();
        if !(media.contains("xhtml") || media.contains("html") || media.is_empty()) {
            continue;
        }
        let Some(raw_href) = clean_href(href) else {
            continue;
        };
        let chapter_path = resolve_zip_path(&opf_dir, &raw_href);
        let Some(html) = read_zip_text(&mut archive, &chapter_path) else {
            continue;
        };
        let doc = Html::parse_document(&html);
        let Some(body) = doc.select(&Selector::parse("body").unwrap()).next() else {
            continue;
        };

        let mut blocks: Vec<Value> = Vec::new();
        let mut counter = 0usize;
        let mut chapter_title = String::new();
        walk_element(
            body,
            &mut blocks,
            &mut chapter_title,
            doc_id,
            &mut counter,
            &mut archive,
            &chapter_path,
            &mut image_budget,
        );

        if blocks.is_empty() {
            continue;
        }
        // Skip generated tables of contents, which are navigation rather than reading content.
        if chapter_title.is_empty()
            && blocks.len() == 1
            && blocks[0].get("type").and_then(Value::as_str) == Some("list")
        {
            continue;
        }
        if chapter_title.is_empty() {
            chapter_title = first_heading_text(&blocks).unwrap_or_default();
        }
        if first_heading.is_none() && !chapter_title.is_empty() {
            first_heading = Some(chapter_title.clone());
        }
        seen_chapter += 1;
        let label = format!("Ch. {seen_chapter}");
        let section_title = if chapter_title.is_empty() {
            format!("Chapter {seen_chapter}")
        } else {
            chapter_title
        };
        sections.push(section(
            doc_id,
            sections.len(),
            &label,
            &section_title,
            blocks,
        ));
    }

    if sections.is_empty() {
        sections.push(section(
            doc_id,
            0,
            "Ch. 1",
            title.as_deref().unwrap_or("EPUB"),
            vec![super::callout_block(
                format!("{doc_id}-empty"),
                "NO READABLE TEXT",
                "This EPUB did not contain readable XHTML chapters.",
                "warn",
            )],
        ));
    }

    let total_pages = sections.len() as i64;
    let summary = description.clone().or_else(|| {
        first_paragraph_in_sections(&sections).map(|t| super::excerpt(&t, 240))
    });

    Ok(ParsedDocument {
        title: title.or(first_heading),
        authors,
        year,
        publisher,
        summary,
        total_pages,
        sections: Some(sections),
        cover_image,
        ..ParsedDocument::default()
    })
}

fn read_opf(archive: &mut ZipArchive<File>) -> Result<(String, String), String> {
    let container = read_zip_text(archive, "META-INF/container.xml")
        .ok_or("EPUB is missing META-INF/container.xml")?;
    let container_doc =
        roxmltree::Document::parse(&container).map_err(|e| format!("Invalid EPUB container: {e}"))?;
    let opf_path = container_doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "rootfile")
        .and_then(|n| n.attribute("full-path"))
        .ok_or("EPUB container does not point to a package document")?
        .to_string();
    let opf_raw = read_zip_text(archive, &opf_path).ok_or("EPUB package document is missing")?;
    Ok((opf_path, opf_raw))
}

fn node_text(node: &roxmltree::Node<'_, '_>) -> String {
    let mut out = String::new();
    for desc in node.descendants().filter(|n| n.is_text()) {
        if let Some(t) = desc.text() {
            out.push_str(t);
            out.push(' ');
        }
    }
    out
}

fn clean_href(href: &str) -> Option<String> {
    let without_fragment = href.split('#').next().unwrap_or(href);
    if without_fragment.is_empty() {
        return None;
    }
    let decoded = percent_decode_str(without_fragment)
        .decode_utf8_lossy()
        .into_owned();
    Some(decoded)
}

fn zip_parent_dir(path: &str) -> String {
    path.rsplit_once('/')
        .map(|(dir, _)| dir.to_string())
        .unwrap_or_default()
}

fn resolve_zip_path(base_dir: &str, href: &str) -> String {
    let base = Path::new(base_dir);
    let mut parts: Vec<String> = base
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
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

/// Limits for embedded images so one image-heavy book cannot bloat the library.
struct ImageBudget {
    remaining: usize,
    count: usize,
}

const MAX_EPUB_IMAGES: usize = 40;
const MAX_EPUB_IMAGE_BYTES: usize = 1_500_000;
const MAX_EPUB_IMAGE_TOTAL: usize = 8_000_000;

fn image_mime(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else {
        "image/jpeg"
    }
}

/// Append an `image` block for an `<img>`/SVG image referenced from a chapter.
#[allow(clippy::too_many_arguments)]
fn push_epub_image(
    blocks: &mut Vec<Value>,
    counter: &mut usize,
    doc_id: &str,
    archive: &mut ZipArchive<File>,
    chapter_path: &str,
    src: &str,
    alt: &str,
    budget: &mut ImageBudget,
) {
    if budget.count >= MAX_EPUB_IMAGES {
        return;
    }
    let trimmed = src.trim();
    if trimmed.is_empty() || trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return;
    }
    let data_url = if trimmed.starts_with("data:image/") {
        trimmed.to_string()
    } else {
        let Some(clean) = clean_href(trimmed) else {
            return;
        };
        let chapter_dir = zip_parent_dir(chapter_path);
        let path = resolve_zip_path(&chapter_dir, &clean);
        let Some(bytes) = super::read_zip_bytes(archive, &path) else {
            return;
        };
        if bytes.is_empty()
            || bytes.len() > MAX_EPUB_IMAGE_BYTES
            || bytes.len() > budget.remaining
        {
            return;
        }
        budget.remaining -= bytes.len();
        use base64::Engine as _;
        format!(
            "data:{};base64,{}",
            image_mime(&path),
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        )
    };
    budget.count += 1;
    let id = format!("{doc_id}-b{counter}");
    *counter += 1;
    blocks.push(json!({
        "id": id,
        "type": "image",
        "src": data_url,
        "alt": normalize_text(alt),
    }));
}

fn walk_element(
    element: ElementRef<'_>,
    blocks: &mut Vec<Value>,
    chapter_title: &mut String,
    doc_id: &str,
    counter: &mut usize,
    archive: &mut ZipArchive<File>,
    chapter_path: &str,
    budget: &mut ImageBudget,
) {
    for child in element.children().filter_map(ElementRef::wrap) {
        let tag = child.value().name();
        match tag {
            "img" => {
                if let Some(src) = child.value().attr("src") {
                    let alt = child.value().attr("alt").unwrap_or("");
                    push_epub_image(blocks, counter, doc_id, archive, chapter_path, src, alt, budget);
                }
            }
            "image" => {
                // Inline SVG image element.
                if let Some(src) = child
                    .value()
                    .attr("xlink:href")
                    .or_else(|| child.value().attr("href"))
                {
                    let alt = child.value().attr("alt").unwrap_or("");
                    push_epub_image(blocks, counter, doc_id, archive, chapter_path, src, alt, budget);
                }
            }
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                let text = normalize_text(&child.text().collect::<String>());
                if text.is_empty() {
                    continue;
                }
                let level: u8 = tag[1..].parse::<u8>().unwrap_or(1).min(3);
                if chapter_title.is_empty() && level <= 2 {
                    *chapter_title = text.clone();
                }
                let id = format!("{doc_id}-b{counter}");
                *counter += 1;
                blocks.push(heading_block(id, level, &text));
            }
            "p" => {
                // Images are often wrapped in a paragraph; keep them as blocks.
                if let Ok(img_sel) = Selector::parse("img") {
                    for img in child.select(&img_sel) {
                        if let Some(src) = img.value().attr("src") {
                            let alt = img.value().attr("alt").unwrap_or("");
                            push_epub_image(
                                blocks,
                                counter,
                                doc_id,
                                archive,
                                chapter_path,
                                src,
                                alt,
                                budget,
                            );
                        }
                    }
                }
                let text = normalize_text(&child.text().collect::<String>());
                if text.is_empty() {
                    continue;
                }
                let id = format!("{doc_id}-b{counter}");
                *counter += 1;
                blocks.push(paragraph_block(id, &text));
            }
            "blockquote" => {
                let text = normalize_text(&child.text().collect::<String>());
                if text.is_empty() {
                    continue;
                }
                let id = format!("{doc_id}-b{counter}");
                *counter += 1;
                blocks.push(quote_block(id, &text, None));
            }
            "ul" | "ol" => {
                let ordered = tag == "ol";
                let items: Vec<String> = child
                    .children()
                    .filter_map(ElementRef::wrap)
                    .filter(|li| li.value().name() == "li")
                    .map(|li| normalize_text(&li.text().collect::<String>()))
                    .filter(|t| !t.is_empty())
                    .collect();
                if items.is_empty() {
                    continue;
                }
                let id = format!("{doc_id}-b{counter}");
                let prefix = id.clone();
                *counter += 1;
                blocks.push(list_block(id, ordered, items, &prefix));
            }
            "table" => {
                if let Some(block) = parse_html_table(&child, doc_id, counter) {
                    blocks.push(block);
                }
            }
            "figure" => {
                // Recurse so images and the figcaption both become blocks.
                walk_element(child, blocks, chapter_title, doc_id, counter, archive, chapter_path, budget);
            }
            "pre" => {
                let text = child.text().collect::<String>();
                if !text.trim().is_empty() {
                    let id = format!("{doc_id}-b{counter}");
                    *counter += 1;
                    blocks.push(super::callout_block(id, "CODE", &text, "neutral"));
                }
            }
            "div" | "section" | "article" | "main" | "body" | "header" | "footer" | "aside"
            | "nav" | "center" | "span" => {
                walk_element(child, blocks, chapter_title, doc_id, counter, archive, chapter_path, budget);
            }
            _ => {
                // Unknown container: recurse when it holds element children, otherwise keep text.
                let has_element_child = child
                    .children()
                    .any(|n| ElementRef::wrap(n).is_some());
                if has_element_child {
                    walk_element(child, blocks, chapter_title, doc_id, counter, archive, chapter_path, budget);
                } else {
                    let text = normalize_text(&child.text().collect::<String>());
                    if text.is_empty() {
                        continue;
                    }
                    let id = format!("{doc_id}-b{counter}");
                    *counter += 1;
                    blocks.push(paragraph_block(id, &text));
                }
            }
        }
    }
}

fn parse_html_table(
    table: &ElementRef<'_>,
    doc_id: &str,
    counter: &mut usize,
) -> Option<Value> {
    let selector = Selector::parse("tr").unwrap();
    let mut rows: Vec<Vec<String>> = Vec::new();
    for tr in table.select(&selector) {
        let cells: Vec<String> = tr
            .children()
            .filter_map(ElementRef::wrap)
            .filter(|c| matches!(c.value().name(), "td" | "th"))
            .map(|c| normalize_text(&c.text().collect::<String>()))
            .collect();
        if !cells.is_empty() {
            rows.push(cells);
        }
    }
    if rows.is_empty() {
        return None;
    }
    let headers = rows.remove(0);
    let id = format!("{doc_id}-b{counter}");
    *counter += 1;
    Some(table_block(id, headers, rows, None))
}

fn first_heading_text(blocks: &[Value]) -> Option<String> {
    blocks.iter().find_map(|b| {
        if b.get("type").and_then(Value::as_str) == Some("heading") {
            b.get("text").and_then(Value::as_str).map(str::to_string)
        } else {
            None
        }
    })
}

fn first_paragraph_in_sections(sections: &[Value]) -> Option<String> {
    for section in sections {
        if let Some(Value::Array(blocks)) = section.get("blocks") {
            for block in blocks {
                if block.get("type").and_then(Value::as_str) != Some("paragraph") {
                    continue;
                }
                if let Some(text) = block.get("text").and_then(Value::as_str) {
                    if !text.trim().is_empty() {
                        return Some(text.to_string());
                    }
                }
            }
        }
    }
    None
}

// Keep the json import used by helper constructors available to future figure support.
#[allow(dead_code)]
fn _unused() -> Value {
    json!({})
}

#[allow(dead_code)]
fn _path_buf() -> PathBuf {
    PathBuf::new()
}
