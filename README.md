# Wick

Wick shows **coding-agent quotas and API credit balances** in your desktop panel. Each bar shows how much of a quota or allowance you’ve used.

Three frontends over one shared provider core:

| Directory | Description |
|---|---|
| [`plasma/`](plasma/) | KDE Plasma 6 widget (QML) |
| [`gnome/`](gnome/) | GNOME Shell extension (GJS, libsoup 3, libsecret) — Shell 45–48 |
| [`cinnamon/`](cinnamon/) | Cinnamon applet (CJS, libsoup 3) — Cinnamon 6.0+ |
| [`shared/`](shared/) | Shared provider core (`providers-core.js`), bundled into each frontend |

All three frontends support **ChatGPT**, **Claude**, **SpaceXSI**, **Z.ai**, **Ollama Cloud**, **DeepSeek**, **NEAR AI Cloud**, **Inference.net**, **Inference.net Pass**, **OpenCode**, **Muse**, **MiniMax**, **Devin**, **Google Antigravity** (Gemini and 3P pools), **Synthetic**, and **Vercel Token Pass**, with per-provider ordering and a configurable refresh interval. Query and parsing logic lives once in `shared/providers-core.js`; each frontend only handles display, settings, HTTP transport (Qt XHR on Plasma, libsoup 3 on GNOME and Cinnamon), and local file/CLI access.

> [!NOTE]
> Wick is an unofficial side project. Several providers (ChatGPT, Claude, SpaceXSI, Muse, Devin) rely on undocumented endpoints that may change without notice. A failed provider has no bar. Check the popup or the Plasma and Cinnamon tooltips for errors.

## Behavior

- **Bars** show the current quota (usually 5 hours, daily for Devin), then fall back to weekly or monthly usage. A bar is green below 70% and yellow from 70%. If any quota reaches 100%, the bar fills and turns grey.
- **Credit allowances** are editable. Ollama defaults to $60. DeepSeek, NEAR AI and Inference.net default to 20 in the account currency. Set the allowance to the balance you expect after a refill. A $40 balance against a $100 allowance shows 60% used. Bars stay within 0–100% even when a top-up takes the balance above the allowance. Wick reads the balance on each refresh and keeps no spending history.
- **Settings** apply per row on Plasma and per provider on GNOME and Cinnamon. Providers with native percentages need no allowance. You can reorder providers in settings.
- **Popup** shows balances, quotas, plan names when available and a manual refresh button. Plasma and Cinnamon also show provider-supplied reset times. When there are no bars, clicking opens settings.
- **Refresh** defaults to 15 minutes. Choose 1, 5, 10, 15, 20, 30 or 60 minutes in settings.

## Providers

### ChatGPT (unofficial)
Run `codex login` once so Wick can reuse `~/.codex/auth.json`, or paste a ChatGPT `accessToken`. Queries the `chatgpt.com/backend-api/wham/usage` endpoint used by the Codex CLI.

### Claude (unofficial)
Run `claude` and log in once so Wick can reuse `~/.claude/.credentials.json`, or paste a Claude Code access token as a fallback. Queries `api.anthropic.com/api/oauth/usage` for the 5-hour session and weekly all-models windows plus the plan label. When the access token expires, Wick refreshes it via Claude Code's OAuth client and writes the rotated credentials back to `~/.claude/.credentials.json` with `0600` permissions (leave the CLI credential file in place since Claude rotates refresh tokens on every exchange).

### SpaceXSI (unofficial)
Run `grok login` once so Wick can reuse `~/.grok/auth.json`, or paste an x.ai access token. Queries `cli-chat-proxy.grok.com/v1/billing?format=credits` for the shared weekly usage pool and reset time. Rotated refresh tokens are written back to `~/.grok/auth.json` with `0600` permissions. The config id is `x` (legacy `supergrok` entries still resolve to it).

### Z.ai
Paste your coding-plan token without a `Bearer` prefix. Plasma uses `api.z.ai`. GNOME and Cinnamon also offer the mainland host `open.bigmodel.cn`. Reports the 5-hour and weekly plan windows (excluding the monthly MCP `TIME_LIMIT` row).

