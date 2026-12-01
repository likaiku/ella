# ADR：Marketplace 静态安全扫描与版本签名（V12 D3 / D5）

- **状态**：Proposed
- **日期**：2026-12-01
- **基线**：`a5ecab562`

## 当前实现（实测）

- 结构校验：插件解析拒绝 `stdio`、未知 transport、未知字段与凭据字段（`plugin-connectors.ts:641-708`）。
- 完整性：安装前比对 `digest`（`plugin-installs.ts:53-71`）。
- **不存在**：静态扫描、漏洞扫描、签名与签名验证、扫描结果模型。

## D3 静态安全扫描

扫描对象：Agent 配置、Skill 包、Plugin 包、MCP 配置、依赖清单、脚本与可执行文件。

流程：文件类型校验 → 归档解包沙箱 → Manifest 校验 → Secret 检测 → 依赖分析 → 静态代码分析 → 权限声明一致性 → 安全报告 → 人工复核 → 通过/拒绝。

扫描维度：归档安全、恶意脚本特征、Secret/Token/私钥泄露、已知漏洞依赖、声明权限与实际行为差异、网络访问与外部命令、动态代码加载、安装钩子、MCP 配置风险、依赖供应链风险。

结果取值：`PASSED`、`WARNING`、`BLOCKED`、`NEEDS_REVIEW`、`UNKNOWN`。**`UNKNOWN` 不等于安全**，未扫描版本不得默认发布为安全。

边界：静态扫描不能证明代码安全。扫描通过不代表运行时可信；安装时仍检查权限，执行时仍检查 Tool Policy；包作者不能自行声明低风险来覆盖实际风险；扫描报告必须绑定具体版本 Digest。

扫描器属可选依赖，必须动态 `import()`，缺失时显式标「未扫描」而非「通过」。

## D5 版本签名与 Digest

```
Package Source → Canonical Package → SHA-256 Digest → Publisher Signature
→ Registry → Download → Digest Verification → Signature Verification → Install
```

每个 Release 绑定：`packageId`、`version`、`digestAlgorithm`、`packageDigest`、`signatureAlgorithm`、`signature`、`signingKeyId`、`signedAt`、`manifestDigest`、`dependencyDigest`。

规则：发布后版本内容不可变；同版本不能覆盖不同内容；下载后校验 Digest，安装前验证签名；签名密钥轮换与撤销有完整机制；撤销后历史版本重新评估；**固定字符串版本号不得当 Digest**；不信任包内自带 Digest 作为唯一依据。

签名内容 = 规范化 Manifest + 包 Digest；签名私钥不存普通数据库字段或客户端配置，走现有 Secret 体系。

## 数据模型 / 迁移

`MarketplacePackageVersion` 增加 `contentDigest`、`manifestDigest`、`dependencyDigest`、`signature`、`signatureAlgorithm`、`signingKeyId`、`signedAt`；`MarketplaceReview` 增加 `scanStatus`、`findings`（脱敏）。全部 additive。

## 测试

`rule` 恶意归档被拒；`rule` 篡改内容后 Digest 与签名均失败；`rule` 非授权密钥签名被拒；`rule` 同版本不同内容被拒（负向）；`rule` 扫描器缺失时结果为 UNKNOWN 而非 PASSED（负向）；`rule` 扫描报告与版本 Digest 绑定；`rule` 运行时仍执行现有权限检查。

## 阻塞关系

阻塞 V12 Task 3/6/8；安全扫描与签名必须先于公共市场正式开放。
