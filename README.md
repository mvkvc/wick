# Wick

Shows your **coding-agent subscription token usage** as a stack of tiny colored bars in the desktop panel. Click it for the 5-hour / weekly / monthly breakdown per provider.

Three frontends over one shared provider core:

| Directory | Description |
|---|---|
| [`plasma/`](plasma/) | KDE Plasma 6 widget (QML) |
| [`gnome/`](gnome/) | GNOME Shell extension (GJS, libsoup 3, libsecret) — Shell 45–48 |
| [`cinnamon/`](cinnamon/) | Cinnamon applet (CJS, libsoup 3) — Cinnamon 6.0+ |
| [`shared/`](shared/) | Shared provider core (`providers-core.js`), bundled into each frontend |

All three frontends support **ChatGPT**, **Claude**, **SpaceXSI**, **Z.ai**, **Ollama Cloud**, **OpenCode**, **Muse**, **MiniMax**, **Devin**, **Google Antigravity** (Gemini and 3P pools), **Synthetic**, and **Vercel Token Pass**, with per-provider ordering and a configurable refresh interval. Query and parsing logic lives once in `shared/providers-core.js`; each frontend only handles display, settings, HTTP transport (Qt XHR on Plasma, libsoup 3 on GNOME and Cinnamon), and local file/CLI access.

> [!NOTE]
> Wick is an unofficial side project. Several providers (ChatGPT, Claude, SpaceXSI, OpenCode, Muse, Devin) rely on undocumented endpoints that may change without notice. When a provider fails, Wick surfaces the error in the popup rather than faking numbers.

## Behavior

- **Bars**: Each enabled provider renders as a thin vertical bar filled to its 5-hour window percentage (falling back to weekly/monthly when there is no 5h window). Bars are green below 70% and yellow at 70%+. If any 5-hour, weekly, or monthly quota hits 100%, the bar fills completely and turns grey until that quota resets.
- **Popup**: Clicking the panel widget shows the 5h / weekly / monthly breakdown, reset times, plan label (where available), and a manual refresh button. Before any providers are added, clicking opens settings directly.
- **Refresh**: Every 5 minutes by default (`1m`, `5m`, `10m`, `15m`, `20m`, `30m`, or `1h`).
- **Ordering**: Reorder providers in settings; the panel updates immediately.

## Providers

### ChatGPT (unofficial)
Run `codex login` once so Wick can reuse `~/.codex/auth.json`, or paste a ChatGPT `accessToken`. Queries the `chatgpt.com/backend-api/wham/usage` endpoint used by the Codex CLI.

### Claude (unofficial)
Run `claude` and log in once so Wick can reuse `~/.claude/.credentials.json`, or paste a Claude Code access token as a fallback. Queries `api.anthropic.com/api/oauth/usage` for the 5-hour session and weekly all-models windows plus the plan label. When the access token expires, Wick refreshes it via Claude Code's OAuth client and writes the rotated credentials back to `~/.claude/.credentials.json` with `0600` permissions (leave the CLI credential file in place since Claude rotates refresh tokens on every exchange).

### SpaceXSI (unofficial)
Run `grok login` once so Wick can reuse `~/.grok/auth.json`, or paste an x.ai access token. Queries `cli-chat-proxy.grok.com/v1/billing?format=credits` for the shared weekly usage pool and reset time. Rotated refresh tokens are written back to `~/.grok/auth.json` with `0600` permissions. The config id is `x` (legacy `supergrok` entries still resolve to it).

### Z.ai (official API)
Paste your coding-plan token (sent without a `Bearer` prefix) and choose the host (`api.z.ai` international or `open.bigmodel.cn` mainland). Reports the 5-hour and weekly plan windows (excluding the monthly MCP `TIME_LIMIT` row).

### Ollama Cloud (official API)
Create an API key at https://ollama.com/settings/keys and paste it into settings. Queries `/api/usage` for the session (5h) and weekly windows.

### OpenCode (unofficial API)
Run `opencode auth login` (writes `~/.local/share/opencode/auth.json` under `opencode-go`) or copy your `sk-...` key from the console workspace **Keys** page, and paste it into settings. Queries `opencode.ai/zen/go/v1/usage`.

