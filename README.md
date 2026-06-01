# Sharkord Desktop Client

Wraps your self-hosted [Sharkord](https://github.com/Sharkord/sharkord) server in a native
desktop window and adds **push-to-talk** and **keyboard shortcuts** on top.

Because it loads the real Sharkord web app, everything works exactly as it does in a
browser — channels, voice, messages — with no custom API code that can break.

---

## How to build

### Prerequisites

- **Node.js 18+** — https://nodejs.org (LTS version)
- Your icon files already in `build\` (reuse from previous build if you have them)

### 1 — Edit `server.config.json`

```jsonc
{
  "serverUrl":         "https://your-sharkord-server.com",  // ← your server
  "serverName":        "My Community",                      // ← window title
  "pttKey":            " ",                                  // ← Space = hold to talk
  "muteKey":           "m",                                  // ← M = toggle mute
  "deafenKey":         "d",                                  // ← D = toggle deafen
  "globalPttShortcut": "CommandOrControl+Shift+Space"        // ← global toggle (unfocused)
}
```

`pttKey` uses standard key names: `" "` = Space, `"F1"`, `"CapsLock"`, `"MouseLeft"`, etc.

### 2 — Install dependencies

```powershell
npm install
```

Much faster than before — only Electron is installed, no React or Vite.

### 3 — Add icons (if you don't already have them)

Copy your existing `build\icon.png`, `build\icon.ico`, and `build\icons\` folder from
the old project, or generate new ones:

```powershell
# Only needed if you don't already have the icon files
node build\make-icons.js   # (if you saved that script earlier)
```

### 4 — Build

**Windows installer:**
```powershell
npm run dist:win
```

**Linux installer:**
```powershell
npm run dist:linux
```

Output goes to `release\`.

---

## How it works

| Feature | How |
|---------|-----|
| **All Sharkord features** | Electron loads your server URL directly — same as a browser |
| **Push-to-talk (focused)** | Hold configured key → mic on; release → mic off |
| **Push-to-talk (unfocused)** | Press `Ctrl+Shift+Space` to toggle mic on/off |
| **Mute** | Press `M` (or configured key) while in a voice channel |
| **Certificate bypass** | DDNS and self-signed certs are trusted automatically |
| **DevTools** | Press `Ctrl+Shift+I` in the app to open developer tools |

---

## Project structure

```
sharkord-client/
├── server.config.json     ← EDIT THIS before building
├── package.json
├── electron/
│   ├── main.js            ← loads your server URL, handles PTT global shortcut
│   └── preload.js         ← minimal bridge between Electron and the web page
└── build/
    ├── icon.png
    ├── icon.ico
    └── icons/
```

---

## License

MIT
