use std::collections::hash_map::DefaultHasher;
use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{Datelike, SecondsFormat, Utc};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::{json, Value};
use tauri::{Emitter, State};
use uuid::Uuid;

use crate::db::Db;
use crate::models::*;
use crate::parsers;

pub struct AppState {
    pub db: Db,
    pub pdfium_dirs: Vec<PathBuf>,
    pub watcher: Option<FolderWatcher>,
    /// Files/folders passed on the command line for this launch, consumed once
    /// by the frontend after it has mounted.
    pub pending_paths: Mutex<Vec<String>>,
}

/// Watches every indexed folder and rescans shortly after files change on disk,
/// so edits made in other programs show up without pressing Rescan.
pub struct FolderWatcher {
    watcher: Mutex<RecommendedWatcher>,
    watched: Mutex<HashSet<PathBuf>>,
}

impl FolderWatcher {
    pub fn new(app: tauri::AppHandle, db: Db, pdfium_dirs: Vec<PathBuf>) -> Result<Self, String> {
        let scheduled = Arc::new(AtomicBool::new(false));
        let schedule = scheduled.clone();
        let pending_paths: Arc<Mutex<HashSet<PathBuf>>> = Arc::new(Mutex::new(HashSet::new()));
        let pending = pending_paths.clone();
        let watcher = notify::recommended_watcher(
            move |event: Result<notify::Event, notify::Error>| {
                match &event {
                    // Opening a file only reads it; do not rescan on access events.
                    Ok(ev) if matches!(ev.kind, EventKind::Access(_)) => return,
                    Ok(ev) => {
                        if let Ok(mut paths) = pending.lock() {
                            for path in &ev.paths {
                                paths.insert(path.clone());
                            }
                        }
                    }
                    Err(_) => {}
                }
                if schedule.swap(true, Ordering::SeqCst) {
                    return;
                }
                let app = app.clone();
                let db = db.clone();
                let dirs = pdfium_dirs.clone();
                let schedule = schedule.clone();
                let pending = pending.clone();
                std::thread::spawn(move || loop {
                    std::thread::sleep(Duration::from_millis(700));
                    let changed: Vec<PathBuf> = pending
                        .lock()
                        .map(|mut paths| paths.drain().collect())
                        .unwrap_or_default();
                    let (mut added, mut updated, mut missing) = (0i64, 0i64, 0i64);
                    for folder in db.list_folders().unwrap_or_default() {
                        let folder_path = Path::new(&folder.path);
                        let relevant = changed.is_empty()
                            || changed
                                .iter()
                                .any(|p| p.starts_with(folder_path) || folder_path.starts_with(p));
                        if !relevant {
                            continue;
                        }
                        if !folder_path.is_dir() {
                            missing += db.mark_folder_missing(&folder.id).unwrap_or(0) as i64;
                            continue;
                        }
                        let report = scan_folder(Some(&app), &db, &dirs, &folder, true);
                        added += report.added;
                        updated += report.updated;
                        missing += report.missing;
                    }
                    if added + updated + missing > 0 {
                        let _ = app.emit(
                            "library-changed",
                            LibraryChanged {
                                added,
                                updated,
                                missing,
                            },
                        );
                    }
                    // If more events arrived while scanning, loop and scan again.
                    if !schedule.swap(false, Ordering::SeqCst) {
                        break;
                    }
                });
            },
        )
        .map_err(|e| format!("File watcher unavailable: {e}"))?;

        Ok(Self {
            watcher: Mutex::new(watcher),
            watched: Mutex::new(HashSet::new()),
        })
    }

    /// Add watches for newly tracked folders and drop watches for removed ones.
    pub fn sync(&self, db: &Db) {
        let desired: HashSet<PathBuf> = db
            .list_folders()
            .unwrap_or_default()
            .into_iter()
            .map(|f| PathBuf::from(f.path))
            .collect();
        let Ok(mut watched) = self.watched.lock() else {
            return;
        };
        let Ok(mut watcher) = self.watcher.lock() else {
            return;
        };
        let stale: Vec<PathBuf> = watched.difference(&desired).cloned().collect();
        for path in stale {
            let _ = watcher.unwatch(&path);
            watched.remove(&path);
        }
        for path in &desired {
            if !watched.contains(path) && watcher.watch(path, RecursiveMode::Recursive).is_ok() {
                watched.insert(path.clone());
            }
        }
    }
}

