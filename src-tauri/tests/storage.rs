use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use quire_lib::db::Db;
use quire_lib::models::Workspace;
use serde_json::json;

fn temp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "quire-test-{tag}-{}-{nanos}",
        std::process::id()
    ))
}

fn sample_workspace() -> Workspace {
    serde_json::from_value(json!({
        "documents": [{
            "id": "doc-1",
            "title": "Memory Systems",
            "subtitle": "A field guide",
            "authors": ["Ada Lovelace"],
            "year": 2024,
            "publisher": "Quire Test Press",
            "format": "epub",
            "fileSize": "12 KB",
            "totalPages": 1,
            "currentIndex": 0,
            "progress": 0.0,
            "status": "reading",
            "starred": false,
            "collectionId": "col-1",
            "tags": ["memory", "practice"],
            "lastOpened": "2026-01-01T00:00:00.000Z",
            "addedAt": "2026-01-01T00:00:00.000Z",
            "summary": "A compact reading about memory.",
            "docNote": "",
            "cover": {
                "variant": "cloth",
                "bg": "#2C3E50",
                "fg": "#F5F1E8",
                "accent": "#D6B66C"
            },
            "sections": [{
                "id": "doc-1-s0",
                "label": "Ch. 1",
                "title": "The Threshold",
                "pageNumber": 1,
                "blocks": [{
                    "id": "doc-1-b0",
                    "type": "paragraph",
                    "text": "Hello memory world."
                }]
            }]
        }],
        "annotations": [{
            "id": "ann-1",
            "docId": "doc-1",
            "sectionId": "doc-1-s0",
            "sectionIndex": 0,
            "blockId": "doc-1-b0",
            "locationLabel": "Ch. 1",
            "startOffset": 0,
            "endOffset": 5,
            "quote": "Hello",
            "note": "A greeting",
            "color": "ochre",
            "tags": ["opening"],
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z"
        }],
        "bookmarks": [{
            "id": "bm-1",
            "docId": "doc-1",
            "sectionIndex": 0,
            "label": "Start",
            "createdAt": "2026-01-01T00:00:00.000Z"
        }],
        "collections": [{
            "id": "col-1",
            "name": "Memory",
            "color": "#23423A"
        }],
        "notes": [{
            "id": "note-1",
            "title": "Synthesis",
            "body": "Connect memory to place.",
            "tags": ["memory"],
            "linkedAnnotationIds": ["ann-1"],
            "createdAt": "2026-01-01T00:00:00.000Z",
            "updatedAt": "2026-01-01T00:00:00.000Z"
        }],
        "settings": {
            "theme": "paper",
            "font": "newsreader",
            "fontSize": 18,
            "lineHeight": 1.72,
            "width": "comfortable",
            "pdfZoom": 100,
            "docxCleanMode": false,
            "showSpeakerNotes": true
        }
    }))
    .expect("valid workspace fixture")
}