### Muse (unofficial)
Run `muse login` once so Wick can reuse `~/.config/muse/auth.json`, or paste a Meta API key (`LLM|…`). Requires a Muse Code subscription. Because Meta exposes no standalone usage endpoint, Wick sends a minimal 16-token request to `api.meta.ai/v1/responses` and reads the in-band `response.subscription_usage` SSE frame for the 5-hour and weekly windows.

### MiniMax (official API)
Create an API key at https://platform.minimax.io (M Plan or legacy Token Plan) and paste it into settings. Queries `GET /v1/token_plan/remains` on `api.minimax.io` and shows the most-used (binding) model's 5-hour and weekly windows. Mainland keys (`api.minimax.cn`) are not supported yet.

### Devin (unofficial)
Run `devin auth login` once so Wick can reuse `~/.local/share/devin/credentials.toml`, or paste a Devin session token or `cog_` personal access token. Resolves your organization via `/v3/self` and queries `/{org}/billing/quota/usage` and `/{org}/billing/status` for daily/weekly ACU quotas and the plan name.

### Google Antigravity (CLI)
Exposes two independent quota pools as separate rows — **Antigravity (Gemini)** and **Antigravity (3P)** (Claude/GPT) — with 5-hour and weekly windows (falling back to weekly on weekly-only plans) plus the account plan name. Sign in with `agy`; Wick runs `agy /usage` in JSON mode once per refresh and shares the result between both rows.

### Vercel Token Pass (official API)
Create a team AI Gateway API key in Vercel (a standard key, Token Pass-scoped key, or OIDC token) and paste it into settings. Queries `GET https://ai-gateway.vercel.sh/v1/credits` and reports the Token Pass fixed 5-hour window and monthly allowance from the response's `token_pass` object (Token Pass Plus has no 5-hour window, so only the monthly allowance is shown). Both windows are shared across the team; the API key must be able to read team credits.

### Synthetic (official API)
Create an API key (`syn_...`) at https://synthetic.new and paste it into settings. Queries `GET https://api.synthetic.new/v2/quotas` and reports the weekly credit allowance from `planWeeklyLimit` (shown as used rather than remaining). Older responses with rolling 5-hour / weekly token limits or the legacy subscription counter fall back automatically; the separate hourly search quota is not shown.

## Installation

### Nix / NixOS (Flake)

The flake exposes packages for all three frontends (`packages.<system>.{plasma,gnome,cinnamon}`), an overlay (`overlays.default` providing `pkgs.wick-plasma`, `pkgs.wick-gnome`, `pkgs.wick-cinnamon`), and a NixOS module for Plasma (`nixosModules.plasma`).

```nix
# flake.nix
inputs.wick = {
  url = "github:mvkvc/wick";
  inputs.nixpkgs.follows = "nixpkgs";
};
```

```nix
# configuration.nix — Plasma 6 module (includes kdePackages.plasma5support)
imports = [ inputs.wick.nixosModules.plasma ];
programs.wick.plasma.enable = true;

# or install a package directly:
environment.systemPackages = [
  inputs.wick.packages.${pkgs.stdenv.hostPlatform.system}.plasma
  pkgs.kdePackages.plasma5support # required by the Plasma widget
];
```

> [!TIP]
> If you previously installed the Plasma widget mutably with `just plasma install`, remove `~/.local/share/plasma/plasmoids/org.cloudloom.wick` (`just plasma uninstall && just plasma restart`) after rebuilding NixOS — Plasma prioritizes user-local plasmoids over system packages. Existing settings in `~/.config/plasma-org.kde.plasma.desktop-appletsrc` are preserved.

### KDE Plasma 6 (`plasma/`)

```sh
just plasma install    # install to ~/.local/share/plasma/plasmoids/org.cloudloom.wick
just plasma restart    # restart plasmashell to pick up changes
just plasma lint       # parse-check every QML file
just plasma test       # headless provider/model smoke tests
```

Then right-click the panel → **Add Widgets** → **Wick**, and click the widget to configure providers.

