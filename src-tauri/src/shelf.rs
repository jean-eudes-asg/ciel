// The shelf (Tools → Shelf): the files dropped on the island, kept in Ciel's
// inbox for a week (files.rs), to drag out again into any app, open, show in
// their folder or copy.
//
// Only files in the inbox are ever touched here: every path the page sends
// is checked to be one of them, so a script in the page can't reach others.
// Dragging out is Windows' own drag (SHDoDragDrop, on the window's thread);
// on Linux the page drags them itself (text/uri-list, which WebKitGTK hands
// to the desktop).

use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::files::inbox_dir;

/// Pictures up to this size come with a preview.
const PREVIEW_LIMIT: u64 = 4 * 1024 * 1024;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ShelfFile {
    pub name: String,
    pub path: String,
    pub size: u64,
    /// Unix ms: when it was dropped.
    pub at: f64,
    pub previewable: bool,
}

fn mime_of(name: &str) -> Option<&'static str> {
    let ext = name.rsplit('.').next()?.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        _ => return None,
    })
}

/// `path`, if it is a file in the inbox.
fn in_inbox(path: &str) -> Option<PathBuf> {
    let inbox = inbox_dir().canonicalize().ok()?;
    let file = Path::new(path).canonicalize().ok()?;
    (file.parent() == Some(inbox.as_path()) && file.is_file()).then_some(file)
}

/// What the shelf holds, newest first.
#[tauri::command(async)]
pub fn shelf_list() -> Vec<ShelfFile> {
    list_in(&inbox_dir())
}

fn list_in(dir: &Path) -> Vec<ShelfFile> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<ShelfFile> = entries
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            if !meta.is_file() {
                return None;
            }
            let name = e.file_name().to_string_lossy().to_string();
            let at = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_secs_f64() * 1000.0;
            let previewable = meta.len() <= PREVIEW_LIMIT && mime_of(&name).is_some();
            Some(ShelfFile { name, path: e.path().to_string_lossy().to_string(), size: meta.len(), at, previewable })
        })
        .collect();
    out.sort_by(|a, b| b.at.total_cmp(&a.at).then_with(|| a.path.cmp(&b.path)));
    out
}

/// Only visible tiles ask for pixels. Recheck the path and size at read time.
#[tauri::command(async)]
pub fn shelf_preview(path: String) -> Option<String> {
    preview(&in_inbox(&path)?)
}

