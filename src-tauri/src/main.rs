// Ciel runs without a console window: Ciel is the whole UI.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `ciel --voice-brief …` runs the morning's voice brief and exits.
    if let Some(code) = ciel_lib::cli() {
        std::process::exit(code);
    }
    ciel_lib::run()
}
