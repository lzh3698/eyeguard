# ADR 索引

本目录记录已落地的模块边界决策。每份 ADR 只回答三件事：**边界在哪、为什么这样切、
以后加代码要守什么规则**。范围与证据以 `docs/depth-backlog.md` 和对应提交为准。

| ADR | 主题 | 落地任务 | 状态 |
| --- | --- | --- | --- |
| [0001](./0001-pipeline-orchestration.md) | 运行编排与 `pipeline/` 的边界 | D-102 | 已接受 |
| [0002](./0002-dependency-injection.md) | I/O 依赖注入契约 `deps/` | D-103 | 已接受 |
| [0003](./0003-report-partials.md) | 报告模板分片与 golden 快照 | D-104 | 已接受 |
| [0004](./0004-adapter-contract.md) | 适配器契约、成熟度与 schema 判定表 | D-008 / D-105 | 已接受 |

约定：

- ADR 一旦接受，修改边界必须新增 ADR 或在原文件追加「修订」小节，不静默改口。
- ADR 不复制实现细节；实现以源码、测试和 `docs/coverage-ledger.md` 为准。
- 涉及 fail-closed 门禁的决策，必须同时写清「拒绝什么」和「如何验证拒绝生效」。
