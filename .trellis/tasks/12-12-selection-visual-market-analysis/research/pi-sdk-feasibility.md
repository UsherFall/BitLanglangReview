# Pi SDK 可行性核查

## 核查对象

本机安装：`C:\Users\Fuzz\.pi\agent\install\releases\1.9.0\node_modules\@earendil-works\pi-coding-agent`。

核查资料：`package.json`、`docs/sdk.md`、`docs/cli-integration.md`、`docs/extensions.md`、`examples/sdk/`、`dist/core/sdk.d.ts`、`dist/core/agent-session.d.ts`，以及 `pi-agent-core` 的 `AgentToolResult` 类型。

## 已确认能力

- 包名 `@earendil-works/pi-coding-agent`，本机版本 1.9.0，MIT，ESM，Node.js `>=22.19.0`。本机 Node.js `v26.15.0` 满足要求；当前项目尚未声明该依赖。
- `createAgentSession()` 在 Node.js/Bun 进程内创建会话；`session.prompt()` 运行 Agent，`session.subscribe()` 订阅进度，`session.dispose()` 释放资源。
- `CreateAgentSessionOptions` 支持 `modelRuntime`、`model`、`thinkingLevel`、`resourceLoader`、`sessionManager`、`settingsManager`、`tools`、`excludeTools`、`noTools` 和 `customTools`。
- 自定义工具可以通过 `customTools` / `defineTool` 直接注册，不必先做独立 MCP Server。参数使用 TypeBox/JSON Schema。
- `AgentToolResult.content` 的类型为 `(TextContent | ImageContent)[]`，图片块为 `{ type: 'image', data: base64, mimeType: 'image/png' }`；因此取图工具可以把 PNG 直接返回给视觉模型。
- `session.prompt(text, { images })` 也支持初始图片输入；本任务主要使用工具结果图片。
- 自定义结束工具可返回 `details` 和 `terminate: true`。`save_market_analysis` 可校验并保存结构化载荷，避免依赖模型最终文本是合法 JSON。
- `ModelRuntime` 可使用默认 Pi auth/models，也可指定应用独立路径或通过环境变量设置运行时 key。实际使用的 provider/model 必须显式记录，并确认支持 image input。
- SDK 事件包含 `message_update`、`tool_execution_start/end`、`agent_end`、`agent_settled`，足够映射到任务进度。
- 若不使用进程内 SDK，还有 print/JSON/RPC；本任务是 TypeScript 项目，优先 SDK，不需要先引入进程边界。

## 隔离要求

无参数 `createAgentSession()` 是编程 Agent 默认行为：可能启用 `read/bash/edit/write`，并发现用户/项目扩展、技能、上下文文件。产品内运行不能这样直接使用。

设计必须：

1. 提供无资源发现的 ResourceLoader 和专用行情系统提示词；
2. 用 `tools` 白名单只启用 `get_kline_chart` 与 `save_market_analysis`；
3. 不注册 shell、文件读写、MCP 或其他编程工具；
4. 每个品种创建独立 in-memory session，在 finally 中 `dispose()`；
5. 模型密钥只在服务端 ModelRuntime 中使用，不进入 API 响应、数据库载荷或前端；
6. 用结构化保存工具结束，而不是正则解析自由文本。

## 尚需实现阶段技术验证

- 在当前 Windows + Node.js 26 环境下安装并 import 本机同版本依赖，创建隔离 session。
- 用一个真实视觉模型完成一次最小调用，确认图片块确实进入模型输入，而不只是生成了图片文件。
- 验证工具白名单、`terminate`、取消/超时和 dispose 的行为。
- 验证 Pi 对图片的压缩/缩放后仍保留裸 K 的可读性；保存服务端原图用于审计。

真实模型验证需要可用视觉模型配置；没有凭据时不能把 mocked 测试当作 AC5 已完成。
