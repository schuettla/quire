use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Condvar, Mutex, OnceLock};

use pdfium_render::prelude::*;
use serde_json::Value;

use super::{normalize_text, paragraph_block, section, ParsedDocument};

/// Pdfium can only be bound to a library once per process. The engine is
/// leaked so loaded documents can borrow it for `'static`, which in turn lets
/// us cache open `PdfDocument` handles between page turns.
struct PdfiumRef(&'static Pdfium);

// `Pdfium` stores an optional raw pointer to a system font provider. Quire never
// sets one, and pdfium-render is compiled with its `thread_safe` feature, which
// serialises every call internally. All access below is also guarded by the
// engine mutex.
unsafe impl Send for PdfiumRef {}
unsafe impl Sync for PdfiumRef {}

static PDFIUM: OnceLock<PdfiumRef> = OnceLock::new();

struct CachedDoc {
    path: PathBuf,
    mtime: Option<i64>,
    doc: PdfDocument<'static>,
}

// Only ever touched while holding the ENGINE mutex.
unsafe impl Send for CachedDoc {}

struct EngineState {
    docs: Vec<CachedDoc>,
}

unsafe impl Send for EngineState {}

static ENGINE: OnceLock<Mutex<EngineState>> = OnceLock::new();

const MAX_OPEN_DOCS: usize = 4;

fn engine() -> &'static Mutex<EngineState> {
    ENGINE.get_or_init(|| Mutex::new(EngineState { docs: Vec::new() }))
}

fn file_mtime(path: &Path) -> Option<i64> {
    std::fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
}

/// Run `work` with exclusive access to the PDF engine. All pdfium calls in the
/// process (parsing, indexing and page rendering) are serialised here.
fn with_pdfium<T>(
    library_dir: Option<&Path>,
    work: impl FnOnce(&'static Pdfium, &mut EngineState) -> Result<T, String>,
) -> Result<T, String> {
    let guard = engine()
        .lock()
        .map_err(|_| "The PDF engine became unavailable. Restart Quire.".to_string())?;
    let mut state = guard;
    if PDFIUM.get().is_none() {
        let bound = bind_pdfium(library_dir)?;
        let leaked: &'static Pdfium = Box::leak(Box::new(bound));
        let _ = PDFIUM.set(PdfiumRef(leaked));
    }
    let pdfium = PDFIUM.get().expect("pdfium just initialized").0;
    work(pdfium, &mut state)
}

/// Return an open (and cached) document for `path`, reopening it if the file
/// changed on disk or was evicted from the small LRU.
fn open_document<'a>(
    pdfium: &'static Pdfium,
    state: &'a mut EngineState,
    path: &Path,
) -> Result<&'a PdfDocument<'static>, String> {
    let mtime = file_mtime(path);
    if let Some(index) = state.docs.iter().position(|d| d.path == path) {
        if state.docs[index].mtime == mtime {
            if index + 1 != state.docs.len() {
                let entry = state.docs.remove(index);
                state.docs.push(entry);
            }
            return Ok(&state.docs.last().expect("document pushed").doc);
        }
        state.docs.remove(index);
    }
    let path_str = path
        .to_str()
        .ok_or("The selected PDF path contains unsupported characters.")?;
    let document = pdfium
        .load_pdf_from_file(path_str, None)
        .map_err(|e| format!("Could not open PDF: {e}"))?;
    if state.docs.len() >= MAX_OPEN_DOCS {
        state.docs.remove(0);
    }
    state.docs.push(CachedDoc {
        path: path.to_path_buf(),
        mtime,
        doc: document,
    });
    Ok(&state.docs.last().expect("document pushed").doc)
}

/// Extract the text layer of a PDF, one reader section per page.
///
/// The frontend renders PDF content as reflowed text sections; it does not embed
/// the PDF page canvas. Scanned PDFs without a text layer produce a clear callout.
pub fn parse(
    path: &Path,
    doc_id: &str,
    library_dir: Option<&Path>,
) -> Result<ParsedDocument, String> {
    with_pdfium(library_dir, |pdfium, _state| parse_inner(pdfium, path, doc_id))
}

