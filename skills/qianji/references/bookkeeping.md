# 记账与变更

## 核对对象

从用户输入或票据提取实际支付时间、用途、金额、币种、账本和资产。分清原价、优惠、实付，避免重复扣优惠。票据不清或两笔相似交易无法区分时列出候选。只查相关日期和账本的 `list_bills`，按金额、资产、类型、时间和备注综合判断。多张截图可能包含同一流水。

- 分类、标签、资产分别从 `list_categories`、`list_tags`、`list_assets` 选择。要看余额才请求余额。转账方向用 `fromId` 和 `targetId`，借贷详情用 `list_debt_accounts`。
- 修改或删除前用 `get_bills` 核对目标、原值及关联项，返回可能缺少已删除的 ID。有遗漏、冲突或用户只说“改上次那笔”但有多笔候选时先澄清。
- 收到多笔变更时列出逐项操作、币种分组小计和连带影响。应用服务端实际批量上限。每批都要本人审批，部分成功时不得整批重发。

## 工具选择

| 意图 | 工具 | 容易出错的地方 |
| --- | --- | --- |
| 普通收支或待报销支出 | `create_bills` | `bills` 是数组。支出类型 0、收入类型 1，金额用币种主单位的正数。待报销支出用 `reimbursable`。 |
| 修改普通收支 | `update_bills` | `updates` 每项用 `billId` 和 `patch`，只改用户指定字段，不传 `type`。类型不兼容时解释影响，不能擅自删旧建新。 |
| 转账或信用卡还款 | `create_transfer`、`update_transfer` | 核对转出和转入方向、币种和手续费，还款用 `creditRepayment`。不拆成虚构收支。 |
| 退款 | `create_refund`、`update_refund`、`delete_refund` | 新增引用 `sourceBillId`，改删定位 `refundBillId`。部分退款核实可退余额，避免额外记成收入。 |
| 报销 | `reimburse_bills` | 核对 `sourceBillIds` 与本次合计。遇到版本迁移另行征求本人明确同意，不预填升级确认。 |
| 删除一笔报销入账、取消全部报销 | `delete_reimbursement`、`cancel_reimbursements` | 前者使用 `reimbursementBillId`，后者按 `sourceBillIds` 取消全部关联，范围不同。 |
| 删除原账单 | `delete_bills` | `billIds` 可能连带删除关联退款、报销子账单。向用户说明影响并明确确认。 |

示例：用户说“午饭 25，先帮我看看有没有记过”。只查候选，即使没找到也不提交。用户随后明确要求记账且账本、分类和金额已核对时，才提交一笔申请。不要因用户说“确认”就跳过独立审批。