pub(crate) fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Windows canonicalization returns `\\?\C:\...` (or `\\?\UNC\...`) paths. Those
/// are correct for the OS but ugly in the UI, so strip the verbatim prefix.
fn display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    raw.into_owned()
}

fn clean_tags(tags: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for tag in tags {
        let tag = tag.trim().trim_start_matches('#').to_lowercase();
        if !tag.is_empty() && !out.contains(&tag) {
            out.push(tag);
        }
    }
    out
}

fn cover_for(format: &str, doc_id: &str) -> Value {
    let mut hasher = DefaultHasher::new();
    doc_id.hash(&mut hasher);
    let pick = (hasher.finish() % 3) as usize;
    match format {
        "epub" => {
            let palettes = [
                json!({ "variant": "cloth", "bg": "#2C3E50", "fg": "#F5F1E8", "accent": "#D6B66C", "imprint": "IMPORTED" }),
                json!({ "variant": "cloth", "bg": "#5C3A2E", "fg": "#FAF4EA", "accent": "#E5BE4B", "imprint": "IMPORTED" }),
                json!({ "variant": "architectural", "bg": "#E6E1D6", "fg": "#1C1B18", "accent": "#356496", "imprint": "IMPORTED" }),
            ];
            palettes[pick].clone()
        }
        "pdf" => json!({ "variant": "paper", "bg": "#FFFFFF", "fg": "#1C1B18", "accent": "#9E3D2E", "imprint": "IMPORTED PDF" }),
        "docx" => json!({ "variant": "memo", "bg": "#FFFFFF", "fg": "#1E293B", "accent": "#2E5B94", "imprint": "IMPORTED DOC" }),
        "pptx" => json!({ "variant": "deck", "bg": "#232B30", "fg": "#F7F4EE", "accent": "#D98245", "imprint": "IMPORTED DECK" }),
        _ => json!({ "variant": "sheet", "bg": "#FFFFFF", "fg": "#1C1B18", "accent": "#2B6E46", "imprint": "IMPORTED SHEET" }),
    }
}

fn build_document(
    request_title: Option<String>,
    request_author: Option<String>,
    parsed: &ParsedDocument,
    format: &str,
    file_size: String,
    publisher_fallback: String,
    collection_id: Option<String>,
    tags: Vec<String>,
    doc_id: &str,
    cover_format: &str,
) -> Document {
    let title = request_title
        .filter(|t| !t.trim().is_empty())
        .or_else(|| parsed.title.clone())
        .or_else(|| {
            // LaTeX-produced PDFs often carry no Title metadata; the file name is
            // a far better label than "Untitled Document".
            Path::new(&publisher_fallback)
                .file_stem()
                .and_then(|s| s.to_str())
                .map(|s| s.replace('_', " ").trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| "Untitled Document".to_string());
    let mut authors = if let Some(author) = request_author.filter(|a| !a.trim().is_empty()) {
        vec![author]
    } else {
        parsed.authors.clone()
    };
    if authors.is_empty() {
        authors.push("Unknown Author".to_string());
    }
    let year = parsed
        .year
        .unwrap_or_else(|| Utc::now().year() as i64);
    let publisher = parsed
        .publisher
        .clone()
        .filter(|p| !p.trim().is_empty())
        .unwrap_or(publisher_fallback);
    let summary = parsed
        .summary
        .clone()
        .or_else(|| {
            let probe = ParsedDocument {
                sections: parsed.sections.clone(),
                ..ParsedDocument::default()
            };
            parsers::first_paragraph(&probe).map(|t| parsers::excerpt(&t, 240))
        })
        .unwrap_or_default();
    let now = now_iso();

    let mut cover = cover_for(cover_format, doc_id);
    if let Some(image) = parsed.cover_image.as_deref() {
        if let Value::Object(map) = &mut cover {
            map.insert("image".to_string(), Value::String(image.to_string()));
        }
    }

    Document {
        id: doc_id.to_string(),
        title,
        subtitle: parsed.subtitle.clone(),
        authors,
        year,
        publisher,
        format: format.to_string(),
        file_size,
        total_pages: parsed.total_pages.max(1),
        current_index: 0,
        progress: 0.0,
        status: "unread".to_string(),
        starred: false,
        collection_id: collection_id.filter(|id| !id.is_empty()),
        tags: clean_tags(&tags),
        last_opened: now.clone(),
        added_at: now,
        doi: None,
        isbn: None,
        journal: None,
        summary,
        doc_note: String::new(),
        cover,
        is_imported_stub: None,
        sections: parsed.sections.clone(),
        slides: parsed.slides.clone(),
        sheets: parsed.sheets.clone(),
        source_path: None,
        folder_id: None,
        file_missing: false,
        file_mtime: None,
        file_bytes: None,
    }
}

#[tauri::command]
pub fn take_launch_paths(state: State<'_, AppState>) -> Vec<String> {
    state
        .pending_paths
        .lock()
        .map(|mut paths| std::mem::take(&mut *paths))
        .unwrap_or_default()
}

#[tauri::command]
pub fn load_workspace(state: State<'_, AppState>) -> Result<Workspace, String> {
    state.db.load_workspace()
}

#[tauri::command]
pub fn get_document_content(
    state: State<'_, AppState>,
    id: String,
) -> Result<DocumentContent, String> {
    state.db.get_document_content(&id)
}

#[tauri::command]
pub fn query_library(
    state: State<'_, AppState>,
    query: LibraryQuery,
) -> Result<LibraryPage, String> {
    state.db.query_library(&query)
}

/// Load one extracted inline image from a document's asset folder as a data URL.
#[tauri::command]
pub async fn get_document_asset(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> Result<String, String> {
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
    {
        return Err("Invalid asset name.".to_string());
    }
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        use base64::Engine as _;
        let mime = parsers::mime_for_asset_name(&name)
            .ok_or_else(|| "Unsupported image type.".to_string())?;
        let path = db.asset_dir(&id).join(&name);
        let bytes = std::fs::read(&path).map_err(|_| "That image is no longer available.".to_string())?;
        Ok(format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        ))
    })
    .await
    .map_err(|e| format!("Could not load that image: {e}"))?
}

