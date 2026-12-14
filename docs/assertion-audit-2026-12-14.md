# 断言质量抽查（D-213，2026-12-14）

本记录对应 `docs/depth-backlog.md` 的 D-213：随机抽取 50 个用例，确认「删掉实现能让
测试失败」。这是 W-005 中「Stryker 未接入前，以覆盖率 ratchet + 断言质量抽查替代」
的抽查部分，不等同于完整变异测试（D-401）。

## 方法

- 对象：D-203b 新增的 `config/` 子模块测试面，共 11 个源码文件、332 条
  `throw new ConfigError(...)` 校验语句。
- 变异算子：随机选中一条校验语句，删除其 `throw ` 前缀，使该分支不再抛错、继续
  执行后续逻辑；这是一次单点语义变异，不是让模块无法加载。
- 判定：运行该模块对应的测试文件（`config-actions` / `config-adapters` /
  `config-security` / `config-submodules` / `config-load-branches`）。测试进程
  非 0 退出即「变异被杀」；仍全绿即「存活」。
- 抽样：固定种子 `20261214` 的确定性洗牌，取前 50 条；每个变异执行后立即恢复
  编译产物，不污染 `.tmp/test-build`。
- 通过标准：存活率 < 10%（即最多 5 个存活）。

## 复现

```powershell
npm run build:test
node scripts/assertion-audit.mjs 50 20261214
```

脚本只改写 `.tmp/test-build/src/config/*.js`，并在每个样本后恢复原文件。完整
Markdown 表格同时写入 `.tmp/assertion-audit.md`。

## 结果

样本 50 个，变异被杀 50 个，存活 0 个，存活率 **0.0%**，通过。

