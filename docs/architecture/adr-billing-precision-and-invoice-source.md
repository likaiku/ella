# ADR：金额精度与发票来源（V11 D3 / D5）

- **状态**：Proposed
- **日期**：2026-12-01
- **基线**：`a5ecab562`

## D3 金额精度与历史数据迁移

### 当前实现（实测，含真实问题）

| 字段 | 类型 | 判定 |
|---|---|---|
| `BillingAuditEvent.amountMicros` | `BigInt` | 正确（整数最小单位） |
| `ModelCreditLot.allocatedMicros/usedMicros/…` | `BigInt` | 正确 |
| `SpendingLimit.amount` | `Int` | 币种未显式绑定，语义不明确 |
| `Payment.amount` | `Int` | 同上 |
| `UsageRecord.costUsd` | `Float` | **违反「禁止以浮点作为金额唯一依据」** |

结论：系统内同时存在 `BigInt` micros 与 `Float` USD 两种精度，属于必须收敛的历史负担。

### 决策

- 统一以整数最小单位存储金额：`amountMicros: BigInt` + 显式 `currency`；禁止 `Float` 作为持久化与计算的唯一依据。
- 汇率、税率、折扣率、单价（费率）**不与金额共用两位小数假设**，各自独立精度与舍入规则。
- 迁移采用 Expand → Backfill → Verify → Switch → Contract，**不直接批量改字段类型**。

### 迁移策略

1. **Expand**：新增 `*_micros` 列与 `currency`，旧列保留。
2. **Backfill**：可重复执行脚本；无法安全转换的行单独记录，**不静默舍入**。
3. **Verify**：比对记录总数、总金额、分币种金额、订单/支付/退款级金额。
4. **Switch**：读新列、写新列，必要时短暂双写并监控差异。
5. **Contract**：回滚窗口结束后再移除旧列；删列迁移首行 `-- deferred`。

### 特殊要求

不同币种小数位不同，不得假定两位；退款金额不得超过可退金额；账单合计必须由明细复算一致；**历史支付记录的实际扣款金额不得因精度迁移而改变**。

### 测试

`rule` 转换前后记录数一致；`rule` 分币种总额一致；`rule` 订单/支付/退款三级金额一致；`rule` 舍入差异可追踪；`rule` 脚本可安全重跑；`rule` `costUsd` 的每条历史行都有对应 micros 值或进入异常清单。

### 阻塞关系

阻塞 V11 Task 6（Billing Ledger）。必须先完成审计，再谈账单功能。

## D5 发票来源与账务边界

### 当前实现（实测）

- 已有：`Payment`、`PaymentWallet`、`BillingAuditEvent`、Stripe 计费适配器与 webhook 同步（`apps/api/src/billing/billing-webhook.ts:22-50`）。
- **不存在**：Invoice 模型、外部凭证模型、发票状态机。

### 决策

四种对象严格分离，不得合并为一个 `Invoice`：

1. Ella 平台订阅账单（`BillingAuditEvent` 派生的账务记录）。
2. 支付渠道交易凭证（`Payment` + provider 回执）。
3. 企业采购/报销所需正式发票（新增 `InvoiceRecord`）。
4. 企业自有业务系统的发票（不进入 Ella，仅允许引用）。

`InvoiceRecord` 字段：`id`、`spaceId`、`billingRecordId`、`sourceType`（`PLATFORM`/`PAYMENT_RECEIPT`/`EXTERNAL`）、`provider`、`externalInvoiceId?`、`status`、`currency`、`amountMinor`、`issuedAt`、`createdAt`。

发票文件进入受控存储（`ObjectStorage`），**不得把任意外部 URL 当作可信发票**。

### 安全要求

仅授权成员可查看；不能通过猜测 ID 下载他企业发票；外部文件下载校验来源；未验签的 Webhook 不得修改已确认账务；状态变更审计；退款/红冲遵循实际财务规则。

### 测试

`rule` 跨企业发票不可见（RLS 负向）；`rule` 未授权下载被拒；`rule` 重复 Webhook 不产生重复账务；`rule` 状态迁移由服务端控制；`rule` 外部 URL 不被直接抓取。

### 阻塞关系

阻塞 V11 Task 7（账单与发票 UI）。
