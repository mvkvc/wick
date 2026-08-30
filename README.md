# Wick

A GNOME Shell extension that shows your **coding-agent subscription token usage** as a stack of tiny colored bars in the top panel. Click it for the 5-hour / weekly / monthly breakdown per provider.

Supports **OpenAI Codex**, **SuperGrok**, **Z.ai / Zhipu**, **Ollama Cloud**, **OpenCode Go**, and **Cursor**. Drag-to-reorder the bars in Preferences; credentials live in the GNOME Keyring.

> ⚠️ Wick is a fun side project, not an official tool. The Codex endpoint, the SuperGrok billing endpoint, the OpenCode Go dashboard scrape, and the Cursor usage endpoint use **undocumented** endpoints/pages and may break when those services change. The extension degrades to an error message rather than faking numbers.

## Install

From this directory:

```sh
make install        # builds the zip and installs it
make enable         # enables the extension
make prefs          # open Preferences to add your logins
```

Then either log out and back in (Wayland) or press `Alt+F2` → `r` → Enter (X11) so the Shell reloads. You should see the bars appear in the top panel.

Other targets: `make zip` (just build the package), `make disable`, `make clean`, and `make nested` (run a throwaway nested GNOME Shell in a window for fast iteration).

### Requirements

- GNOME Shell 45–48 (built & checked on 46)
- `libsoup3`, `libsecret` typelibs (shipped with most GNOME desktops)
- `gnome-extensions` CLI, `glib-compile-schemas`, `zip`

## Per-provider setup

Open Preferences (`make prefs`) → **Login**.

### OpenAI Codex (unofficial)
Easiest: run `codex login` once, and Wick reuses the CLI's own token at `~/.codex/auth.json`. No paste needed. Alternatively, paste a ChatGPT `accessToken`. Data comes from the internal `chatgpt.com/backend-api/wham/usage` endpoint the Codex CLI itself uses.

### Z.ai / Zhipu (official API)
Paste your coding-plan token (the same one your coding client uses). Sent as-is (no `Bearer` prefix). Choose the host: `api.z.ai` (international) or `open.bigmodel.cn` (mainland). Returns real `percentage` values for the 5h and weekly token windows and the monthly quota.

### Ollama Cloud (official API)
Ollama exposes a usage endpoint at `/api/usage`; Wick calls it with an API key:
1. Create an API key at https://ollama.com/settings/keys.
2. Paste it into the Ollama Cloud row in Preferences.

Usage is reported as a session (5h) window plus weekly usage.

### OpenCode Go (scraped)
OpenCode's Go plan exposes **no usage API** (it only reports limits via a 429 when you exceed them), so Wick scrapes the dashboard:
1. Open https://opencode.ai/workspace/`<your-workspace-id>`/go in your browser (log in).
2. Copy the workspace id from the URL into Preferences.
3. DevTools → Application → Cookies → `https://opencode.ai` → copy the value of the `auth` cookie.
4. Paste it into the OpenCode Go row.

Caps shown: 5h = $12, weekly = $30, monthly = $60 (dollar-equivalent usage).

### Cursor (unofficial)
Cursor has no public usage API, so Wick calls the same internal endpoint the settings dashboard uses (`cursor.com/api/usage-summary`) with your browser session cookie:
1. Log in at https://cursor.com/settings in your browser.
2. DevTools → Application → Cookies → `https://cursor.com` → copy the value of the `WorkosCursorSessionToken` cookie.
3. Paste it into the Cursor row in Preferences.

Usage is the billing-cycle included percent (`individualUsage.plan.totalPercentUsed`). Cursor has no 5h or weekly window. The cookie expires when your session does; re-paste when Wick starts erroring.

### SuperGrok (unofficial)
Easiest: run `grok login` once, and Wick reuses the CLI's own OAuth token at `~/.grok/auth.json`. No paste needed. Alternatively, paste an x.ai access token.

Data comes from the `cli-chat-proxy.grok.com/v1/billing?format=credits` endpoint the grok CLI uses: the shared weekly usage-pool percent shown in grok.com → Settings → Usage, plus its reset time. There is no separate 5-hour or monthly window. Note: x.ai rotates the refresh token on every exchange, so Wick writes the rotated token back to `~/.grok/auth.json` after refreshing (the file's `auth.json.lock`-style race window with the CLI is tiny — Wick only refreshes when the token is expired and the CLI refreshes on its own use).

## How it works

- **Bars**: each enabled provider is a thin vertical track in the panel; the fill height = your 5-hour window percent (falling back to weekly/monthly for providers without a 5h window). Bars are green below 70% and yellow at 70% and above. If any 5-hour, weekly, or monthly quota reaches 100%, the provider bar fills completely and turns grey until that quota resets.
- **Click**: dropdown shows the 5h / weekly / monthly percent per provider, each with the provider's own label (e.g. Cursor's billing-cycle or Ollama's session window), plus a Refresh-now action. Until anything is configured, clicking the panel icon opens Preferences directly.
- **Refresh**: every 5 minutes by default (configurable: 1m / 5m / 10m / 15m / 30m / 1h).
- **Reorder**: drag the rows in Preferences → Order. The panel reflects the new order immediately.

## Layout

```
extension.js   lifecycle: enable/disable, periodic refresh, settings wiring
prefs.js       GTK4/libadwaita Preferences: reorder + login + refresh interval
src/
  indicator.js   PanelMenu.Button: stacked bars + dropdown menu
  http.js        libsoup 3 async helpers (never blocks the Shell thread)
  secrets.js     libsecret credential storage (GNOME Keyring)
  auth-codex.js  reads ~/.codex/auth.json + refreshes the OAuth token
  auth-grok.js   reads ~/.grok/auth.json + refreshes (writes the rotated token back)
  model.js       normalized usage shape
  providers/
    base.js          registry + order resolution
    openai-codex.js  wham/usage → 5h (primary) + weekly (secondary)
    zai.js           quota/limit → 5h + weekly (TOKENS_LIMIT) + monthly (TIME_LIMIT)
    ollama.js        official /api/usage → session (5h) + weekly
    opencode-go.js   cookie-scrape dashboard → 5h + weekly + monthly
    supergrok.js     billing credits JSON → weekly pool percent
    cursor.js        usage-summary JSON → billing-cycle included percent (session cookie)
```

## Known limitations

- The Codex endpoint, the SuperGrok billing endpoint, the OpenCode Go dashboard scrape, and the Cursor usage endpoint are **unofficial**; they can break without notice. Errors surface in the dropdown rather than silently.
- Auto-import of browser cookies is a follow-up; credentials use a one-time manual paste.