fn preview(path: &Path) -> Option<String> {
    use base64::Engine;
    use std::io::Read;
    let mime = mime_of(path.file_name()?.to_str()?)?;
    let file = std::fs::File::open(path).ok()?;
    if file.metadata().ok()?.len() > PREVIEW_LIMIT { return None; }
    let mut bytes = Vec::new();
    file.take(PREVIEW_LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > PREVIEW_LIMIT { return None; }
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[test]
fn only_eligible_images_can_be_previewed_and_only_on_demand() {
    let dir = tempfile::tempdir().unwrap();
    let picture = dir.path().join("test.png");
    let text = dir.path().join("test.txt");
    std::fs::write(&picture, b"pic").unwrap();
    std::fs::write(&text, b"hello").unwrap();
    let rows = list_in(dir.path());
    assert_eq!(rows.len(), 2);
    assert_eq!(rows.iter().filter(|r| r.previewable).count(), 1);
    assert!(!serde_json::to_string(&rows).unwrap().contains("data:image"));
    assert_eq!(preview(&picture).as_deref(), Some("data:image/png;base64,cGlj"));
    assert!(preview(&text).is_none());
    assert!(shelf_preview(picture.to_string_lossy().to_string()).is_none());
    std::fs::File::create(&picture).unwrap().set_len(PREVIEW_LIMIT + 1).unwrap();
    assert!(preview(&picture).is_none());
    assert!(list_in(dir.path()).iter().all(|row| !row.previewable));
}

#[tauri::command]
pub fn shelf_remove(app: AppHandle, paths: Vec<String>) -> usize {
    let removed = paths.iter().filter_map(|p| in_inbox(p)).filter(|p| std::fs::remove_file(p).is_ok()).count();
    if removed > 0 { let _ = app.emit("shelf-changed", ()); }
    removed
}

#[tauri::command]
pub fn shelf_open(path: String) -> bool {
    let Some(file) = in_inbox(&path) else { return false };
    crate::platform::open_url(&file.to_string_lossy());
    true
}

/// The file, selected in its folder.
#[tauri::command]
pub fn shelf_reveal(path: String) -> bool {
    let Some(file) = in_inbox(&path) else { return false };
    platform::reveal(&file);
    true
}

/// The files on the clipboard, to paste in a folder or a mail.
#[tauri::command]
pub fn shelf_copy(paths: Vec<String>) -> bool {
    let files: Vec<PathBuf> = paths.iter().filter_map(|p| in_inbox(p)).collect();
    if files.is_empty() {
        return false;
    }
    arboard::Clipboard::new().and_then(|mut b| b.set().file_list(&files)).is_ok()
}

/// Drags the files out of the calling window, while the button that started it is down.
#[tauri::command]
pub fn shelf_drag(window: tauri::WebviewWindow, paths: Vec<String>) -> bool {
    let files: Vec<PathBuf> = paths.iter().filter_map(|p| in_inbox(p)).collect();
    if files.is_empty() {
        return false;
    }
    platform::drag(&window, files)
}

#[cfg(windows)]
mod platform {
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};

    use windows::core::PCWSTR;
    use windows::Win32::System::Com::IDataObject;
    use windows::Win32::System::Ole::{DROPEFFECT_COPY, DROPEFFECT_LINK};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        BHID_DataObject, ILCreateFromPathW, ILFree, IShellItemArray, SHCreateShellItemArrayFromIDLists, SHDoDragDrop,
        SHOpenFolderAndSelectItems,
    };

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    pub fn reveal(file: &Path) {
        let name = wide(file);
        unsafe {
            let pidl = ILCreateFromPathW(PCWSTR(name.as_ptr()));
            if pidl.is_null() {
                return;
            }
            let _ = SHOpenFolderAndSelectItems(pidl, None, 0);
            ILFree(Some(pidl));
        }
    }

    pub fn drag(win: &tauri::WebviewWindow, files: Vec<PathBuf>) -> bool {
        let Ok(hwnd) = win.hwnd() else { return false };
        let hwnd = hwnd.0 as isize;
        // OLE's drag runs a loop of its own on the window's thread until the button goes up.
        win.run_on_main_thread(move || unsafe {
            let names: Vec<Vec<u16>> = files.iter().map(|f| wide(f)).collect();
            let pidls: Vec<*mut ITEMIDLIST> = names.iter().map(|n| ILCreateFromPathW(PCWSTR(n.as_ptr()))).filter(|p| !p.is_null()).collect();
            if pidls.is_empty() {
                return;
            }
            let list: Vec<*const ITEMIDLIST> = pidls.iter().map(|p| *p as *const ITEMIDLIST).collect();
            let data: Option<IDataObject> = SHCreateShellItemArrayFromIDLists(&list)
                .ok()
                .and_then(|items: IShellItemArray| items.BindToHandler(None, &BHID_DataObject).ok());
            if let Some(data) = data {
                let _ = SHDoDragDrop(
                    Some(windows::Win32::Foundation::HWND(hwnd as *mut _)),
                    &data,
                    None,
                    DROPEFFECT_COPY | DROPEFFECT_LINK,
                );
            }
            for p in pidls {
                ILFree(Some(p));
            }
        })
        .is_ok()
    }
}

/// macOS: Finder shows the file; dragging out of the shelf comes later.
#[cfg(target_os = "macos")]
mod platform {
    use std::path::{Path, PathBuf};

    pub fn reveal(file: &Path) {
        let _ = std::process::Command::new("/usr/bin/open").arg("-R").arg(file).spawn();
    }

    pub fn drag(_: &tauri::WebviewWindow, _: Vec<PathBuf>) -> bool {
        false
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use std::path::{Path, PathBuf};

    /// The file manager's own ShowItems, else its folder.
    pub fn reveal(file: &Path) {
        let uri = format!("file://{}", file.to_string_lossy());
        let shown = dbus::blocking::Connection::new_session().ok().is_some_and(|conn| {
            conn.with_proxy("org.freedesktop.FileManager1", "/org/freedesktop/FileManager1", std::time::Duration::from_secs(2))
                .method_call::<(), _, _, _>("org.freedesktop.FileManager1", "ShowItems", (vec![uri.as_str()], ""))
                .is_ok()
        });
        if !shown {
            if let Some(dir) = file.parent() {
                crate::platform::reveal_folder(&dir.to_string_lossy());
            }
        }
    }

    /// The page drags them itself on Linux.
    pub fn drag(_: &tauri::WebviewWindow, _: Vec<PathBuf>) -> bool {
        false
    }
}
