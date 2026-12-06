# 插件开发规范

本文是 Ella 插件的开发与接入规范。英文的逐步教程见 [build-a-plugin.md](build-a-plugin.md)；本文补充后台管理、第一方插件接入和必须遵守的边界。

## 1. 插件是什么

插件是**两个 JSON 清单加若干 Markdown 组件**，不是服务器代码：

```text
my-plugin/
├── plugin.json          # 必需
├── mcp.json             # 可选：声明远程 MCP 服务
├── skills/<name>/SKILL.md
├── commands/<name>.md   # 可选，安装后成为 /name 技能
└── agents/<name>.md     # 可选，安装后成为可调用的子代理技能
```

Ella 只读取这些文件，**从不执行插件仓库里的代码**。插件的能力来自它声明的远程 MCP 服务和技能文本。

## 2. 硬性边界

- 来源必须是可以公开访问的 GitHub 仓库或仓库内目录。私有仓库、本地目录、`localhost`、内网地址都不支持。
- MCP 端点必须是公网 HTTPS，支持 `streamable-http` 与 `sse`。
- 插件文件内不得出现任何密钥、令牌、带凭据的 URL 或 `${VAR}` 占位符。占位符会被拒绝，不会展开。
- 不支持编辑器 hooks、rules、automations、本地 MCP 执行、技能脚本或二进制、符号链接和子模块。
- 限制：最多抓取 200 个组件文件，单文件 100,000 字节，总量 4,000,000 字节；每个技能最多 40 个引用文件、合计 400,000 字节。

## 3. plugin.json

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
  "name": "my-plugin",
  "version": "1.0.0",
  "description": "用一句话说明这个插件让人做什么。",
  "author": { "name": "Your Team", "url": "https://example.com" },
  "homepage": "https://example.com/my-plugin",
  "repository": "https://github.com/example/my-plugin",
  "license": "MIT",
  "permissionNote": "Reads the notes the signed-in person can already open.",
  "keywords": ["notes", "search"]
}
```

- `permissionNote` 只出现在安装前的说明里。它不授予工具、数据或连接。写成 `permissions` 对象不会被当成授权，安装时会忽略。

- `$schema` 与 `name` 必需；同一插件目录内的 `mcp.json` 必须使用相同的 schema 版本。
- `name` 规则：1–64 个字符，只能用小写字母、数字、点、连字符，首尾必须是字母或数字，不能包含 `--` 或 `..`。
- `version` 只是元数据；**升级版本号不会更新已安装的插件**。
- 组件位置固定为 `skills/`、`commands/`、`agents/` 和根目录清单，清单字段不能改路径。
- 兼容 Agent Plugins 1.0.0、旧版 `.cursor-plugin/plugin.json` 与 `.grok-plugin/plugin.json`；新插件请直接用 1.1.0。

只有技能、没有工具的插件可以省略 `mcp.json`，但至少要有一个 `skills/<name>/SKILL.md`。

## 4. mcp.json

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.1.0/mcp.schema.json",
  "mcpServers": {
    "docs": {
      "type": "streamable-http",
      "url": "https://mcp.example.com/mcp",
      "headers": { "X-Docs-Collection": "public" }
    }
  }
}
```

- 每个命名服务器会成为一个独立连接；建议按用途命名，而不是按公司名。
- `headers` 只能用于非敏感配置。密钥、令牌一律不要写进清单或 URL。
- 认证方式：
  - OAuth：用户安装后在 Integrations 点 **Sign in**，Ella 自动发现 OAuth；插件文件里不声明 OAuth 字段。
  - API key / Bearer：用户在 **Integrations → + → Manage MCP servers** 的 **Advanced** 中填写。
  - 公开工具：无需认证即可使用。
- 在 README 里写清认证前提和可用的工具，不要把凭据写进 README。

## 5. 技能、命令与子代理

`skills/search-docs/SKILL.md`：

```markdown
---
name: search-docs
description: Search the connected documentation server. Use when the user asks how a documented feature works or wants a source for an answer.
---

1. Use the server's search tool for the user's topic.
2. Read the results before answering and link the sources the server returned.
3. If the server needs authentication, ask the user to connect it in Integrations.
```

- YAML frontmatter 必须有非空的 `name`（≤80 字符）和 `description`（≤2000 字符）。
- 技能名不能互相重复，也不能与 Ella 内置技能重名；重名时该技能会被跳过。
- 技能内容写“何时用、怎么用、失败怎么办”，不要复述界面。
- `commands/<name>.md` 变成 `/name` 技能，`$ARGUMENTS` 是命令后的文本。
- `agents/<name>.md` 使用同样的 frontmatter，安装后告知机器人调用 `run_subagent`。
- 技能旁的说明文档可以随技能一起安装；脚本、二进制和链接文件不会安装。

## 6. 安装与更新

1. 把插件文件推送到公开 GitHub 仓库（或仓库内一个文件夹）。
2. 在 Ella 打开 **Integrations → + → From GitHub**，粘贴仓库 URL 并 **Preview**。
3. 检查预览里的服务器、技能和被跳过的部分，再 **Connect** 或 **Add skills**。
4. 安装会固定到当时的 commit。之后仓库有新提交不会自动更新；需要先移除已安装插件，再从新来源安装。

## 7. 在后台添加第一方插件

部署管理员可以在后台把本部署维护的插件直接列进市场，不需要走公开投稿：

