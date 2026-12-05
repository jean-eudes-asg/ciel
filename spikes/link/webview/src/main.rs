// Spike for Ciel Link: does the system webview Tauri uses (WebView2 on Windows,
// WKWebView on macOS, WebKitGTK on Linux) capture the screen and stream it peer
// to peer by itself? If it does on all three, screen casting needs little code.
//
// The page (ui/index.html) checks what the webview offers as soon as it opens,
// and the button on it tries a real capture sent through a peer connection to
// itself. Each result is printed here and written to link-webview-report.json
// in the folder the spike was started from.
//
// LINK_SPIKE_AUTO=1 closes the window after the first report, for a run nobody
// watches.

#[tauri::command]
fn report(app: tauri::AppHandle, stage: String, json: String) {
    println!("--- {stage}\n{json}");
    let path = std::env::current_dir().unwrap_or_default().join("link-webview-report.json");
    if let Err(e) = std::fs::write(&path, &json) {
        eprintln!("could not write {}: {e}", path.display());
    }
    if std::env::var_os("LINK_SPIKE_AUTO").is_some() {
        app.exit(0);
    }
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![report])
        .run(tauri::generate_context!())
        .expect("the spike's window");
}