fn parse_inner(pdfium: &'static Pdfium, path: &Path, doc_id: &str) -> Result<ParsedDocument, String> {
    let path_str = path
        .to_str()
        .ok_or("The selected PDF path contains unsupported characters.")?;
    let document = pdfium
        .load_pdf_from_file(path_str, None)
        .map_err(|e| format!("Could not open PDF: {e}"))?;

    let metadata = document.metadata();
    let title = metadata
        .get(PdfDocumentMetadataTagType::Title)
        .map(|tag| normalize_text(tag.value()))
        .filter(|t| !t.is_empty());
    let author = metadata
        .get(PdfDocumentMetadataTagType::Author)
        .map(|tag| normalize_text(tag.value()))
        .filter(|t| !t.is_empty());
    let publisher = metadata
        .get(PdfDocumentMetadataTagType::Producer)
        .map(|tag| normalize_text(tag.value()))
        .filter(|t| !t.is_empty());
    let year = metadata
        .get(PdfDocumentMetadataTagType::CreationDate)
        .map(|tag| tag.value().to_string())
        .and_then(|value| super::extract_year(&value));

    let mut sections: Vec<Value> = Vec::new();
    let mut block_counter = 0usize;
    let mut summary: Option<String> = None;

    for (page_index, page) in document.pages().iter().enumerate() {
        let page_number = page_index + 1;
        let text = match page.text() {
            Ok(text) => text.all(),
            Err(_) => String::new(),
        };
        let paragraphs = split_paragraphs(&text);

        let mut blocks: Vec<Value> = Vec::new();
        if paragraphs.is_empty() {
            // Keep a section per page so the reader can still page through a
            // scanned PDF (shown as rendered page images) and report the real
            // page count.
            let id = format!("{doc_id}-b{block_counter}");
            block_counter += 1;
            blocks.push(super::callout_block(
                id,
                "NO TEXT LAYER",
                "This page has no extractable text. Use the Page view to read it as an image; text search and text annotations need OCR.",
                "warn",
            ));
        }
        for paragraph in paragraphs {
            if summary.is_none() {
                summary = Some(super::excerpt(&paragraph, 240));
            }
            let id = format!("{doc_id}-b{block_counter}");
            block_counter += 1;
            blocks.push(paragraph_block(id, &paragraph));
        }

        let first_text = blocks
            .iter()
            .find(|b| b.get("type").and_then(Value::as_str) == Some("paragraph"))
            .and_then(|b| b.get("text"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let section_title = if !first_text.is_empty() && first_text.chars().count() <= 80 {
            first_text.to_string()
        } else {
            format!("Page {page_number}")
        };
        let mut sec = section(
            doc_id,
            sections.len(),
            &format!("Page {page_number}"),
            &section_title,
            blocks,
        );
        // Physical page size in points, used by the reader's "fit to screen"
        // zoom mode to compute the exact magnification for this page.
        let page_w = page.width().value as f64;
        let page_h = page.height().value as f64;
        if page_w > 0.0 && page_h > 0.0 {
            sec["pageWidth"] = Value::from((page_w * 100.0).round() / 100.0);
            sec["pageHeight"] = Value::from((page_h * 100.0).round() / 100.0);
        }
        sections.push(sec);
    }

    let page_count = document.pages().len() as i64;
    let total_pages = page_count.max(1);
    // First page as a compact JPEG cover; failures leave the generated cover.
    let cover_image = render_page_data_url(&document, 0, 360).ok();

    Ok(ParsedDocument {
        title,
        subtitle: None,
        authors: author.into_iter().collect(),
        year,
        publisher,
        summary,
        total_pages,
        sections: Some(sections),
        cover_image,
        ..ParsedDocument::default()
    })
}

/// Render one page to a JPEG data URL using pdfium. JPEG keeps the IPC payload
/// small enough for responsive page turns (PNG pages were often several MB).
fn render_page_data_url(
    document: &PdfDocument<'_>,
    page_index: PdfPageIndex,
    width: i32,
) -> Result<String, String> {
    let page = document
        .pages()
        .get(page_index)
        .map_err(|e| format!("Could not open PDF page: {e}"))?;
    let config = PdfRenderConfig::new().set_target_width(width);
    let bitmap = page
        .render_with_config(&config)
        .map_err(|e| format!("Could not render PDF page: {e}"))?;
    let image = bitmap
        .as_image()
        .map_err(|e| format!("Could not decode rendered PDF page: {e}"))?;
    let rgb = image.to_rgb8();
    let mut buffer: Vec<u8> = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buffer, 82);
    encoder
        .encode_image(&rgb)
        .map_err(|e| format!("Could not encode rendered PDF page: {e}"))?;
    use base64::Engine as _;
    Ok(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&buffer)
    ))
}

fn render_page_inner(
    path: &Path,
    page_index: i32,
    width: i32,
    library_dir: Option<&Path>,
) -> Result<String, String> {
    with_pdfium(library_dir, |pdfium, state| {
        let document = open_document(pdfium, state, path)?;
        let pages = document.pages().len();
        if page_index < 0 || page_index >= pages {
            return Err("That page is outside this document.".to_string());
        }
        render_page_data_url(document, page_index, width.clamp(200, 2400))
    })
}

/// Render a page of a PDF on disk (synchronous helper used by tests).
pub fn render_page(
    path: &Path,
    page_index: i32,
    width: i32,
    library_dir: Option<&Path>,
) -> Result<String, String> {
    render_page_inner(path, page_index, width, library_dir)
}

