use std::fs::File;
use std::path::Path;

use roxmltree::Node;
use serde_json::Value;

use super::{
    heading_block, list_block, normalize_text, office_thumbnail, paragraph_block, read_zip_text,
    resolve_zip_href, section, table_block, zip_image_data_url, EmbedImageBudget, ParsedDocument,
};
use zip::ZipArchive;

pub fn parse(path: &Path, doc_id: &str) -> Result<ParsedDocument, String> {
    let meta = super::read_office_core_properties(path).unwrap_or_default();
    let file = File::open(path).map_err(|e| format!("Could not open DOCX: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid DOCX archive: {e}"))?;
    let raw = read_zip_text(&mut archive, "word/document.xml")
        .ok_or("This DOCX has no word/document.xml")?;
    let rels = docx_relationships(&mut archive);
    let mut image_budget = EmbedImageBudget::new(8_000_000, 40);
    let document =
        roxmltree::Document::parse(&raw).map_err(|e| format!("Invalid DOCX document: {e}"))?;
    let body = document
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "body")
        .ok_or("DOCX document body is missing")?;

    let mut blocks: Vec<Value> = Vec::new();
    let mut counter = 0usize;
    let mut children: Vec<Node<'_, '_>> = body.children().filter(|n| n.is_element()).collect();
    let mut index = 0usize;
    while index < children.len() {
        let node = children[index];
        match node.tag_name().name() {
            "p" => {
                push_docx_images(
                    node,
                    &mut archive,
                    &rels,
                    &mut blocks,
                    &mut counter,
                    doc_id,
                    &mut image_budget,
                );
                let paragraph = parse_paragraph(node);
                if paragraph.numbered && !paragraph.text.is_empty() {
                    let mut items: Vec<String> = vec![paragraph.text];
                    let mut next = index + 1;
                    while next < children.len() && children[next].tag_name().name() == "p" {
                        let candidate = parse_paragraph(children[next]);
                        if !candidate.numbered || candidate.text.is_empty() {
                            break;
                        }
                        items.push(candidate.text);
                        next += 1;
                    }
                    let id = format!("{doc_id}-b{counter}");
                    let prefix = id.clone();
                    counter += 1;
                    blocks.push(list_block(id, false, items, &prefix));
                    index = next;
                    continue;
                }
                if !paragraph.text.is_empty() {
                    let id = format!("{doc_id}-b{counter}");
                    counter += 1;
                    if let Some(level) = paragraph.heading {
                        blocks.push(heading_block(id, level, &paragraph.text));
                    } else {
                        blocks.push(paragraph_block(id, &paragraph.text));
                    }
                }
            }
            "tbl" => {
                if let Some(table) = parse_docx_table(node, doc_id, &mut counter) {
                    blocks.push(table);
                }
            }
            "sdt" => {
                // Content controls: process nested paragraphs/tables in order.
                if let Some(content) = node
                    .descendants()
                    .find(|n| n.is_element() && n.tag_name().name() == "sdtContent")
                {
                    let nested: Vec<Node<'_, '_>> =
                        content.children().filter(|n| n.is_element()).collect();
                    // Move nested content into the current children list for plain processing.
                    children.splice(index + 1..index + 1, nested);
                }
            }
            _ => {}
        }
        index += 1;
    }

    let doc_title = meta
        .title
        .clone()
        .or_else(|| first_heading_text(&blocks))
        .or_else(|| Some(super::file_stem(path)));

    let mut sections: Vec<Value> = Vec::new();
    let mut current: Vec<Value> = Vec::new();
    let mut current_title = String::new();
    for block in blocks {
        let is_h1 = block.get("type").and_then(Value::as_str) == Some("heading")
            && block.get("level").and_then(Value::as_i64) == Some(1);
        if is_h1 && !current.is_empty() {
            let title = if current_title.is_empty() {
                doc_title.clone().unwrap_or_default()
            } else {
                current_title.clone()
            };
            let label = format!("Section {}", sections.len() + 1);
            sections.push(section(
                doc_id,
                sections.len(),
                &label,
                &title,
                std::mem::take(&mut current),
            ));
            current_title.clear();
        }
        if is_h1 {
            current_title = block
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
        }
        current.push(block);
    }
    if !current.is_empty() || sections.is_empty() {
        let title = if current_title.is_empty() {
            doc_title.clone().unwrap_or_else(|| "Document".to_string())
        } else {
            current_title
        };
        let label = format!("Section {}", sections.len() + 1);
        if current.is_empty() {
            current.push(paragraph_block(
                format!("{doc_id}-empty"),
                "This document contains no readable text.",
            ));
        }
        sections.push(section(
            doc_id,
            sections.len(),
            &label,
            &title,
            std::mem::take(&mut current),
        ));
    }

    let total_pages = sections.len() as i64;
    let summary = first_paragraph_text(&sections).map(|t| super::excerpt(&t, 240));

    Ok(ParsedDocument {
        title: doc_title,
        subtitle: None,
        authors: meta.authors,
        year: meta.year,
        publisher: meta.publisher,
        summary,
        total_pages,
        sections: Some(sections),
        cover_image: office_thumbnail(path),
        ..ParsedDocument::default()
    })
}