/// Persistent background indexing worker. Jobs are stored in SQLite, so a
/// large folder import resumes automatically after a restart.
pub fn spawn_index_worker(app: tauri::AppHandle, db: Db, pdfium_dirs: Vec<PathBuf>) {
    let _ = db.reset_running_index_jobs();
    let _ = std::thread::Builder::new()
        .name("quire-indexer".to_string())
        .spawn(move || {
            let mut added = 0i64;
            let mut updated = 0i64;
            let mut last_emit = std::time::Instant::now();
            loop {
                match db.next_index_job() {
                    Ok(Some(job)) => {
                        let path = PathBuf::from(&job.source_path);
                        if !path.is_file() {
                            let _ = db.complete_index_job(job.id);
                            std::thread::sleep(Duration::from_millis(10));
                            continue;
                        }
                        let result = index_source_file(
                            &db,
                            &pdfium_dirs,
                            &path,
                            job.folder_id.as_deref(),
                            job.title.clone(),
                            job.author.clone(),
                            job.collection_id.clone(),
                            &job.tags,
                            job.explicit_open,
                        );
                        match result {
                            Ok(_) => {
                                let _ = db.complete_index_job(job.id);
                                if job.is_update {
                                    updated += 1;
                                } else {
                                    added += 1;
                                }
                            }
                            Err(error) => {
                                let _ = db.fail_index_job(job.id, job.attempts);
                                eprintln!(
                                    "Quire: could not index {}: {}",
                                    job.source_path, error
                                );
                            }
                        }
                        if last_emit.elapsed() >= Duration::from_millis(1200) {
                            if added + updated > 0 {
                                let _ = app.emit(
                                    "library-changed",
                                    LibraryChanged {
                                        added,
                                        updated,
                                        missing: 0,
                                    },
                                );
                                added = 0;
                                updated = 0;
                            }
                            last_emit = std::time::Instant::now();
                        }
                    }
                    Ok(None) => {
                        if added + updated > 0 {
                            let _ = app.emit(
                                "library-changed",
                                LibraryChanged {
                                    added,
                                    updated,
                                    missing: 0,
                                },
                            );
                            added = 0;
                            updated = 0;
                        }
                        last_emit = std::time::Instant::now();
                        std::thread::sleep(Duration::from_millis(700));
                    }
                    Err(_) => std::thread::sleep(Duration::from_millis(1500)),
                }
            }
        });
}