struct RenderJob {
    path: PathBuf,
    page_index: i32,
    width: i32,
    library_dir: Option<PathBuf>,
    priority: bool,
    reply: mpsc::SyncSender<Result<String, String>>,
}

struct RenderQueue {
    jobs: Mutex<VecDeque<RenderJob>>,
    ready: Condvar,
}

static RENDER_QUEUE: OnceLock<Arc<RenderQueue>> = OnceLock::new();

fn render_queue() -> Arc<RenderQueue> {
    RENDER_QUEUE
        .get_or_init(|| {
            let queue = Arc::new(RenderQueue {
                jobs: Mutex::new(VecDeque::new()),
                ready: Condvar::new(),
            });
            let worker = queue.clone();
            let _ = std::thread::Builder::new()
                .name("quire-pdf-render".to_string())
                .spawn(move || loop {
                    let job = {
                        let mut jobs = match worker.jobs.lock() {
                            Ok(guard) => guard,
                            Err(_) => return,
                        };
                        loop {
                            if let Some(job) = jobs.pop_front() {
                                break job;
                            }
                            jobs = match worker.ready.wait(jobs) {
                                Ok(guard) => guard,
                                Err(_) => return,
                            };
                        }
                    };
                    let result = render_page_inner(
                        &job.path,
                        job.page_index,
                        job.width,
                        job.library_dir.as_deref(),
                    );
                    let _ = job.reply.send(result);
                });
            queue
        })
        .clone()
}

/// Queue a page render on the dedicated PDF worker. Visible-page requests are
/// put ahead of (and cancel queued) background prefetch jobs so prefetching
/// never delays the page the reader is waiting for.
pub fn render_page_queued(
    path: &Path,
    page_index: i32,
    width: i32,
    library_dir: Option<&Path>,
    priority: bool,
) -> Result<String, String> {
    let queue = render_queue();
    let (tx, rx) = mpsc::sync_channel(1);
    let job = RenderJob {
        path: path.to_path_buf(),
        page_index,
        width,
        library_dir: library_dir.map(Path::to_path_buf),
        priority,
        reply: tx,
    };
    {
        let mut jobs = queue
            .jobs
            .lock()
            .map_err(|_| "The PDF render queue became unavailable.".to_string())?;
        if priority {
            // Drop queued background renders; they belong to pages the reader
            // has already moved past.
            jobs.retain(|queued| queued.priority);
            jobs.push_front(job);
        } else {
            jobs.push_back(job);
        }
        queue.ready.notify_one();
    }
    rx.recv()
        .map_err(|_| "The PDF renderer stopped unexpectedly.".to_string())?
}

fn bind_pdfium(library_dir: Option<&Path>) -> Result<Pdfium, String> {
    let bindings = match library_dir {
        Some(path) => {
            // The app resolves an exact DLL path, but tests and development
            // helpers may pass the containing directory. Support both.
            let library = if path.is_dir() {
                Pdfium::pdfium_platform_library_name_at_path(path)
            } else {
                path.to_path_buf()
            };
            Pdfium::bind_to_library(library)
        }
        None => Pdfium::bind_to_system_library(),
    };
    let bindings = bindings.map_err(|e| {
        format!(
            "The PDF engine could not be loaded. Reinstall Quire so the bundled pdfium library is available. ({e})"
        )
    })?;
    Ok(Pdfium::new(bindings))
}

/// Merge extracted PDF lines into readable paragraphs. Text extraction often
/// emits one line per visual row; blank lines and sentence-ending punctuation
/// are used as paragraph boundaries.
fn split_paragraphs(text: &str) -> Vec<String> {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let mut paragraphs: Vec<String> = Vec::new();
    let mut current = String::new();

    let flush = |current: &mut String, paragraphs: &mut Vec<String>| {
        let text = normalize_text(current);
        if !text.is_empty() {
            paragraphs.push(text);
        }
        current.clear();
    };

    for line in normalized.lines() {
        let line = normalize_text(line);
        if line.is_empty() {
            flush(&mut current, &mut paragraphs);
            continue;
        }
        if !current.is_empty() {
            let previous_ends_sentence = current
                .chars()
                .last()
                .map(|c| matches!(c, '.' | '!' | '?' | ':' | ';' | '”' | '"'))
                .unwrap_or(false);
            if previous_ends_sentence && current.chars().count() > 220 {
                flush(&mut current, &mut paragraphs);
            } else if current.ends_with('-') {
                current.pop();
                current.push_str(&line);
                continue;
            } else {
                current.push(' ');
            }
        }
        current.push_str(&line);
    }
    flush(&mut current, &mut paragraphs);

    paragraphs
}
