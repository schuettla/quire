use std::path::Path;

use serde_json::Value;

use super::{
    extract_year, heading_block, list_block, normalize_text, paragraph_block, quote_block,
    section, table_block, ParsedDocument,
};

pub fn parse_file(path: &Path, doc_id: &str) -> Result<ParsedDocument, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Could not read text file: {e}"))?;
    let raw = decode_text(&bytes);
    let mut parsed = parse_str(&raw, doc_id);
    if parsed.title.is_none() {
        parsed.title = Some(super::file_stem(path));
    }
    Ok(parsed)
}

fn decode_text(bytes: &[u8]) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

struct SectionBuilder {
    blocks: Vec<Value>,
    title: String,
}

impl SectionBuilder {
    fn new() -> Self {
        Self {
            blocks: Vec::new(),
            title: String::new(),
        }
    }
}

pub fn parse_str(source: &str, doc_id: &str) -> ParsedDocument {
    let normalized = source.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = normalized.lines().collect();
    let mut sections: Vec<Value> = Vec::new();
    let mut current = SectionBuilder::new();
    let mut counter = 0usize;
    let mut first_title: Option<String> = None;
    let mut pending_section_title: Option<String> = None;

    let flush = |sections: &mut Vec<Value>, current: &mut SectionBuilder, title: Option<&str>| {
        if current.blocks.is_empty() {
            return;
        }
        let label = format!("Section {}", sections.len() + 1);
        let inferred = if current.title.trim().is_empty() {
            first_heading(current.blocks.as_slice()).unwrap_or_default()
        } else {
            current.title.clone()
        };
        let final_title = title.unwrap_or(&inferred);
        sections.push(section(
            doc_id,
            sections.len(),
            &label,
            final_title,
            std::mem::take(&mut current.blocks),
        ));
    };

    let mut i = 0usize;
    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();
        if trimmed.is_empty() {
            i += 1;
            continue;
        }

        // Fenced code block: keep the code as a monospace callout paragraph.
        if trimmed.starts_with("```") {
            let language = trimmed.trim_start_matches('`').trim().to_string();
            let mut code: Vec<String> = Vec::new();
            i += 1;
            while i < lines.len() && !lines[i].trim().starts_with("```") {
                code.push(lines[i].to_string());
                i += 1;
            }
            if i < lines.len() {
                i += 1;
            }
            let text = code.join("\n");
            if !text.trim().is_empty() {
                let id = format!("{doc_id}-b{counter}");
                counter += 1;
                let label = if language.is_empty() {
                    "CODE".to_string()
                } else {
                    format!("CODE · {}", language.to_uppercase())
                };
                current.blocks.push(super::callout_block(id, &label, &text, "neutral"));
            }
            continue;
        }

        // ATX heading
        if let Some((level, text)) = parse_atx_heading(trimmed) {
            let id = format!("{doc_id}-b{counter}");
            counter += 1;
            if level == 1 {
                if !current.blocks.is_empty() {
                    let title = pending_section_title.take();
                    flush(&mut sections, &mut current, title.as_deref());
                }
                if first_title.is_none() {
                    first_title = Some(text.clone());
                }
                current.title = text.clone();
                pending_section_title = Some(text.clone());
            }
            current.blocks.push(heading_block(id, level, &text));
            i += 1;
            continue;
        }

        // Setext heading (Title on one line, === on the next)
        if i + 1 < lines.len() {
            let next = lines[i + 1].trim();
            if !next.is_empty() && next.chars().all(|c| c == '=') {
                let text = normalize_text(trimmed);
                let id = format!("{doc_id}-b{counter}");
                counter += 1;
                if !current.blocks.is_empty() {
                    let title = pending_section_title.take();
                    flush(&mut sections, &mut current, title.as_deref());
                }
                if first_title.is_none() {
                    first_title = Some(text.clone());
                }
                current.title = text.clone();
                pending_section_title = Some(text.clone());
                current.blocks.push(heading_block(id, 1, &text));
                i += 2;
                continue;
            }
            if !next.is_empty()
                && next.chars().all(|c| c == '-')
                && next.len() >= 3
                && !trimmed.contains('|')
            {
                let text = normalize_text(trimmed);
                let id = format!("{doc_id}-b{counter}");
                counter += 1;
                current.blocks.push(heading_block(id, 2, &text));
                i += 2;
                continue;
            }
        }

        // Thematic break
        if trimmed.len() >= 3
            && (trimmed.chars().all(|c| c == '-')
                || trimmed.chars().all(|c| c == '*')
                || trimmed.chars().all(|c| c == '_'))
        {
            i += 1;
            continue;
        }

        // Blockquote
        if trimmed.starts_with('>') {
            let mut quote_lines: Vec<String> = Vec::new();
            while i < lines.len() {
                let l = lines[i].trim();
                if let Some(rest) = l.strip_prefix('>') {
                    quote_lines.push(rest.trim_start_matches(' ').to_string());
                    i += 1;
                } else {
                    break;
                }
            }
            let text = quote_lines.join(" ");
            if !text.trim().is_empty() {
                let id = format!("{doc_id}-b{counter}");
                counter += 1;
                current.blocks.push(quote_block(id, &text, None));
            }
            continue;
        }

        // List
        if let Some((ordered, _)) = parse_list_marker(trimmed) {
            let mut items: Vec<String> = Vec::new();
            while i < lines.len() {
                let l = lines[i].trim();
                if l.is_empty() {
                    break;
                }
                if let Some((same_ordered, item)) = parse_list_marker(l) {
                    if same_ordered != ordered {
                        break;
                    }
                    items.push(item.to_string());
                    i += 1;
                } else if items.is_empty() {
                    break;
                } else if lines[i].starts_with(' ') || lines[i].starts_with('\t') {
                    // continuation of the previous item
                    if let Some(last) = items.last_mut() {
                        last.push(' ');
                        last.push_str(l);
                    }
                    i += 1;
                } else {
                    break;
                }
            }
            if !items.is_empty() {
                let id = format!("{doc_id}-b{counter}");
                let prefix = id.clone();
                counter += 1;
                current.blocks.push(list_block(id, ordered, items, &prefix));
            }
            continue;
        }

        // Markdown table
        if trimmed.contains('|') && i + 1 < lines.len() {
            let separator = lines[i + 1].trim();
            if is_table_separator(separator) {
                let headers = split_table_row(trimmed);
                let mut rows: Vec<Vec<String>> = Vec::new();
                i += 2;
                while i < lines.len() {
                    let row = lines[i].trim();
                    if row.is_empty() || !row.contains('|') {
                        break;
                    }
                    rows.push(split_table_row(row));
                    i += 1;
                }
                let id = format!("{doc_id}-b{counter}");
                counter += 1;
                current.blocks.push(table_block(id, headers, rows, None));
                continue;
            }
        }

        // Paragraph (join continuation lines until a blank line or a new block)
        let mut paragraph_lines: Vec<String> = Vec::new();
        while i < lines.len() {
            let l = lines[i].trim();
            if l.is_empty() {
                break;
            }
            if !paragraph_lines.is_empty() && starts_block(lines.as_slice(), i) {
                break;
            }
            paragraph_lines.push(l.to_string());
            i += 1;
        }
        let text = paragraph_lines.join(" ");
        if !text.trim().is_empty() {
            let id = format!("{doc_id}-b{counter}");
            counter += 1;
            current.blocks.push(paragraph_block(id, &text));
        }
    }

    let title = pending_section_title.take();
    flush(&mut sections, &mut current, title.as_deref());

    if sections.is_empty() {
        let id = format!("{doc_id}-empty");
        let blocks = vec![super::callout_block(
            id,
            "EMPTY DOCUMENT",
            "This file contains no readable text.",
            "warn",
        )];
        sections.push(section(
            doc_id,
            0,
            "Section 1",
            first_title.as_deref().unwrap_or("Empty document"),
            blocks,
        ));
    }

    let total_pages = sections.len() as i64;
    let summary = super::first_paragraph(&ParsedDocument {
        sections: Some(sections.clone()),
        ..ParsedDocument::default()
    });

    ParsedDocument {
        title: first_title,
        authors: Vec::new(),
        year: extract_year(""),
        total_pages,
        summary,
        sections: Some(sections),
        ..ParsedDocument::default()
    }
}

