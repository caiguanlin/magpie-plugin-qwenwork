# opencode-qwenwork-auth — QwenWork (千问办公) for magpie / OpenCode

[中文说明 / Chinese](README.zh-CN.md)

![Platform](https://img.shields.io/badge/platform-macOS-blue) ![Platform](https://img.shields.io/badge/platform-Windows-blue)

Use your China and International QwenWork subscriptions in magpie / OpenCode.
Install one plugin and sign in to each provider independently. Tier models use
QwenWork's agent endpoint; International also exposes enabled designated models
from the desktop catalogue, with chat, streaming and structured tool calls.

> Unofficial. Not reviewed by magpie. Read the code before installing.
> The China provider was verified end to end on macOS against the QwenWork 1.2.5 desktop app.
> International uses the Windows QwenWork 2.0.1 configuration. A live account and the Magpie gateway were verified on 2026-12-03; see [Verification](#verification).

| Provider id | Service | Models |
|---|---|---|
| `qwenwork` | 千问办公 (`gateway.qwenwork.cn`) | the account's own `qwork` catalog |
| `qwenwork-intl` | QwenWork International (`gateway.qwenwork.ai`) | account tier models plus enabled designated models, including Qwen4-Max and Qwen3.8-Max when available |

The package exports `QwenWorkAuthPlugin` and `QwenWorkIntlAuthPlugin` from the same
entry point. Credentials, refresh operations and model catalogues are isolated by
provider. Existing China users keep `qwenwork` and their model configuration; no
new sign-in is needed.

## Install

Requires Node.js 20 or newer. The plugin has no runtime dependencies of its own.
Install from this repository, then sign in to either or both providers:

```sh
magpie plugin add github:caiguanlin/magpie-plugin-qwenwork
magpie plugin login qwenwork          # China
magpie plugin login qwenwork-intl     # International
```

Use the `github:` spec above to install the code in this repository.
`magpie plugin add` also accepts an npm package or a local folder.

List or refresh the models returned by each account and read its credits:

| Action | China | International |
|---|---|---|
| Sign in | `magpie plugin login qwenwork` | `magpie plugin login qwenwork-intl` |
| Refresh model catalogue | `magpie provider models qwenwork` | `magpie provider models qwenwork-intl` |
| Read credits | `magpie quota qwenwork` | `magpie quota qwenwork-intl` |
| Model identifier | `qwenwork/<model>` | `qwenwork-intl/<model>` |

Choose a model ID from the returned catalogue. For example, if your International
account includes these models:

```sh
magpie claude qwenwork-intl/qwen4-max
magpie claude qwenwork-intl/qwen3.8-max
```

If Magpie previously showed only Standard, Pro and Flagship, update this plugin
and run `magpie provider models qwenwork-intl`, then refresh the model picker.
The designated models use the existing International sign-in.

- **Already installed from a local folder?** Add the `github:` spec and remove
  the folder one, so magpie tracks the repository instead:
  ```sh
  magpie plugin add github:caiguanlin/magpie-plugin-qwenwork
  magpie plugin rm /path/to/your/local/magpie-plugin-qwenwork
  ```
  The sign-in carries over.

If another plugin already supplies `qwenwork` (for example, Qoder), keep only one
implementation enabled for that provider. A local deployment can use an entry
file alongside `index.mjs` that exports only International, and configure its
plugin loader to load that entry:

```js
export { QwenWorkIntlAuthPlugin } from './index.mjs'
```

## How it works

Sign-in uses the same PKCE device flow the QwenWork desktop app uses, then
keeps the access token refreshed with its own refresh token. The account is
shown by name, falling back to its id.

Tier-model chat is rewritten as QwenWork's own `agent_chat_generation` request — the same
request shape the desktop app's engine and the Qoder client speak:

- The host agent's **tools ride along** in the request, so an OpenCode session
  keeps its full tool loop (read, edit, bash, …) on a `qwenwork` model.
- **Tool calls come back structured**, either as the gateway's native
  `tool_calls` or lifted out of inline `<tool_call>` text — never as markup in
  the answer.
- The host's system messages ride along under a short QwenWork preamble, and
  reasoning, usage and credits map back the way the client shows them.

China desktop configuration

```text
clientId      e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb
web / openapi / api   https://gateway.qwenwork.cn
redirect_uri  qwenwork-cn://
device flow   /device/selectAccounts -> /api/v1/deviceToken/poll
refresh       /api/v1/deviceToken/refresh   (target: "c")
chat          /algo/api/v2/service/pro/sse/agent_chat_generation
models        the "qwork" scene
```

International desktop configuration (Windows 2.0.1):

```text
clientId      cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a
web / openapi / api   https://gateway.qwenwork.ai
redirect_uri  qwenwork://
device flow   /device/selectAccounts -> /api/v1/deviceToken/poll
refresh       /api/v1/deviceToken/refresh   (target: "c", client_id, redirect_uri)
tier models   /algo/api/v2/model/list?Encode=1   ("qwork" scene)
tier chat     /algo/api/v2/service/pro/sse/agent_chat_generation
designated models   /api/desktop/chat-modes
model session       /api/desktop-sessions
inference     session-returned base_url + /v1/chat/completions or /v1/messages
```

Login, refresh, account, catalogue, session creation and tier chat use the
International gateway. Designated model inference uses the separate address
returned by the session service (`https://api1.qwenwork.ai` during verification);
it is not hard-coded.

Defaults are in `defaults.json`, with International settings under `intl`.
Override `CLIENT_ID`, `WEB`, `OPENAPI`, `API`, `RSA_PUBLIC_KEY` or `COSY_VERSION`
using `QWENWORK_*` for China and `QWENWORK_INTL_*` for International. For example,
`QWENWORK_INTL_OPENAPI` affects only International. Address overrides must be
HTTPS origins without paths, query strings or embedded credentials.

International also includes enabled designated models from `/api/desktop/chat-modes`,
including `qwenwork-intl/qwen4-max` and `qwenwork-intl/qwen3.8-max` when available,
alongside the account's original tiers. Entries must be enabled, marked `frontier`
and declare a supported protocol. These models use `/api/desktop-sessions` and the inference address and
short-lived credentials returned by that service. Credentials stay in memory, are
isolated by account, and renew before expiry. The catalogue selects Chat Completions
or Messages; Messages responses, reasoning, tools, usage and streaming events are
converted to the host's Chat Completions format. During verification, Qwen3.8-Max
used Chat Completions and Qwen4-Max used Messages. Names, context sizes and credit
multipliers come from the account's catalogue; designated models can consume credits.

## Usage

Magpie shows the account's credits beside the provider. Each quota check requests
`/api/v1/adapter/user/account-context?include=user,plan,quota` from the corresponding
regional gateway using that account's access token:

| Shown | From |
|---|---|
| plan name | `plan.name` |
| reset time | `plan.next_refresh_date`, else `plan.next_due_date` |
| credits used | `quota.used / quota.total`, as a percentage and `used / total credits` |

A refused read (401/403) marks the sign-in lapsed; any other error is reported
without exposing the upstream response body. See `qwenworkUsage()` in `index.mjs`.
Use `magpie quota qwenwork` or `magpie quota qwenwork-intl`; an example display is:

```text
qwenwork · Your Plan · until Nov 1 · you@example.com  subscription  Credits 1% (17.94 / 2000 credits)
```

## Notes

- The host-facing interface serves Chat Completions. Messages models do not
  support structured `response_format`; structured tool calls are supported.
- A designated model's HTTP 403 is reported as a model access failure and does
  not mark the account's sign-in expired. Failed inference requests are not
  automatically replayed.
- The provider's icon is the QwenWork app icon, used to identify the product.
- MIT.

## Verification

Run the offline checks without signing in:

```sh
npm run check
```

The checks cover both exports loading together, region-specific login links,
account and refresh isolation, quota, existing China behavior, designated model
discovery and routing, session renewal, structured tools, fragmented streams,
cancellation and access errors.

For a live International smoke test, open the printed authorization URL and
complete sign-in. Credentials remain in that process. Each run checks the
catalogue, credits, chat, streaming and a structured tool call, using real credits:

```sh
node live-device.mjs qwen4-max
node live-device.mjs qwen3.8-max
```

Omit the model argument to choose `flash` when present, otherwise the first model
returned by the account. `live-e2e.sh` is the existing China gateway check; it
requires a configured gateway and the models referenced in that script.

On 2026-12-03, live International verification passed device authorization,
catalogue and quota reads, and normal and streamed chat and tool calls for
Qwen4-Max and Qwen3.8-Max, including tool-result continuation through Magpie.
The tested account returned 11 models, including the original three tiers;
availability varies by account and the other designated models were not
individually verified.

## Files

- `index.mjs` — the provider: configuration, device sign-in, usage.
- `qwenwork-desktop.mjs` — international designated models, sessions and protocol conversion.
- `vendor/qoder.mjs` — the adapter shared with the Qoder plugin: sign-in, the
  agent_chat_generation codec, tool-call lifting, usage.
- `defaults.json` — verified desktop configuration.
- `icon.png` — the provider's picture, the QwenWork app icon.
- `check.mjs` — the offline check runner and existing China regression checks.
- `check-regions.mjs` — host loading, regional configuration and account isolation.
- `check-desktop.mjs` — designated model routing, sessions and protocol checks.
- `live-device.mjs` — International device authorization and live smoke checks.
- `live-e2e.sh` — the existing China gateway checks.
