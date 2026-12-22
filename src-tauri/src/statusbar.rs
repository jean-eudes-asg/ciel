// GNOME AppIndicators publishes a StatusNotifierWatcher. Use its existing
// registrations, including Ubuntu's bus@/path form, without taking ownership.
use crate::notify::desktop::{icon_url, IconFrom};
use dbus::arg::{prop_cast, PropMap, RefArg, Variant};
use dbus::blocking::{stdintf::org_freedesktop_dbus::Properties, Connection, Proxy};
use dbus::{strings::BusName, Path};
use gtk::gio::{prelude::AppInfoExt, AppLaunchContext, DesktopAppInfo};
use serde::Serialize;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tauri::AppHandle;

const WATCHER: &str = "org.kde.StatusNotifierWatcher";
const ITEM: &str = "org.kde.StatusNotifierItem";
const MENU: &str = "com.canonical.dbusmenu";
const WAIT: Duration = Duration::from_millis(500);

#[derive(Serialize)]
pub struct Indicator {
    id: String,
    name: String,
    icon: Option<String>,
    menu: bool,
    symbolic: bool,
}

#[derive(Serialize)]
pub struct Entry {
    id: i32,
    label: String,
    enabled: bool,
    checked: bool,
    submenu: bool,
}

// Only the island shows a tray. A slow read must not put back a menu it left.
static TRAY: LazyLock<Mutex<Tray>> = LazyLock::new(|| Mutex::new(Tray::default()));

#[derive(Default)]
struct Tray {
    revision: u64,
    items: Vec<(String, bool)>,
    menu: Option<ShownMenu>,
}

#[derive(Default)]
struct ShownMenu {
    item: String,
    path: Path<'static>,
    parents: Vec<i32>,
    // Enabled entries only: (id, opens a submenu).
    entries: Vec<(i32, bool)>,
}

impl Tray {
    fn refresh(&mut self) -> u64 {
        self.revision += 1;
        self.menu = None;
        self.revision
    }

    fn open(&mut self, id: &str, parent: i32) -> Option<u64> {
        if parent == 0 {
            if !self.items.iter().any(|(item, menu)| item == id && *menu) {
                return None;
            }
            self.menu = Some(ShownMenu {
                item: id.into(),
                ..Default::default()
            });
        } else {
            let menu = self.menu.as_mut().filter(|m| m.item == id)?;
            if let Some(i) = menu.parents.iter().position(|&p| p == parent) {
                menu.parents.truncate(i + 1); // Back
            } else if menu.entries.contains(&(parent, true)) {
                menu.parents.push(parent);
            } else {
                return None;
            }
            menu.entries.clear();
        }
        self.revision += 1;
        Some(self.revision)
    }

    fn show(&mut self, revision: u64, path: Path<'static>, entries: &[Entry]) -> Option<()> {
        if self.revision != revision {
            return None;
        }
        let menu = self.menu.as_mut()?;
        menu.path = path;
        menu.entries = entries
            .iter()
            .filter(|e| e.enabled)
            .map(|e| (e.id, e.submenu))
            .collect();
        Some(())
    }

    fn allows(&self, id: &str, action: Option<i32>, path: Option<&Path>) -> bool {
        let Some(key) = action else {
            return self.items.iter().any(|(item, _)| item == id);
        };
        self.menu.as_ref().is_some_and(|m| {
            m.item == id && Some(&m.path) == path && m.entries.contains(&(key, false))
        })
    }
}

fn registered(c: &Connection) -> Option<Vec<String>> {
    c.with_proxy(WATCHER, "/StatusNotifierWatcher", WAIT)
        .get(WATCHER, "RegisteredStatusNotifierItems")
        .ok()
}

fn indicator<'a>(c: &'a Connection, id: &str) -> Option<Proxy<'static, &'a Connection>> {
    let (bus, path) = id
        .split_once('@')
        .unwrap_or_else(|| id.split_at(id.find('/').unwrap_or(id.len())));
    let path = if path.is_empty() {
        "/StatusNotifierItem"
    } else {
        path
    };
    Some(c.with_proxy(BusName::new(bus).ok()?, Path::new(path).ok()?, WAIT))
}

fn text<'a>(props: &'a PropMap, key: &str) -> &'a str {
    props
        .get(key)
        .and_then(|p| p.0.as_str())
        .unwrap_or("")
        .trim()
}

