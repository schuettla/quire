use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub authors: Vec<String>,
    #[serde(default)]
    pub year: i64,
    #[serde(default)]
    pub publisher: String,
    pub format: String,
    #[serde(default)]
    pub file_size: String,
    #[serde(default)]
    pub total_pages: i64,
    #[serde(default)]
    pub current_index: i64,
    #[serde(default)]
    pub progress: f64,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub starred: bool,
    #[serde(default)]
    pub collection_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub last_opened: String,
    #[serde(default)]
    pub added_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub doi: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isbn: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub journal: Option<String>,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub doc_note: String,
    #[serde(default)]
    pub cover: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_imported_stub: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sections: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slides: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sheets: Option<Vec<Value>>,

    /// Absolute path to the user's own file on disk. This is the file the app
    /// reads from; it is never copied, moved, or deleted by Quire.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    /// Library folder this file was discovered in, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder_id: Option<String>,
    /// Set when the source file is gone (moved, renamed, or on a detached drive).
    #[serde(default)]
    pub file_missing: bool,
    /// Fingerprint used to detect edits on disk without re-hashing the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_mtime: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_bytes: Option<i64>,
}

impl Document {
    /// True when the document carries parsed content that should be persisted.
    pub fn has_content(&self) -> bool {
        self.sections.is_some() || self.slides.is_some() || self.sheets.is_some()
    }

    /// Full content JSON for the separate `document_content` table. Returns
    /// `None` for metadata-only documents so existing content is left intact.
    pub fn content_json(&self) -> Option<String> {
        if !self.has_content() {
            return None;
        }
        let mut map = serde_json::Map::new();
        if let Some(v) = &self.sections {
            map.insert("sections".to_string(), serde_json::to_value(v).unwrap_or(Value::Null));
        }
        if let Some(v) = &self.slides {
            map.insert("slides".to_string(), serde_json::to_value(v).unwrap_or(Value::Null));
        }
        if let Some(v) = &self.sheets {
            map.insert("sheets".to_string(), serde_json::to_value(v).unwrap_or(Value::Null));
        }
        Some(serde_json::to_string(&Value::Object(map)).unwrap_or_else(|_| "{}".to_string()))
    }

    /// Metadata-only copy (no sections/slides/sheets). Cover art is flagged
    /// with `hasImage` and its inline data URL is removed.
    pub fn metadata_only(&self) -> Document {
        let mut copy = self.clone();
        copy.sections = None;
        copy.slides = None;
        copy.sheets = None;
        if let Value::Object(map) = &mut copy.cover {
            if let Some(image) = map.remove("image") {
                if image.as_str().map(|s| !s.is_empty()).unwrap_or(false) {
                    map.insert("hasImage".to_string(), Value::Bool(true));
                }
            }
        }
        copy
    }
}

/// Parsed reading content for one document, loaded lazily when it is opened.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentContent {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sections: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slides: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sheets: Option<Vec<Value>>,
}

impl DocumentContent {
    pub fn from_json(raw: &str) -> Self {
        let Ok(Value::Object(mut map)) = serde_json::from_str::<Value>(raw) else {
            return Self::default();
        };
        Self {
            sections: map.remove("sections").and_then(|v| serde_json::from_value(v).ok()),
            slides: map.remove("slides").and_then(|v| serde_json::from_value(v).ok()),
            sheets: map.remove("sheets").and_then(|v| serde_json::from_value(v).ok()),
        }
    }
}

/// A queued background indexing job persisted in SQLite.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexJob {
    pub id: i64,
    pub doc_id: String,
    pub source_path: String,
    pub folder_id: Option<String>,
    pub is_update: bool,
    pub title: Option<String>,
    pub author: Option<String>,
    pub collection_id: Option<String>,
    pub tags: Vec<String>,
    pub explicit_open: bool,
    pub attempts: i64,
}

/// Server-side filter/sort/page request for the library view.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryQuery {
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub collection_id: Option<String>,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub tag: Option<String>,
    #[serde(default)]
    pub starred_only: Option<bool>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub search: Option<String>,
    #[serde(default)]
    pub sort: Option<String>,
    #[serde(default)]
    pub limit: Option<i64>,
    #[serde(default)]
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPage {
    pub documents: Vec<Document>,
    pub total: i64,
}

/// Distinguishes an absent field from a field explicitly set to `null`.
fn deserialize_present_option<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer).map(Some)
}

