use std::fs::File;
use std::io::Read;
use std::path::Path;
use calamine::{open_workbook_auto, Data, DataType, Reader};
use serde_json::{json, Value};

use super::{normalize_text, ParsedDocument};

const MAX_ROWS: usize = 1000;
const MAX_COLS: usize = 60;
/// Keep the stored/JSON payload bounded even for very wide sheets: the grid is
/// cut to `MAX_ROWS`, `MAX_COLS` and at most this many cells per sheet.
const MAX_CELLS: usize = 24_000;

pub fn parse(path: &Path, doc_id: &str) -> Result<ParsedDocument, String> {
    let meta = super::read_office_core_properties(path).unwrap_or_default();
    let mut workbook = open_workbook_auto(path)
        .map_err(|e| format!("Could not open spreadsheet: {e}"))?;
    let sheet_names = workbook.sheet_names();

    let mut sheets: Vec<Value> = Vec::new();
    for name in sheet_names {
        let range = match workbook.worksheet_range(&name) {
            Ok(range) => range,
            Err(_) => continue,
        };
        let formulas = workbook.worksheet_formula(&name).ok();
        let range_start = range.start().unwrap_or((0, 0));
        let total_rows = range.rows().count();
        let total_cols = range.width();
        let width = total_cols.clamp(1, MAX_COLS);
        let row_limit = MAX_ROWS.min((MAX_CELLS / width.max(1)).max(1));
        let columns: Vec<String> = (0..width).map(column_name).collect();

        let mut rows: Vec<Value> = Vec::new();
        for (ri, row) in range.rows().take(row_limit).enumerate() {
            let mut cells: Vec<Value> = Vec::with_capacity(width);
            for ci in 0..width {
                let data = row.get(ci).unwrap_or(&Data::Empty);
                let value = data_to_string(data);
                let mut cell = json!({ "value": value });
                if ri == 0 && !value.is_empty() {
                    cell["bold"] = Value::Bool(true);
                    cell["highlight"] = Value::String("header".to_string());
                } else if matches!(data, Data::Float(_) | Data::Int(_)) {
                    cell["align"] = Value::String("right".to_string());
                }
                if let Some(formulas) = &formulas {
                    let abs_row = range_start.0 + ri as u32;
                    let abs_col = range_start.1 + ci as u32;
                    if let Some(formula) = formulas.get_value((abs_row, abs_col)) {
                        if !formula.is_empty() {
                            let formula = if formula.starts_with('=') {
                                formula.to_string()
                            } else {
                                format!("={formula}")
                            };
                            cell["formula"] = Value::String(formula);
                        }
                    }
                }
                cells.push(cell);
            }
            rows.push(Value::Array(cells));
        }

        if rows.is_empty() {
            rows.push(json!([
                { "value": "(empty sheet)", "muted": true },
            ]));
        }

        let mut sheet = json!({
            "id": format!("{doc_id}-sh{}", sheets.len() + 1),
            "name": name,
            "columns": columns,
            "rows": rows,
        });
        let truncated_rows = total_rows > row_limit;
        let truncated_cols = total_cols > MAX_COLS;
        if truncated_rows || truncated_cols {
            let mut note = String::from("Showing ");
            if truncated_rows {
                note.push_str(&format!("the first {row_limit} of {total_rows} rows"));
            }
            if truncated_cols {
                if truncated_rows {
                    note.push_str(" and ");
                }
                note.push_str(&format!("the first {MAX_COLS} of {total_cols} columns"));
            }
            note.push('.');
            sheet["note"] = Value::String(note);
        }
        sheets.push(sheet);
    }

    if sheets.is_empty() {
        sheets.push(json!({
            "id": format!("{doc_id}-sh1"),
            "name": "Sheet1",
            "columns": ["A", "B", "C"],
            "rows": [[{ "value": "This workbook contains no readable sheets.", "muted": true }]],
        }));
    }

    let summary = sheets
        .first()
        .and_then(|sheet| {
            let name = sheet.get("name").and_then(Value::as_str).unwrap_or("Sheet");
            let rows = sheet.get("rows").and_then(Value::as_array)?;
            let first_values: Vec<&str> = rows
                .iter()
                .take(3)
                .filter_map(|row| {
                    row.as_array().and_then(|cells| {
                        cells
                            .iter()
                            .find_map(|c| c.get("value").and_then(Value::as_str))
                    })
                })
                .collect();
            Some(format!("{name}: {}", first_values.join(" · ")))
        })
        .map(|t| super::excerpt(&t, 240));

    Ok(ParsedDocument {
        title: meta.title.or_else(|| Some(super::file_stem(path))),
        subtitle: None,
        authors: meta.authors,
        year: meta.year,
        publisher: meta.publisher,
        summary,
        total_pages: sheets.len() as i64,
        sheets: Some(sheets),
        cover_image: super::office_thumbnail(path),
        ..ParsedDocument::default()
    })
}