### Ollama Cloud
Create an [Ollama API key](https://ollama.com/settings/keys) and paste it into settings. Wick adds the included and purchased credits returned by the [balance API](https://docs.ollama.com/api/balance) and compares the total with your allowance. Change the $60 default to $300 for Max, or enter your own amount. Legacy plans use the reported session and weekly percentages.

### DeepSeek
Paste a [DeepSeek API key](https://platform.deepseek.com/api_keys). Wick reads the [total available balance](https://api-docs.deepseek.com/api/get-user-balance/), including granted and purchased credits. Enter the allowance in the account currency (USD or CNY).

### NEAR AI Cloud
Enter a [Cloud Platform access token](https://docs.near.ai/cloud/guides/cloud-platform-management), organization UUID and USD allowance. The [organization balance](https://docs.near.ai/cloud-platform-reference/usage/get-an-organizations-balance) requires a session access token. Inference API keys cannot read it. Replace the token when it expires. Plasma and Cinnamon store credentials in plain text.

### Inference.net
For the active team’s wallet, [install the Inference CLI](https://docs.inference.net/cli/overview), run `inf auth login` and ensure `inf` is on the desktop session’s PATH. Select **Inference.net** and leave the token empty. Wick runs [`inf --json team credit-balance`](https://docs.inference.net/cli/team) and compares the spendable balance with your USD allowance. The old billing key is no longer used. If Wick cannot identify the balance units, it reports an error.

For a subscription, choose **Inference.net Pass** and paste a [plan key](https://docs.inference.net/account/plans). Wick displays the weekly or monthly allowance percentage directly.

### OpenCode Go
Paste your OpenCode Go API key into Wick settings. Wick queries the [official usage endpoint](https://opencode.ai/docs/console/go/#usage) at `https://opencode.ai/inference/go/v1/usage` for the 5-hour, weekly and monthly limits.

### Muse (unofficial)
Run `muse login` once so Wick can reuse `~/.config/muse/auth.json`, or paste a Meta API key (`LLM|…`). Requires a Muse Code subscription. Each refresh sends a request capped at 16 output tokens to `api.meta.ai/v1/responses` and reads the in-band `response.subscription_usage` SSE frame for the 5-hour and weekly windows.

### MiniMax
Create an API key at https://platform.minimax.io (M Plan or legacy Token Plan) and paste it into settings. Queries `GET /v1/token_plan/remains` on `api.minimax.io` and shows the highest usage across models separately for each 5-hour and weekly window. Mainland keys (`api.minimax.cn`) are not supported yet.

### Devin (unofficial)
Run `devin auth login` once so Wick can reuse `~/.local/share/devin/credentials.toml`, or paste a Devin session token or `cog_` personal access token. Resolves your organization via `/v3/self` and queries `/{org}/billing/quota/usage` and `/{org}/billing/status` for daily/weekly ACU quotas and the plan name.

### Google Antigravity (CLI)
Exposes two independent quota pools as separate rows — **Antigravity (Gemini)** and **Antigravity (3P)** (Claude/GPT) — with 5-hour and weekly windows (falling back to weekly on weekly-only plans) plus the account plan name. Sign in with `agy`. Wick runs `agy -p /usage` in JSON mode once per refresh and shares the result between both rows. It also runs `agy -p /credits` to look up the plan name, caching successful lookups for an hour.

### Vercel Token Pass
Create a team AI Gateway API key in Vercel (a standard key, Token Pass-scoped key, or OIDC token) and paste it into settings. Queries `GET https://ai-gateway.vercel.sh/v1/credits` and reports the Token Pass fixed 5-hour window and monthly allowance from the response's `token_pass` object (Token Pass Plus has no 5-hour window, so only the monthly allowance is shown). Both windows are shared across the team; the API key must be able to read team credits.

### Synthetic
Create an API key (`syn_...`) at https://synthetic.new and paste it into settings. Queries the [Synthetic quotas API](https://dev.synthetic.new/docs/synthetic/quotas) and reports the weekly credit allowance from `planWeeklyLimit` (shown as used rather than remaining). Older responses with rolling 5-hour / weekly token limits or the legacy subscription counter fall back automatically; the separate hourly search quota is not shown.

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
  settings-schema.json         Refresh interval, Z.ai host, allowances, provider rows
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