fn docx_relationships(archive: &mut ZipArchive<File>) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let Some(raw) = read_zip_text(archive, "word/_rels/document.xml.rels") else {
        return map;
    };
    let Ok(doc) = roxmltree::Document::parse(&raw) else {
        return map;
    };
    for node in doc
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "Relationship")
    {
        let (Some(id), Some(target)) = (node.attribute("Id"), node.attribute("Target")) else {
            continue;
        };
        if node.attribute("TargetMode") == Some("External") {
            continue;
        }
        let path = match target.strip_prefix('/') {
            Some(stripped) => stripped.to_string(),
            None => resolve_zip_href("word", target),
        };
        map.insert(id.to_string(), path);
    }
    map
}

/// Add `image` blocks for every `a:blip r:embed` inside a paragraph.
#[allow(clippy::too_many_arguments)]
fn push_docx_images(
    node: Node<'_, '_>,
    archive: &mut ZipArchive<File>,
    rels: &std::collections::HashMap<String, String>,
    blocks: &mut Vec<Value>,
    counter: &mut usize,
    doc_id: &str,
    budget: &mut EmbedImageBudget,
) {
    for blip in node
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "blip")
    {
        let Some(rid) = blip
            .attributes()
            .find(|a| a.name() == "embed")
            .map(|a| a.value())
        else {
            continue;
        };
        let Some(path) = rels.get(rid) else {
            continue;
        };
        let Some(src) = zip_image_data_url(archive, path, budget) else {
            continue;
        };
        let alt = node
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "docPr")
            .and_then(|n| n.attribute("descr"))
            .unwrap_or("")
            .to_string();
        let id = format!("{doc_id}-b{counter}");
        *counter += 1;
        blocks.push(serde_json::json!({
            "id": id,
            "type": "image",
            "src": src,
            "alt": normalize_text(&alt),
        }));
    }
}

struct Paragraph {
    text: String,
    heading: Option<u8>,
    numbered: bool,
}

fn parse_paragraph(node: Node<'_, '_>) -> Paragraph {
    let mut text = String::new();
    for desc in node.descendants() {
        if !desc.is_element() {
            continue;
        }
        match desc.tag_name().name() {
            "t" => {
                if let Some(t) = desc.text() {
                    text.push_str(t);
                }
            }
            "tab" => text.push(' '),
            "br" | "cr" => text.push('\n'),
            "noBreakHyphen" => text.push('-'),
            _ => {}
        }
    }

    let style = node
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "pStyle")
        .and_then(|n| n.attribute("val"))
        .unwrap_or("");

    let heading = heading_level(style).or_else(|| {
        let outline = node
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "outlineLvl")
            .and_then(|n| n.attribute("val"))?;
        let level = outline.parse::<u8>().ok()? + 1;
        Some(level.clamp(1, 3))
    });

    let numbered = node
        .descendants()
        .any(|n| n.is_element() && n.tag_name().name() == "numPr")
        || {
            let lower = style.to_ascii_lowercase();
            lower.contains("list") || lower.contains("bullet") || lower.contains("number")
        };

    Paragraph {
        text: normalize_text(&text),
        heading,
        numbered,
    }
}

fn heading_level(style: &str) -> Option<u8> {
    let lower = style.to_ascii_lowercase().replace([' ', '-', '_'], "");
    if lower == "title" {
        return Some(1);
    }
    if let Some(rest) = lower.strip_prefix("heading") {
        return rest.parse::<u8>().ok().map(|n| n.clamp(1, 3));
    }
    if let Some(rest) = lower.strip_prefix("überschrift") {
        return rest.parse::<u8>().ok().map(|n| n.clamp(1, 3));
    }
    if let Some(rest) = lower.strip_prefix("titre") {
        return rest.parse::<u8>().ok().map(|n| n.clamp(1, 3));
    }
    None
}

fn parse_docx_table(
    table: Node<'_, '_>,
    doc_id: &str,
    counter: &mut usize,
) -> Option<Value> {
    let rows: Vec<Vec<String>> = table
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "tr")
        .map(|tr| {
            tr.children()
                .filter(|n| n.is_element() && n.tag_name().name() == "tc")
                .map(|tc| {
                    let mut cell_text: Vec<String> = Vec::new();
                    for p in tc
                        .descendants()
                        .filter(|n| n.is_element() && n.tag_name().name() == "p")
                    {
                        let mut text = String::new();
                        for desc in p.descendants() {
                            if desc.is_element() && desc.tag_name().name() == "t" {
                                if let Some(t) = desc.text() {
                                    text.push_str(t);
                                }
                            }
                        }
                        let normalized = normalize_text(&text);
                        if !normalized.is_empty() {
                            cell_text.push(normalized);
                        }
                    }
                    cell_text.join(" ")
                })
                .collect::<Vec<String>>()
        })
        .filter(|row| !row.is_empty())
        .collect();

    if rows.is_empty() {
        return None;
    }
    let mut rows = rows;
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

fn first_paragraph_text(sections: &[Value]) -> Option<String> {
    for section in sections {
        if let Some(Value::Array(blocks)) = section.get("blocks") {
            for block in blocks {
                if block.get("type").and_then(Value::as_str) == Some("paragraph") {
                    if let Some(t) = block.get("text").and_then(Value::as_str) {
                        if !t.trim().is_empty() {
                            return Some(t.to_string());
                        }
                    }
                }
            }
        }
    }
    None
}