fn icon(app: &AppHandle, props: &PropMap) -> Option<String> {
    let mut icons = vec![];
    let name = text(props, "IconName");
    let dir = text(props, "IconThemePath");
    if !name.is_empty() {
        if dir.starts_with('/') && !name.contains('/') {
            icons.push(IconFrom::Named(format!("{dir}/{name}.png")));
        }
        icons.push(IconFrom::Named(name.into()));
    }
    // IconPixmap pixels are ARGB in network byte order.
    if let Some(images) = props.get("IconPixmap").and_then(|v| v.0.as_iter()) {
        for image in images.take(12) {
            let Some(mut fields) = image.as_iter() else {
                continue;
            };
            let (Some(w), Some(h)) = (
                fields.next().and_then(|a| a.as_i64()),
                fields.next().and_then(|a| a.as_i64()),
            ) else {
                continue;
            };
            if !(1..=512).contains(&w) || !(1..=512).contains(&h) {
                continue;
            }
            let Some(bytes) = fields.next().and_then(|v| v.as_iter()) else {
                continue;
            };
            let len = (w * h * 4) as usize;
            let mut data: Vec<u8> = bytes
                .take(len + 1)
                .filter_map(|v| v.as_u64().and_then(|b| b.try_into().ok()))
                .collect();
            if data.len() != len {
                continue;
            }
            for pixel in data.chunks_exact_mut(4) {
                pixel.rotate_left(1);
            }
            icons.push(IconFrom::Pixels {
                width: w as i32,
                height: h as i32,
                rowstride: w as i32 * 4,
                alpha: true,
                bits: 8,
                data,
            });
            if w >= 22 {
                break;
            }
        }
    }
    icon_url(app, icons)
}

fn spotify() -> Option<DesktopAppInfo> {
    [
        "spotify_spotify.desktop",
        "spotify.desktop",
        "com.spotify.Client.desktop",
    ]
    .into_iter()
    .find_map(DesktopAppInfo::new)
}

fn read(app: &AppHandle, c: &Connection, id: String) -> Option<Indicator> {
    let item = indicator(c, &id)?;
    let props = match item.get_all(ITEM) {
        Ok(p) => p,
        Err(_) if id.ends_with("/spotify_client") => {
            // A confined Spotify snap may deny indicator properties. Target its
            // desktop entry directly, even if another media player is active.
            let icon = spotify()?
                .string("Icon")
                .map(|s| s.to_string())
                .unwrap_or_else(|| "spotify".into());
            return Some(Indicator {
                id,
                name: "Spotify".into(),
                icon: icon_url(app, vec![IconFrom::Named(icon)]),
                menu: false,
                symbolic: false,
            });
        }
        Err(_) => return None,
    };
    if text(&props, "Status") == "Passive" {
        return None;
    }
    let title = text(&props, "Title");
    let name = if title.is_empty() {
        text(&props, "Id")
            .split("_status_icon_")
            .next()
            .unwrap_or("")
            .replace(['_', '-'], " ")
    } else {
        title.to_string()
    };
    let menu = text(&props, "Menu").starts_with('/') && text(&props, "Menu") != "/";
    Some(Indicator {
        name: if name.is_empty() { id.clone() } else { name },
        icon: icon(app, &props),
        symbolic: text(&props, "IconName").ends_with("-symbolic"),
        menu,
        id,
    })
}

#[tauri::command]
pub async fn status_items(window: tauri::WebviewWindow, app: AppHandle) -> Option<Vec<Indicator>> {
    if window.label() != crate::island::WINDOW_LABEL {
        return None;
    }
    let revision = TRAY.lock().unwrap().refresh();
    let items: Option<Vec<Indicator>> = tauri::async_runtime::spawn_blocking(move || {
        let c = Connection::new_session().ok()?;
        Some(
            registered(&c)?
                .into_iter()
                .take(64)
                .filter_map(|id| read(&app, &c, id))
                .collect(),
        )
    })
    .await
    .ok()
    .flatten();
    let mut tray = TRAY.lock().unwrap();
    if tray.revision != revision {
        return None;
    }
    tray.items = items
        .iter()
        .flatten()
        .map(|i| (i.id.clone(), i.menu))
        .collect();
    items
}

// Never accept a bus destination or menu object path from the webview alone.
fn menu<'a>(c: &'a Connection, id: &str) -> Option<Proxy<'static, &'a Connection>> {
    let item = indicator(c, id)?;
    let path: Path<'static> = item.get(ITEM, "Menu").ok()?;
    Some(c.with_proxy(item.destination, path, WAIT))
}