#[tauri::command]
pub fn update_document_meta(
    state: State<'_, AppState>,
    id: String,
    patch: DocumentMetaPatch,
) -> Result<(), String> {
    state.db.update_document_meta(&id, &patch)
}

#[tauri::command]
pub fn save_annotations(
    state: State<'_, AppState>,
    annotations: Vec<Annotation>,
) -> Result<(), String> {
    state.db.save_annotations(&annotations)
}

#[tauri::command]
pub fn save_bookmarks(state: State<'_, AppState>, bookmarks: Vec<Bookmark>) -> Result<(), String> {
    state.db.save_bookmarks(&bookmarks)
}

#[tauri::command]
pub fn save_collections(
    state: State<'_, AppState>,
    collections: Vec<Collection>,
) -> Result<(), String> {
    state.db.save_collections(&collections)
}

#[tauri::command]
pub fn save_notes(state: State<'_, AppState>, notes: Vec<NotebookNote>) -> Result<(), String> {
    state.db.save_notes(&notes)
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: ReaderSettings) -> Result<(), String> {
    state.db.save_settings(&settings)
}

/// Downscaled cover thumbnail for library cards, cached on disk per document.
fn cover_thumbnail(db: &Db, id: &str) -> Result<Option<String>, String> {
    use base64::Engine as _;
    let cache_path = db.thumbnail_path(id);
    if let Ok(bytes) = std::fs::read(&cache_path) {
        if !bytes.is_empty() {
            return Ok(Some(format!(
                "data:image/jpeg;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(&bytes)
            )));
        }
    }
    let Some(raw) = db.get_cover_image(id)? else {
        return Ok(None);
    };
    let Some((prefix, encoded)) = raw.split_once(',') else {
        return Ok(Some(raw));
    };
    if !prefix.contains(";base64") {
        return Ok(Some(raw));
    }
    let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(encoded) else {
        return Ok(Some(raw));
    };
    let Ok(image) = image::load_from_memory(&bytes) else {
        // Formats the image crate cannot decode (for example SVG) fall back to
        // the original data URL rather than losing the cover.
        return Ok(Some(raw));
    };
    let (width, height) = (image.width(), image.height());
    if width == 0 || height == 0 {
        return Ok(Some(raw));
    }
    let target_width = width.min(320);
    let target_height = ((height as f64) * (target_width as f64) / (width as f64)).round().max(1.0) as u32;
    let resized = if width > target_width {
        image.resize_exact(
            target_width,
            target_height,
            image::imageops::FilterType::Triangle,
        )
    } else {
        image
    };
    let rgb = resized.to_rgb8();
    let mut buffer: Vec<u8> = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buffer, 78);
    if encoder.encode_image(&rgb).is_err() {
        return Ok(Some(raw));
    }
    if let Some(parent) = cache_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&cache_path, &buffer);
    Ok(Some(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&buffer)
    )))
}

#[tauri::command]
pub async fn get_cover_image(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<String>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || cover_thumbnail(&db, &id))
        .await
        .map_err(|e| format!("Could not load that cover: {e}"))?
}

#[tauri::command]
pub fn search_documents(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<FtsHit>, String> {
    state
        .db
        .search_documents(&query, limit.unwrap_or(60).clamp(1, 200))
}

#[tauri::command]
pub async fn render_pdf_page(
    state: State<'_, AppState>,
    path: String,
    page_index: i32,
    width: Option<i32>,
    priority: Option<bool>,
) -> Result<String, String> {
    let pdfium_dir = parsers::pdfium_library_path(&state.pdfium_dirs);
    let width = width.unwrap_or(1400).clamp(200, 2400);
    let priority = priority.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        parsers::pdf::render_page_queued(
            Path::new(&path),
            page_index,
            width,
            pdfium_dir.as_deref(),
            priority,
        )
    })
    .await
    .map_err(|e| format!("Could not render that page: {e}"))?
}

#[tauri::command]
pub fn initialize_workspace(
    state: State<'_, AppState>,
    workspace: Workspace,
) -> Result<Workspace, String> {
    state.db.initialize_workspace(&workspace)
}