- **Requirement**: `kdePackages.plasma5support` must be installed so Plasma can import `org.kde.plasma.plasma5support` (handled automatically by `nixosModules.plasma`).
- **Credentials**: Codex, Claude, Grok, Muse, and Devin reuse their CLI auth files when left blank; Antigravity uses the `agy` CLI. Pasted tokens are stored in `~/.config/plasma-org.kde.plasma.desktop-appletsrc` in plain text (no KWallet integration yet).
- **Token refresh**: Rotated Grok (`~/.grok/auth.json`) and Claude (`~/.claude/.credentials.json`) tokens are written back with `0600` permissions via the executable data engine.
- **Logs**: One summary line per refresh in `journalctl --user -u plasma-plasmashell | grep 'wick:'`.

```text
plasma/
  metadata.json                KPackage metadata (org.cloudloom.wick)
  contents/
    config/main.xml            KConfig XT schema
    config/config.qml          Config category index
    ui/main.qml                PlasmoidItem: refresh loop and config wiring
    ui/CompactBars.qml         Panel bars
    ui/FullPanel.qml           Popup detail
    ui/config/
      configGeneral.qml        Settings dialog
    ui/lib/                    Qt XHR transport and Providers shim
                               (providers-core.js copied from shared/ at build/install time)
  tests/                       qmltestrunner smoke tests
```

### GNOME Shell (`gnome/`)

```sh
just gnome install    # build zip and install extension
just gnome enable     # enable extension
just gnome prefs      # open Preferences
```

Log out and back in (Wayland) or press `Alt+F2` → `r` → Enter (X11) to reload GNOME Shell. Other targets: `just gnome zip`, `just gnome disable`, `just gnome clean`, and `just gnome nested`.

- **Requirements**: GNOME Shell 45–48, `libsoup3` and `libsecret` typelibs, `gnome-extensions`, `glib-compile-schemas`, `zip`.
- **Credentials**: Pasted tokens are stored in GNOME Keyring via `libsecret`.

```text
gnome/
  extension.js                 Lifecycle, periodic refresh, settings wiring
  prefs.js                     GTK4/libadwaita Preferences
  src/
    indicator.js               PanelMenu.Button: stacked bars and dropdown
    http.js                    libsoup 3 transport
    secrets.js                 libsecret credential storage
    providers-core.js          Generated ESM copy of shared/providers-core.js (gitignored)
    providers/base.js          Registry shim over the shared core
```

### Cinnamon (`cinnamon/`)

```sh
just cinnamon install   # install to ~/.local/share/cinnamon/applets/wick@cloudloom.ai
just cinnamon reload    # reload the running applet
just cinnamon check     # parse-check applet, Soup session, and provider core
```

Then right-click the panel → **Applets** → **Wick**.

- **Requirements**: Cinnamon 6.0+ (pins Soup 3; Cinnamon 5.x pins Soup 2.4 and is unsupported).
- **Credentials**: Codex, Claude, SpaceXSI, Muse, and Devin reuse their CLI auth files when left blank; Antigravity uses the `agy` CLI. Pasted tokens are stored in `~/.config/cinnamon/spices/wick@cloudloom.ai/` in plain text.
- **Logs**: One summary line per refresh via `global.log` (Looking Glass / Cinnamon session log).

```text
cinnamon/wick@cloudloom.ai/
  metadata.json                Applet metadata (wick@cloudloom.ai, Cinnamon >= 6.0)
  settings-schema.json         Refresh interval, Z.ai host, provider rows
  applet.js                    Lifecycle, panel bars, popup
  http.js                      libsoup 3 session
  stylesheet.css
  providersCore.js             Generated copy of shared/providers-core.js (gitignored)
```

## Development

The repo includes a Nix flake dev shell with `just`, `gjs`/`glib`/`zip`, and `qtdeclarative` (`qmldom`, `qmltestrunner`):

```sh
direnv allow        # or `nix develop`
just --list         # list recipes (also works in plasma/, gnome/, cinnamon/)
just check          # Plasma lint + smoke tests, GNOME zip build, Cinnamon parse check
just clean          # remove generated build/check artifacts
nix flake check     # build and verify all Nix packages and checks
```
