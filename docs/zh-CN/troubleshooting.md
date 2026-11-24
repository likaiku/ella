# 故障排查

[English](../troubleshooting.md) | 简体中文

当错误提示中出现 **排查** 时，点击该链接查看原因和恢复步骤。如果你不负责运行服务器，请把本指南转给服务器管理员。

## 向 AI 助手求助

你可以把本页、错误代码和应用版本交给 AI 助手，让它帮你把说明应用到自己的环境。复制下面的提示词并填写占位内容：

```text
Help me troubleshoot Ella using this guide:
https://ella.com/docs/troubleshooting/

Error code: <code from the relevant section below>
App version: <version>
Installation method: <published Docker images, source, or other>
What I was doing: <action that failed>

Read the relevant section before recommending changes. Ask for any missing details.
Explain what each change does and how to verify it. Do not request passwords, API keys,
access tokens, cookies, or an entire .env file. Ask only for the specific non-secret
settings needed. Do not disable authentication or URL validation to bypass the error.
```

运行前先检查建议的命令。如果指南没有解决错误，请带上错误代码、版本、安装方式和复现步骤反馈问题。提交前请先移除密钥和个人信息。

## MCP OAuth 重定向不匹配

**代码：** `MCP_OAUTH_REDIRECT_MISMATCH`

**消息：**“登录地址与该服务器的配置不匹配。”旧版本会显示“MCP OAuth redirect URI is not allowed”。

应用会使用浏览器中的地址来构造登录回调。API 只允许通过 `WEB_ORIGIN` 配置的回调地址。出现此错误说明两者不一致；它发生在外部服务的登录流程开始之前。

1. 从浏览器地址栏复制源地址：协议、主机名和端口，不要包含路径。例如 `https://app.example.com` 或 `http://127.0.0.1:5173`。
2. 检查 API 实际生效的 `WEB_ORIGIN`。如果它就是你期望的公开地址，请改用该地址打开 Ella。`localhost` 和 `127.0.0.1` 在这个检查里并不相同，HTTP 与 HTTPS、不同端口也一样。
3. 如果配置有误，把 `WEB_ORIGIN` 设置为大家实际使用的地址。公开部署时，使用它的 HTTPS 源地址，并按[自托管指南](./self-host.md)的说明对齐 `BETTER_AUTH_URL` 和 `API_URL`。本地源码开发时，`API_URL` 仍可指向单独的 API 监听地址。
4. 使用更新后的环境变量重启 API。使用 Docker Compose 时，用安装时的同一组 Compose 文件和 env 文件重新创建 API 服务；只重启现有容器不会更新其环境变量。
5. 打开选定的地址并重新连接集成。登录现在应该可以通过此错误。

如果你自己注册了 OAuth 客户端，它允许的重定向 URI 也必须与 `<WEB_ORIGIN>/mcp/oauth/callback` 一致。这是外部服务单独执行的检查；见 [MCP 服务器](./self-host-integrations.md#mcp-servers)。