#[tauri::command]
pub fn save_workspace(state: State<'_, AppState>, workspace: Workspace) -> Result<(), String> {
    state.db.save_workspace(&workspace)
}

#[tauri::command]
pub fn delete_document(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.delete_document(&id)
}

#[tauri::command]
pub fn probe_file(path: String) -> Result<FileProbe, String> {
    let source = PathBuf::from(&path);
    if !source.is_file() {
        return Err("That file no longer exists.".to_string());
    }
    let kind = parsers::detect_kind(&source)?;
    let meta = parsers::probe_metadata(&source);
    let file_size = std::fs::metadata(&source)
        .map(|m| parsers::human_size(m.len()))
        .unwrap_or_default();
    let file_name = source
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Untitled")
        .to_string();
    Ok(FileProbe {
        path,
        title: meta.title.unwrap_or_else(|| parsers::file_stem(&source)),
        author: meta.authors.join(", "),
        file_size,
        format: parsers::format_for_kind(kind).to_string(),
        file_name,
    })
}

/// Index a file that already lives on the user's disk.
///
/// The file is read where it is. Nothing is copied into app data, so edits the
/// user makes in another program are picked up on the next scan.
fn index_source_file(
    db: &Db,
    pdfium_dirs: &[PathBuf],
    source: &Path,
    folder_id: Option<&str>,
    title: Option<String>,
    author: Option<String>,
    collection_id: Option<String>,
    tags: &[String],
    explicit: bool,
) -> Result<(Document, bool), String> {
    if !source.is_file() {
        return Err("That file no longer exists.".to_string());
    }
    let kind = parsers::detect_kind(source)?;
    let canonical = display_path(&source.canonicalize().unwrap_or_else(|_| source.to_path_buf()));
    if explicit {
        // Opening a file on purpose overrides an earlier "Remove from library".
        let _ = db.unignore_source(&canonical);
    }
    let (mtime, bytes) = file_signature(source);
    let existing = db.document_for_source(&canonical)?;
    // Opening a tracked file directly must not detach it from its folder; if it
    // was removed and reopened, re-associate it when it lives inside one.
    let inherited_folder = existing.as_ref().and_then(|d| d.folder_id.clone()).or_else(|| {
        let path = Path::new(&canonical);
        db.list_folders().ok().and_then(|folders| {
            folders
                .into_iter()
                .find(|f| path.starts_with(Path::new(&f.path)))
                .map(|f| f.id)
        })
    });

    let doc_id = existing
        .as_ref()
        .map(|d| d.id.clone())
        .unwrap_or_else(|| format!("doc-{}", Uuid::new_v4().simple()));

    let pdfium_dir = parsers::pdfium_library_path(pdfium_dirs);
    let mut parsed = parsers::parse_file(kind, source, &doc_id, pdfium_dir.as_deref())?;
    // Move embedded base64 images out of the parsed content into asset files.
    let asset_dir = db.asset_dir(&doc_id);
    let _ = std::fs::remove_dir_all(&asset_dir);
    let _ = parsers::externalize_parsed_assets(&mut parsed, &asset_dir);

    let publisher_fallback = source
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Local file")
        .to_string();
    let file_size = std::fs::metadata(source)
        .map(|m| parsers::human_size(m.len()))
        .unwrap_or_default();

    let mut doc = build_document(
        title,
        author,
        &parsed,
        parsers::format_for_kind(kind),
        file_size,
        publisher_fallback,
        collection_id.clone(),
        tags.to_vec(),
        &doc_id,
        parsers::format_for_kind(kind),
    );
    doc.source_path = Some(canonical);
    doc.folder_id = folder_id
        .map(|s| s.to_string())
        .or(inherited_folder);
    doc.file_missing = false;
    doc.file_mtime = mtime;
    doc.file_bytes = bytes;

    match existing {
        Some(old) => {
            // Re-parsing must not throw away the reader's own state.
            doc.current_index = old.current_index;
            doc.progress = old.progress;
            doc.status = old.status;
            doc.starred = old.starred;
            doc.collection_id = old.collection_id;
            doc.tags = old.tags;
            doc.added_at = old.added_at;
            doc.last_opened = old.last_opened;
            doc.doc_note = old.doc_note;
            db.replace_document(&doc)?;
            Ok((doc, false))
        }
        None => {
            db.insert_document(&doc, None)?;
            Ok((doc, true))
        }
    }
}

