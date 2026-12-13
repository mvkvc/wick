# Wick

Shows your **coding-agent subscription token usage** as a stack of tiny colored bars in the desktop panel. Click it for the 5-hour / weekly / monthly breakdown per provider.

Three frontends, one shared set of provider endpoints:

| | |
|---|---|
| [`gnome/`](gnome/) | GNOME Shell extension (GJS, libsoup 3, libsecret) — Shell 45–48 |
| [`plasma/`](plasma/) | KDE Plasma 6 widget (QML) |
| [`cinnamon/`](cinnamon/) | Cinnamon applet (CJS, libsoup 3) — Cinnamon 6.0+ |
| [`shared/`](shared/) | the provider core (one implementation of every provider's endpoints and parsing), packaged into each frontend |

All three support **ChatGPT**, **Claude** (Pro / Max), **SpaceXSI** (Grok, formerly SuperGrok), **Z.ai**, **Ollama Cloud**, **OpenCode**, **Muse**, **MiniMax**, **Devin**, and **Google Antigravity** (Gemini and 3P pools), with per-provider enable/order controls and configurable refresh interval. The query logic lives once in `shared/providers-core.js` — the frontends are display + settings only, and supply the transport (libsoup 3 on GNOME and Cinnamon, Qt XHR on Plasma) and file IO through a per-fetch context.

> ⚠️ Wick is a fun side project, not an official tool. The Codex endpoint, the Claude Code usage endpoint, the SpaceXSI billing endpoint, the OpenCode Go usage endpoint, the Muse usage frame, and the Devin quota endpoints use **undocumented** endpoints/pages and may break when those services change. Wick degrades to an error message rather than faking numbers.

## Behavior (all three frontends)

- **Bars**: each enabled provider is a thin vertical track in the panel; the fill height = your 5-hour window percent (falling back to weekly/monthly for providers without a 5h window). Bars are green below 70% and yellow at 70% and above. If any 5-hour, weekly, or monthly quota reaches 100%, the provider bar fills completely and turns grey until that quota resets.
- **Click**: popup shows the 5h / weekly / monthly percent per provider, each with the provider's own label (e.g. Ollama's session window), plus a Refresh-now action. Until anything is configured, clicking the panel icon opens the settings dialog directly.
- **Refresh**: every 5 minutes by default (configurable: 1m / 5m / 10m / 15m / 20m / 30m / 1h).
- **Reorder**: per-provider up/down controls in the settings dialog; the panel reflects the new order immediately.

## Per-provider setup

### ChatGPT (unofficial)
Easiest: run `codex login` once — Wick reuses the CLI's own token at `~/.codex/auth.json`, no paste needed. Alternatively, paste a ChatGPT `accessToken`. Data comes from the internal `chatgpt.com/backend-api/wham/usage` endpoint the Codex CLI itself uses.

### Claude (Pro / Max) (unofficial)
Easiest: run `claude` and log in once — Wick reuses the OAuth credentials at `~/.claude/.credentials.json`, no paste needed. Alternatively, paste a Claude Code access token.

Data comes from the same internal `api.anthropic.com/api/oauth/usage` endpoint the CLI's `/usage` view uses: the 5-hour session window and the weekly all-models window, each with its reset time, plus the plan label from the credential file. When the access token has expired Wick refreshes it with Claude Code's own OAuth client and writes the rotated credentials back to `~/.claude/.credentials.json` (owner-only permissions). Claude rotates the refresh token on every exchange, so leave the CLI login file in place; a pasted token is only a fallback.

### Z.ai (official API)
Paste your coding-plan token (the same one your coding client uses). Sent as-is (no `Bearer` prefix). Choose the host in settings: `api.z.ai` (international) or `open.bigmodel.cn` (mainland). Returns real `percentage` values for the plan's two quotas: the 5-hour window and the weekly window. The endpoint also reports a monthly `TIME_LIMIT` row, but that is the MCP tool-call allowance (search / web-reader / zread), not a plan window, so Wick does not show it.

### Ollama Cloud (official API)
Ollama exposes a usage endpoint at `/api/usage`; Wick calls it with an API key:
1. Create an API key at https://ollama.com/settings/keys.
2. Paste it into the Ollama Cloud row in settings.

Usage is reported as a session (5h) window plus weekly usage.

### OpenCode (unofficial API)
Wick calls the zen gateway's usage endpoint (`opencode.ai/zen/go/v1/usage`) with your opencode-go API key:
1. Run `opencode auth login` — the key lands in `~/.local/share/opencode/auth.json` under `opencode-go` (or copy it from the console workspace **Keys** page).
2. Paste the `sk-...` key into the OpenCode row in settings.

Wick shows the usage percentages and reset times reported by OpenCode. The usage response available to Wick does not identify Go versus Go Plus.

> Before Sep 2026 this provider scraped the workspace dashboard with the browser `auth` cookie; the site redesign moved login to auth.opencode.ai and broke that, so it now uses the endpoint above.