/// Fields the frontend may patch on a document without resending the whole workspace.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentMetaPatch {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub subtitle: Option<String>,
    #[serde(default)]
    pub authors: Option<Vec<String>>,
    #[serde(default)]
    pub year: Option<i64>,
    #[serde(default)]
    pub publisher: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub progress: Option<f64>,
    #[serde(default)]
    pub current_index: Option<i64>,
    #[serde(default)]
    pub last_opened: Option<String>,
    #[serde(default)]
    pub starred: Option<bool>,
    /// `Some(None)` clears the collection; `Some(Some(id))` assigns one.
    #[serde(default, deserialize_with = "deserialize_present_option")]
    pub collection_id: Option<Option<String>>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub doc_note: Option<String>,
    #[serde(default)]
    pub doi: Option<String>,
    #[serde(default)]
    pub isbn: Option<String>,
    #[serde(default)]
    pub journal: Option<String>,
    #[serde(default)]
    pub file_missing: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Annotation {
    pub id: String,
    pub doc_id: String,
    pub section_id: String,
    pub section_index: i64,
    pub block_id: String,
    pub location_label: String,
    pub start_offset: i64,
    pub end_offset: i64,
    #[serde(default)]
    pub quote: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub doc_id: String,
    #[serde(default)]
    pub section_index: i64,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotebookNote {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub linked_annotation_ids: Vec<String>,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ReaderSettings {
    pub theme: String,
    pub font: String,
    pub font_size: f64,
    pub line_height: f64,
    pub width: String,
    pub pdf_zoom: f64,
    pub docx_clean_mode: bool,
    pub show_speaker_notes: bool,
    pub justify_text: bool,
    pub drop_caps: bool,
    pub keyboard_page_turn: bool,
    pub pdf_view: String,
    pub library_layout: String,
    pub library_sort: String,
    pub continue_reading: bool,
    pub confirm_remove_document: bool,
    pub citation_style: String,
}

impl Default for ReaderSettings {
    fn default() -> Self {
        Self {
            theme: "paper".to_string(),
            font: "newsreader".to_string(),
            font_size: 18.0,
            line_height: 1.72,
            width: "comfortable".to_string(),
            pdf_zoom: 100.0,
            docx_clean_mode: false,
            show_speaker_notes: true,
            justify_text: false,
            drop_caps: true,
            keyboard_page_turn: true,
            pdf_view: "page".to_string(),
            library_layout: "grid".to_string(),
            library_sort: "recent".to_string(),
            continue_reading: true,
            confirm_remove_document: true,
            citation_style: "apa".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    #[serde(default)]
    pub documents: Vec<Document>,
    #[serde(default)]
    pub annotations: Vec<Annotation>,
    #[serde(default)]
    pub bookmarks: Vec<Bookmark>,
    #[serde(default)]
    pub collections: Vec<Collection>,
    #[serde(default)]
    pub notes: Vec<NotebookNote>,
    #[serde(default)]
    pub settings: ReaderSettings,
    /// Library folders are managed by the folder commands; this field is
    /// returned on load and ignored on save.
    #[serde(default)]
    pub folders: Vec<LibraryFolder>,
}

/// A directory on the user's disk that Quire indexes in place.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFolder {
    pub id: String,
    pub path: String,
    pub name: String,
    #[serde(default)]
    pub added_at: String,
    #[serde(default)]
    pub last_scan: String,
    #[serde(default)]
    pub doc_count: i64,
    #[serde(default)]
    pub missing_count: i64,
}

/// Emitted when the background file watcher finds changes on disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryChanged {
    pub added: i64,
    pub updated: i64,
    pub missing: i64,
}

/// Result of dropping files or folders onto the window.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DropResult {
    #[serde(default)]
    pub open_document_id: Option<String>,
    #[serde(default)]
    pub folders: Vec<LibraryFolder>,
    #[serde(default)]
    pub added: i64,
    #[serde(default)]
    pub skipped: Vec<String>,
}

/// Result of indexing a folder (or the whole library).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanReport {
    #[serde(default)]
    pub folders: Vec<LibraryFolder>,
    #[serde(default)]
    pub added: i64,
    #[serde(default)]
    pub updated: i64,
    #[serde(default)]
    pub missing: i64,
    #[serde(default)]
    pub unchanged: i64,
    #[serde(default)]
    pub skipped: Vec<String>,
    #[serde(default)]
    pub documents: Vec<Document>,
}

impl Default for Workspace {
    fn default() -> Self {
        Self {
            documents: Vec::new(),
            annotations: Vec::new(),
            bookmarks: Vec::new(),
            collections: Vec::new(),
            notes: Vec::new(),
            settings: ReaderSettings::default(),
            folders: Vec::new(),
        }
    }
}

/// One full-text hit returned by the SQLite FTS5 index.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FtsHit {
    pub doc_id: String,
    pub section_index: i64,
    pub block_id: String,
    pub location: String,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRequest {
    pub path: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub collection_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportTextRequest {
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub format: String,
    pub text: String,
    #[serde(default)]
    pub collection_id: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileProbe {
    pub path: String,
    pub file_name: String,
    pub file_size: String,
    pub format: String,
    pub title: String,
    pub author: String,
}

/// What a parser hands back before it is combined with user metadata.
#[derive(Debug, Clone, Default)]
pub struct ParsedDocument {
    pub title: Option<String>,
    pub subtitle: Option<String>,
    pub authors: Vec<String>,
    pub year: Option<i64>,
    pub publisher: Option<String>,
    pub summary: Option<String>,
    pub total_pages: i64,
    pub sections: Option<Vec<Value>>,
    pub slides: Option<Vec<Value>>,
    pub sheets: Option<Vec<Value>>,
    /// Cover image embedded in the source file (EPUB), as a data URL.
    pub cover_image: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedMetadata {
    pub title: Option<String>,
    pub authors: Vec<String>,
    pub year: Option<i64>,
    pub publisher: Option<String>,
}