fn file_signature(path: &Path) -> (Option<i64>, Option<i64>) {
    let Ok(meta) = std::fs::metadata(path) else {
        return (None, None);
    };
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64);
    (mtime, Some(meta.len() as i64))
}

/// Walk a directory and return every file Quire can read.
fn collect_supported_files(root: &Path, recursive: bool, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    let mut children: Vec<PathBuf> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            if recursive {
                children.push(path);
            }
            continue;
        }
        if path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| {
                matches!(
                    e.to_ascii_lowercase().as_str(),
                    "epub"
                        | "pdf"
                        | "docx"
                        | "pptx"
                        | "xlsx"
                        | "xls"
                        | "ods"
                        | "xlsb"
                        | "csv"
                        | "txt"
                        | "md"
                        | "markdown"
                        | "text"
                )
            })
            .unwrap_or(false)
        {
            out.push(path);
        }
    }
    for child in children {
        collect_supported_files(&child, recursive, out);
    }
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanProgress {
    folder: String,
    done: i64,
    total: i64,
    file: String,
}

fn scan_folder(
    app: Option<&tauri::AppHandle>,
    db: &Db,
    _pdfium_dirs: &[PathBuf],
    folder: &LibraryFolder,
    recursive: bool,
) -> ScanReport {
    let mut report = ScanReport::default();
    let mut files = Vec::new();
    collect_supported_files(Path::new(&folder.path), recursive, &mut files);
    files.sort();

    // Load the source fingerprint index in one query instead of issuing several
    // lookups per file on disk.
    let records = db.source_records().unwrap_or_default();
    let ignored = db.ignored_sources().unwrap_or_default();
    let mut by_source: std::collections::HashMap<String, crate::db::SourceRecord> =
        std::collections::HashMap::new();
    for record in records {
        if let Some(source) = &record.source_path {
            by_source.insert(source.clone(), record);
        }
    }

    let total = files.len() as i64;
    let mut seen: HashSet<String> = HashSet::with_capacity(files.len());
    let mut queued_jobs: Vec<IndexJob> = Vec::new();
    for (done, path) in files.iter().enumerate() {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();
        if let Some(app) = app {
            // Throttle progress events so a large scan does not flood the webview.
            if done == 0 || done % 10 == 0 || done as i64 + 1 == total {
                let _ = app.emit(
                    "library-scan",
                    ScanProgress {
                        folder: folder.name.clone(),
                        done: done as i64,
                        total,
                        file: name.clone(),
                    },
                );
            }
        }
        let fingerprint = file_signature(path);
        let lookup_key = path.to_string_lossy().into_owned();
        let canonical_key =
            display_path(&path.canonicalize().unwrap_or_else(|_| path.to_path_buf()));
        seen.insert(canonical_key.clone());
        // Files the reader removed from the library stay out of folder scans.
        if ignored.contains(&lookup_key) || ignored.contains(&canonical_key) {
            continue;
        }
        let known = by_source.get(&canonical_key).or_else(|| by_source.get(&lookup_key));
        match known {
            Some(existing)
                if existing.file_mtime == fingerprint.0 && existing.file_bytes == fingerprint.1 =>
            {
                if existing.file_missing {
                    let _ = db.mark_missing(&existing.id, false);
                }
                report.unchanged += 1;
            }
            known => {
                let is_known = known.is_some();
                queued_jobs.push(IndexJob {
                    id: 0,
                    doc_id: known.map(|record| record.id.clone()).unwrap_or_default(),
                    source_path: canonical_key.clone(),
                    folder_id: Some(folder.id.clone()),
                    is_update: is_known,
                    title: None,
                    author: None,
                    collection_id: None,
                    tags: Vec::new(),
                    explicit_open: false,
                    attempts: 0,
                });
            }
        }
    }
    if !queued_jobs.is_empty() {
        match db.enqueue_index_jobs(&queued_jobs) {
            Ok(()) => {
                for job in &queued_jobs {
                    if job.is_update {
                        report.updated += 1;
                    } else {
                        report.added += 1;
                    }
                }
            }
            Err(e) => report
                .skipped
                .push(format!("Could not queue indexing jobs: {e}")),
        }
    }

    // Anything still pointing into this folder that was not seen on disk has
    // been moved or deleted. Keep the row (and its annotations) but flag it.
    for record in by_source.values() {
        if record.folder_id.as_deref() != Some(folder.id.as_str()) || record.file_missing {
            continue;
        }
        let Some(source) = &record.source_path else {
            continue;
        };
        if !seen.contains(source) {
            if db.mark_missing(&record.id, true).is_ok() {
                report.missing += 1;
            }
        }
    }

    let scanned = LibraryFolder {
        last_scan: now_iso(),
        ..folder.clone()
    };
    let _ = db.insert_folder(&scanned);
    report.folders = db.list_folders().unwrap_or_default();
    report
}