### SpaceXSI (unofficial)
The plan used to be called SuperGrok; x.ai folded it into X, so that's what Wick shows it as now — the config id is `x`, and stored `supergrok` ids in existing settings keep resolving to the same row. The billing surface and login flow are unchanged:

Easiest: run `grok login` once — Wick reuses the CLI's own OAuth token at `~/.grok/auth.json`, no paste needed. Alternatively, paste an x.ai access token.

Data comes from the `cli-chat-proxy.grok.com/v1/billing?format=credits` endpoint the grok CLI uses: the shared weekly usage-pool percent shown in grok.com → Settings → Usage, plus its reset time. There is no separate 5-hour or monthly window. Note: x.ai rotates the refresh token on every exchange, so Wick writes the rotated token back to `~/.grok/auth.json` after refreshing (the race window with the CLI is tiny — Wick only refreshes when the token is expired and the CLI refreshes on its own use).

### Muse (unofficial)
Easiest: run `muse login` once — Wick reuses the API key at `~/.config/muse/auth.json`, no paste needed. Alternatively, paste a Meta API key (`LLM|…`). Requires a Muse Code subscription plan on the account.

Meta exposes no usage API — the CLI receives usage **in-band**, as a `response.subscription_usage` frame inside the SSE stream of its own model requests. Wick sends the same minimal request (16 output tokens, the API minimum) to `api.meta.ai/v1/responses` on each refresh and reads the frame: the 5-hour window percent (and its duration) plus the weekly percent, each with a reset time. The probe is token-weighted and negligible (24 tokens per check; verified not to move the window percent). Accounts without a subscription receive no frame — Wick shows an error instead of numbers.

### MiniMax M Plan (official API)
MiniMax's M Plan replaced the Token Plan on 2026-10-01 (existing auto-renewing Token Plans keep working). The quota endpoint is unchanged — the same one the MiniMax CLI uses (`GET /v1/token_plan/remains`, Bearer auth on `api.minimax.io`):

1. Create an API key at https://platform.minimax.io (M Plan or legacy Token Plan).
2. Paste it into the MiniMax row — Wick sends whatever you paste as a Bearer token and surfaces any error verbatim.

The endpoint reports, per model, the remaining percent of the 5-hour rolling window and the weekly window; Wick shows the most-used model (the binding one), each with its reset time. The mainland backend (`api.minimax.cn`) is a separate account system, so mainland keys are not supported yet.

### Devin (unofficial)
Easiest: run `devin auth login` once — Wick reuses the CLI's own session token at `~/.local/share/devin/credentials.toml`, no paste needed. Alternatively, paste a Devin session token or a `cog_` personal access token into the Devin row; the token alone is enough because Wick asks `/v3/self` for the organization.

Data comes from the same internal billing endpoints the Devin web app uses: `/{org}/billing/quota/usage` for the daily and weekly ACU quota percentages, plus `/{org}/billing/status` for the plan name. The daily window is omitted when Devin hides it (as on the Max plan, which only reports the weekly window). Accounts on credit-based billing without a quota allocation show an error instead of numbers.

### Google Antigravity
Antigravity reports two independent quota pools for the account’s Google AI plan: the shared **Gemini Models** pool and the third-party **Claude and GPT models** pool. Wick exposes each as its own row — `Antigravity (Gemini)` and `Antigravity (3P)` — with a 5-hour window and a weekly window when available. On weekly-only plans, the bar uses the weekly window. The popup title also shows the plan name, such as **Google AI Pro**.

Sign in with `agy`. Wick runs `agy /usage` in JSON mode, so the CLI can use its existing desktop keyring login. Both rows read that same report; enabling both still runs it once per refresh.

## Frontend details

### Dev environment

The repo is a flake with everything the frontends need to build and check:

```sh
direnv allow        # loads the dev shell: just, gjs/glib/zip, qmldom/qmltestrunner
just --list         # root recipes (cd into gnome/, plasma/, or cinnamon/ and run `just --list` there)
just check          # plasma lint + tests, the GNOME package build, and the Cinnamon parse check
just clean          # remove generated build/check artifacts
nix flake check     # build and verify all packaged frontends via Nix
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
  providers-core.js  generated ESM copy of shared/providers-core.js (gitignored)
  providers/base.js  registry shim over the core (safe for the prefs process)
```

### KDE Plasma 6 (`plasma/`)

#### NixOS (declarative via flake)

The flake exposes `packages.<system>.plasma` (installing `share/plasma/plasmoids/org.cloudloom.wick`), `overlays.default` (`pkgs.wick-plasma`), and a NixOS module `nixosModules.plasma` that adds both the widget and `kdePackages.plasma5support`:

```nix
# flake.nix
inputs.wick = {
  url = "github:mvkvc/wick";
  inputs.nixpkgs.follows = "nixpkgs";
};
```

```nix
# configuration.nix (module — includes kdePackages.plasma5support)
imports = [ inputs.wick.nixosModules.plasma ];
programs.wick.plasma.enable = true;

# or add the package directly (ensure kdePackages.plasma5support is also installed)
environment.systemPackages = [
  inputs.wick.packages.${pkgs.stdenv.hostPlatform.system}.plasma
  pkgs.kdePackages.plasma5support
];
```

