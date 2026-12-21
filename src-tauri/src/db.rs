use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::models::*;

#[derive(Clone)]
pub struct Db {
    pub conn: Arc<Mutex<Connection>>,
    pub data_dir: PathBuf,
}

impl Db {
    pub fn open(data_dir: PathBuf) -> Result<Self, Box<dyn std::error::Error>> {
        std::fs::create_dir_all(&data_dir)?;
        let conn = Connection::open(data_dir.join("quire.db"))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "temp_store", "MEMORY")?;
        conn.pragma_update(None, "cache_size", "-65536")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        let db = Self {
            conn: Arc::new(Mutex::new(conn)),
            data_dir,
        };
        db.migrate()?;
        Ok(db)
    }

    pub fn library_dir(&self) -> PathBuf {
        self.data_dir.join("library")
    }

    fn migrate(&self) -> rusqlite::Result<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS documents (
                id TEXT PRIMARY KEY,
                position INTEGER NOT NULL DEFAULT 0,
                title TEXT NOT NULL,
                subtitle TEXT,
                authors TEXT NOT NULL DEFAULT '[]',
                year INTEGER NOT NULL DEFAULT 0,
                publisher TEXT NOT NULL DEFAULT '',
                format TEXT NOT NULL,
                file_size TEXT NOT NULL DEFAULT '',
                total_pages INTEGER NOT NULL DEFAULT 0,
                current_index INTEGER NOT NULL DEFAULT 0,
                progress REAL NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'unread',
                starred INTEGER NOT NULL DEFAULT 0,
                collection_id TEXT,
                tags TEXT NOT NULL DEFAULT '[]',
                last_opened TEXT NOT NULL DEFAULT '',
                added_at TEXT NOT NULL DEFAULT '',
                doi TEXT,
                isbn TEXT,
                journal TEXT,
                summary TEXT NOT NULL DEFAULT '',
                doc_note TEXT NOT NULL DEFAULT '',
                cover TEXT NOT NULL DEFAULT '{}',
                is_imported_stub INTEGER NOT NULL DEFAULT 0,
                content TEXT,
                file_path TEXT
            );

            CREATE TABLE IF NOT EXISTS annotations (
                id TEXT PRIMARY KEY,
                position INTEGER NOT NULL DEFAULT 0,
                doc_id TEXT NOT NULL,
                section_id TEXT NOT NULL,
                section_index INTEGER NOT NULL DEFAULT 0,
                block_id TEXT NOT NULL,
                location_label TEXT NOT NULL DEFAULT '',
                start_offset INTEGER NOT NULL DEFAULT -1,
                end_offset INTEGER NOT NULL DEFAULT -1,
                quote TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                color TEXT NOT NULL DEFAULT 'ochre',
                tags TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS bookmarks (
                id TEXT PRIMARY KEY,
                position INTEGER NOT NULL DEFAULT 0,
                doc_id TEXT NOT NULL,
                section_index INTEGER NOT NULL DEFAULT 0,
                label TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS collections (
                id TEXT PRIMARY KEY,
                position INTEGER NOT NULL DEFAULT 0,
                name TEXT NOT NULL,
                color TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS notes (
                id TEXT PRIMARY KEY,
                position INTEGER NOT NULL DEFAULT 0,
                title TEXT NOT NULL DEFAULT '',
                body TEXT NOT NULL DEFAULT '',
                tags TEXT NOT NULL DEFAULT '[]',
                linked_annotation_ids TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL DEFAULT '',
                updated_at TEXT NOT NULL DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS folders (
                id TEXT PRIMARY KEY,
                path TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                added_at TEXT NOT NULL DEFAULT '',
                last_scan TEXT NOT NULL DEFAULT ''
            );

            -- Source files the reader explicitly removed from the library; folder
            -- scans skip these until the file is opened again on purpose.
            CREATE TABLE IF NOT EXISTS ignored_sources (
                path TEXT PRIMARY KEY,
                ignored_at TEXT NOT NULL DEFAULT ''
            );

            -- Parsed reading content lives apart from document metadata so the
            -- library list never has to read or transfer megabytes per book.
            -- `data` is a deflate-compressed JSON blob in normal operation.
            CREATE TABLE IF NOT EXISTS document_content (
                doc_id TEXT PRIMARY KEY,
                encoding TEXT NOT NULL DEFAULT 'deflate',
                data BLOB NOT NULL
            );

            -- Persistent background indexing queue. Jobs survive restarts so a
            -- large folder import resumes where it left off.
            CREATE TABLE IF NOT EXISTS index_jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                doc_id TEXT NOT NULL,
                source_path TEXT NOT NULL UNIQUE,
                folder_id TEXT,
                is_update INTEGER NOT NULL DEFAULT 0,
                title TEXT,
                author TEXT,
                collection_id TEXT,
                tags TEXT NOT NULL DEFAULT '[]',
                explicit_open INTEGER NOT NULL DEFAULT 0,
                state TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT ''
            );

            -- Embedded cover art, also kept out of the metadata row.
            CREATE TABLE IF NOT EXISTS document_covers (
                doc_id TEXT PRIMARY KEY,
                image TEXT NOT NULL
            );

            -- Trigram tokenizer: matches arbitrary substrings (including mid-word
            -- and CJK) rather than only whole words.
            CREATE VIRTUAL TABLE IF NOT EXISTS doc_fts USING fts5(
                doc_id UNINDEXED,
                section_index UNINDEXED,
                block_id UNINDEXED,
                location UNINDEXED,
                text,
                tokenize = 'trigram'
            );

            -- Maps each document to its FTS rowids so checking or deleting a
            -- document's index entries is an indexed lookup instead of a full
            -- scan of the whole FTS table.
            CREATE TABLE IF NOT EXISTS doc_fts_map (
                doc_id TEXT NOT NULL,
                fts_rowid INTEGER NOT NULL,
                PRIMARY KEY (doc_id, fts_rowid)
            ) WITHOUT ROWID;

            PRAGMA user_version = 2;
            "#,
        )?;

        // Older databases predate in-place folder indexing; add the columns that
        // point documents at real files instead of managed copies.
        let existing: std::collections::HashSet<String> = {
            let mut stmt = conn.prepare("PRAGMA table_info(documents)")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        for (column, definition) in [
            ("source_path", "TEXT"),
            ("folder_id", "TEXT"),
            ("file_missing", "INTEGER NOT NULL DEFAULT 0"),
            ("file_mtime", "INTEGER"),
            ("file_bytes", "INTEGER"),
        ] {
            if !existing.contains(column) {
                conn.execute(
                    &format!("ALTER TABLE documents ADD COLUMN {column} {definition}"),
                    [],
                )?;
            }
        }
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_source ON documents(source_path)",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_documents_folder ON documents(folder_id)",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_doc_fts_map_rowid ON doc_fts_map(fts_rowid)",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_annotations_doc ON annotations(doc_id)",
            [],
        )?;
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_bookmarks_doc ON bookmarks(doc_id)",
            [],
        )?;
        let content_columns: std::collections::HashSet<String> = {
            let mut stmt = conn.prepare("PRAGMA table_info(document_content)")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        if !content_columns.contains("encoding") {
            conn.execute(
                "ALTER TABLE document_content ADD COLUMN encoding TEXT NOT NULL DEFAULT 'plain'",
                [],
            )?;
        }

        // Storage v3: move document content and cover images out of the
        // `documents` row into dedicated tables, and populate the FTS row map
        // for databases created before it existed.
        if meta_get(&conn, "storage_version")?.as_deref() != Some("3") {
            let tx = conn.unchecked_transaction()?;
            let mut moved = false;
            {
                let mut read = tx.prepare(
                    "SELECT id, content FROM documents
                     WHERE content IS NOT NULL AND content <> '' AND content <> '{}'",
                )?;
                let mut write = tx.prepare(
                    "INSERT INTO document_content (doc_id, encoding, data) VALUES (?1, 'plain', ?2)
                     ON CONFLICT(doc_id) DO UPDATE SET encoding = 'plain', data = excluded.data",
                )?;
                let mut rows = read.query([])?;
                while let Some(row) = rows.next()? {
                    let id: String = row.get(0)?;
                    let data: String = row.get(1)?;
                    write.execute(params![id, data])?;
                    moved = true;
                }
            }
            tx.execute("UPDATE documents SET content = NULL WHERE content IS NOT NULL", [])?;
            {
                let mut read = tx.prepare(
                    "SELECT id, cover FROM documents WHERE cover LIKE '%\"image\"%'",
                )?;
                let mut rows = read.query([])?;
                while let Some(row) = rows.next()? {
                    let id: String = row.get(0)?;
                    let raw: String = row.get(1)?;
                    let Ok(Value::Object(mut map)) = serde_json::from_str::<Value>(&raw) else {
                        continue;
                    };
                    let Some(Value::String(image)) = map.remove("image") else {
                        continue;
                    };
                    if image.is_empty() {
                        continue;
                    }
                    tx.execute(
                        "INSERT INTO document_covers (doc_id, image) VALUES (?1, ?2)
                         ON CONFLICT(doc_id) DO UPDATE SET image = excluded.image",
                        params![id, image],
                    )?;
                    map.insert("hasImage".to_string(), Value::Bool(true));
                    let cleaned = serde_json::to_string(&Value::Object(map))
                        .unwrap_or_else(|_| "{}".to_string());
                    tx.execute(
                        "UPDATE documents SET cover = ?2 WHERE id = ?1",
                        params![id, cleaned],
                    )?;
                    moved = true;
                }
            }
            tx.execute("DELETE FROM doc_fts_map", [])?;
            tx.execute(
                "INSERT OR IGNORE INTO doc_fts_map (doc_id, fts_rowid)
                 SELECT doc_id, rowid FROM doc_fts",
                [],
            )?;
            meta_set(&tx, "storage_version", "3")?;
            tx.commit()?;
            if moved {
                // Fold the migration's WAL back into the database without a
                // lengthy VACUUM on first launch; freed pages are reused by
                // SQLite and the file can be compacted separately later.
                let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA optimize;");
            }
        }

        // Storage v4: compress stored content blobs and move inline base64
        // images out into per-document asset files so opening a document only
        // decompresses text and fetches visible images on demand.
        if meta_get(&conn, "storage_version")?.as_deref() != Some("4") {
            let tx = conn.unchecked_transaction()?;
            let ids: Vec<String> = {
                let mut stmt = tx.prepare("SELECT doc_id FROM document_content")?;
                let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };
            let assets_root = self.data_dir.join("assets");
            let mut changed = false;
            for id in ids {
                let row: Option<(String, rusqlite::types::Value)> = tx
                    .query_row(
                        "SELECT encoding, data FROM document_content WHERE doc_id = ?1",
                        params![id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let Some((encoding, value)) = row else {
                    continue;
                };
                let raw = match content_value_to_string(&encoding, value) {
                    Ok(raw) => raw,
                    Err(_) => continue,
                };
                let dir = asset_dir_path(&assets_root, &id);
                let (json, _) = match crate::parsers::externalize_content_json(&raw, &dir) {
                    Ok(result) => result,
                    Err(_) => (raw, 0),
                };
                let compressed = compress_content(&json).map_err(|e| {
                    rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
                        std::io::ErrorKind::Other,
                        e,
                    )))
                })?;
                tx.execute(
                    "UPDATE document_content SET encoding = 'deflate', data = ?2 WHERE doc_id = ?1",
                    params![id, compressed],
                )?;
                changed = true;
            }
            meta_set(&tx, "storage_version", "4")?;
            tx.commit()?;
            if changed {
                let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA optimize;");
            }
        }

        // Move existing databases to the trigram full-text index, rebuilding the
        // index from stored content so searches become true substring matches.
        if meta_get(&conn, "fts_version")?.as_deref() != Some("3") {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(
                "DROP TABLE IF EXISTS doc_fts;
                 CREATE VIRTUAL TABLE doc_fts USING fts5(
                    doc_id UNINDEXED,
                    section_index UNINDEXED,
                    block_id UNINDEXED,
                    location UNINDEXED,
                    text,
                    tokenize = 'trigram'
                 );",
            )?;
            let docs: Vec<(String, String)> = {
                let mut stmt = tx.prepare(
                    "SELECT id, content FROM documents WHERE content IS NOT NULL AND content <> '' AND content <> '{}'",
                )?;
                let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
                rows.collect::<rusqlite::Result<Vec<_>>>()?
            };
            for (id, raw) in docs {
                let content = DocumentContent::from_json(&raw);
                let mut doc = Document {
                    id,
                    title: String::new(),
                    subtitle: None,
                    authors: Vec::new(),
                    year: 0,
                    publisher: String::new(),
                    format: String::new(),
                    file_size: String::new(),
                    total_pages: 0,
                    current_index: 0,
                    progress: 0.0,
                    status: String::new(),
                    starred: false,
                    collection_id: None,
                    tags: Vec::new(),
                    last_opened: String::new(),
                    added_at: String::new(),
                    doi: None,
                    isbn: None,
                    journal: None,
                    summary: String::new(),
                    doc_note: String::new(),
                    cover: Value::Object(serde_json::Map::new()),
                    is_imported_stub: None,
                    sections: content.sections,
                    slides: content.slides,
                    sheets: content.sheets,
                    source_path: None,
                    folder_id: None,
                    file_missing: false,
                    file_mtime: None,
                    file_bytes: None,
                };
                doc.sections = doc.sections.take();
                index_document(&tx, &doc)?;
            }
            meta_set(&tx, "fts_version", "3")?;
            tx.commit()?;
        }

        // Bump when parsing gains new fields, so existing indexed files are
        // re-read once on the next scan.
        if meta_get(&conn, "content_version")?.as_deref() != Some("4") {
            conn.execute(
                "UPDATE documents SET file_mtime = NULL, file_bytes = NULL WHERE source_path IS NOT NULL",
                [],
            )?;
            meta_set(&conn, "content_version", "4")?;
        }

        // One-time cleanup for databases created while Quire shipped demo
        // content. Removes those documents and everything attached to them; real
        // files indexed from disk are untouched.
        if meta_get(&conn, "demo_removed")?.is_none() {
            let had_legacy_state = meta_get(&conn, "seeded")?.as_deref() == Some("1")
                || conn.query_row("SELECT COUNT(*) FROM documents", [], |r| r.get::<_, i64>(0))?
                    > 0
                || conn.query_row("SELECT COUNT(*) FROM folders", [], |r| r.get::<_, i64>(0))? > 0;
            purge_demo_content(&conn)?;
            if had_legacy_state {
                meta_set(&conn, "initialized", "1")?;
            }
            conn.execute("DELETE FROM meta WHERE key = 'seeded'", [])?;
            meta_set(&conn, "demo_removed", "1")?;
        }
        Ok(())
    }

    /// Metadata-only workspace snapshot. Document content and cover images live
    /// in separate tables and are fetched lazily per document.
    pub fn load_workspace(&self) -> Result<Workspace, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut ws = Workspace::default();

        let mut stmt = conn
            .prepare(&format!(
                "SELECT {DOC_META_COLUMNS} FROM documents ORDER BY position ASC, added_at DESC"
            ))
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], row_to_document_meta)
            .map_err(|e| e.to_string())?;
        for row in rows {
            ws.documents.push(row.map_err(|e| e.to_string())?);
        }
        ws.folders = load_folders(&conn)?;

        ws.annotations = load_annotations(&conn)?;
        ws.bookmarks = load_bookmarks(&conn)?;
        ws.collections = load_collections(&conn)?;
        ws.notes = load_notes(&conn)?;

        if let Some(raw) = meta_get(&conn, "settings").map_err(|e| e.to_string())? {
            if let Ok(settings) = serde_json::from_str::<ReaderSettings>(&raw) {
                ws.settings = settings;
            }
        }

        Ok(ws)
    }

    /// Parsed content (sections/slides/sheets) for one document, loaded when
    /// the reader opens it.
    pub fn get_document_content(&self, id: &str) -> Result<DocumentContent, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let row: Option<(String, rusqlite::types::Value)> = conn
            .query_row(
                "SELECT encoding, data FROM document_content WHERE doc_id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((encoding, value)) = row else {
            return Ok(DocumentContent::default());
        };
        let raw = content_value_to_string(&encoding, value)?;
        Ok(DocumentContent::from_json(&raw))
    }

    pub fn assets_dir(&self) -> PathBuf {
        self.data_dir.join("assets")
    }

    pub fn asset_dir(&self, doc_id: &str) -> PathBuf {
        asset_dir_path(&self.assets_dir(), doc_id)
    }

    pub fn clear_document_assets(&self, doc_id: &str) {
        let _ = std::fs::remove_dir_all(self.asset_dir(doc_id));
    }

    /// Raw embedded cover image (a data URL) for one document, if any.
    pub fn get_cover_image(&self, id: &str) -> Result<Option<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT image FROM document_covers WHERE doc_id = ?1",
            params![id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// Apply a small metadata patch to one document without touching its
    /// content, index or the rest of the workspace.
    pub fn update_document_meta(&self, id: &str, patch: &DocumentMetaPatch) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let run = |sql: &str, value: Box<dyn rusqlite::ToSql>| -> Result<(), String> {
            tx.execute(sql, params![id, value]).map_err(|e| e.to_string())?;
            Ok(())
        };
        if let Some(v) = &patch.title {
            run("UPDATE documents SET title = ?2 WHERE id = ?1", Box::new(v.clone()))?;
        }
        if let Some(v) = &patch.subtitle {
            run("UPDATE documents SET subtitle = ?2 WHERE id = ?1", Box::new(v.clone()))?;
        }
        if let Some(v) = &patch.authors {
            run("UPDATE documents SET authors = ?2 WHERE id = ?1", Box::new(json_string(v)))?;
        }
        if let Some(v) = patch.year {
            run("UPDATE documents SET year = ?2 WHERE id = ?1", Box::new(v))?;
        }
        if let Some(v) = &patch.publisher {
            run("UPDATE documents SET publisher = ?2 WHERE id = ?1", Box::new(v.clone()))?;
        }
        if let Some(v) = &patch.status {
            run("UPDATE documents SET status = ?2 WHERE id = ?1", Box::new(v.clone()))?;
        }
        if let Some(v) = patch.progress {
            run("UPDATE documents SET progress = ?2 WHERE id = ?1", Box::new(v))?;
        }
        if let Some(v) = patch.current_index {
            run("UPDATE documents SET current_index = ?2 WHERE id = ?1", Box::new(v))?;
        }
        if let Some(v) = &patch.last_opened {
            run("UPDATE documents SET last_opened = ?2 WHERE id = ?1", Box::new(v.clone()))?;
        }
        if let Some(v) = patch.starred {
            run("UPDATE documents SET starred = ?2 WHERE id = ?1", Box::new(v as i64))?;
        }
        if let Some(v) = &patch.collection_id {
            run(
                "UPDATE documents SET collection_id = ?2 WHERE id = ?1",
                Box::new(v.clone()),
            )?;
        }
        if let Some(v) = &patch.tags {
            run("UPDATE documents SET tags = ?2 WHERE id = ?1", Box::new(json_string(v)))?;
        }
        if let Some(v) = &patch.summary {
            run("UPDATE documents SET summary = ?2 WHERE id = ?1", Box::new(v.clone()))?;
        }
        if let Some(v) = &patch.doc_note {
            run("UPDATE documents SET doc_note = ?2 WHERE id = ?1", Box::new(v.clone()))?;
        }
        if let Some(v) = &patch.doi {
            run("UPDATE documents SET doi = ?2 WHERE id = ?1", Box::new(v.clone()))?;
        }
        if let Some(v) = &patch.isbn {
            run("UPDATE documents SET isbn = ?2 WHERE id = ?1", Box::new(v.clone()))?;
        }
        if let Some(v) = &patch.journal {
            run("UPDATE documents SET journal = ?2 WHERE id = ?1", Box::new(v.clone()))?;
        }
        if let Some(v) = patch.file_missing {
            run(
                "UPDATE documents SET file_missing = ?2 WHERE id = ?1",
                Box::new(v as i64),
            )?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn save_annotations(&self, list: &[Annotation]) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        replace_annotations(&tx, list).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn save_bookmarks(&self, list: &[Bookmark]) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        replace_bookmarks(&tx, list).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn save_collections(&self, list: &[Collection]) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        replace_collections(&tx, list).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn save_notes(&self, list: &[NotebookNote]) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        replace_notes(&tx, list).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn save_settings(&self, settings: &ReaderSettings) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        save_settings_row(&tx, settings).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    /// Lightweight source metadata for folder scans, avoiding full document loads.
    pub fn source_records(&self) -> Result<Vec<SourceRecord>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, source_path, folder_id, file_mtime, file_bytes, file_missing
                 FROM documents WHERE source_path IS NOT NULL",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(SourceRecord {
                    id: row.get(0)?,
                    source_path: row.get(1)?,
                    folder_id: row.get(2)?,
                    file_mtime: row.get(3)?,
                    file_bytes: row.get(4)?,
                    file_missing: row.get::<_, i64>(5)? != 0,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())
    }

    pub fn ignored_sources(&self) -> Result<std::collections::HashSet<String>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let mut stmt = conn
            .prepare("SELECT path FROM ignored_sources")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<rusqlite::Result<std::collections::HashSet<_>>>()
            .map_err(|e| e.to_string())
    }

    /// Mark every document that belongs to a folder as missing at once.
    pub fn mark_folder_missing(&self, folder_id: &str) -> Result<usize, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE documents SET file_missing = 1
             WHERE folder_id = ?1 AND file_missing = 0",
            params![folder_id],
        )
        .map_err(|e| e.to_string())
    }

    /// Called once at startup. On an existing library it simply loads what is on
    /// disk. On a brand-new database it imports the workspace handed over by the
    /// frontend, which is how a legacy browser localStorage library is migrated.
    pub fn initialize_workspace(&self, ws: &Workspace) -> Result<Workspace, String> {
        let ready = {
            let conn = self.conn.lock().map_err(|e| e.to_string())?;
            if meta_get(&conn, "initialized")
                .map_err(|e| e.to_string())?
                .as_deref()
                == Some("1")
            {
                true
            } else {
                let count: i64 = conn
                    .query_row(
                        "SELECT (SELECT COUNT(*) FROM documents) + (SELECT COUNT(*) FROM folders)",
                        [],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                count > 0
            }
        };
        if ready {
            return self.load_workspace();
        }
        self.replace_workspace(ws)
    }

    /// Overwrite the library with the given workspace. Only used for the
    /// first-run migration of a browser workspace; documents' real files are
    /// never copied or removed here.
    pub fn replace_workspace(&self, ws: &Workspace) -> Result<Workspace, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        clear_all(&tx).map_err(|e| e.to_string())?;

        for (position, doc) in ws.documents.iter().enumerate() {
            insert_document_full(&tx, doc, position as i64, None).map_err(|e| e.to_string())?;
            index_document(&tx, doc).map_err(|e| e.to_string())?;
        }
        replace_annotations(&tx, &ws.annotations).map_err(|e| e.to_string())?;
        replace_bookmarks(&tx, &ws.bookmarks).map_err(|e| e.to_string())?;
        replace_collections(&tx, &ws.collections).map_err(|e| e.to_string())?;
        replace_notes(&tx, &ws.notes).map_err(|e| e.to_string())?;
        save_settings_row(&tx, &ws.settings).map_err(|e| e.to_string())?;
        meta_set(&tx, "initialized", "1").map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        drop(conn);
        self.load_workspace()
    }

    /// Full-workspace save used only for restoring a backup (or legacy browser
    /// migration). Normal reading updates go through `update_document_meta` and
    /// the per-slice save methods.
    pub fn save_workspace(&self, ws: &Workspace) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

        for (position, doc) in ws.documents.iter().enumerate() {
            upsert_document_meta(&tx, doc, position as i64).map_err(|e| e.to_string())?;
            if doc.has_content() && !fts_mapped(&tx, &doc.id).map_err(|e| e.to_string())? {
                store_content(&tx, doc).map_err(|e| e.to_string())?;
                index_document(&tx, doc).map_err(|e| e.to_string())?;
            }
        }

        // Deletions are explicit (`delete_document`). A background folder scan can
        // add rows while a debounced save is in flight, and a diff here would
        // silently delete freshly indexed documents.
        replace_annotations(&tx, &ws.annotations).map_err(|e| e.to_string())?;
        replace_bookmarks(&tx, &ws.bookmarks).map_err(|e| e.to_string())?;
        replace_collections(&tx, &ws.collections).map_err(|e| e.to_string())?;
        replace_notes(&tx, &ws.notes).map_err(|e| e.to_string())?;
        save_settings_row(&tx, &ws.settings).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Insert a freshly parsed document at the front of the library.
    pub fn insert_document(&self, doc: &Document, file_path: Option<String>) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let position: i64 = tx
            .query_row(
                "SELECT COALESCE(MIN(position), 1) - 1 FROM documents",
                [],
                |r| r.get(0),
            )
            .unwrap_or(-1);
        insert_document_full(&tx, doc, position, file_path.as_deref())
            .map_err(|e| e.to_string())?;
        index_document(&tx, doc).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(self.thumbnail_path(&doc.id));
        Ok(())
    }

    /// Update a document in place, preserving its library position.
    pub fn replace_document(&self, doc: &Document) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let position: i64 = tx
            .query_row(
                "SELECT position FROM documents WHERE id = ?1",
                params![doc.id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(0);
        insert_document_full(&tx, doc, position, None).map_err(|e| e.to_string())?;
        index_document(&tx, doc).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        let _ = std::fs::remove_file(self.thumbnail_path(&doc.id));
        Ok(())
    }

    pub fn get_document(&self, id: &str) -> Result<Option<Document>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            &format!("SELECT {DOC_META_COLUMNS} FROM documents WHERE id = ?1"),
            params![id],
            row_to_document_meta,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// Full-text search across every indexed document using the FTS5 trigram
    /// index.
    ///
    /// * Every word in `query` must appear in the same block; words of three or
    ///   more characters use the index (arbitrary substring match, CJK included),
    ///   shorter words fall back to LIKE on the same row.
    /// * Text inside double quotes is matched as an exact contiguous phrase
    ///   (`"reload cost"`), while unquoted words are AND-ed in any order.
    /// * When a multi-word query has no single block containing every word, a
    ///   second pass searches at document level and returns the blocks that
    ///   contain any of the words, as long as the document contains all of them.
    pub fn search_documents(&self, query: &str, limit: usize) -> Result<Vec<FtsHit>, String> {
        let limit = limit.clamp(1, 200);
        let terms = parse_query_terms(query);
        if terms.is_empty() {
            return Ok(Vec::new());
        }

        // Pass 1: all terms in the same block.
        let mut clauses: Vec<String> = Vec::new();
        let mut binds: Vec<String> = Vec::new();
        let indexed: Vec<&str> = terms
            .iter()
            .filter_map(|t| match t {
                QueryTerm::Indexed(s) => Some(s.as_str()),
                QueryTerm::Short(_) => None,
            })
            .collect();
        let short: Vec<&str> = terms
            .iter()
            .filter_map(|t| match t {
                QueryTerm::Short(s) => Some(s.as_str()),
                QueryTerm::Indexed(_) => None,
            })
            .collect();
        if !indexed.is_empty() {
            clauses.push("doc_fts MATCH ?".to_string());
            binds.push(fts_and_expression(&indexed));
        }
        for token in &short {
            clauses.push("text LIKE ?".to_string());
            binds.push(format!("%{token}%"));
        }
        let order = if indexed.is_empty() { "rowid" } else { "rank" };
        let sql = format!(
            "SELECT doc_id, section_index, block_id, location, text
             FROM doc_fts
             WHERE {}
             ORDER BY {} LIMIT {}",
            clauses.join(" AND "),
            order,
            limit
        );
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let hits = run_fts_rows(&conn, &sql, &binds)?;
        if !hits.is_empty() || terms.len() < 2 {
            return Ok(hits);
        }

        // Pass 2: terms may be spread across different blocks of one document.
        let mut any_clauses: Vec<String> = Vec::new();
        let mut any_binds: Vec<String> = Vec::new();
        let mut doc_subqueries: Vec<String> = Vec::new();
        let mut doc_binds: Vec<String> = Vec::new();
        if !indexed.is_empty() {
            let expr = indexed
                .iter()
                .map(|t| format!("\"{t}\""))
                .collect::<Vec<_>>()
                .join(" OR ");
            any_clauses.push("doc_fts MATCH ?".to_string());
            any_binds.push(expr);
        }
        for token in &short {
            any_clauses.push("text LIKE ?".to_string());
            any_binds.push(format!("%{token}%"));
        }
        for term in &terms {
            match term {
                QueryTerm::Indexed(s) => {
                    doc_subqueries.push(
                        "SELECT doc_id FROM doc_fts WHERE doc_fts MATCH ?".to_string(),
                    );
                    doc_binds.push(format!("\"{s}\""));
                }
                QueryTerm::Short(s) => {
                    doc_subqueries.push(
                        "SELECT doc_id FROM doc_fts WHERE text LIKE ?".to_string(),
                    );
                    doc_binds.push(format!("%{s}%"));
                }
            }
        }
        let sql = format!(
            "SELECT doc_id, section_index, block_id, location, text
             FROM doc_fts
             WHERE doc_id IN ({})
               AND ({})
             ORDER BY rowid LIMIT {}",
            doc_subqueries.join(" INTERSECT "),
            any_clauses.join(" OR "),
            limit
        );
        let mut all_binds = doc_binds;
        all_binds.extend(any_binds);
        run_fts_rows(&conn, &sql, &all_binds)
    }

    /// Find an indexed document whose source is this exact file.
    pub fn document_for_source(&self, source_path: &str) -> Result<Option<Document>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            &format!("SELECT {DOC_META_COLUMNS} FROM documents WHERE source_path = ?1 LIMIT 1"),
            params![source_path],
            row_to_document_meta,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn mark_missing(&self, doc_id: &str, missing: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE documents SET file_missing = ?2 WHERE id = ?1",
            params![doc_id, missing as i64],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_folders(&self) -> Result<Vec<LibraryFolder>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        load_folders(&conn)
    }

    pub fn is_ignored(&self, path: &str) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM ignored_sources WHERE path = ?1)",
            params![path],
            |r| r.get::<_, i64>(0),
        )
        .map(|v| v != 0)
        .map_err(|e| e.to_string())
    }

    pub fn ignore_source(&self, path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO ignored_sources (path) VALUES (?1) ON CONFLICT(path) DO NOTHING",
            params![path],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn unignore_source(&self, path: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM ignored_sources WHERE path = ?1",
            params![path],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn insert_folder(&self, folder: &LibraryFolder) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO folders (id, path, name, added_at, last_scan)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(path) DO UPDATE SET name = excluded.name, last_scan = excluded.last_scan",
            params![
                folder.id,
                folder.path,
                folder.name,
                folder.added_at,
                folder.last_scan
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_folder(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let asset_ids: Vec<String> = {
            let mut stmt = tx
                .prepare("SELECT id FROM documents WHERE folder_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![id], |row| row.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| e.to_string())?
        };
        // Drop the index entries for files in this folder. The files themselves
        // are the user's and are left untouched on disk.
        tx.execute(
            "DELETE FROM doc_fts WHERE rowid IN (
                 SELECT m.fts_rowid FROM doc_fts_map m
                 JOIN documents d ON d.id = m.doc_id
                 WHERE d.folder_id = ?1
             )",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM doc_fts_map WHERE doc_id IN (SELECT id FROM documents WHERE folder_id = ?1)",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM document_content WHERE doc_id IN (SELECT id FROM documents WHERE folder_id = ?1)",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM document_covers WHERE doc_id IN (SELECT id FROM documents WHERE folder_id = ?1)",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM annotations WHERE doc_id IN (SELECT id FROM documents WHERE folder_id = ?1)",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM bookmarks WHERE doc_id IN (SELECT id FROM documents WHERE folder_id = ?1)",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM documents WHERE folder_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM folders WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        for doc_id in asset_ids {
            let _ = std::fs::remove_file(self.thumbnail_path(&doc_id));
            self.clear_document_assets(&doc_id);
        }
        Ok(())
    }

    pub fn delete_document(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let (file_path, source_path): (Option<String>, Option<String>) = conn
            .query_row(
                "SELECT file_path, source_path FROM documents WHERE id = ?1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or((None, None));
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        delete_document_fts(&tx, id).map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM document_content WHERE doc_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM document_covers WHERE doc_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM annotations WHERE doc_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM bookmarks WHERE doc_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM documents WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        if let Some(source) = &source_path {
            tx.execute(
                "INSERT INTO ignored_sources (path) VALUES (?1) ON CONFLICT(path) DO NOTHING",
                params![source],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        // Best-effort removal of cached cover thumbnail and inline image assets.
        let _ = std::fs::remove_file(self.thumbnail_path(id));
        self.clear_document_assets(id);
        if let Some(path) = file_path {
            self.remove_managed_copy(&path);
        }
        Ok(())
    }

    /// Delete a copy Quire created inside its own data directory.
    ///
    /// Only ever called with `file_path`, which is the managed copy. A document's
    /// `source_path` points at a file the user owns and is never touched here.
    fn remove_managed_copy(&self, path: &str) {
        let Ok(library) = self.library_dir().canonicalize() else {
            return;
        };
        let Ok(target) = Path::new(path).canonicalize() else {
            return;
        };
        if !target.starts_with(&library) {
            return;
        }
        let _ = std::fs::remove_file(&target);
        if let Some(parent) = target.parent() {
            if parent != library.as_path() {
                // Succeeds only when the document folder is empty.
                let _ = std::fs::remove_dir(parent);
            }
        }
    }

    /// Server-side filtered, sorted and paginated library query.
    pub fn query_library(&self, query: &LibraryQuery) -> Result<LibraryPage, String> {
        let mut clauses: Vec<String> = Vec::new();
        let mut binds: Vec<rusqlite::types::Value> = Vec::new();
        let push_text = |clauses: &mut Vec<String>, binds: &mut Vec<rusqlite::types::Value>, sql: &str, value: String| {
            clauses.push(sql.to_string());
            binds.push(rusqlite::types::Value::Text(value));
        };
        if query.mode.as_deref() == Some("reading") {
            clauses.push("d.status = 'reading'".to_string());
        }
        if let Some(v) = query.collection_id.clone().filter(|s| !s.is_empty()) {
            push_text(&mut clauses, &mut binds, "d.collection_id = ?", v);
        }
        if let Some(v) = query.folder_id.clone().filter(|s| !s.is_empty()) {
            push_text(&mut clauses, &mut binds, "d.folder_id = ?", v);
        }
        if let Some(v) = query.format.clone().filter(|s| !s.is_empty() && s != "all") {
            push_text(&mut clauses, &mut binds, "d.format = ?", v);
        }
        if let Some(v) = query.tag.clone().filter(|s| !s.is_empty()) {
            clauses.push("EXISTS (SELECT 1 FROM json_each(d.tags) WHERE json_each.value = ?)".to_string());
            binds.push(rusqlite::types::Value::Text(v));
        }
        if query.starred_only.unwrap_or(false) {
            clauses.push("d.starred = 1".to_string());
        }
        if let Some(v) = query.status.clone().filter(|s| !s.is_empty() && s != "all") {
            push_text(&mut clauses, &mut binds, "d.status = ?", v);
        }
        let search = query.search.as_deref().map(str::trim).unwrap_or("");
        if !search.is_empty() {
            let escaped = search
                .to_lowercase()
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            clauses.push(
                "LOWER(d.title || ' ' || COALESCE(d.subtitle, '') || ' ' || d.authors || ' ' || d.publisher || ' ' || d.tags || ' ' || d.format) LIKE ? ESCAPE '\\'"
                    .to_string(),
            );
            binds.push(rusqlite::types::Value::Text(format!("%{escaped}%")));
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let order_sql = match query.sort.as_deref().unwrap_or("recent") {
            "title" => "d.title COLLATE NOCASE ASC, d.id ASC",
            "author" => "COALESCE(json_extract(d.authors, '$[0]'), '') COLLATE NOCASE ASC, d.title COLLATE NOCASE ASC",
            "progress" => "d.progress DESC, d.title COLLATE NOCASE ASC",
            "annotations" => "(SELECT COUNT(*) FROM annotations a WHERE a.doc_id = d.id) DESC, d.title COLLATE NOCASE ASC",
            _ => "d.last_opened DESC, d.position ASC",
        };
        let limit = query.limit.unwrap_or(60).clamp(1, 500);
        let offset = query.offset.unwrap_or(0).max(0);
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let total: i64 = conn
            .query_row(
                &format!("SELECT COUNT(*) FROM documents d {where_sql}"),
                rusqlite::params_from_iter(binds.iter()),
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let mut page_binds = binds;
        page_binds.push(rusqlite::types::Value::Integer(limit));
        page_binds.push(rusqlite::types::Value::Integer(offset));
        let sql = format!(
            "SELECT {DOC_META_COLUMNS} FROM documents d {where_sql} ORDER BY {order_sql} LIMIT ? OFFSET ?"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(page_binds.iter()), row_to_document_meta)
            .map_err(|e| e.to_string())?;
        let documents = rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        Ok(LibraryPage { documents, total })
    }

    pub fn enqueue_index_jobs(&self, jobs: &[IndexJob]) -> Result<(), String> {
        if jobs.is_empty() {
            return Ok(());
        }
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let now = crate::commands::now_iso();
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO index_jobs (
                        doc_id, source_path, folder_id, is_update, title, author,
                        collection_id, tags, explicit_open, state, attempts, created_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'pending', 0, ?10)
                     ON CONFLICT(source_path) DO UPDATE SET
                        doc_id = excluded.doc_id,
                        folder_id = excluded.folder_id,
                        is_update = excluded.is_update,
                        title = excluded.title,
                        author = excluded.author,
                        collection_id = excluded.collection_id,
                        tags = excluded.tags,
                        explicit_open = excluded.explicit_open,
                        state = 'pending',
                        attempts = 0,
                        created_at = excluded.created_at",
                )
                .map_err(|e| e.to_string())?;
            for job in jobs {
                stmt.execute(params![
                    job.doc_id,
                    job.source_path,
                    job.folder_id,
                    job.is_update as i64,
                    job.title,
                    job.author,
                    job.collection_id,
                    json_string(&job.tags),
                    job.explicit_open as i64,
                    now,
                ])
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn enqueue_index_job(&self, job: &IndexJob) -> Result<(), String> {
        self.enqueue_index_jobs(std::slice::from_ref(job))
    }

    pub fn next_index_job(&self) -> Result<Option<IndexJob>, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let job = tx
            .query_row(
                "SELECT id, doc_id, source_path, folder_id, is_update, title, author,
                        collection_id, tags, explicit_open, attempts
                 FROM index_jobs WHERE state = 'pending'
                 ORDER BY id ASC LIMIT 1",
                [],
                |row| {
                    Ok(IndexJob {
                        id: row.get(0)?,
                        doc_id: row.get(1)?,
                        source_path: row.get(2)?,
                        folder_id: row.get(3)?,
                        is_update: row.get::<_, i64>(4)? != 0,
                        title: row.get(5)?,
                        author: row.get(6)?,
                        collection_id: row.get(7)?,
                        tags: json_vec(row.get(8)?),
                        explicit_open: row.get::<_, i64>(9)? != 0,
                        attempts: row.get(10)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(job) = &job {
            tx.execute(
                "UPDATE index_jobs SET state = 'running' WHERE id = ?1",
                params![job.id],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(job)
    }

    pub fn complete_index_job(&self, id: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM index_jobs WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn fail_index_job(&self, id: i64, attempts: i64) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        if attempts < 1 {
            conn.execute(
                "UPDATE index_jobs SET state = 'pending', attempts = attempts + 1 WHERE id = ?1",
                params![id],
            )
        } else {
            conn.execute(
                "UPDATE index_jobs SET state = 'failed', attempts = attempts + 1 WHERE id = ?1",
                params![id],
            )
        }
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reset_running_index_jobs(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute("UPDATE index_jobs SET state = 'pending' WHERE state = 'running'", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn pending_index_jobs(&self) -> Result<i64, String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT COUNT(*) FROM index_jobs WHERE state = 'pending'",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())
    }

    pub fn managed_library_dir(&self) -> PathBuf {
        self.library_dir()
    }

    pub fn cover_cache_dir(&self) -> PathBuf {
        self.data_dir.join("covers")
    }

    pub fn thumbnail_path(&self, doc_id: &str) -> PathBuf {
        let safe: String = doc_id
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        self.cover_cache_dir().join(format!("{safe}.jpg"))
    }
}

#[derive(Debug, Clone)]
pub struct SourceRecord {
    pub id: String,
    pub source_path: Option<String>,
    pub folder_id: Option<String>,
    pub file_mtime: Option<i64>,
    pub file_bytes: Option<i64>,
    pub file_missing: bool,
}

fn meta_get(conn: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT value FROM meta WHERE key = ?1",
        params![key],
        |r| r.get(0),
    )
    .optional()
}

fn meta_set(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO meta(key, value) VALUES(?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

/// IDs that belonged to the demo library Quire used to ship. They are only
/// referenced here to clean up databases created by older versions.
const DEMO_DOC_IDS: &[&str] = &[
    "doc-attention",
    "doc-retrieval-pdf",
    "doc-convivial",
    "doc-rfc-docx",
    "doc-strategy-pptx",
    "doc-grid-pdf",
    "doc-battery-xlsx",
    "doc-protocol-docx",
    "doc-cities-epub",
];
const DEMO_COLLECTION_IDS: &[&str] = &["col-cog", "col-sys", "col-cli", "col-q3"];
const DEMO_NOTE_IDS: &[&str] = &["note-1", "note-2", "note-3"];

fn purge_demo_content(conn: &Connection) -> rusqlite::Result<()> {
    let tx = conn.unchecked_transaction()?;
    for id in DEMO_DOC_IDS {
        delete_document_fts(&tx, id)?;
        tx.execute("DELETE FROM document_content WHERE doc_id = ?1", params![id])?;
        tx.execute("DELETE FROM document_covers WHERE doc_id = ?1", params![id])?;
        tx.execute("DELETE FROM annotations WHERE doc_id = ?1", params![id])?;
        tx.execute("DELETE FROM bookmarks WHERE doc_id = ?1", params![id])?;
        tx.execute("DELETE FROM documents WHERE id = ?1", params![id])?;
    }
    for id in DEMO_COLLECTION_IDS {
        tx.execute("DELETE FROM collections WHERE id = ?1", params![id])?;
    }
    for id in DEMO_NOTE_IDS {
        tx.execute("DELETE FROM notes WHERE id = ?1", params![id])?;
    }
    // Drop anything left dangling by the removal above.
    tx.execute(
        "DELETE FROM annotations WHERE doc_id NOT IN (SELECT id FROM documents)",
        [],
    )?;
    tx.execute(
        "DELETE FROM bookmarks WHERE doc_id NOT IN (SELECT id FROM documents)",
        [],
    )?;
    tx.execute(
        "DELETE FROM doc_fts WHERE doc_id NOT IN (SELECT id FROM documents)",
        [],
    )?;
    tx.execute(
        "DELETE FROM doc_fts_map WHERE doc_id NOT IN (SELECT id FROM documents)",
        [],
    )?;
    tx.execute(
        "DELETE FROM document_content WHERE doc_id NOT IN (SELECT id FROM documents)",
        [],
    )?;
    tx.execute(
        "DELETE FROM document_covers WHERE doc_id NOT IN (SELECT id FROM documents)",
        [],
    )?;
    tx.execute(
        "UPDATE documents SET collection_id = NULL
         WHERE collection_id IS NOT NULL
           AND collection_id NOT IN (SELECT id FROM collections)",
        [],
    )?;
    // Strip references to removed annotations from any remaining notebook notes.
    let valid: std::collections::HashSet<String> = {
        let mut stmt = tx.prepare("SELECT id FROM annotations")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let notes: Vec<(String, Option<String>)> = {
        let mut stmt = tx.prepare("SELECT id, linked_annotation_ids FROM notes")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for (id, raw) in notes {
        let ids: Vec<String> = raw
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let filtered: Vec<String> = ids.into_iter().filter(|a| valid.contains(a)).collect();
        let json = serde_json::to_string(&filtered).unwrap_or_else(|_| "[]".into());
        tx.execute(
            "UPDATE notes SET linked_annotation_ids = ?2 WHERE id = ?1",
            params![id, json],
        )?;
    }
    tx.commit()
}

fn clear_all(tx: &Transaction) -> rusqlite::Result<()> {
    tx.execute_batch(
        "DELETE FROM doc_fts;
         DELETE FROM doc_fts_map;
         DELETE FROM document_content;
         DELETE FROM document_covers;
         DELETE FROM annotations;
         DELETE FROM bookmarks;
         DELETE FROM notes;
         DELETE FROM collections;
         DELETE FROM documents;
         DELETE FROM folders;
         DELETE FROM ignored_sources;
         DELETE FROM meta;",
    )
}

fn load_folders(conn: &Connection) -> Result<Vec<LibraryFolder>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT f.id, f.path, f.name, f.added_at, f.last_scan,
                    (SELECT COUNT(*) FROM documents d WHERE d.folder_id = f.id),
                    (SELECT COUNT(*) FROM documents d WHERE d.folder_id = f.id AND d.file_missing = 1)
             FROM folders f
             ORDER BY f.name COLLATE NOCASE ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(LibraryFolder {
                id: row.get(0)?,
                path: row.get(1)?,
                name: row.get(2)?,
                added_at: row.get(3)?,
                last_scan: row.get(4)?,
                doc_count: row.get(5)?,
                missing_count: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

fn json_string<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "[]".to_string())
}

fn json_vec<T: DeserializeOwned>(raw: Option<String>) -> Vec<T> {
    raw.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn json_value(raw: Option<String>) -> Value {
    raw.and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()))
}

const DOC_META_COLUMNS: &str = "id, title, subtitle, authors, year, publisher, format, file_size, total_pages, current_index, progress, status, starred, collection_id, tags, last_opened, added_at, doi, isbn, journal, summary, doc_note, cover, is_imported_stub, source_path, folder_id, file_missing, file_mtime, file_bytes";

fn row_to_document_meta(row: &rusqlite::Row<'_>) -> rusqlite::Result<Document> {
    Ok(Document {
        id: row.get(0)?,
        title: row.get(1)?,
        subtitle: row.get(2)?,
        authors: json_vec(row.get(3)?),
        year: row.get(4)?,
        publisher: row.get(5)?,
        format: row.get(6)?,
        file_size: row.get(7)?,
        total_pages: row.get(8)?,
        current_index: row.get(9)?,
        progress: row.get(10)?,
        status: row.get(11)?,
        starred: row.get::<_, i64>(12)? != 0,
        collection_id: row.get(13)?,
        tags: json_vec(row.get(14)?),
        last_opened: row.get(15)?,
        added_at: row.get(16)?,
        doi: row.get(17)?,
        isbn: row.get(18)?,
        journal: row.get(19)?,
        summary: row.get(20)?,
        doc_note: row.get(21)?,
        cover: json_value(row.get(22)?),
        is_imported_stub: (row.get::<_, i64>(23)? != 0).then_some(true),
        sections: None,
        slides: None,
        sheets: None,
        source_path: row.get(24)?,
        folder_id: row.get(25)?,
        file_missing: row.get::<_, i64>(26)? != 0,
        file_mtime: row.get(27)?,
        file_bytes: row.get(28)?,
    })
}

/// Split a cover JSON value into the metadata stored on the document row and
/// its optional embedded image data URL.
fn split_cover(cover: &Value) -> (String, Option<String>) {
    if let Value::Object(map) = cover {
        if let Some(Value::String(image)) = map.get("image") {
            if !image.is_empty() {
                let mut cleaned = map.clone();
                cleaned.remove("image");
                cleaned.insert("hasImage".to_string(), Value::Bool(true));
                let json = serde_json::to_string(&Value::Object(cleaned))
                    .unwrap_or_else(|_| "{}".to_string());
                return (json, Some(image.clone()));
            }
        }
    }
    (
        serde_json::to_string(cover).unwrap_or_else(|_| "{}".to_string()),
        None,
    )
}

fn store_cover(tx: &Transaction, doc_id: &str, cover: &Value) -> rusqlite::Result<()> {
    let (_, image) = split_cover(cover);
    if let Some(image) = image {
        tx.execute(
            "INSERT INTO document_covers (doc_id, image) VALUES (?1, ?2)
             ON CONFLICT(doc_id) DO UPDATE SET image = excluded.image",
            params![doc_id, image],
        )?;
    }
    Ok(())
}

fn store_content(tx: &Transaction, doc: &Document) -> rusqlite::Result<()> {
    if let Some(content) = doc.content_json() {
        let compressed = compress_content(&content)
            .map_err(|e| rusqlite::Error::ToSqlConversionFailure(Box::new(std::io::Error::new(
                std::io::ErrorKind::Other,
                e,
            ))))?;
        tx.execute(
            "INSERT INTO document_content (doc_id, encoding, data) VALUES (?1, 'deflate', ?2)
             ON CONFLICT(doc_id) DO UPDATE SET encoding = 'deflate', data = excluded.data",
            params![doc.id, compressed],
        )?;
    }
    Ok(())
}

fn asset_dir_path(root: &Path, doc_id: &str) -> PathBuf {
    let safe: String = doc_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    root.join(safe)
}

fn compress_content(json: &str) -> Result<Vec<u8>, String> {
    use std::io::Write as _;
    let mut encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::new(6));
    encoder
        .write_all(json.as_bytes())
        .map_err(|e| e.to_string())?;
    encoder.finish().map_err(|e| e.to_string())
}

fn decompress_content(bytes: &[u8]) -> Result<String, String> {
    use std::io::Read as _;
    let mut decoder = flate2::read::DeflateDecoder::new(bytes);
    let mut out = String::new();
    decoder.read_to_string(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

fn content_value_to_string(
    encoding: &str,
    value: rusqlite::types::Value,
) -> Result<String, String> {
    let text_or_bytes = match value {
        rusqlite::types::Value::Text(text) => {
            if encoding == "deflate" {
                return Err("Compressed content was stored as text.".to_string());
            }
            return Ok(text);
        }
        rusqlite::types::Value::Blob(bytes) => bytes,
        _ => return Err("Document content is missing.".to_string()),
    };
    if encoding == "deflate" {
        decompress_content(&text_or_bytes)
    } else {
        Ok(String::from_utf8_lossy(&text_or_bytes).into_owned())
    }
}

const DOC_UPSERT_SQL: &str = "INSERT INTO documents (
        id, position, title, subtitle, authors, year, publisher, format, file_size,
        total_pages, current_index, progress, status, starred, collection_id, tags,
        last_opened, added_at, doi, isbn, journal, summary, doc_note, cover,
        is_imported_stub, source_path, folder_id, file_missing, file_mtime, file_bytes
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
               ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26,
               ?27, ?28, ?29, ?30)
     ON CONFLICT(id) DO UPDATE SET
        position = excluded.position,
        title = excluded.title,
        subtitle = excluded.subtitle,
        authors = excluded.authors,
        year = excluded.year,
        publisher = excluded.publisher,
        format = excluded.format,
        file_size = excluded.file_size,
        total_pages = excluded.total_pages,
        current_index = excluded.current_index,
        progress = excluded.progress,
        status = excluded.status,
        starred = excluded.starred,
        collection_id = excluded.collection_id,
        tags = excluded.tags,
        last_opened = excluded.last_opened,
        added_at = excluded.added_at,
        doi = excluded.doi,
        isbn = excluded.isbn,
        journal = excluded.journal,
        summary = excluded.summary,
        doc_note = excluded.doc_note,
        cover = excluded.cover,
        is_imported_stub = excluded.is_imported_stub,
        source_path = COALESCE(excluded.source_path, documents.source_path),
        folder_id = COALESCE(excluded.folder_id, documents.folder_id),
        file_mtime = COALESCE(excluded.file_mtime, documents.file_mtime),
        file_bytes = COALESCE(excluded.file_bytes, documents.file_bytes)";

fn write_document_row(
    tx: &Transaction,
    doc: &Document,
    position: i64,
    clear_missing: bool,
) -> rusqlite::Result<()> {
    let (cover_json, _) = split_cover(&doc.cover);
    let file_missing = doc.file_missing as i64;
    tx.execute(
        DOC_UPSERT_SQL,
        params![
            doc.id,
            position,
            doc.title,
            doc.subtitle,
            json_string(&doc.authors),
            doc.year,
            doc.publisher,
            doc.format,
            doc.file_size,
            doc.total_pages,
            doc.current_index,
            doc.progress,
            doc.status,
            doc.starred as i64,
            doc.collection_id,
            json_string(&doc.tags),
            doc.last_opened,
            doc.added_at,
            doc.doi,
            doc.isbn,
            doc.journal,
            doc.summary,
            doc.doc_note,
            cover_json,
            doc.is_imported_stub.unwrap_or(false) as i64,
            doc.source_path,
            doc.folder_id,
            file_missing,
            doc.file_mtime,
            doc.file_bytes,
        ],
    )?;
    store_cover(tx, &doc.id, &doc.cover)?;
    if clear_missing {
        tx.execute(
            "UPDATE documents SET file_missing = ?2 WHERE id = ?1",
            params![doc.id, file_missing],
        )?;
    }
    Ok(())
}

fn insert_document_full(
    tx: &Transaction,
    doc: &Document,
    position: i64,
    _file_path: Option<&str>,
) -> rusqlite::Result<()> {
    write_document_row(tx, doc, position, true)?;
    store_content(tx, doc)?;
    Ok(())
}

fn upsert_document_meta(tx: &Transaction, doc: &Document, position: i64) -> rusqlite::Result<()> {
    // A workspace save must never overwrite source paths, folder assignment or
    // the parsed content of an already-indexed document.
    write_document_row(tx, doc, position, false)?;
    Ok(())
}

fn load_annotations(conn: &Connection) -> Result<Vec<Annotation>, String> {
    let mut stmt = conn
        .prepare("SELECT id, doc_id, section_id, section_index, block_id, location_label, start_offset, end_offset, quote, note, color, tags, created_at, updated_at FROM annotations ORDER BY position ASC, created_at DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Annotation {
                id: row.get(0)?,
                doc_id: row.get(1)?,
                section_id: row.get(2)?,
                section_index: row.get(3)?,
                block_id: row.get(4)?,
                location_label: row.get(5)?,
                start_offset: row.get(6)?,
                end_offset: row.get(7)?,
                quote: row.get(8)?,
                note: row.get(9)?,
                color: row.get(10)?,
                tags: json_vec(row.get(11)?),
                created_at: row.get(12)?,
                updated_at: row.get(13)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

fn replace_annotations(tx: &Transaction, list: &[Annotation]) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM annotations", [])?;
    let mut stmt = tx.prepare(
        "INSERT INTO annotations (id, position, doc_id, section_id, section_index, block_id, location_label, start_offset, end_offset, quote, note, color, tags, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
    )?;
    for (position, a) in list.iter().enumerate() {
        stmt.execute(params![
            a.id,
            position as i64,
            a.doc_id,
            a.section_id,
            a.section_index,
            a.block_id,
            a.location_label,
            a.start_offset,
            a.end_offset,
            a.quote,
            a.note,
            a.color,
            json_string(&a.tags),
            a.created_at,
            a.updated_at,
        ])?;
    }
    Ok(())
}

fn load_bookmarks(conn: &Connection) -> Result<Vec<Bookmark>, String> {
    let mut stmt = conn
        .prepare("SELECT id, doc_id, section_index, label, created_at FROM bookmarks ORDER BY position ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Bookmark {
                id: row.get(0)?,
                doc_id: row.get(1)?,
                section_index: row.get(2)?,
                label: row.get(3)?,
                created_at: row.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

fn replace_bookmarks(tx: &Transaction, list: &[Bookmark]) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM bookmarks", [])?;
    let mut stmt = tx.prepare(
        "INSERT INTO bookmarks (id, position, doc_id, section_index, label, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?;
    for (position, b) in list.iter().enumerate() {
        stmt.execute(params![
            b.id,
            position as i64,
            b.doc_id,
            b.section_index,
            b.label,
            b.created_at,
        ])?;
    }
    Ok(())
}

fn load_collections(conn: &Connection) -> Result<Vec<Collection>, String> {
    let mut stmt = conn
        .prepare("SELECT id, name, color FROM collections ORDER BY position ASC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Collection {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

fn replace_collections(tx: &Transaction, list: &[Collection]) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM collections", [])?;
    let mut stmt = tx.prepare(
        "INSERT INTO collections (id, position, name, color) VALUES (?1, ?2, ?3, ?4)",
    )?;
    for (position, c) in list.iter().enumerate() {
        stmt.execute(params![c.id, position as i64, c.name, c.color])?;
    }
    Ok(())
}

fn load_notes(conn: &Connection) -> Result<Vec<NotebookNote>, String> {
    let mut stmt = conn
        .prepare("SELECT id, title, body, tags, linked_annotation_ids, created_at, updated_at FROM notes ORDER BY position ASC, created_at DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(NotebookNote {
                id: row.get(0)?,
                title: row.get(1)?,
                body: row.get(2)?,
                tags: json_vec(row.get(3)?),
                linked_annotation_ids: json_vec(row.get(4)?),
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

fn replace_notes(tx: &Transaction, list: &[NotebookNote]) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM notes", [])?;
    let mut stmt = tx.prepare(
        "INSERT INTO notes (id, position, title, body, tags, linked_annotation_ids, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
    )?;
    for (position, n) in list.iter().enumerate() {
        stmt.execute(params![
            n.id,
            position as i64,
            n.title,
            n.body,
            json_string(&n.tags),
            json_string(&n.linked_annotation_ids),
            n.created_at,
            n.updated_at,
        ])?;
    }
    Ok(())
}

fn save_settings_row(tx: &Transaction, settings: &ReaderSettings) -> rusqlite::Result<()> {
    let raw = serde_json::to_string(settings).unwrap_or_else(|_| "{}".to_string());
    meta_set(tx, "settings", &raw)
}

fn fts_mapped(tx: &Transaction, doc_id: &str) -> rusqlite::Result<bool> {
    tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM doc_fts_map WHERE doc_id = ?1)",
        params![doc_id],
        |r| r.get::<_, i64>(0),
    )
    .map(|v| v != 0)
}

fn delete_document_fts(tx: &Transaction, doc_id: &str) -> rusqlite::Result<()> {
    tx.execute(
        "DELETE FROM doc_fts WHERE rowid IN (SELECT fts_rowid FROM doc_fts_map WHERE doc_id = ?1)",
        params![doc_id],
    )?;
    tx.execute("DELETE FROM doc_fts_map WHERE doc_id = ?1", params![doc_id])?;
    Ok(())
}

fn index_document(tx: &Transaction, doc: &Document) -> rusqlite::Result<()> {
    delete_document_fts(tx, &doc.id)?;
    let mut stmt = tx.prepare(
        "INSERT INTO doc_fts (doc_id, section_index, block_id, location, text) VALUES (?1, ?2, ?3, ?4, ?5)",
    )?;
    let mut map_stmt = tx.prepare(
        "INSERT OR IGNORE INTO doc_fts_map (doc_id, fts_rowid) VALUES (?1, ?2)",
    )?;
    let mut add = |section_index: i64, block_id: &str, location: &str, text: &str| -> rusqlite::Result<()> {
        let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if clean.is_empty() {
            return Ok(());
        }
        stmt.execute(params![doc.id, section_index, block_id, location, clean])?;
        let rowid = tx.last_insert_rowid();
        map_stmt.execute(params![doc.id, rowid])?;
        Ok(())
    };

    if let Some(sections) = &doc.sections {
        for (si, section) in sections.iter().enumerate() {
            let label = section.get("label").and_then(Value::as_str).unwrap_or("");
            let title = section.get("title").and_then(Value::as_str).unwrap_or("");
            let location = if title.is_empty() {
                label.to_string()
            } else {
                format!("{label} · {title}")
            };
            let location = location.trim_matches(|c| c == ' ' || c == '·').trim().to_string();
            if let Some(Value::Array(blocks)) = section.get("blocks") {
                for (bi, block) in blocks.iter().enumerate() {
                    let block_id = block
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("{}-s{si}-b{bi}", doc.id));
                    let text = block_text(block);
                    if !text.is_empty() {
                        add(si as i64, &block_id, &location, &text)?;
                    }
                }
            }
        }
    }

    if let Some(slides) = &doc.slides {
        for (si, slide) in slides.iter().enumerate() {
            let number = slide.get("number").and_then(Value::as_i64).unwrap_or(si as i64 + 1);
            let location = format!("Slide {number}");
            let slide_id = slide.get("id").and_then(Value::as_str).unwrap_or("");
            let title_block_id = format!("{slide_id}-title");
            let table_block_id = format!("{slide_id}-table");
            // Slides with real shape geometry expose one searchable block per
            // paragraph; legacy template slides fall back to title/bullets.
            if let Some(Value::Array(shapes)) = slide.get("shapes") {
                for shape in shapes {
                    if let Some(Value::Array(paragraphs)) = shape.get("paragraphs") {
                        for para in paragraphs {
                            let text = para.get("text").and_then(Value::as_str).unwrap_or("");
                            if text.is_empty() {
                                continue;
                            }
                            let bid = para
                                .get("id")
                                .and_then(Value::as_str)
                                .unwrap_or(&title_block_id);
                            add(si as i64, bid, &location, text)?;
                        }
                    }
                }
            } else {
                let title = slide.get("title").and_then(Value::as_str).unwrap_or("");
                if !title.is_empty() {
                    add(si as i64, &title_block_id, &location, title)?;
                }
                if let Some(subtitle) = slide.get("subtitle").and_then(Value::as_str) {
                    if !subtitle.is_empty() {
                        add(si as i64, &format!("{slide_id}-subtitle"), &location, subtitle)?;
                    }
                }
                if let Some(Value::Array(bullets)) = slide.get("bullets") {
                    for bullet in bullets {
                        let bid = bullet.get("id").and_then(Value::as_str).unwrap_or(slide_id);
                        let lead = bullet.get("lead").and_then(Value::as_str).unwrap_or("");
                        let text = bullet.get("text").and_then(Value::as_str).unwrap_or("");
                        let joined = if lead.is_empty() {
                            text.to_string()
                        } else {
                            format!("{lead}: {text}")
                        };
                        add(si as i64, bid, &location, &joined)?;
                    }
                }
            }
            if let Some(notes) = slide.get("speakerNotes").and_then(Value::as_str) {
                let nbid = slide
                    .get("speakerNotesBlockId")
                    .and_then(Value::as_str)
                    .unwrap_or(slide_id);
                add(si as i64, &nbid, &format!("{location} · speaker notes"), notes)?;
            }
            if let Some(table) = slide.get("table") {
                let text = table_text(table);
                add(si as i64, &table_block_id, &location, &text)?;
            }
        }
    }

    if let Some(sheets) = &doc.sheets {
        for (si, sheet) in sheets.iter().enumerate() {
            let name = sheet.get("name").and_then(Value::as_str).unwrap_or("");
            let sheet_id = sheet.get("id").and_then(Value::as_str).unwrap_or("");
            if let (Some(cols), Some(Value::Array(rows))) = (
                sheet.get("columns").and_then(Value::as_array),
                sheet.get("rows"),
            ) {
                for (ri, row) in rows.iter().enumerate() {
                    if let Value::Array(cells) = row {
                        for (ci, cell) in cells.iter().enumerate() {
                            let value = cell.get("value").and_then(Value::as_str).unwrap_or("");
                            if value.is_empty() {
                                continue;
                            }
                            let col = cols
                                .get(ci)
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .unwrap_or_else(|| column_name(ci));
                            let reference = format!("{col}{}", ri + 1);
                            let block_id = format!("cell:{sheet_id}:{reference}");
                            let location = format!("{name} · {reference}");
                            add(si as i64, &block_id, &location, value)?;
                        }
                    }
                }
            }
        }
    }

    Ok(())
}

fn block_text(block: &Value) -> String {
    let mut parts: Vec<String> = Vec::new();
    let kind = block.get("type").and_then(Value::as_str).unwrap_or("");
    match kind {
        "table" => {
            if let Some(table) = block.get("data") {
                parts.push(table_text(table));
            }
        }
        "list" => {
            if let Some(Value::Array(items)) = block.get("items") {
                for item in items {
                    if let Some(t) = item.get("text").and_then(Value::as_str) {
                        parts.push(t.to_string());
                    }
                }
            }
        }
        "abstract" => {
            if let Some(t) = block.get("text").and_then(Value::as_str) {
                parts.push(t.to_string());
            }
            if let Some(Value::Array(keywords)) = block.get("keywords") {
                for kw in keywords {
                    if let Some(k) = kw.as_str() {
                        parts.push(k.to_string());
                    }
                }
            }
        }
        _ => {
            if let Some(t) = block.get("text").and_then(Value::as_str) {
                parts.push(t.to_string());
            }
            if let Some(t) = block.get("attribution").and_then(Value::as_str) {
                parts.push(t.to_string());
            }
            if let Some(t) = block.get("alt").and_then(Value::as_str) {
                parts.push(t.to_string());
            }
        }
    }
    parts.join(" ")
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum QueryTerm {
    /// Three or more characters: searched through the FTS5 trigram index as a
    /// quoted substring / phrase.
    Indexed(String),
    /// One or two characters: the trigram index cannot help, so use LIKE.
    Short(String),
}

/// Split a free-text query into unique lowercase terms.
///
/// Unquoted words are split on non-alphanumeric characters; text inside double
/// quotes becomes a single exact-phrase term (with internal punctuation reduced
/// to spaces). Terms of three or more characters go to the trigram index,
/// shorter ones to a LIKE filter.
fn parse_query_terms(raw: &str) -> Vec<QueryTerm> {
    let mut pieces: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut quoted = String::new();
    let mut in_quotes = false;
    let flush_word = |current: &mut String, pieces: &mut Vec<String>| {
        let token = current.trim().to_lowercase();
        if !token.is_empty() {
            pieces.push(token);
        }
        current.clear();
    };
    for ch in raw.chars() {
        if ch == '"' {
            if in_quotes {
                let phrase = normalize_phrase(&quoted);
                if !phrase.is_empty() {
                    pieces.push(phrase);
                }
                quoted.clear();
                in_quotes = false;
            } else {
                flush_word(&mut current, &mut pieces);
                in_quotes = true;
            }
        } else if in_quotes {
            quoted.push(ch);
        } else if ch.is_alphanumeric() {
            current.push(ch);
        } else {
            flush_word(&mut current, &mut pieces);
        }
    }
    // An unterminated quote is treated like an ordinary phrase.
    if in_quotes {
        let phrase = normalize_phrase(&quoted);
        if !phrase.is_empty() {
            pieces.push(phrase);
        }
    }
    flush_word(&mut current, &mut pieces);

    let mut terms: Vec<QueryTerm> = Vec::new();
    for piece in pieces {
        let term = if piece.chars().count() >= 3 {
            QueryTerm::Indexed(piece)
        } else {
            QueryTerm::Short(piece)
        };
        if !terms.contains(&term) {
            terms.push(term);
        }
    }
    terms
}

fn normalize_phrase(raw: &str) -> String {
    let mut out = String::new();
    let mut pending_space = false;
    for ch in raw.chars() {
        if ch.is_alphanumeric() {
            if pending_space && !out.is_empty() {
                out.push(' ');
            }
            pending_space = false;
            for lower in ch.to_lowercase() {
                out.push(lower);
            }
        } else {
            pending_space = true;
        }
    }
    out
}

fn fts_and_expression(terms: &[&str]) -> String {
    terms
        .iter()
        .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" AND ")
}

fn run_fts_rows(
    conn: &rusqlite::Connection,
    sql: &str,
    binds: &[String],
) -> Result<Vec<FtsHit>, String> {
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(binds.iter()), |row| {
            Ok(FtsHit {
                doc_id: row.get(0)?,
                section_index: row.get(1)?,
                block_id: row.get(2)?,
                location: row.get(3)?,
                text: row.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())
}

fn table_text(table: &Value) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(Value::Array(headers)) = table.get("headers") {
        for h in headers {
            if let Some(s) = h.as_str() {
                parts.push(s.to_string());
            }
        }
    }
    if let Some(Value::Array(rows)) = table.get("rows") {
        for row in rows {
            if let Value::Array(cells) = row {
                for c in cells {
                    if let Some(s) = c.as_str() {
                        parts.push(s.to_string());
                    }
                }
            }
        }
    }
    parts.join(" ")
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

// Keep DOC_META_COLUMNS next to the loader so query updates stay in sync.
#[allow(dead_code)]
const _DOC_COLUMNS_IN_USE: &str = DOC_META_COLUMNS;