/// Register a directory as a library folder, reusing an existing row when the
/// same path is added twice.
fn ensure_folder(db: &Db, root: &Path) -> Result<LibraryFolder, String> {
    let canonical = display_path(
        &root
            .canonicalize()
            .map_err(|e| format!("Could not open that folder: {e}"))?,
    );
    let name = root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Library")
        .to_string();
    let folder = db
        .list_folders()?
        .into_iter()
        .find(|f| f.path == canonical)
        .unwrap_or(LibraryFolder {
            id: format!("dir-{}", Uuid::new_v4().simple()),
            path: canonical,
            name,
            added_at: now_iso(),
            last_scan: String::new(),
            doc_count: 0,
            missing_count: 0,
        });
    db.insert_folder(&folder)?;
    Ok(folder)
}

#[tauri::command]
pub async fn add_library_folder(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
    recursive: Option<bool>,
) -> Result<ScanReport, String> {
    let root = PathBuf::from(&path);
    if !root.is_dir() {
        return Err("That folder no longer exists.".to_string());
    }
    let db = state.db.clone();
    let pdfium_dirs = state.pdfium_dirs.clone();
    let recursive = recursive.unwrap_or(true);
    let folder = ensure_folder(&db, &root)?;
    if let Some(watcher) = &state.watcher {
        watcher.sync(&state.db);
    }

    tauri::async_runtime::spawn_blocking(move || {
        scan_folder(Some(&app), &db, &pdfium_dirs, &folder, recursive)
    })
    .await
    .map_err(|e| format!("The folder scan stopped unexpectedly: {e}"))
}

/// Handle files and folders dropped onto the window.
#[tauri::command]
pub async fn open_paths(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> Result<DropResult, String> {
    let db = state.db.clone();
    let pdfium_dirs = state.pdfium_dirs.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<DropResult, String> {
        let mut result = DropResult::default();
        for raw in paths {
            let path = PathBuf::from(&raw);
            if path.is_dir() {
                match ensure_folder(&db, &path) {
                    Ok(folder) => {
                        let report = scan_folder(Some(&app), &db, &pdfium_dirs, &folder, true);
                        result.added += report.added + report.updated;
                        result.skipped.extend(report.skipped);
                    }
                    Err(e) => result.skipped.push(format!("{raw}: {e}")),
                }
            } else if path.is_file() {
                match index_source_file(
                    &db,
                    &pdfium_dirs,
                    &path,
                    None,
                    None,
                    None,
                    None,
                    &[],
                    true,
                ) {
                    Ok((doc, _)) => {
                        result.added += 1;
                        if result.open_document_id.is_none() {
                            result.open_document_id = Some(doc.id);
                        }
                    }
                    Err(e) => result.skipped.push(format!("{raw}: {e}")),
                }
            } else {
                result.skipped.push(format!("{raw}: no longer exists"));
            }
        }
        result.folders = db.list_folders().unwrap_or_default();
        Ok(result)
    })
    .await
    .map_err(|e| format!("Could not open those files: {e}"))??;
    if let Some(watcher) = &state.watcher {
        watcher.sync(&state.db);
    }
    Ok(result)
}