> If you previously installed Wick mutably with `just plasma install`, remove `~/.local/share/plasma/plasmoids/org.cloudloom.wick` (`just plasma uninstall && just plasma restart`) after rebuilding NixOS — Plasma prioritizes user-local plasmoids over system packages. Existing widget settings in `~/.config/plasma-org.kde.plasma.desktop-appletsrc` are preserved.

#### Local / mutable install

```sh
just plasma install    # copies the widget into ~/.local/share/plasma/plasmoids/org.cloudloom.wick
just plasma restart    # restarts plasmashell so it is picked up
just plasma lint       # parse-checks every QML file
just plasma test       # headless provider/model smoke tests
```

Then right-click the panel → **Add Widgets** → search for **Wick**. Click the gear icon in the popup (or the empty-state icon on the panel) to open the settings dialog: refresh interval and one row per provider (start empty; add the ones you use) with credential and up-down ordering.

Notes:

- **Requirement**: Plasma 6 keeps the QML dataengine API (CLI auth-file reads and token write-back) only in the compat package — make sure `kdePackages.plasma5support` is in `environment.systemPackages` (handled automatically by `nixosModules.plasma`) so plasmashell can import `org.kde.plasma.plasma5support`. Without it the widget fails to load with `PlasmaCore.DataSource is not a type`-style errors.
- **Credentials**: Codex / Claude / Grok / Muse / Devin reuse the same CLI auth files as the GNOME version (preferred over any pasted token), and Antigravity uses the `agy` CLI. Pasted credentials are stored in the plasmoid config file (`~/.config/plasma-org.kde.plasma.desktop-appletsrc`) in **plain text** — fine for a personal machine, but there is no KWallet integration yet.
- Grok's rotated refresh token is written back to `~/.grok/auth.json`, and Claude's rotated OAuth credentials to `~/.claude/.credentials.json`, by shelling out once per refresh (base64 round-trip through the executable data engine; rewritten files are owner-only).
- Each refresh logs one summary line to the journal (`journalctl --user -u plasma-plasmashell | grep 'wick:'`) — per-provider percents or errors; the only debug surface a plasmoid has.
- Layout:

```
metadata.json          KPackage plasmoid metadata (org.cloudloom.wick)
contents/
  config/main.xml      KConfig XT schema: order, enabled set, interval, tokens
  config/config.qml    config category index
  ui/main.qml          PlasmoidItem: refresh loop, config wiring
  ui/CompactBars.qml   panel bars
  ui/FullPanel.qml     popup detail
  ui/config/
    configGeneral.qml  settings dialog (per-provider rows)
  ui/lib/              HTTP transport + the Providers shim over the shared core
                       (providers-core.js is copied in from shared/ at install/test time)
tests/                 qmltestrunner smoke tests
```

### Cinnamon (`cinnamon/`)

```sh
just cinnamon install   # copies the applet into ~/.local/share/cinnamon/applets/wick@cloudloom.ai
just cinnamon reload    # reloads it if it is already on the panel
just cinnamon check     # parse-checks the applet, its Soup session, and the provider core
```

Then right-click the panel → **Applets** → **Wick** → add it. Click the gear icon (or the empty-state icon on the panel) to open the settings dialog: refresh interval, the Z.ai host, and one row per provider (start empty; add the ones you use) with a label, a token, and up-down ordering.

Requirements: Cinnamon 6.0 or newer. That release pins Soup 3 in the desktop process, which is the session `http.js` uses. Cinnamon 5.x still pins Soup 2.4 and will refuse this applet (`cinnamon-version` is `6.0`).

Notes:

- **Credentials**: Codex / Claude / SpaceXSI / Muse / Devin reuse the same CLI auth files as the other frontends when the token cell is left empty, and Antigravity uses the `agy` CLI. Pasted tokens are stored in the applet's config file (`~/.config/cinnamon/spices/wick@cloudloom.ai/`) in **plain text** — the settings list has no password cell. Fine for a personal machine.
- The Z.ai host (international or mainland) is one setting for every Z.ai row.
- Each refresh logs one summary line through `global.log`. It shows up in Looking Glass (Melange) and in the Cinnamon session log.
- Layout:

```
cinnamon/wick@cloudloom.ai/
  metadata.json          applet id wick@cloudloom.ai, Cinnamon >= 6.0
  settings-schema.json   refresh interval, Z.ai host, provider rows
  applet.js              lifecycle, panel bars, popup
  http.js                libsoup 3 session (Cinnamon's own Soup 3.0 pin)
  stylesheet.css
  providersCore.js       generated copy of shared/providers-core.js (gitignored)
```

## Known limitations

- The Codex endpoint, the Claude Code usage endpoint, the SpaceXSI billing endpoint, the OpenCode Go usage endpoint, the Muse usage frame, and the Devin quota endpoints are **unofficial**; they can break without notice. Errors surface in the popup rather than silently.
