# ADR：Marketplace 发布者、公共索引与企业私有市场（V12 D1 / D2 / D4）

- **状态**：Proposed
- **日期**：2026-12-01
- **基线**：`a5ecab562`

## 当前实现（实测）

| 项 | 现状 | 位置 |
|---|---|---|
| 包安装记录 | `CapabilityInstall`（`kind`、`source`、`version`、`digest`、`spaceId`） | `schema.prisma:2169-2189` |
| 插件提交 | `PluginSubmission`（`email/name/website/source/status`），`source` 规范化为 `gitUrl@ref#subdir` | `schema.prisma:609-635`、`plugin-submissions.ts:103-133` |
| 安装校验 | 比对 `plugin.digest`，不一致拒绝 | `plugin-installs.ts:53-71` |
| 公共索引 | 外部索引仅作发现入口，明确不是安装授权 | `plugin-marketplace.ts:49-120` |
| 服务端包 | `AgentSkill` 可装载、可跨 Space 复用 | `schema.prisma:2047-2065` |
| Publisher | **不存在** | — |
| 企业市场策略 | **不存在** | — |

## D1 Publisher 发布者实体

Publisher 是发布身份与责任主体，不等同于 Bot，也不能用 `User ID` 代表全部发布者。

新增 `Publisher`：`id`、`publisherType`（`PERSONAL`/`ORGANIZATION`/`OFFICIAL`）、`ownerUserId?`、`ownerSpaceId?`、`displayName`、`slug`、`verificationStatus`、`status`、时间戳。

新增 `PublisherMember`：`publisherId`、`userId`、`role`（`OWNER`/`MAINTAINER`/`PUBLISHER`/`REVIEWER`）。

规则：发布者必须有可验证归属；企业发布校验 Space 权限；成员离职不删除已发布包；转移需明确所有权流程；`OFFICIAL` 不能由普通用户创建；发布与撤回审计。

## D2 公共索引

索引只负责发现，不负责授权与执行，且**与安装包存储分离**。

索引字段：`packageId`、`packageType`、`publisherId`、`name`、`description`、`categories`、`tags`、`latestApprovedVersion`、`visibility`、`securityStatus`、时间戳。

可见性四态：`PUBLIC`、`UNLISTED`、`PRIVATE`、`WORKSPACE`。

安全规则：搜索结果不代表安装授权；安装时重新检查发布状态；私有包不出现在公共结果；已撤回版本不再作为最新推荐；详情页不暴露内部资源 ID 或凭据；下载地址需授权与有效期。

## D4 企业私有市场

```
Space → Private Marketplace → { 内部包 / 已批准公共包 / 受限包 }
      → Install Policy → 现有 CapabilityInstall
      → 现有 Permission / Tool Policy
```

不建立独立安装执行引擎。策略支持：企业私有包、批准/禁止的公共包、指定版本、指定角色可安装。

规则：私有包仅在所属 Space 内可发现；企业禁止列表优先于公共推荐；安装审批不绕过运行时授权；已安装包被撤回后重新检查运行策略；企业管理员不能读取员工个人记忆。

## 数据模型 / 迁移

新增 `Publisher`、`PublisherMember`、`MarketplacePackage`、`MarketplacePackageVersion`、`MarketplaceEnterprisePolicy`；全部 additive，含 `spaceId`/`organizationId` 并注册 RLS。`PluginSubmission` 不回填。

## 测试

`rule` 非授权成员不能修改企业包；`rule` 私有包不出现在其他 Space 搜索结果（负向）；`rule` 企业禁止列表阻止安装（负向）；`rule` 已下架包不能安装；`rule` 发布者转移有审计；`rule` 安装后仍执行当前 Tool Policy。

## 阻塞关系

阻塞 V12 Task 2/4/7/9。
