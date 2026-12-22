// BlueZ already knows the paired devices. Opening this list never starts discovery.
use dbus::arg::{prop_cast, PropMap};
use dbus::blocking::stdintf::org_freedesktop_dbus::{ObjectManager, Properties};
use dbus::blocking::Connection;
use dbus::Path;
use serde::Serialize;
use std::collections::HashMap;
use std::time::Duration;

const BLUEZ: &str = "org.bluez";
const ADAPTER: &str = "org.bluez.Adapter1";
const DEVICE: &str = "org.bluez.Device1";
type Objects = HashMap<Path<'static>, HashMap<String, PropMap>>;

#[derive(Serialize)]
pub struct Device {
    id: String,
    name: String,
    connected: bool,
    battery: Option<u8>,
}

#[derive(Serialize)]
pub struct Bluetooth {
    powered: bool,
    devices: Vec<Device>,
}

fn objects(bus: &Connection) -> Option<Objects> {
    bus.with_proxy(BLUEZ, "/", Duration::from_secs(2))
        .get_managed_objects()
        .ok()
}

// One radio for the tile, the picker and its actions. Keep it when turned off.
fn adapter(objects: &Objects) -> Option<(&Path<'static>, bool)> {
    let path = objects
        .iter()
        .filter_map(|(path, interfaces)| interfaces.contains_key(ADAPTER).then_some(path))
        .min()?;
    let powered = *prop_cast::<bool>(&objects[path][ADAPTER], "Powered")?;
    Some((path, powered))
}

fn snapshot(objects: &Objects) -> Option<Bluetooth> {
    let (radio, powered) = adapter(objects)?;
    let mut devices = vec![];
    for (path, interfaces) in objects {
        let Some(props) = interfaces.get(DEVICE) else {
            continue;
        };
        if prop_cast::<Path>(props, "Adapter") != Some(radio)
            || prop_cast::<bool>(props, "Paired") != Some(&true)
        {
            continue;
        }
        let Some(name) = ["Alias", "Name", "Address"]
            .iter()
            .find_map(|k| prop_cast::<String>(props, k).filter(|v| !v.trim().is_empty()))
        else {
            continue;
        };
        devices.push(Device {
            id: path.to_string(),
            name: name.clone(),
            connected: prop_cast::<bool>(props, "Connected") == Some(&true),
            battery: interfaces
                .get("org.bluez.Battery1")
                .and_then(|p| prop_cast::<u8>(p, "Percentage"))
                .copied()
                .filter(|v| *v <= 100),
        });
    }
    devices.sort_by_key(|d| (!d.connected, d.name.to_lowercase()));
    Some(Bluetooth { powered, devices })
}

fn read(bus: &Connection) -> Option<Bluetooth> {
    snapshot(&objects(bus)?)
}

pub fn powered() -> Option<bool> {
    let objects = objects(&Connection::new_system().ok()?)?;
    let (_, powered) = adapter(&objects)?;
    Some(powered)
}

pub fn set_powered(on: bool) -> Option<()> {
    let bus = Connection::new_system().ok()?;
    let objects = objects(&bus)?;
    let (radio, _) = adapter(&objects)?;
    bus.with_proxy(BLUEZ, radio, Duration::from_secs(5))
        .set(ADAPTER, "Powered", on)
        .ok()
}

#[tauri::command]
pub async fn bluetooth_devices(window: tauri::WebviewWindow) -> Option<Bluetooth> {
    if !crate::controls::bluetooth_window(window.label()) {
        return None;
    }
    tauri::async_runtime::spawn_blocking(|| read(&Connection::new_system().ok()?))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn bluetooth_connect(window: tauri::WebviewWindow, id: String, connect: bool) -> bool {
    if !crate::controls::bluetooth_window(window.label()) {
        return false;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let bus = Connection::new_system().ok()?;
        // Resolve only current paired objects and apply the requested state, never a stale toggle.
        let device = read(&bus)?.devices.into_iter().find(|d| d.id == id)?;
        if device.connected == connect {
            return Some(());
        }
        let method = if connect { "Connect" } else { "Disconnect" };
        bus.with_proxy(BLUEZ, device.id, Duration::from_secs(20))
            .method_call::<(), _, _, _>(DEVICE, method, ())
            .ok()
    })
    .await
    .ok()
    .flatten()
    .is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use dbus::arg::Variant;

    #[test]
    fn the_picker_and_power_switch_stay_on_the_same_adapter() {
        let mut objects = Objects::new();
        assert!(snapshot(&objects).is_none());
        for (name, powered) in [("hci1", true), ("hci0", false)] {
            let path = Path::new(format!("/org/bluez/{name}")).unwrap();
            let mut radio = PropMap::new();
            radio.insert("Powered".into(), Variant(Box::new(powered)));
            objects.insert(path.clone(), HashMap::from([(ADAPTER.into(), radio)]));
            for (id, paired) in [("ear", true), ("other", false)] {
                let mut device = PropMap::new();
                device.insert("Adapter".into(), Variant(Box::new(path.clone())));
                device.insert("Paired".into(), Variant(Box::new(paired)));
                device.insert("Alias".into(), Variant(Box::new(id.to_string())));
                let id = Path::new(format!("{path}/dev_{id}")).unwrap();
                objects.insert(id, HashMap::from([(DEVICE.into(), device)]));
            }
        }
        let (radio, powered) = adapter(&objects).unwrap();
        assert_eq!(radio.to_string(), "/org/bluez/hci0");
        assert!(!powered);
        let state = snapshot(&objects).unwrap();
        assert!(!state.powered);
        assert_eq!(state.devices.len(), 1);
        assert_eq!(state.devices[0].id, "/org/bluez/hci0/dev_ear");
    }
}
