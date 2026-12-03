# opencode-qwenwork-auth — 千问办公（QwenWork）接入 magpie / OpenCode

[English](README.md)

![Platform](https://img.shields.io/badge/platform-macOS-blue) ![Platform](https://img.shields.io/badge/platform-Windows-blue)

在 magpie / OpenCode 中使用国内版和国际版千问办公订阅。安装一个插件，即可分别登录
两个账号并同时使用。档位模型通过千问办公的 agent 端点调用；国际版还会读取桌面端
目录中的已启用「指定模型」，支持普通对话、流式输出和结构化工具调用。

> 非官方插件。未经 magpie 审阅，安装前请先看代码。
> 国内版已在 macOS 上对着千问办公 1.2.5 桌面版跑通端到端。
> 国际版采用 Windows QwenWork 2.0.1 的配置，已于 2026-12-03 完成真实账号和 Magpie 网关验证，具体范围见[验证](#验证)。

| Provider id | 服务 | 模型 |
|---|---|---|
| `qwenwork` | 千问办公（`gateway.qwenwork.cn`） | 账号自己的 `qwork` 目录 |
| `qwenwork-intl` | 千问办公国际版（`gateway.qwenwork.ai`） | 账号的档位模型及已启用的指定模型，包括账号可用时的 Qwen4-Max、Qwen3.8-Max |

同一个入口导出 `QwenWorkAuthPlugin` 和 `QwenWorkIntlAuthPlugin`，登录凭据、令牌刷新
和模型目录按 provider 隔离。国内版用户继续使用 `qwenwork`，无需重新登录或修改已有模型配置。

## 安装

要求 Node.js 20 或更新版本，插件本身没有额外运行时依赖。从本仓库安装后，可按需登录一个或两个版本：

```sh
magpie plugin add github:caiguanlin/magpie-plugin-qwenwork
magpie plugin login qwenwork          # 国内版
magpie plugin login qwenwork-intl     # 国际版
```

上面的 `github:` 地址对应本仓库的代码。`magpie plugin add` 也支持 npm 包和本地目录。

分别读取或刷新账号返回的模型目录、查询积分：

| 操作 | 国内版 | 国际版 |
|---|---|---|
| 登录 | `magpie plugin login qwenwork` | `magpie plugin login qwenwork-intl` |
| 刷新模型目录 | `magpie provider models qwenwork` | `magpie provider models qwenwork-intl` |
| 查询积分 | `magpie quota qwenwork` | `magpie quota qwenwork-intl` |
| 模型标识 | `qwenwork/<模型>` | `qwenwork-intl/<模型>` |

从目录中选择实际返回的模型 ID。例如，国际版账号包含以下模型时可以运行：

```sh
magpie claude qwenwork-intl/qwen4-max
magpie claude qwenwork-intl/qwen3.8-max
```

如果 Magpie 之前只显示标准、高级、旗舰档位，更新插件后运行
`magpie provider models qwenwork-intl`，再刷新模型选择界面即可。
指定模型复用已有国际版登录态，无需重新登录。

- **之前是从本地目录装的？** 加上 `github:` spec、再删掉本地目录那条，让 magpie
  改为跟踪仓库：
  ```sh
  magpie plugin add github:caiguanlin/magpie-plugin-qwenwork
  magpie plugin rm /path/to/your/local/magpie-plugin-qwenwork
  ```
  登录态会保留。

如果已有其他插件提供 `qwenwork`（例如 Qoder），同一 provider 只保留一个实现。
本地部署时，可在 `index.mjs` 旁创建仅导出国际版的入口文件，再将插件加载器指向这个入口：

```js
export { QwenWorkIntlAuthPlugin } from './index.mjs'
```

## 工作原理

登录使用与千问办公桌面端相同的 PKCE 设备流，随后用自带的 refresh token 持续续期
access token。账号按名称显示，取不到时回退到 id。

标准、高级、旗舰档位的对话会被改写成千问办公自己的 `agent_chat_generation` 请求 —— 与桌面端引擎、
Qoder 客户端说的是同一种请求：

- 宿主 agent 的**工具随请求下发**，OpenCode 会话在 `qwenwork` 模型上保留完整的
  工具循环（read、edit、bash…）。
- **工具调用以结构化形式返回**：要么是网关原生的 `tool_calls`，要么从内联的
  `<tool_call>` 文本里提取 —— 绝不会以标记形式混进回答。
- 宿主的 system 消息置于一段简短的 QwenWork 前导之下原样保留；reasoning、
  usage 与积分按客户端的展示方式映射回来。

以下为国内版桌面端配置。

```text
clientId      e883ade2-e6e3-4d6d-adf7-f92ceff5fdcb
web / openapi / api   https://gateway.qwenwork.cn
redirect_uri  qwenwork-cn://
设备流        /device/selectAccounts -> /api/v1/deviceToken/poll
刷新          /api/v1/deviceToken/refresh   (target: "c")
对话          /algo/api/v2/service/pro/sse/agent_chat_generation
模型          "qwork" scene
```

以下为 Windows 国际版 2.0.1 的配置：

```text
clientId      cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a
web / openapi / api   https://gateway.qwenwork.ai
redirect_uri  qwenwork://
设备流        /device/selectAccounts -> /api/v1/deviceToken/poll
刷新          /api/v1/deviceToken/refresh   (target: "c", client_id, redirect_uri)
档位目录      /algo/api/v2/model/list?Encode=1   ("qwork" scene)
档位对话      /algo/api/v2/service/pro/sse/agent_chat_generation
指定模型目录  /api/desktop/chat-modes
模型会话      /api/desktop-sessions
模型推理      会话返回的 base_url + /v1/chat/completions 或 /v1/messages
```

登录、刷新、账号、目录、模型会话创建和档位对话使用国际版网关。
指定模型使用会话服务返回的独立推理地址，实测为 `https://api1.qwenwork.ai`，代码不写死该地址。

默认配置位于 `defaults.json`，国际版在 `intl` 节点下。国内版使用 `QWENWORK_*`，
国际版使用 `QWENWORK_INTL_*`，可分别覆盖 `CLIENT_ID`、`WEB`、`OPENAPI`、`API`、
`RSA_PUBLIC_KEY` 和 `COSY_VERSION`。例如，`QWENWORK_INTL_OPENAPI` 只影响国际版。
地址必须使用 HTTPS，且不含路径、查询参数或内嵌凭据。

国际版还合并桌面端 `/api/desktop/chat-modes` 返回的已启用「指定模型」，包括
账号可用时的 `qwenwork-intl/qwen4-max` 和 `qwenwork-intl/qwen3.8-max`，并保留账号原有档位。
指定模型条目必须已启用、标记为 `frontier`，且声明了插件支持的协议。
指定模型通过 `/api/desktop-sessions` 创建模型会话，使用服务端返回的地址和短期凭据调用；
凭据只保存在内存，按账号隔离并在到期前更新。插件按目录中的协议选择 Chat Completions
或 Messages，并将 Messages 的文本、思考、工具调用、用量和流式事件转换为宿主的格式。
实测中，Qwen3.8-Max 使用 Chat Completions，Qwen4-Max 使用 Messages。
模型名称、上下文和积分倍率均来自账号实际目录，指定模型也可能消耗积分。

## 用量

magpie 会在 provider 旁边显示账号的积分。每次查询用量时，插件会使用对应账号的
access token，向该地区网关请求 `/api/v1/adapter/user/account-context?include=user,plan,quota`：

| 显示项 | 来源 |
|---|---|
| 计划名 | `plan.name` |
| 重置时间 | `plan.next_refresh_date`，没有则用 `plan.next_due_date` |
| 已用积分 | `quota.used / quota.total`，显示为百分比与 `已用 / 总量 credits` |

读取被拒（401/403）会标记登录失效；其他错误不会回传上游响应正文。实现见 `index.mjs`
里的 `qwenworkUsage()`。运行 `magpie quota qwenwork` 或 `magpie quota qwenwork-intl`，显示示例：

```text
qwenwork · Your Plan · until Nov 1 · you@example.com  subscription  Credits 1% (17.94 / 2000 credits)
```

## 说明

- 面向宿主提供 Chat Completions 接口。使用 Messages 协议的模型暂不支持结构化
  `response_format`，支持结构化工具调用。
- 指定模型返回 HTTP 403 时，报告模型访问被拒，不会将账号标记为登录失效。
  推理请求失败后不会自动重放。
- provider 图标用的是千问办公的应用图标，用于标识该产品。
- MIT。

## 验证

无需登录即可运行离线检查：

```sh
npm run check
```

检查覆盖同一入口加载两个 provider、各地区登录链接、账号和刷新隔离、积分查询、国内版
现有行为、指定模型目录及路由、会话续期、结构化工具、分片流、取消请求和访问错误。

国际版在线检查会输出授权链接，打开链接完成登录即可。凭据仅保留在当前进程。
每次运行会验证模型目录、积分、普通对话、流式输出和一次结构化工具调用，会消耗真实积分：

```sh
node live-device.mjs qwen4-max
node live-device.mjs qwen3.8-max
```

不传模型参数时，优先选择目录中的 `flash`，没有则选择账号返回的第一个模型。
`live-e2e.sh` 保留原有国内版网关检查，运行前需要配置网关并确认脚本中的模型可用。

2026-12-03 的国际版实测通过了浏览器设备授权、模型目录和积分查询，以及 Qwen4-Max、
Qwen3.8-Max 的普通及流式对话、普通及流式工具调用和经 Magpie 回传工具结果后的续答。
当时账号返回 11 个模型，其中包含原有三个档位；实际可用模型随账号而异，其他指定模型
尚未逐个实测。

## 文件

- `index.mjs` — provider：配置、设备登录、用量。
- `qwenwork-desktop.mjs` — 国际版指定模型目录、模型会话和协议转换。
- `vendor/qoder.mjs` — 与 Qoder 插件共用的适配层：登录、agent_chat_generation
  编解码、工具调用提取、用量。
- `defaults.json` — 已核实的桌面端配置。
- `icon.png` — provider 图标，即千问办公应用图标。
- `check.mjs` — 离线检查入口和国内版回归检查。
- `check-regions.mjs` — 宿主加载、地区配置及账号隔离检查。
- `check-desktop.mjs` — 指定模型路由、模型会话及协议检查。
- `live-device.mjs` — 国际版设备授权及在线基础检查。
- `live-e2e.sh` — 原有国内版网关检查。
