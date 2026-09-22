# Wick

A GNOME Shell extension that shows your **coding-agent subscription token usage** as a stack of tiny colored bars in the top panel. Click it for the 5-hour / weekly / monthly breakdown per provider.

Supports **OpenAI Codex**, **SuperGrok**, **Z.ai / Zhipu**, **Ollama Cloud**, **OpenCode Go**, **Cursor**, **Meta Muse**, and **Xiaomi MiMo**. Drag-to-reorder the bars in Preferences; credentials live in the GNOME Keyring.

> ⚠️ Wick is a fun side project, not an official tool. The Codex endpoint, the SuperGrok billing endpoint, the OpenCode Go usage endpoint, the Cursor usage endpoint, the Meta Muse usage frame, and the Xiaomi MiMo console usage endpoint use **undocumented** endpoints/pages and may break when those services change. The extension degrades to an error message rather than faking numbers.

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
Paste your coding-plan token (the same one your coding client uses). Sent as-is (no `Bearer` prefix). Choose the host: `api.z.ai` (international) or `open.bigmodel.cn` (mainland). Returns real `percentage` values for the plan's two quotas: the 5-hour window and the weekly window. The endpoint also reports a monthly `TIME_LIMIT` row, but that is the MCP tool-call allowance (search / web-reader / zread), not a plan window, so Wick does not show it.

### Ollama Cloud (official API)
Ollama exposes a usage endpoint at `/api/usage`; Wick calls it with an API key:
1. Create an API key at https://ollama.com/settings/keys.
2. Paste it into the Ollama Cloud row in Preferences.

Usage is reported as a session (5h) window plus weekly usage.

### OpenCode Go (unofficial API)
Wick calls the zen gateway's usage endpoint (`opencode.ai/zen/go/v1/usage`) with your opencode-go API key:
1. Run `opencode auth login` — the key lands in `~/.local/share/opencode/auth.json` under `opencode-go` (or copy it from the console workspace **Keys** page).
2. Paste the `sk-...` key into the OpenCode Go row in Preferences.

Caps shown: 5h = $12, weekly = $30, monthly = $60 (dollar-equivalent usage).

> Before Sep 2026 this provider scraped the workspace dashboard with the browser `auth` cookie; the site redesign moved login to auth.opencode.ai and broke that, so it now uses the endpoint above.

### Cursor (unofficial)
Cursor has no public usage API, so Wick calls the same internal endpoint the settings dashboard uses (`cursor.com/api/usage-summary`) with your browser session cookie:
1. Log in at https://cursor.com/settings in your browser.
2. DevTools → Application → Cookies → `https://cursor.com` → copy the value of the `WorkosCursorSessionToken` cookie.
3. Paste it into the Cursor row in Preferences.

Usage is the billing-cycle included percent (`individualUsage.plan.totalPercentUsed`). Cursor has no 5h or weekly window. The cookie expires when your session does; re-paste when Wick starts erroring.

### SuperGrok (unofficial)
Easiest: run `grok login` once, and Wick reuses the CLI's own OAuth token at `~/.grok/auth.json`. No paste needed. Alternatively, paste an x.ai access token.

Data comes from the `cli-chat-proxy.grok.com/v1/billing?format=credits` endpoint the grok CLI uses: the shared weekly usage-pool percent shown in grok.com → Settings → Usage, plus its reset time. There is no separate 5-hour or monthly window. Note: x.ai rotates the refresh token on every exchange, so Wick writes the rotated token back to `~/.grok/auth.json` after refreshing (the file's `auth.json.lock`-style race window with the CLI is tiny — Wick only refreshes when the token is expired and the CLI refreshes on its own use).

### Meta Muse (unofficial)
Easiest: run `muse login` once, and Wick reuses the API key at `~/.config/muse/auth.json`. No paste needed. Alternatively, paste a Meta API key (`LLM|…`). Requires a Muse Code subscription plan on the account.

Meta exposes no usage API — the CLI receives usage **in-band**, as a `response.subscription_usage` frame inside the SSE stream of its own model requests. Wick sends the same minimal request (16 output tokens, the API minimum) to `api.meta.ai/v1/responses` on each refresh and reads the frame: the 5-hour window percent (and its duration) plus the weekly percent, each with a reset time. The probe is token-weighted and negligible (24 tokens per check; verified not to move the window percent). Accounts without a subscription receive no frame — Wick shows an error instead of numbers.

### Xiaomi MiMo Token Plan (unofficial)
Xiaomi sells the MiMo Token Plan on platform.xiaomimimo.com, but quota is only exposed through the console's own account routes — the plan's API key reaches just the inference gateways (`token-plan-cn/ams/sgp.xiaomimimo.com`), which have no quota surface (tested with a real key: the console still answers 401). So Wick uses a browser session, like Cursor:

1. Log in at https://platform.xiaomimimo.com (the balance or token-plan page works).
2. DevTools → Network → click any `…/api/v1/…` request → Request Headers → copy the `Cookie:` value.
3. Paste it into the Xiaomi MiMo row in Preferences. Wick keeps only `api-platform_serviceToken`, `userId`, and the optional `api-platform_ph` / `api-platform_slh` cookies and drops the rest of the header.

The plan is a single metered quota for the plan period — no 5-hour or weekly window exists. Wick reads `tokenPlan/usage` (the `plan_total_token` item, the console's "Current plan usage" row; `percent` is a 0–1 fraction) and shows it as one window, with the plan-period reset and plan name from `tokenPlan/detail`. An account with no plan (pay-as-you-go only) is reported as an error rather than a fake 0%, and an expired plan reports the expiry. The session cookie expires with your browser login — re-paste when the dropdown says the session expired.

All three gateway regions share this one console, so there is no region setting: `cn` / `ams` / `sgp` are inference hosts (where CLIs send model traffic), not separate accounts or storefronts.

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
  auth-muse.js   reads the Muse Code CLI's key from ~/.config/muse/auth.json
  model.js       normalized usage shape
  providers/
    base.js          registry + order resolution
    openai-codex.js  wham/usage → 5h (primary) + weekly (secondary)
    zai.js           quota/limit → 5h + weekly (TOKENS_LIMIT; TIME_LIMIT is MCP calls, ignored)
    ollama.js        official /api/usage → session (5h) + weekly
    opencode-go.js   zen /usage JSON → 5h + weekly + monthly (Bearer API key)
    supergrok.js     billing credits JSON → weekly pool percent
    cursor.js        usage-summary JSON → billing-cycle included percent (session cookie)
    meta-muse.js     minimal /v1/responses request → SSE subscription_usage frame → 5h + weekly
    xiaomi-mimo.js   console tokenPlan/usage → plan-period percent (browser session cookie)
```

## Known limitations

- The Codex endpoint, the SuperGrok billing endpoint, the OpenCode Go usage endpoint, the Cursor usage endpoint, the Meta Muse usage frame, and the Xiaomi MiMo console usage endpoint are **unofficial**; they can break without notice. Errors surface in the dropdown rather than silently.
- Auto-import of browser cookies is a follow-up; credentials use a one-time manual paste.
