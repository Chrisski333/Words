// The commands of the program need a permission: only the main window has them
// (capabilities/default.json), the hidden print windows have none.
const COMMANDS: &[&str] = &[
    "app_info",
    "app_ready",
    "settings_get",
    "settings_set",
    "recent_list",
    "recent_clear",
    "file_open_dialog",
    "file_pick",
    "file_read",
    "file_save_dialog",
    "file_write",
    "pdf_export",
    "pdf_open",
    "pdf_close",
    "pdf_info",
    "pdf_render",
    "pdf_page_png",
    "pdf_page",
    "pdf_edit",
    "pdf_insert_image",
    "pdf_save",
    "pdf_saved",
    "pdf_convert",
    "pdf_to_html",
    "pdf_check",
    "print_document",
    "open_external",
    "window_title",
    "window_close_confirmed",
    "window_request_close",
    "spell_languages",
    "spell_check",
    "spell_suggest",
    "spell_add",
    "thesaurus_languages",
    "thesaurus_lookup",
    "font_families",
    "clipboard_read",
    "speech_info",
    "speech_speak",
    "speech_stop",
    "speech_speaking",
    "dictation_toggle",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run the tauri build script");
}