type Child = Variant<(i32, PropMap, Vec<Variant<Box<dyn RefArg>>>)>;
type Layout = (i32, PropMap, Vec<Child>);

fn entry(Variant((id, props, _)): Child) -> Option<Entry> {
    if prop_cast::<bool>(&props, "visible") == Some(&false) || text(&props, "type") == "separator" {
        return None;
    }
    let label = text(&props, "label")
        .replace("__", "\0")
        .replace('_', "")
        .replace('\0', "_");
    if label.is_empty() {
        return None;
    }
    Some(Entry {
        id,
        label,
        enabled: prop_cast::<bool>(&props, "enabled") != Some(&false),
        checked: prop_cast::<i32>(&props, "toggle-state") == Some(&1),
        submenu: text(&props, "children-display") == "submenu",
    })
}

#[tauri::command]
pub async fn status_menu(
    window: tauri::WebviewWindow,
    id: String,
    parent: i32,
) -> Option<Vec<Entry>> {
    if window.label() != crate::island::WINDOW_LABEL {
        return None;
    }
    let revision = TRAY.lock().unwrap().open(&id, parent)?;
    tauri::async_runtime::spawn_blocking(move || {
        let c = Connection::new_session().ok()?;
        if !registered(&c)?.contains(&id) {
            return None;
        }
        let m = menu(&c, &id)?;
        let _: Result<(bool,), _> = m.method_call(MENU, "AboutToShow", (parent,));
        let fields = vec![
            "label",
            "enabled",
            "visible",
            "type",
            "toggle-state",
            "children-display",
        ];
        let (_, (_, _, children)): (u32, Layout) = m
            .method_call(MENU, "GetLayout", (parent, 1i32, fields))
            .ok()?;
        let entries: Vec<_> = children.into_iter().take(256).filter_map(entry).collect();
        TRAY.lock().unwrap().show(revision, m.path, &entries)?;
        Some(entries)
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub async fn status_click(window: tauri::WebviewWindow, id: String, action: Option<i32>) -> bool {
    if window.label() != crate::island::WINDOW_LABEL {
        return false;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let c = Connection::new_session().ok()?;
        if !registered(&c)?.contains(&id) {
            return None;
        }
        let result: Result<(), _> = if let Some(key) = action {
            let m = menu(&c, &id)?;
            if !TRAY.lock().unwrap().allows(&id, action, Some(&m.path)) {
                return None;
            }
            m.method_call(MENU, "Event", (key, "clicked", Variant(0i32), 0u32))
        } else {
            if !TRAY.lock().unwrap().allows(&id, None, None) {
                return None;
            }
            if id.ends_with("/spotify_client") {
                return spotify()?.launch(&[], None::<&AppLaunchContext>).ok();
            }
            indicator(&c, &id)?.method_call(ITEM, "Activate", (0i32, 0i32))
        };
        result.ok()
    })
    .await
    .ok()
    .flatten()
    .is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_last_tray_and_its_current_enabled_leaves_can_be_clicked() {
        let mut tray = Tray {
            items: vec![("app".into(), true), ("other".into(), false)],
            ..Tray::default()
        };
        assert!(tray.allows("other", None, None));
        assert!(!tray.allows("unlisted", None, None));
        assert!(tray.open("other", 0).is_none());
        assert!(tray.open("app", 77).is_none());
        let root = tray.open("app", 0).unwrap();
        let path = Path::from("/Menu");
        let row = |id, enabled, submenu| Entry {
            id,
            label: "Row".into(),
            enabled,
            checked: false,
            submenu,
        };
        let rows = [
            row(1, true, false),
            row(2, false, false),
            row(3, true, true),
        ];
        tray.show(root, path.clone(), &rows).unwrap();
        assert!(tray.allows("app", Some(1), Some(&path)));
        assert!(!tray.allows("other", Some(1), Some(&path)));
        assert!(!tray.allows("app", Some(1), Some(&Path::from("/Changed"))));
        for key in [2, 3, 77] {
            assert!(!tray.allows("app", Some(key), Some(&path)));
        }
        assert!(tray.open("app", 1).is_none());
        let sub = tray.open("app", 3).unwrap();
        assert!(tray.show(root, path.clone(), &rows).is_none());
        assert!(!tray.allows("app", Some(1), Some(&path)));
        tray.show(sub, path.clone(), &[row(4, true, true)]).unwrap();
        tray.open("app", 4).unwrap();
        let back = tray.open("app", 3).unwrap();
        tray.refresh();
        assert!(tray.show(back, path, &rows).is_none());
    }
}