pub fn parse_csv(path: &Path, doc_id: &str) -> Result<ParsedDocument, String> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|e| format!("Could not open CSV: {e}"))?
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Could not read CSV: {e}"))?;
    let raw = String::from_utf8_lossy(&bytes).into_owned();
    let raw = raw.strip_prefix('\u{feff}').unwrap_or(&raw);

    let delimiter = detect_delimiter(raw);
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(delimiter)
        .from_reader(raw.as_bytes());

    let mut records: Vec<Vec<String>> = Vec::new();
    for record in reader.records().take(MAX_ROWS) {
        let record = record.map_err(|e| format!("Could not parse CSV: {e}"))?;
        records.push(
            record
                .iter()
                .take(MAX_COLS)
                .map(|cell| normalize_text(cell))
                .collect(),
        );
    }

    let width = records.iter().map(Vec::len).max().unwrap_or(3).clamp(1, MAX_COLS);
    let row_limit = MAX_ROWS.min((MAX_CELLS / width.max(1)).max(1));
    records.truncate(row_limit);
    let columns: Vec<String> = (0..width).map(column_name).collect();
    let mut rows: Vec<Value> = Vec::new();
    for (ri, record) in records.iter().enumerate() {
        let mut cells: Vec<Value> = Vec::with_capacity(width);
        for ci in 0..width {
            let value = record.get(ci).cloned().unwrap_or_default();
            let mut cell = json!({ "value": value });
            if ri == 0 && !value.is_empty() {
                cell["bold"] = Value::Bool(true);
                cell["highlight"] = Value::String("header".to_string());
            }
            cells.push(cell);
        }
        rows.push(Value::Array(cells));
    }
    if rows.is_empty() {
        rows.push(json!([{ "value": "(empty file)", "muted": true }]));
    }

    let sheet = json!({
        "id": format!("{doc_id}-sh1"),
        "name": super::file_stem(path),
        "columns": columns,
        "rows": rows,
    });

    Ok(ParsedDocument {
        title: Some(super::file_stem(path)),
        summary: records.first().map(|row| super::excerpt(&row.join(" · "), 240)),
        total_pages: 1,
        sheets: Some(vec![sheet]),
        ..ParsedDocument::default()
    })
}

fn detect_delimiter(raw: &str) -> u8 {
    let first_line = raw.lines().next().unwrap_or("");
    let mut best = (b',', 0usize);
    for candidate in [b',', b';', b'\t', b'|'] {
        let count = first_line.bytes().filter(|b| *b == candidate).count();
        if count > best.1 {
            best = (candidate, count);
        }
    }
    best.0
}

fn data_to_string(data: &Data) -> String {
    match data {
        Data::Empty => String::new(),
        Data::String(s) => normalize_text(s),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                let rounded = (f * 10_000.0).round() / 10_000.0;
                format!("{rounded}")
            }
        }
        Data::Bool(b) => {
            if *b {
                "TRUE".to_string()
            } else {
                "FALSE".to_string()
            }
        }
        Data::DateTime(_) => data
            .as_datetime()
            .map(|dt| {
                if dt.time() == chrono::NaiveTime::MIN {
                    dt.format("%Y-%m-%d").to_string()
                } else {
                    dt.format("%Y-%m-%d %H:%M").to_string()
                }
            })
            .unwrap_or_else(|| data.to_string()),
        Data::DateTimeIso(s) => s.clone(),
        Data::DurationIso(s) => s.clone(),
        Data::Error(e) => format!("#{e:?}"),
    }
}

fn column_name(mut index: usize) -> String {
    let mut name = String::new();
    loop {
        name.insert(0, (b'A' + (index % 26) as u8) as char);
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    name
}