| # | 文件:行 | 被删除的校验（截断） | 测试文件 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | `src/config/joint.js:415` | throw new ConfigError(`${label}：${error.message}`); | `config-submodules.test.js` | 被杀 |
| 2 | `src/config/adapters.js:448` | throw new ConfigError(`脚本路径名重复：${name}`); | `config-adapters.test.js` | 被杀 |
| 3 | `src/config/actions.js:277` | throw new ConfigError(`${label}.probe 不能为 false；不需要探针时删除该动作`); | `config-actions.test.js` | 被杀 |
| 4 | `src/config/actions.js:567` | throw new ConfigError(`${label}.terminal 必须是非空数组`); | `config-actions.test.js` | 被杀 |
| 5 | `src/config/security.js:457` | throw new ConfigError('security.dast 的受保护路径、对象、模糊测试和上传路径必须是同源绝对路径'); | `config-security.test.js` | 被杀 |
| 6 | `src/config/web.js:235` | throw new ConfigError('engine.probe_endpoint 必须是合法的 http(s) URL'); | `config-submodules.test.js` | 被杀 |
| 7 | `src/config/scenes.js:123` | throw new ConfigError(`${where} 不属于 perf 适配器（仅支持 load / wait）`); | `config-submodules.test.js` | 被杀 |
| 8 | `src/config/web.js:43` | throw new ConfigError('diff.pixelmatch_threshold 必须是 0~1'); | `config-submodules.test.js` | 被杀 |
| 9 | `src/config/actions.js:544` | throw new ConfigError(`${label}.transitions 必须是非空数组`); | `config-actions.test.js` | 被杀 |
| 10 | `src/config/joint.js:373` | throw new ConfigError('joint.scenarios 必须是非空数组'); | `config-submodules.test.js` | 被杀 |
| 11 | `src/config/security.js:445` | throw new ConfigError('发布预设要求 security.sandbox.user 使用非 root 的数字 UID 或 UID:GID'); | `config-security.test.js` | 被杀 |
| 12 | `src/config/joint.js:119` | throw new ConfigError(`${itemLabel}.name 必须是合法标识符（字母或下划线开头，仅含字母、数字、下划线）`); | `config-submodules.test.js` | 被杀 |
| 13 | `src/config/load.js:151` | throw new ConfigError('scenes 必须是非空数组（未启用 explorer 或 joint 时）'); | `config-load-branches.test.js` | 被杀 |
| 14 | `src/config/joint.js:218` | throw new ConfigError(`${label} 的 perf 通道需要 base_url（通道或顶层）`); | `config-submodules.test.js` | 被杀 |
| 15 | `src/config/adapters.js:270` | throw new ConfigError('embedded.serial.bridge_args 最多 32 项'); | `config-adapters.test.js` | 被杀 |
| 16 | `src/config/actions.js:698` | throw new ConfigError(`${label}.scales[${i}] 必须是 1~1000 的整数`); | `config-actions.test.js` | 被杀 |
| 17 | `src/config/load.js:200` | throw new ConfigError(`场景「${scene.name}」的动作 ${index + 1} 在 MQTT 传输下不支持 expect_reply（QoS 1 回执由 qos 决定）`); | `config-load-branches.test.js` | 被杀 |
| 18 | `src/config/load.js:252` | throw new ConfigError(`场景「${scene.name}」的动作 ${index + 1} 使用相对 URL「${action.url}」，请配置 base_url 或 api.base_url`) | `config-load-branches.test.js` | 被杀 |
| 19 | `src/config/web.js:121` | throw new ConfigError('temporal.timeline 频率范围无效：需满足 0 < flicker_min_hz < flicker_max_hz'); | `config-submodules.test.js` | 被杀 |
| 20 | `src/config/actions.js:679` | throw new ConfigError(`${label}.consume 不能自带 json 或 body——载荷固定取自 produce 响应`); | `config-actions.test.js` | 被杀 |
| 21 | `src/config/joint.js:148` | throw new ConfigError(`${label}.name 必须是合法标识符（用于 channels.${name} 表达式访问）`); | `config-submodules.test.js` | 被杀 |
| 22 | `src/config/load.js:82` | throw new ConfigError('type: perf 时必须提供 base_url（压测目标的根地址）'); | `config-load-branches.test.js` | 被杀 |
| 23 | `src/config/scenes.js:99` | throw new ConfigError(`${where} 是 frame 动作，仅 embedded 适配器支持（当前 type: ${type}）`); | `config-submodules.test.js` | 被杀 |
| 24 | `src/config/actions.js:11` | throw new ConfigError(`${label} 不支持 HTTP 方法 ${method}`); | `config-actions.test.js` | 被杀 |
| 25 | `src/config/primitives.js:99` | throw new ConfigError(`${label} 必须是合法的 http(s) URL`); | `config-adapters.test.js` | 被杀 |
| 26 | `src/config/scenes.js:19` | throw new ConfigError(`${label}.checks 必须是数组`); | `config-submodules.test.js` | 被杀 |
| 27 | `src/config/load.js:109` | throw new ConfigError('联合场景暂不支持视觉投票；请将 vision.enabled 设为 false'); | `config-load-branches.test.js` | 被杀 |
| 28 | `src/config/adapters.js:327` | throw new ConfigError('embedded.mode=log 时必须配置至少一个 embedded.logs 文件'); | `config-adapters.test.js` | 被杀 |
| 29 | `src/config/joint.js:397` | throw new ConfigError(`${label}.channels 通道名重复：${channel.name}`); | `config-submodules.test.js` | 被杀 |
| 30 | `src/config/security.js:477` | throw new ConfigError('security.dast.ssrf_callback_url 只允许无内嵌凭据的 http/https URL'); | `config-security.test.js` | 被杀 |
| 31 | `src/config/load.js:197` | throw new ConfigError(`场景「${scene.name}」的动作 ${index + 1} 使用 message/expect_reply，但 perf.transport 不是 websocket | `config-load-branches.test.js` | 被杀 |
| 32 | `src/config/actions.js:323` | throw new ConfigError(`${label}.replay_consistency.mismatch_ratio 必须是 0.001~1 之间的数字`); | `config-actions.test.js` | 被杀 |
| 33 | `src/config/adapters.js:441` | throw new ConfigError('game.traversal.script_paths 必须是数组'); | `config-adapters.test.js` | 被杀 |
| 34 | `src/config/vision.js:195` | throw new ConfigError('桌面探索暂不支持混沌探索；请将 explorer.chaos.enabled 设为 false'); | `config-submodules.test.js` | 被杀 |
| 35 | `src/config/scenes.js:96` | throw new ConfigError(`${where} 是 load 动作，仅 perf 适配器支持（当前 type: ${type}）`); | `config-submodules.test.js` | 被杀 |
| 36 | `src/config/adapters.js:350` | throw new ConfigError('desktop 适配器需要 desktop.window_title 或 desktop.process_name 至少一项'); | `config-adapters.test.js` | 被杀 |
| 37 | `src/config/joint.js:18` | throw new ConfigError('consensus.on_conflict 只支持 needs_review / blocked'); | `config-submodules.test.js` | 被杀 |
| 38 | `src/config/adapters.js:254` | throw new ConfigError('embedded.transport=serial 时必须配置 embedded.serial（外部桥接进程）'); | `config-adapters.test.js` | 被杀 |
| 39 | `src/config/joint.js:250` | throw new ConfigError(`${label} 场景「${scene.name}」的动作 ${index + 1} 在 WebSocket 传输下只能使用 GET 握手`); | `config-submodules.test.js` | 被杀 |
| 40 | `src/config/joint.js:419` | throw new ConfigError(`${label}.checks[${checkIndex}].type 只支持 deterministic / protocol / metric（联合检查必须可自动求值）` | `config-submodules.test.js` | 被杀 |
| 41 | `src/config/vision.js:180` | throw new ConfigError('桌面适配器不支持 explorer.invariant_checks（不变式仅 Web 页面有效）'); | `config-submodules.test.js` | 被杀 |
| 42 | `src/config/vision.js:176` | throw new ConfigError('explorer.invariant_checks 必须是字符串数组'); | `config-submodules.test.js` | 被杀 |
| 43 | `src/config/vision.js:7` | throw new ConfigError('vision.providers 必须是数组'); | `config-submodules.test.js` | 被杀 |
| 44 | `src/config/adapters.js:287` | throw new ConfigError('embedded.mode 只支持 simulation、log 或 hil'); | `config-adapters.test.js` | 被杀 |
| 45 | `src/config/adapters.js:158` | throw new ConfigError('perf.grpc.request 必须是 JSON 对象'); | `config-adapters.test.js` | 被杀 |
| 46 | `src/config/primitives.js:87` | throw new ConfigError(`${label} 必须是字符串`); | `config-actions.test.js` | 被杀 |
| 47 | `src/config/actions.js:305` | throw new ConfigError(`${label}.probe_series.watch[${i}].max_delta 必须是正数`); | `config-actions.test.js` | 被杀 |
| 48 | `src/config/vision.js:159` | throw new ConfigError('explorer.enabled=true 时必须配置 explorer.provider（决策模型）'); | `config-submodules.test.js` | 被杀 |
| 49 | `src/config/vision.js:67` | throw new ConfigError('critic.providers 存在重复名称'); | `config-submodules.test.js` | 被杀 |
| 50 | `src/config/adapters.js:84` | throw new ConfigError('perf.websocket 必须是对象'); | `config-adapters.test.js` | 被杀 |

## 说明与局限

- 本抽查只覆盖 `config/` 子模块的校验分支，不代表全仓库断言质量；全仓变异分数仍由
  D-401/D-405 的 Stryker 流程负责。
- 变异为「删除一条 throw」的语义变异，能发现「只跑通、不校验错误」的弱断言；不能
  覆盖返回值字段错位、边界偏移等变异，后者留给 D-401。
- 首次按单文件映射运行时，`primitives.js` 的 URL 校验变异曾由 `config-actions`
  单独运行存活；该行为实际由 `config-adapters`/`config-security` 覆盖。脚本已改为
  一个源码文件可对应多个测试文件，复跑后 50/50 被杀。
