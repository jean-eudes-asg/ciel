# Ciel Link spikes

Three throwaway tests for the first phase of Ciel Link. Each answers one yes/no
question before any real code is written. None is built with the app: each
folder is its own Cargo workspace.

## quic — a link where each machine accepts only the other's key

```
cd spikes/link/quic
cargo run -- selftest
```

Between two machines (run `id` on both first, then swap the fingerprints):

```
cargo run -- id
cargo run -- listen 47800 --trust <fingerprint of the other machine>
cargo run -- connect <address>:47800 --pin <fingerprint of the listener>
```

The listener needs UDP 47800 open in its firewall. The key is kept in
`./link-spike-identity` (ignored by git); the real engine keeps it in the keychain.

## mac-input — the event tap and the cursor, macOS only

```
cd spikes/link/mac-input
cargo run -- check     # which permissions this process has; asks for nothing
cargo run -- tap       # 5 s: a tap that lets every event through, counted by kind
cargo run -- cursor    # hides the cursor twice, then pins it: watch the screen
```

macOS gives Accessibility to the program that starts the spike: run from a
terminal, grant it to that terminal.

## webview — screen capture and streaming inside the system webview

```
cd spikes/link/webview
cargo run
```

The first table fills in by itself. The button tries a real capture and streams
it through a peer connection to the same page. Run it on Windows, macOS and
Linux: the answer is per webview. Results are printed in the terminal and
written to `link-webview-report.json`.
