# Wick

Shows your **coding-agent subscription token usage** as a stack of tiny colored bars in the desktop panel. Click it for the 5-hour / weekly / monthly breakdown per provider.

Two frontends, one shared set of provider endpoints:

| | |
|---|---|
| [`gnome/`](gnome/) | GNOME Shell extension (GJS, libsoup 3, libsecret) — Shell 45–48 |
| [`plasma/`](plasma/) | KDE Plasma 6 widget (QML) |
| [`shared/`](shared/) | the provider core (one implementation of every provider's endpoints and parsing) and the python agent for cookie providers, packaged into both frontends |

Both support **OpenAI Codex**, **SuperGrok**, **Z.ai / Zhipu**, **Ollama Cloud**, **OpenCode Go**, **Cursor**, **Meta Muse**, **Xiaomi MiMo**, **MiniMax**, and **DeepSeek**, with per-provider enable/order controls and configurable refresh interval. The query logic lives once in `shared/providers-core.js` — the frontends are display + settings only, and supply the transport (libsoup vs Qt XHR), file IO and the cookie agent through a per-fetch context.

> ⚠️ Wick is a fun side project, not an official tool. The Codex endpoint, the SuperGrok billing endpoint, the OpenCode Go usage endpoint, the Cursor usage endpoint, the Meta Muse usage frame, and the Xiaomi MiMo console usage endpoint use **undocumented** endpoints/pages and may break when those services change. Wick degrades to an error message rather than faking numbers.

## Behavior (both frontends)

- **Bars**: each enabled provider is a thin vertical track in the panel; the fill height = your 5-hour window percent (falling back to weekly/monthly for providers without a 5h window). Bars are green below 70% and yellow at 70% and above. If any 5-hour, weekly, or monthly quota reaches 100%, the provider bar fills completely and turns grey until that quota resets.
- **Click**: popup shows the 5h / weekly / monthly percent per provider, each with the provider's own label (e.g. Cursor's billing-cycle or Ollama's session window), plus a Refresh-now action. Until anything is configured, clicking the panel icon opens the settings dialog directly.
- **Refresh**: every 5 minutes by default (configurable: 1m / 5m / 10m / 15m / 30m / 1h).
- **Reorder**: per-provider up/down controls in the settings dialog; the panel reflects the new order immediately.

## Per-provider setup

### OpenAI Codex (unofficial)
Easiest: run `codex login` once — Wick reuses the CLI's own token at `~/.codex/auth.json`, no paste needed. Alternatively, paste a ChatGPT `accessToken`. Data comes from the internal `chatgpt.com/backend-api/wham/usage` endpoint the Codex CLI itself uses.

### Z.ai / Zhipu (official API)
Paste your coding-plan token (the same one your coding client uses). Sent as-is (no `Bearer` prefix). Choose the host in settings: `api.z.ai` (international) or `open.bigmodel.cn` (mainland). Returns real `percentage` values for the plan's two quotas: the 5-hour window and the weekly window. The endpoint also reports a monthly `TIME_LIMIT` row, but that is the MCP tool-call allowance (search / web-reader / zread), not a plan window, so Wick does not show it.

### Ollama Cloud (official API)
Ollama exposes a usage endpoint at `/api/usage`; Wick calls it with an API key:
1. Create an API key at https://ollama.com/settings/keys.
2. Paste it into the Ollama Cloud row in settings.

Usage is reported as a session (5h) window plus weekly usage.

### OpenCode Go (unofficial API)
Wick calls the zen gateway's usage endpoint (`opencode.ai/zen/go/v1/usage`) with your opencode-go API key:
1. Run `opencode auth login` — the key lands in `~/.local/share/opencode/auth.json` under `opencode-go` (or copy it from the console workspace **Keys** page).
2. Paste the `sk-...` key into the OpenCode Go row in settings.

Caps shown: 5h = $12, weekly = $30, monthly = $60 (dollar-equivalent usage).

> Before Sep 2026 this provider scraped the workspace dashboard with the browser `auth` cookie; the site redesign moved login to auth.opencode.ai and broke that, so it now uses the endpoint above.

### Cursor (unofficial)
Cursor has no public usage API, so Wick calls the same internal endpoint the settings dashboard uses (`cursor.com/api/usage-summary`) with the browser session cookie. Log in at https://cursor.com in your browser — that's it: the bundled python agent reads the `WorkosCursorSessionToken` session itself and fetches the usage (memory-only, fresh every refresh; log in again when the session expires). A value pasted into the Cursor row in settings still overrides the browser session.

Usage is the billing-cycle included percent (`individualUsage.plan.totalPercentUsed`). Cursor has no 5h or weekly window.

### SuperGrok (unofficial)
Easiest: run `grok login` once — Wick reuses the CLI's own OAuth token at `~/.grok/auth.json`, no paste needed. Alternatively, paste an x.ai access token.

Data comes from the `cli-chat-proxy.grok.com/v1/billing?format=credits` endpoint the grok CLI uses: the shared weekly usage-pool percent shown in grok.com → Settings → Usage, plus its reset time. There is no separate 5-hour or monthly window. Note: x.ai rotates the refresh token on every exchange, so Wick writes the rotated token back to `~/.grok/auth.json` after refreshing (the race window with the CLI is tiny — Wick only refreshes when the token is expired and the CLI refreshes on its own use).

### Meta Muse (unofficial)
Easiest: run `muse login` once — Wick reuses the API key at `~/.config/muse/auth.json`, no paste needed. Alternatively, paste a Meta API key (`LLM|…`). Requires a Muse Code subscription plan on the account.

Meta exposes no usage API — the CLI receives usage **in-band**, as a `response.subscription_usage` frame inside the SSE stream of its own model requests. Wick sends the same minimal request (16 output tokens, the API minimum) to `api.meta.ai/v1/responses` on each refresh and reads the frame: the 5-hour window percent (and its duration) plus the weekly percent, each with a reset time. The probe is token-weighted and negligible (24 tokens per check; verified not to move the window percent). Accounts without a subscription receive no frame — Wick shows an error instead of numbers.

### Xiaomi MiMo Token Plan (unofficial)
Xiaomi sells the MiMo Token Plan on platform.xiaomimimo.com, but quota is only exposed through the console's own account routes — the plan's API key reaches just the inference gateways (`token-plan-cn/ams/sgp.xiaomimimo.com`), which have no quota surface (tested with a real key: the console still answers 401). So Wick uses the web session — and it harvests that session itself:

1. Log in at https://platform.xiaomimimo.com in your browser — that's it. The bundled python agent (`shared/browser-providers.py`, copied into the widget at install time) finds the session cookies in the browser profile and fetches the usage itself, in memory only, fresh on every refresh. Firefox keeps session-scoped cookies out of `cookies.sqlite` entirely — the agent also reads the session store (`recovery.jsonlz4`), which is where live console sessions actually live, so it works while the browser is running. Brave/Chromium cookie values are AES-encrypted — the agent reads the keyring secret via KWallet and handles both the classic PBKDF2/AES-CBC scheme and the SHA256-domain-prefix integrity layer of Chromium ≥131. Runs via `uv` (single-file script, PEP 723 — dependencies are provisioned automatically); plain `python3` works too when `cryptography` and `lz4` are importable.
2. When the session dies, log in again in your browser; the next refresh picks up the new cookie automatically.
3. A `Cookie:` header pasted into the Xiaomi MiMo row still wins over the browser session.

No browser automation, no login automation — Wick never drives the browser, it only reads the session files the browser already wrote (the CodexBar approach). The agent is structured per-browser (`BROWSERS` adapters: Firefox-family and Brave today, other Chromium-family browsers are one more adapter) and per-provider (`PROVIDERS`). The widget-side split is deliberate: Qt's XHR refuses to send Cookie headers, so the requests have to live outside the widget anyway.

The plan is a single metered quota for the plan period — no 5-hour or weekly window exists. Wick reads `tokenPlan/usage` (the `plan_total_token` item, the console's "Current plan usage" row; `percent` is a 0–1 fraction) and shows it as one window, with the plan-period reset and plan name from `tokenPlan/detail`. An account with no plan (pay-as-you-go only) is reported as an error rather than a fake 0%, and an expired plan reports the expiry.

All three gateway regions share this one console, so there is no region setting: `cn` / `ams` / `sgp` are inference hosts (where CLIs send model traffic), not separate accounts or storefronts.

### MiniMax M Plan (official API)
MiniMax's M Plan replaced the Token Plan on 2026-10-01 (existing auto-renewing Token Plans keep working). The quota endpoint is unchanged — the same one the MiniMax CLI uses (`GET /v1/token_plan/remains`, Bearer auth on `api.minimax.io`):

1. Create an API key at https://platform.minimax.io (M Plan or legacy Token Plan).
2. Paste it into the MiniMax row — Wick sends whatever you paste as a Bearer token and surfaces any error verbatim.

The endpoint reports, per model, the remaining percent of the 5-hour rolling window and the weekly window; Wick shows the most-used model (the binding one), each with its reset time. The mainland backend (`api.minimax.cn`) is a separate account system, so mainland keys are not supported yet.

### DeepSeek (official API)
Wick reads the account balance via the official `GET /user/balance` endpoint on `api.deepseek.com`:

1. Create an API key at https://platform.deepseek.com.
2. Paste it into the DeepSeek row — problems surface verbatim.

The row shows the remaining balance with its currency (CNY or USD), e.g. "Balance ¥110.00". DeepSeek exposes no spend or usage endpoint — the API never reveals what the account started with — so the bar is drawn against an optional **balance target** you set in settings: the balance is read as draining from that number down to zero, and the bar shows the drained share (balance at target = empty bar, balance 0 = full grey bar; the popup always spells out both numbers). With no target the row is balance-only, no percent.

## Frontend details

### Dev environment

The repo is a flake with everything both frontends need:

```sh
direnv allow        # loads the dev shell: just, gjs/glib/zip, qmldom/qmltestrunner
just --list         # root recipes (cd into gnome/ or plasma/ and run `just --list` there)
just check          # plasma lint + tests, then the GNOME package build
```

(`direnv` + nix flakes must be enabled on the host; run `nix develop` instead of direnv if you prefer.)

### GNOME Shell (`gnome/`)

```sh
just gnome install    # builds the zip and installs it
just gnome enable     # enables the extension
just gnome prefs      # open Preferences to add your logins
```

Then either log out and back in (Wayland) or press `Alt+F2` → `r` → Enter (X11) so the Shell reloads. Other targets: `just gnome zip`, `just gnome disable`, `just gnome clean`, and `just gnome nested` (run a throwaway nested GNOME Shell in a window for fast iteration; needs a `gnome-shell` binary on PATH).

Requirements: GNOME Shell 45–48 (built & checked on 46), `libsoup3` + `libsecret` typelibs, `gnome-extensions`, `glib-compile-schemas`, `zip`. Credentials live in the GNOME Keyring.

```
extension.js   lifecycle: enable/disable, periodic refresh, settings wiring
prefs.js       GTK4/libadwaita Preferences: reorder + login + refresh interval
src/
  indicator.js   PanelMenu.Button: stacked bars + dropdown menu
  http.js        libsoup 3 transport for the provider core (never blocks the Shell thread)
  secrets.js     libsecret credential storage (GNOME Keyring)
  provider-agent.js  spawns the shared/ provider agent for MiMo & Cursor
  providers-core.js  generated ESM copy of shared/providers-core.js (gitignored)
  providers/base.js  registry shim over the core (safe for the prefs process)
```

### KDE Plasma 6 (`plasma/`)

```sh
just plasma install    # copies the widget into ~/.local/share/plasma/plasmoids/org.cloudloom.wick
just plasma restart    # restarts plasmashell so it is picked up
just plasma lint       # parse-checks every QML file
just plasma test       # headless provider/model smoke tests
```

Then right-click the panel → **Add Widgets** → search for **Wick**. Click the gear icon in the popup (or the empty-state icon on the panel) to open the settings dialog: refresh interval and one row per provider (start empty; add the ones you use) with credential and up-down ordering.

Notes:

- **Requirement**: Plasma 6 keeps the QML dataengine API (auth-file reads, Grok token write-back) only in the compat package — make sure `kdePackages.plasma5support` is in `environment.systemPackages` so plasmashell can import `org.kde.plasma.plasma5support`. Without it the widget fails to load with `PlasmaCore.DataSource is not a type`-style errors.
- **Requirement**: the MiMo and Cursor providers shell out to the shared agent (`shared/browser-providers.py`, a uv single-file script — put `uv` on PATH, or python3 with `cryptography` + `lz4` importable); it does the cookie discovery and the usage requests, since Qt's XHR cannot send Cookie headers.
- **Credentials**: Codex / SuperGrok / Meta Muse reuse the same CLI auth files as the GNOME version (preferred over any pasted token). Pasted credentials are stored in the plasmoid config file (`~/.config/plasma-org.kde.plasma.desktop-appletsrc`) in **plain text** — fine for a personal machine, but there is no KWallet integration yet.
- Grok's rotated refresh token is written back to `~/.grok/auth.json` by shelling out once per refresh (base64 round-trip through the executable data engine).
- Each refresh logs one summary line to the journal (`journalctl --user -u plasma-plasmashell | grep 'wick:'`) — per-provider percents or errors; the only debug surface a plasmoid has.
- Layout:

```
metadata.json          KPackage plasmoid metadata (org.cloudloom.wick)
contents/
  config/main.xml      KConfig XT schema: order, enabled set, interval, tokens
  config/config.qml    settings dialog (per-provider rows)
  ui/main.qml          PlasmoidItem: refresh loop, config wiring
  ui/CompactBars.qml   panel bars
  ui/FullPanel.qml     popup detail
  ui/lib/              HTTP transport + the Providers shim over the shared core
                       (providers-core.js and browser-providers.py are copied in
                       from shared/ at install/test time)
  tests/               qmltestrunner smoke tests + provider-agent fixture test
```

## Known limitations

- The Codex endpoint, the SuperGrok billing endpoint, the OpenCode Go usage endpoint, the Cursor usage endpoint, the Meta Muse usage frame, and the Xiaomi MiMo console usage endpoint are **unofficial**; they can break without notice. Errors surface in the popup rather than silently.
- MiMo and Cursor run the shared python agent and keep everything it touches (session cookie, usage JSON) in memory only — a browser login never lands in the plasmoid's plain-text config. Firefox-family and Brave stores are read today; the agent's per-browser adapters make other Chromium-family browsers a contained follow-up.