#[tauri::command]
pub async fn rescan_library(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    folder_id: Option<String>,
) -> Result<ScanReport, String> {
    let db = state.db.clone();
    let pdfium_dirs = state.pdfium_dirs.clone();
    let folders = db.list_folders()?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut total = ScanReport::default();
        for folder in folders
            .iter()
            .filter(|f| folder_id.as_deref().map(|id| id == f.id).unwrap_or(true))
        {
            if !Path::new(&folder.path).is_dir() {
                // The folder itself is gone; flag everything inside it.
                total.missing += db.mark_folder_missing(&folder.id).unwrap_or(0) as i64;
                continue;
            }
            let report = scan_folder(Some(&app), &db, &pdfium_dirs, folder, true);
            total.added += report.added;
            total.updated += report.updated;
            total.missing += report.missing;
            total.unchanged += report.unchanged;
            total.skipped.extend(report.skipped);
            total.documents.extend(report.documents);
            total.folders = report.folders;
        }
        total
    })
    .await
    .map_err(|e| format!("The rescan stopped unexpectedly: {e}"))
}

#[tauri::command]
pub fn remove_library_folder(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.delete_folder(&id)?;
    if let Some(watcher) = &state.watcher {
        watcher.sync(&state.db);
    }
    Ok(())
}

/// Show a file in Windows Explorer. The path is only ever revealed, not opened.
#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if !target.exists() {
        return Err("That file is no longer at this location.".to_string());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", target.to_string_lossy()))
            .spawn()
            .map_err(|e| format!("Could not open Explorer: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("Could not open Finder: {e}"))?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let parent = target.parent().unwrap_or(&target);
        std::process::Command::new("xdg-open")
            .arg(parent)
            .spawn()
            .map_err(|e| format!("Could not open the file manager: {e}"))?;
        Ok(())
    }
}

#[tauri::command]
pub async fn import_document(
    state: State<'_, AppState>,
    request: ImportRequest,
) -> Result<Document, String> {
    let db = state.db.clone();
    let pdfium_dirs = state.pdfium_dirs.clone();
    let source = PathBuf::from(&request.path);
    tauri::async_runtime::spawn_blocking(move || {
        let (doc, _) = index_source_file(
            &db,
            &pdfium_dirs,
            &source,
            None,
            request.title,
            request.author,
            request.collection_id,
            &request.tags,
            true,
        )?;
        Ok(doc.metadata_only())
    })
    .await
    .map_err(|e| format!("Could not read that file: {e}"))?
}


#[tauri::command]
pub fn import_text(
    state: State<'_, AppState>,
    request: ImportTextRequest,
) -> Result<Document, String> {
    if request.text.trim().is_empty() {
        return Err("There is no text to import.".to_string());
    }
    let doc_id = format!("doc-{}", Uuid::new_v4().simple());
    let parsed = parsers::parse_text(&request.text, &doc_id);
    let format = match request.format.as_str() {
        "pdf" | "docx" | "epub" => request.format.as_str(),
        _ => "epub",
    };
    let bytes = request.text.as_bytes().len() as u64;
    let doc = build_document(
        request.title,
        request.author,
        &parsed,
        format,
        parsers::human_size(bytes),
        "Pasted Reading".to_string(),
        request.collection_id,
        request.tags,
        &doc_id,
        format,
    );
    state.db.insert_document(&doc, None)?;
    Ok(doc.metadata_only())
}

#[tauri::command]
pub fn write_export(path: String, contents: String) -> Result<(), String> {
    let destination = PathBuf::from(path);
    if let Some(parent) = destination.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create the export folder: {e}"))?;
        }
    }
    std::fs::write(&destination, contents)
        .map_err(|e| format!("Could not write {}: {e}", destination.display()))
}

#[tauri::command]
pub fn copy_text(text: String) -> Result<(), String> {
    let mut clipboard =
        arboard::Clipboard::new().map_err(|e| format!("Clipboard unavailable: {e}"))?;
    clipboard
        .set_text(text)
        .map_err(|e| format!("Could not copy to clipboard: {e}"))
}

/// Read a UTF-8 text file chosen by the user (used to restore a library backup).
#[tauri::command]
pub fn read_text_file(path: String) -> Result<String, String> {
    let meta = std::fs::metadata(&path).map_err(|e| format!("Could not open that file: {e}"))?;
    if meta.len() > 128 * 1024 * 1024 {
        return Err("That file is too large to read as a backup.".to_string());
    }
    std::fs::read_to_string(&path).map_err(|e| format!("Could not read that file: {e}"))
}