fn parse_atx_heading(line: &str) -> Option<(u8, String)> {
    let hashes = line.chars().take_while(|c| *c == '#').count();
    if hashes == 0 || hashes > 6 {
        return None;
    }
    let rest = line[hashes..].trim_start();
    if rest.is_empty() {
        return None;
    }
    let text = rest.trim_end_matches('#').trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some((hashes.min(3) as u8, text))
    }
}

fn parse_list_marker(line: &str) -> Option<(bool, &str)> {
    for marker in ["- ", "* ", "+ "] {
        if let Some(rest) = line.strip_prefix(marker) {
            return Some((false, rest.trim()));
        }
    }
    let digits = line.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits > 0 {
        let rest = &line[digits..];
        if let Some(item) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")) {
            return Some((true, item.trim()));
        }
    }
    None
}

fn starts_block(lines: &[&str], index: usize) -> bool {
    let line = lines[index].trim();
    if line.is_empty() {
        return true;
    }
    if parse_atx_heading(line).is_some() || line.starts_with('>') || line.starts_with("```") {
        return true;
    }
    if parse_list_marker(line).is_some() {
        return true;
    }
    if index + 1 < lines.len() {
        let next = lines[index + 1].trim();
        if !next.is_empty()
            && (next.chars().all(|c| c == '=') || next.chars().all(|c| c == '-'))
        {
            return true;
        }
    }
    false
}

fn is_table_separator(line: &str) -> bool {
    if !line.contains('-') {
        return false;
    }
    line.trim_matches('|')
        .split('|')
        .all(|cell| {
            let cell = cell.trim();
            !cell.is_empty()
                && cell
                    .chars()
                    .all(|c| c == '-' || c == ':' || c == ' ')
        })
}

fn split_table_row(line: &str) -> Vec<String> {
    let trimmed = line.trim().trim_matches('|');
    trimmed.split('|').map(|c| c.trim().to_string()).collect()
}

fn first_heading(blocks: &[Value]) -> Option<String> {
    blocks.iter().find_map(|b| {
        if b.get("type").and_then(Value::as_str) == Some("heading") {
            b.get("text").and_then(Value::as_str).map(str::to_string)
        } else {
            None
        }
    })
}