#[test]
fn workspace_round_trips_through_sqlite() {
    let dir = temp_dir("roundtrip");
    let db = Db::open(dir.clone()).expect("open db");
    let seed = sample_workspace();

    let loaded = db.initialize_workspace(&seed).expect("initialize");
    assert_eq!(loaded.documents.len(), 1);
    assert_eq!(loaded.annotations.len(), 1);
    assert_eq!(loaded.bookmarks.len(), 1);
    assert_eq!(loaded.collections.len(), 1);
    assert_eq!(loaded.notes.len(), 1);
    assert_eq!(loaded.settings.font_size, 18.0);
    // Workspace snapshots carry metadata only; content is fetched lazily.
    assert!(loaded.documents[0].sections.is_none());
    let content = db.get_document_content("doc-1").expect("content");
    let sections = content.sections.as_ref().expect("sections");
    assert!(serde_json::to_string(sections)
        .unwrap()
        .contains("Hello memory world"));

    let indexed: i64 = {
        let conn = db.conn.lock().unwrap();
        conn.query_row("SELECT COUNT(*) FROM doc_fts", [], |r| r.get(0))
            .unwrap()
    };
    assert!(indexed > 0, "document content should be indexed for FTS");

    let mut updated = loaded.clone();
    updated.documents[0].progress = 42.0;
    updated.documents[0].doc_note = "Persist this note.".to_string();
    updated.annotations.clear();
    db.save_workspace(&updated).expect("save workspace");

    let again = db.load_workspace().expect("reload");
    assert_eq!(again.documents[0].progress, 42.0);
    assert_eq!(again.documents[0].doc_note, "Persist this note.");
    assert!(again.annotations.is_empty());
    assert!(db
        .get_document_content("doc-1")
        .expect("content")
        .sections
        .is_some());
    assert_eq!(again.bookmarks.len(), 1);
    assert_eq!(again.settings.pdf_zoom, 100.0);

    // A document added while saving must retain its parsed content and be indexed.
    let mut with_second = again.clone();
    let mut second = with_second.documents[0].clone();
    second.id = "doc-2".to_string();
    second.title = "Second Reading".to_string();
    second.sections = Some(vec![json!({
        "id": "doc-2-s0",
        "label": "Ch. 1",
        "title": "Arrival",
        "pageNumber": 1,
        "blocks": [{
            "id": "doc-2-b0",
            "type": "paragraph",
            "text": "The second document arrives."
        }]
    })]);
    with_second.documents.push(second);
    db.save_workspace(&with_second).expect("save new document");

    let stored = db.load_workspace().expect("reload with second doc");
    assert_eq!(stored.documents.len(), 2);
    let second = stored
        .documents
        .iter()
        .find(|d| d.id == "doc-2")
        .expect("second document");
    assert!(second.sections.is_none());
    let second_content = db.get_document_content("doc-2").expect("second content");
    assert!(serde_json::to_string(second_content.sections.as_ref().unwrap())
        .unwrap()
        .contains("second document arrives"));
    let second_indexed: i64 = {
        let conn = db.conn.lock().unwrap();
        conn.query_row(
            "SELECT COUNT(*) FROM doc_fts WHERE doc_id = 'doc-2'",
            [],
            |r| r.get(0),
        )
        .unwrap()
    };
    assert!(second_indexed > 0);

    db.delete_document("doc-2").expect("delete document");
    assert_eq!(db.load_workspace().unwrap().documents.len(), 1);

    let replaced = db.replace_workspace(&seed).expect("replace workspace");
    assert_eq!(replaced.documents.len(), 1);
    assert_eq!(replaced.documents[0].title, "Memory Systems");
    assert_eq!(replaced.notes.len(), 1);

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn incremental_meta_updates_and_cover_separation() {
    use quire_lib::models::DocumentMetaPatch;

    let dir = temp_dir("incremental");
    let db = Db::open(dir.clone()).expect("open db");
    let mut seed = sample_workspace();
    seed.documents[0].cover = json!({
        "variant": "cloth",
        "bg": "#2C3E50",
        "fg": "#F5F1E8",
        "accent": "#D6B66C",
        "image": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l7QSAAAAAElFTkSuQmCC"
    });
    db.initialize_workspace(&seed).expect("initialize");

    // Metadata snapshots never carry the image data URL, only a flag.
    let loaded = db.load_workspace().expect("load");
    let cover = &loaded.documents[0].cover;
    assert!(cover.get("image").is_none());
    assert_eq!(cover.get("hasImage").and_then(|v| v.as_bool()), Some(true));
    assert!(db
        .get_cover_image("doc-1")
        .unwrap()
        .unwrap()
        .starts_with("data:image/png;base64,"));

    // Patching one document leaves its content and FTS index intact.
    let patch: DocumentMetaPatch = serde_json::from_value(json!({
        "progress": 33.0,
        "currentIndex": 2,
        "collectionId": null
    }))
    .expect("patch");
    db.update_document_meta("doc-1", &patch).expect("update");
    let after = db.load_workspace().expect("reload");
    assert_eq!(after.documents[0].progress, 33.0);
    assert_eq!(after.documents[0].current_index, 2);
    assert!(after.documents[0].collection_id.is_none());
    assert!(db.get_document_content("doc-1").unwrap().sections.is_some());
    assert_eq!(db.search_documents("memory", 10).unwrap().len(), 1);

    // Removing the document removes its content and cover rows too.
    db.delete_document("doc-1").expect("delete");
    assert!(db.get_document_content("doc-1").unwrap().sections.is_none());
    assert!(db.get_cover_image("doc-1").unwrap().is_none());

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn content_is_compressed_and_library_queries_are_paged_in_sqlite() {
    use quire_lib::models::{IndexJob, LibraryQuery};

    let dir = temp_dir("query");
    let db = Db::open(dir.clone()).expect("open db");
    let seed = sample_workspace();
    let base = seed.documents[0].clone();
    let mut ws = seed.clone();
    ws.documents.clear();
    for (index, (id, title, tag, progress, starred, opened)) in [
        ("doc-a", "Alpha Memory", "memory", 90.0, false, "2026-01-05T00:00:00Z"),
        ("doc-b", "Beta Systems", "systems", 20.0, true, "2026-01-04T00:00:00Z"),
        ("doc-c", "Gamma Memory", "memory", 50.0, true, "2026-01-03T00:00:00Z"),
        ("doc-d", "Delta Networks", "networks", 10.0, false, "2026-01-02T00:00:00Z"),
        ("doc-e", "Epsilon Memory", "memory", 70.0, false, "2026-01-01T00:00:00Z"),
    ]
    .into_iter()
    .enumerate()
    {
        let mut doc = base.clone();
        doc.id = id.to_string();
        doc.title = title.to_string();
        doc.tags = vec![tag.to_string()];
        doc.progress = progress;
        doc.starred = starred;
        doc.last_opened = opened.to_string();
        doc.sections = if index == 0 {
            Some(vec![json!({
                "id": "doc-a-s0",
                "label": "Ch. 1",
                "title": "Opening",
                "pageNumber": 1,
                "blocks": [{ "id": "doc-a-b0", "type": "paragraph", "text": "compressed memory text repeated repeated repeated" }]
            })])
        } else {
            None
        };
        doc.cover = json!({ "variant": "cloth", "bg": "#000", "fg": "#fff", "accent": "#ccc" });
        ws.documents.push(doc);
    }
    db.initialize_workspace(&ws).expect("initialize");

    // Content is stored compressed in the dedicated table.
    {
        let conn = db.conn.lock().unwrap();
        let (encoding, kind, len): (String, String, i64) = conn
            .query_row(
                "SELECT encoding, typeof(data), length(data) FROM document_content WHERE doc_id = 'doc-a'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();
        assert_eq!(encoding, "deflate");
        assert_eq!(kind, "blob");
        assert!(len > 0);
        let raw_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM documents WHERE content IS NOT NULL", [], |r| r.get(0))
            .unwrap();
        assert_eq!(raw_count, 0);
    }
    assert!(db.get_document_content("doc-a").unwrap().sections.is_some());

    // Page size + total.
    let page = db
        .query_library(&LibraryQuery { limit: Some(2), offset: Some(0), ..Default::default() })
        .unwrap();
    assert_eq!(page.total, 5);
    assert_eq!(page.documents.len(), 2);
    let page2 = db
        .query_library(&LibraryQuery { limit: Some(2), offset: Some(2), ..Default::default() })
        .unwrap();
    assert_eq!(page2.documents.len(), 2);
    assert_ne!(page.documents[0].id, page2.documents[0].id);

    // Search matches title text.
    let hits = db
        .query_library(&LibraryQuery { search: Some("memory".into()), ..Default::default() })
        .unwrap();
    assert_eq!(hits.total, 3);

    // Tag filter.
    let tagged = db
        .query_library(&LibraryQuery { tag: Some("systems".into()), ..Default::default() })
        .unwrap();
    assert_eq!(tagged.total, 1);
    assert_eq!(tagged.documents[0].id, "doc-b");

    // Starred, status and collection filters combine.
    let starred = db
        .query_library(&LibraryQuery { starred_only: Some(true), ..Default::default() })
        .unwrap();
    assert_eq!(starred.total, 2);
    let collection = db
        .query_library(&LibraryQuery {
            collection_id: Some("col-1".into()),
            status: Some("reading".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(collection.total, 5);
    let missing_status = db
        .query_library(&LibraryQuery { status: Some("finished".into()), ..Default::default() })
        .unwrap();
    assert_eq!(missing_status.total, 0);

    // Sort orders.
    let by_progress = db
        .query_library(&LibraryQuery { sort: Some("progress".into()), ..Default::default() })
        .unwrap();
    assert_eq!(by_progress.documents[0].id, "doc-a");
    let by_recent = db
        .query_library(&LibraryQuery { sort: Some("recent".into()), ..Default::default() })
        .unwrap();
    assert_eq!(by_recent.documents[0].id, "doc-a");
    let by_title = db
        .query_library(&LibraryQuery { sort: Some("title".into()), ..Default::default() })
        .unwrap();
    assert_eq!(by_title.documents[0].title, "Alpha Memory");

    // Background index queue: enqueue, claim, retry, fail and complete.
    db.enqueue_index_job(&IndexJob {
        doc_id: "doc-x".into(),
        source_path: "C:/books/x.pdf".into(),
        folder_id: Some("dir-1".into()),
        is_update: false,
        tags: vec!["t".into()],
        ..Default::default()
    })
    .unwrap();
    db.enqueue_index_job(&IndexJob {
        doc_id: "doc-y".into(),
        source_path: "C:/books/y.pdf".into(),
        folder_id: Some("dir-1".into()),
        ..Default::default()
    })
    .unwrap();
    assert_eq!(db.pending_index_jobs().unwrap(), 2);
    let first = db.next_index_job().unwrap().expect("first job");
    assert_eq!(first.source_path, "C:/books/x.pdf");
    assert_eq!(first.tags, vec!["t".to_string()]);
    assert_eq!(db.pending_index_jobs().unwrap(), 1);
    // A crash leaves it "running"; startup resets it to pending.
    db.reset_running_index_jobs().unwrap();
    assert_eq!(db.pending_index_jobs().unwrap(), 2);
    let again = db.next_index_job().unwrap().expect("reset job");
    db.fail_index_job(again.id, again.attempts).unwrap();
    assert_eq!(db.pending_index_jobs().unwrap(), 2);
    let retried = db.next_index_job().unwrap().expect("retried job");
    assert_eq!(retried.attempts, 1);
    db.fail_index_job(retried.id, retried.attempts).unwrap();
    assert_eq!(db.pending_index_jobs().unwrap(), 1);
    let second = db.next_index_job().unwrap().expect("second job");
    db.complete_index_job(second.id).unwrap();
    assert_eq!(db.pending_index_jobs().unwrap(), 0);

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn full_text_search_queries_the_fts_index() {
    let dir = temp_dir("fts");
    let db = Db::open(dir.clone()).expect("open db");
    let mut ws = sample_workspace();
    ws.documents[0].sections = Some(vec![json!({
        "id": "doc-1-s0",
        "label": "Ch. 1",
        "title": "The Threshold",
        "pageNumber": 1,
        "blocks": [
            {
                "id": "doc-1-b0",
                "type": "paragraph",
                "text": "The captain Ahab whale had attention for Ishmael."
            },
            {
                "id": "doc-1-b1",
                "type": "paragraph",
                "text": "中华人民共和国 北京"
            }
        ]
    })]);
    db.initialize_workspace(&ws).expect("initialize");

    let hits = db.search_documents("attention", 20).expect("search");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].doc_id, "doc-1");
    assert_eq!(hits[0].block_id, "doc-1-b0");
    assert_eq!(hits[0].location, "Ch. 1 · The Threshold");
    assert!(hits[0].text.to_lowercase().contains("attention"));

    // Trigram index: matches mid-word substrings, not just whole words.
    assert_eq!(db.search_documents("ttention", 20).expect("substring").len(), 1);
    assert_eq!(db.search_documents("whal", 20).expect("prefix substring").len(), 1);

    // All words must occur in the block, in any order.
    assert_eq!(
        db.search_documents("captain whale ahab", 20).expect("non-adjacent words").len(),
        1
    );

    // Words shorter than three characters use LIKE.
    assert_eq!(db.search_documents("ah", 20).expect("short token").len(), 1);

    // CJK: three or more characters go through the trigram index, shorter
    // terms through LIKE.
    assert_eq!(db.search_documents("中华人", 20).expect("cjk trigram").len(), 1);
    assert_eq!(db.search_documents("中华", 20).expect("cjk short").len(), 1);
    assert_eq!(db.search_documents("北京", 20).expect("cjk city").len(), 1);

    // Punctuation and FTS5 operators must never leak into the MATCH expression.
    let safe = db
        .search_documents("hello, world! AND OR NOT NEAR (memory) \"quoted\" *", 20)
        .expect("hostile query");
    assert!(safe.is_empty());
    let quoted = db
        .search_documents("\"captain\" ahab", 20)
        .expect("quoted terms");
    assert_eq!(quoted.len(), 1);

    assert!(db.search_documents("zzzznothing", 20).unwrap().is_empty());
    assert!(db.search_documents("!!!", 20).unwrap().is_empty());

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn removed_source_files_stay_ignored_until_reopened() {
    let dir = temp_dir("ignored");
    let db = Db::open(dir.clone()).expect("open db");
    let mut doc = sample_workspace().documents.remove(0);
    doc.source_path = Some("C:/books/removed.epub".to_string());
    db.insert_document(&doc, None).expect("insert");

    assert!(!db.is_ignored("C:/books/removed.epub").unwrap());
    db.delete_document(&doc.id).expect("remove from library");
    assert!(db.is_ignored("C:/books/removed.epub").unwrap());
    assert!(db.load_workspace().unwrap().documents.is_empty());

    // Explicitly opening the file again clears the ignore mark.
    db.unignore_source("C:/books/removed.epub").unwrap();
    assert!(!db.is_ignored("C:/books/removed.epub").unwrap());

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn legacy_demo_content_is_purged_on_upgrade() {
    let dir = temp_dir("purge");
    let db = Db::open(dir.clone()).expect("open db");

    // Simulate a database written by the version that shipped demo content.
    {
        let conn = db.conn.lock().unwrap();
        conn.execute_batch(
            r#"
            INSERT INTO documents (id, title, format, content, collection_id)
                VALUES ('doc-attention', 'Demo Book', 'epub', '{}', 'col-cog');
            INSERT INTO documents (id, title, format, content, collection_id)
                VALUES ('doc-real', 'Real Book', 'epub', '{}', 'col-cog');
            INSERT INTO annotations (id, doc_id, section_id, block_id)
                VALUES ('ann-1', 'doc-attention', 's0', 'b0');
            INSERT INTO annotations (id, doc_id, section_id, block_id)
                VALUES ('ann-user', 'doc-real', 's0', 'b0');
            INSERT INTO bookmarks (id, doc_id) VALUES ('bm-1', 'doc-attention');
            INSERT INTO collections (id, name) VALUES ('col-cog', 'Cognitive Science');
            INSERT INTO collections (id, name) VALUES ('col-user', 'My Shelf');
            INSERT INTO notes (id, title, linked_annotation_ids)
                VALUES ('note-1', 'Demo note', '["ann-1"]');
            INSERT INTO notes (id, title, linked_annotation_ids)
                VALUES ('note-user', 'My note', '["ann-1","ann-user"]');
            INSERT INTO doc_fts (doc_id, section_index, block_id, location, text)
                VALUES ('doc-attention', 0, 'b0', 'Ch. 1', 'Demo text');
            DELETE FROM meta WHERE key = 'demo_removed';
            INSERT OR REPLACE INTO meta (key, value) VALUES ('seeded', '1');
            "#,
        )
        .unwrap();
    }
    drop(db);

    let db = Db::open(dir.clone()).expect("reopen runs the cleanup");
    let ws = db.load_workspace().expect("load");

    assert!(ws.documents.iter().all(|d| d.id != "doc-attention"));
    let real = ws
        .documents
        .iter()
        .find(|d| d.id == "doc-real")
        .expect("real document kept");
    assert!(real.collection_id.is_none(), "reference to demo collection cleared");
    assert_eq!(ws.annotations.len(), 1);
    assert_eq!(ws.annotations[0].id, "ann-user");
    assert!(ws.bookmarks.is_empty());
    assert!(ws.collections.iter().all(|c| c.id != "col-cog"));
    assert!(ws.collections.iter().any(|c| c.id == "col-user"));
    assert!(ws.notes.iter().all(|n| n.id != "note-1"));
    let note = ws.notes.iter().find(|n| n.id == "note-user").expect("user note kept");
    assert_eq!(note.linked_annotation_ids, vec!["ann-user".to_string()]);
    assert!(db.search_documents("demo", 20).unwrap().is_empty());

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn search_supports_exact_phrases_and_cross_block_words() {
    let dir = temp_dir("fts-phrase");
    let db = Db::open(dir.clone()).expect("open db");
    let mut ws = sample_workspace();
    ws.documents[0].sections = Some(vec![json!({
        "id": "doc-1-s0",
        "label": "Ch. 1",
        "title": "Switching",
        "pageNumber": 1,
        "blocks": [
            { "id": "doc-1-b0", "type": "paragraph", "text": "The reload cost is high." },
            { "id": "doc-1-b1", "type": "paragraph", "text": "Context switching drains attention." }
        ]
    })]);
    ws.documents[0].slides = Some(vec![json!({
        "id": "doc-1-sl1",
        "number": 1,
        "title": "Deck title",
        "layout": "bullets",
        "shapes": [
            {
                "kind": "text",
                "x": 0, "y": 0, "w": 100, "h": 100,
                "paragraphs": [
                    { "id": "doc-1-sl1-s0-p0", "text": "Geometry paragraph alpha", "size": 20 }
                ]
            }
        ],
        "speakerNotes": "",
        "speakerNotesBlockId": "doc-1-sl1-notes"
    })]);
    db.initialize_workspace(&ws).expect("initialize");

    // Quoted text is an exact contiguous phrase.
    let phrase = db.search_documents("\"reload cost\"", 20).expect("phrase");
    assert_eq!(phrase.len(), 1);
    assert_eq!(phrase[0].block_id, "doc-1-b0");
    assert!(db.search_documents("\"cost reload\"", 20).unwrap().is_empty());

    // Words spread across different blocks still find the document and return
    // the blocks that contain any of the terms.
    let across = db.search_documents("cost attention", 20).expect("cross-block");
    assert!(!across.is_empty());
    assert!(across.iter().all(|h| h.doc_id == "doc-1"));
    assert!(across.iter().any(|h| h.block_id == "doc-1-b0"));
    assert!(across.iter().any(|h| h.block_id == "doc-1-b1"));
    // All terms still have to exist somewhere in the document.
    assert!(db.search_documents("cost unicorn", 20).unwrap().is_empty());

    // Geometry slide paragraphs are indexed under their rendered block ids.
    let slide_hits = db.search_documents("alpha", 20).expect("slide shape");
    assert_eq!(slide_hits.len(), 1);
    assert_eq!(slide_hits[0].block_id, "doc-1-sl1-s0-p0");

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}
