---
name: proto-studio
description: Create and refine portable HTML prototypes, apply element comments, or review page design from structured Proto Studio handoffs.
---

# 原型共创与设计检查

用接近真实业务的文案、数据和操作路径建立原型。优先确保层级清晰、同类操作语义一致、焦点可见、触控目标充足。补足核心流程的空状态、异常状态和返回路径。检查 390px 与 1280px 两种视口。

单页交付使用自包含的 `*.proto.html`。多屏交付使用 `*.proto.json`，清单每个 `screens` 项带唯一的 `id`、相对 `file` 和可读 `title`。将项目资源放在同目录树内。

- 标注批次用文件、屏幕、设备、选择器和引用文案定位。按选中的评论落实修改，复查相关交互。
- 设计检查批次结合实测证据与原型源码，检查溢出、截断、热区、文字对比度，以及空异常态、导航和信息主次。同类问题合并上报，保留定位线索。通过 `report_design_issues` 回写，传入交办中给出的 `file` 和 `request`。
- 修复批次仅处理用户勾选的项目。交付时调用 `reply_batch_result`，传回批次的 `file`、`request` 和原有条目 ID，每条回复概述改动，限 28 字。