1. 用管理员账号打开 `/admin`。
2. 在 **Your plugins** 填显示名与 GitHub 来源（可带 `#子目录`，例如 `https://github.com/example/plugins#notes`），可选填描述、分类、Logo 与主页。
3. 保存后，所有人在 Integrations 里看到它；关闭 **Enabled** 会立即从市场隐藏，但已安装的插件继续工作。
4. 来源仍必须是公开 GitHub 仓库。Ella 只登记地址，不在保存时抓取仓库内容；第一次预览安装时才会解析组件。

第一方插件和外部插件使用完全相同的清单规则和安装流程。仓库里的示例见 [examples/plugins/mcp-server](../examples/plugins/mcp-server/README.md) 与 [examples/plugins/hello-world](../examples/plugins/hello-world/README.md)。

## 8. 后台管理

入口：`/admin`。只有 `ELLA_ADMIN_EMAILS` 中列出的、邮箱已验证的账号可见；其他账号访问会回到 `/app`。

| 页面             | 能做什么                                                                        |
| ---------------- | ------------------------------------------------------------------------------- |
| `/admin`         | 查看待审/已通过数量；开关公开插件市场与 GitHub 安装；添加、启停、删除本部署插件 |
| `/admin/plugins` | 审核插件投稿：通过、拒绝并写明原因；通过时会实际预览并固定到具体 commit         |
| `/admin/access`  | 仅在部署启用模型额度时出现：按邮箱发放模型额度或免费 Bring-your-own-key 月份    |

两个开关的语义：

- **Show public plugin catalog**：关闭后，公共注册表和已通过投稿不再出现在 Integrations；本部署插件仍然显示。适合只允许内部插件的部署。
- **Allow plugins from GitHub**：关闭后，预览和安装插件都会被服务端拒绝；已安装插件不受影响。适合完全由管理员预先配置插件的部署。

这两项是部署级设置，保存在 `deployment_settings` 表，重启后仍生效。它们不改变服务器环境变量、模型配置、注册策略或安全日志——这些仍由运维通过环境变量和部署工具管理。

开启管理员：

1. 正常注册并完成邮箱验证。
2. 在 `.env` 中加入 `ELLA_ADMIN_EMAILS=you@example.com`（多个用逗号分隔）。
3. 重启 API。
4. 打开 `/admin`；如果仍被重定向，确认邮箱大小写与已验证状态。

## 9. 投稿审核

- 投稿入口：`https://ella.com/plugins/submit/`，也在 Integrations 中链接。
- 审核会检查预览结果与远程端点安全性；至少需要一个技能或 MCP 服务器；不支持或只安装一部分的插件会被拒绝。
- 通过记录的是**审核时的确切 commit**。后续推送不会自动更新上架内容；请重新预览、测试并再次投稿。
- 审核结果通过邮件发送给投稿邮箱；拒绝原因会一并发送。

## 10. 测试与安全检查清单

提交前至少完成：

- [ ] Preview 没有意外的 skipped 部分。
- [ ] 用一个真实机器人调用真实工具，确认返回有用结果。
- [ ] 需要认证时，确认 OAuth 或 API key 流程可以完成。
- [ ] 清单、README、示例里没有任何真实凭据或个人数据。
- [ ] 所有 MCP 地址都是公网 HTTPS；没有 localhost、内网 IP 或自定义端口。
- [ ] 技能描述能让机器人在正确时机触发，且不依赖未安装的文件。
- [ ] 仓库大小、文件数量和单文件大小在上限内。
- [ ] 改动过来源后重新预览；确认安装固定到预期 commit。

## 11. 本仓库代码约定

在 Ella 仓库内改插件相关代码时，遵循 [AGENTS.md](../AGENTS.md)：

- 共享契约放 `packages/contracts`，纯逻辑放 `packages/core`，外部服务翻译只放 `packages/adapters`；供应商名称不得出现在共享契约、设置、数据库、路由和 UI 文案里。
- 前后端通过 oRPC 契约通信；后端负责鉴权、校验、编排和重试，前端只表达意图和渲染状态。
- 新增数据库字段必须是可回滚的增量迁移；删除字段用 `-- deferred` 迁移，并保证上一个发布版本仍可运行。
- UI 颜色只用语义 token，优先复用 `@ella/ui-web` 组件；文案写在代码里，不在功能 PR 中改翻译目录。
- 格式化只用 Biome（`pnpm format` 或 `pnpm exec biome check --write <files>`），不要运行 Prettier。
- 测试默认离线、确定；不要为单个界面新增全局测试开关或假服务。
- 安全相关改动（认证、密钥、沙箱、外部集成）按安全敏感代码对待，并补充可证伪的测试。

## 12. 常见问题

| 现象                   | 处理                                                           |
| ---------------------- | -------------------------------------------------------------- |
| Preview 显示 skipped   | 删除不支持的目录、文件、符号链接或脚本后再试                   |
| 安装后工具调用没有结果 | 确认服务器端点、认证和工具名；技能里使用的工具名要与服务器一致 |
| “From GitHub” 不可见   | 部署关闭了 **Allow plugins from GitHub**                       |
| 市场里没有公共插件     | 部署关闭了 **Show public plugin catalog**，或注册源不可达      |
| 改代码后已安装版本没变 | 安装固定在 commit；移除后重新安装                              |
| `/admin` 又跳回 `/app` | 账号不在 `ELLA_ADMIN_EMAILS`，或邮箱未验证                     |
