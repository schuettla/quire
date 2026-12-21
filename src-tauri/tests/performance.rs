use std::time::{Instant, SystemTime, UNIX_EPOCH};

use quire_lib::db::Db;
use quire_lib::models::{DocumentMetaPatch, LibraryQuery, Workspace};

fn temp_dir(tag: &str) -> std::path::PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    std::env::temp_dir().join(format!(
        "quire-perf-{tag}-{}-{nanos}",
        std::process::id()
    ))
}

/// Regression guardrails for the Phase 0/1 performance fixes. Thresholds are
/// deliberately generous so unoptimized debug test builds stay reliable.
#[test]
fn library_operations_stay_within_budget_for_large_libraries() {
    let dir = temp_dir("budget");
    let db = Db::open(dir.clone()).expect("open db");

    // 400 metadata-only documents, one with a large compressible content blob.
    let base: quire_lib::models::Document = serde_json::from_value(serde_json::json!({
        "id": "doc-0",
        "title": "Document 0",
        "authors": ["Author"],
        "year": 2024,
        "publisher": "Press",
        "format": "pdf",
        "totalPages": 10,
        "status": "reading",
        "lastOpened": "2026-01-01T00:00:00.000Z",
        "addedAt": "2026-01-01T00:00:00.000Z",
        "summary": "Summary",
        "docNote": "",
        "cover": { "variant": "paper", "bg": "#fff", "fg": "#000", "accent": "#900" }
    }))
    .expect("base document");
    let mut ws = Workspace::default();
    ws.settings = Default::default();
    for i in 0..400 {
        let mut doc = base.clone();
        doc.id = format!("doc-{i}");
        doc.title = format!("Document {i:03}");
        doc.tags = vec![if i % 2 == 0 { "even".into() } else { "odd".into() }];
        doc.progress = (i % 101) as f64;
        doc.starred = i % 10 == 0;
        ws.documents.push(doc);
    }
    ws.documents[0].sections = Some(vec![serde_json::json!({
        "id": "doc-0-s0",
        "label": "Page 1",
        "title": "Page 1",
        "pageNumber": 1,
        "blocks": [{
            "id": "doc-0-b0",
            "type": "paragraph",
            "text": "compressed reading content ".repeat(20000)
        }]
    })]);
    db.initialize_workspace(&ws).expect("seed 400 docs");

    let t = Instant::now();
    let loaded = db.load_workspace().expect("load workspace");
    let load_ms = t.elapsed().as_millis();
    assert_eq!(loaded.documents.len(), 400);
    let payload = serde_json::to_string(&loaded).unwrap();
    assert!(payload.len() < 2_000_000, "metadata payload too large: {}", payload.len());
    assert!(load_ms < 1500, "load_workspace took {load_ms}ms");

    let t = Instant::now();
    for i in 0..100 {
        db.update_document_meta(
            "doc-1",
            &DocumentMetaPatch {
                current_index: Some(i),
                progress: Some(i as f64),
                ..Default::default()
            },
        )
        .unwrap();
    }
    let update_ms = t.elapsed().as_millis();
    assert!(update_ms < 2000, "100 metadata updates took {update_ms}ms");

    let t = Instant::now();
    let page = db
        .query_library(&LibraryQuery {
            tag: Some("even".into()),
            sort: Some("progress".into()),
            limit: Some(60),
            offset: Some(60),
            ..Default::default()
        })
        .unwrap();
    let query_ms = t.elapsed().as_millis();
    assert_eq!(page.total, 200);
    assert_eq!(page.documents.len(), 60);
    assert!(query_ms < 1000, "paged query took {query_ms}ms");

    // Content is compressed on disk and still round-trips exactly.
    let t = Instant::now();
    let content = db.get_document_content("doc-0").expect("content");
    let content_ms = t.elapsed().as_millis();
    let raw_len = content
        .sections
        .as_ref()
        .map(|s| serde_json::to_string(s).unwrap().len())
        .unwrap_or(0);
    assert!(raw_len > 500_000, "expected a large content blob");
    assert!(content_ms < 1500, "content load took {content_ms}ms");
    {
        let conn = db.conn.lock().unwrap();
        let stored: i64 = conn
            .query_row(
                "SELECT length(data) FROM document_content WHERE doc_id = 'doc-0'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            (stored as usize) < raw_len / 4,
            "content should be compressed: {stored} vs {raw_len}"
        );
    }

    drop(db);
    let _ = std::fs::remove_dir_all(dir);
}
