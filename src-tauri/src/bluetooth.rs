// BlueZ already knows the paired devices. Opening this list never starts discovery.
use dbus::arg::prop_cast;
use dbus::blocking::{stdintf::org_freedesktop_dbus::ObjectManager, Connection};
use serde::Serialize;
use std::time::Duration;

const BLUEZ: &str = "org.bluez";
const DEVICE: &str = "org.bluez.Device1";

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

fn read(bus: &Connection) -> Option<Bluetooth> {
    let objects = bus
        .with_proxy(BLUEZ, "/", Duration::from_secs(2))
        .get_managed_objects()
        .ok()?;
    let mut powered = None;
    let mut devices = vec![];
    for (path, interfaces) in objects {
        if let Some(adapter) = interfaces.get("org.bluez.Adapter1") {
            powered = Some(
                powered.unwrap_or(false) || prop_cast::<bool>(adapter, "Powered") == Some(&true),
            );
        }
        let Some(props) = interfaces.get(DEVICE) else {
            continue;
        };
        if prop_cast::<bool>(props, "Paired") != Some(&true) {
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
    Some(Bluetooth {
        powered: powered?,
        devices,
    })
}

pub fn powered() -> Option<bool> {
    Some(read(&Connection::new_system().ok()?)?.powered)
}

#[tauri::command]
pub async fn bluetooth_devices() -> Option<Bluetooth> {
    tauri::async_runtime::spawn_blocking(|| read(&Connection::new_system().ok()?))
        .await
        .ok()
        .flatten()
}

#[tauri::command]
pub async fn bluetooth_connect(id: String, connect: bool) -> bool {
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
