mod commands;
pub mod db;
pub mod models;
pub mod parsers;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{Emitter, Manager};

/// Arguments that refer to existing files or folders (used for "Open with" and
/// dragging files onto the executable).
fn existing_paths(args: &[String]) -> Vec<String> {
    args.iter()
        .filter(|a| !a.starts_with('-') && Path::new(a).exists())
        .cloned()
        .collect()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            let paths = existing_paths(&args);
            if !paths.is_empty() {
                let _ = app.emit("cli-open-paths", paths);
            }
        }))
        // The window is frameless (`decorations: false`): the app's own header is
        // the title bar and <WindowControls /> draws the caption buttons. Never
        // persist or restore the native `decorations` flag, otherwise an old
        // saved state brings the native title bar back and the controls double up.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::DECORATIONS,
                )
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            let db = db::Db::open(data_dir)
                .map_err(|e| format!("Could not open the Quire database: {e}"))?;

            let mut pdfium_dirs: Vec<PathBuf> = Vec::new();
            if let Ok(resource_dir) = app.path().resource_dir() {
                pdfium_dirs.push(resource_dir.join("resources"));
                pdfium_dirs.push(resource_dir);
            }
            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    pdfium_dirs.push(dir.join("resources"));
                    pdfium_dirs.push(dir.to_path_buf());
                }
            }
            // Development fallback: src-tauri/resources/pdfium.{dll,so} / libpdfium.dylib.
            pdfium_dirs.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources"));

            let initial_paths = existing_paths(&std::env::args().skip(1).collect::<Vec<_>>());
            let watcher =
                commands::FolderWatcher::new(app.handle().clone(), db.clone(), pdfium_dirs.clone())
                    .ok();
            let state = commands::AppState {
                db: db.clone(),
                pdfium_dirs: pdfium_dirs.clone(),
                watcher,
                pending_paths: Mutex::new(initial_paths),
            };
            if let Some(watcher) = &state.watcher {
                watcher.sync(&state.db);
            }
            commands::spawn_index_worker(app.handle().clone(), db.clone(), pdfium_dirs.clone());
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_workspace,
            commands::get_document_content,
            commands::get_document_asset,
            commands::query_library,
            commands::get_cover_image,
            commands::update_document_meta,
            commands::save_annotations,
            commands::save_bookmarks,
            commands::save_collections,
            commands::save_notes,
            commands::save_settings,
            commands::take_launch_paths,
            commands::search_documents,
            commands::render_pdf_page,
            commands::initialize_workspace,
            commands::save_workspace,
            commands::delete_document,
            commands::probe_file,
            commands::import_document,
            commands::import_text,
            commands::open_paths,
            commands::add_library_folder,
            commands::rescan_library,
            commands::remove_library_folder,
            commands::reveal_in_explorer,
            commands::write_export,
            commands::copy_text,
            commands::read_text_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Quire");
}
