# ADR-0002：I/O 依赖注入契约 `deps/`

- 状态：已接受
- 日期：2026-12-13（D-103 落地）
- 相关：`src/deps/*`、`test/deps.test.ts`、`docs/depth-backlog.md` D-103

## 背景

`explore/`、`soak/`、`record/`、`runner/` 直接 `import node:fs`、
`node:fs/promises`、`node:child_process`。结果是：单元测试要么触碰真实磁盘与子进程，
要么只能覆盖纯函数；超时、跨盘 rename、ffmpeg 缺失等分支无法稳定构造。

## 决策

建立统一 `Deps` 契约，业务模块在**调用点**读取依赖，而不是把 deps 逐层透传：

```ts
interface Deps {
  fs: FsDeps;        // readFile/writeFile/stat/rename/rm/copyFile/access/readdir/realpath/createWriteStream/constants
  clock: ClockDeps;  // now/sleep
  random: RandomDeps;// bytes/uuid
  spawn: typeof spawn;
  net: NetDeps;      // fetch
}
```

| 文件 | 角色 |
| --- | --- |
| `deps/types.ts` | 契约与类型别名。只允许 `import type` 引用 Node 内建类型，运行时不留依赖。 |
| `deps/default.ts` | **唯一**运行时 import `node:fs` / `node:fs/promises` / `node:child_process` 的模块。 |
| `deps/index.ts` | 进程级单例：`getDeps()`、合并式 `setDeps()`、自动恢复的 `withDeps()`。 |
| `deps/fake.ts` | 测试假实现：内存文件、固定时钟、确定性随机；业务代码不得 import。 |

使用规则：

1. 业务模块写 `const { fs, clock } = getDeps()`，不接收 `Deps` 参数，也不新增全局变量。
2. 测试优先用 `await withDeps(patch, fn)`；`fn` 结束（含抛错）后自动恢复，避免串测。
   需要手动控制生命周期时用 `setDeps()`，必须保存并调用恢复函数。
3. `withDeps` 是合并替换：只覆盖需要的字段，其余继续用默认实现。因此假 fs 未覆盖的
   操作仍会落真实磁盘；测试若触发这些操作，必须显式覆盖（例如 `rename`/`copyFile`/`rm`）。
4. 生产代码不得 import `deps/fake.ts`；测试不得依赖真实网络/真实子进程来验证本可用
   假实现覆盖的分支。
5. 迁移范围以守卫测试为准：`test/deps.test.ts` 扫描 `explore/`、`soak/`、`record/`、
   `runner/`，出现运行时 `node:fs` / `node:fs/promises` / `node:child_process` 导入即失败。

## 后果

- 这些目录的单测可以构造 ENOENT、跨盘 `EXDEV`、固定时间戳、确定性 UUID 等场景，
  不再依赖本机环境。
- `default.ts` 成为内建 I/O 的唯一出口，安全审计只需盯一处。
- 新增可注入能力时先扩展 `types.ts`，再补 `default.ts` 与必要的假实现，最后更新守卫；
  不允许业务模块「临时直接 import 一下」。
- Playwright、ffmpeg 等外部进程仍通过各自的执行器调用，但入口统一走 `Deps.spawn` /
  `FsDeps`，便于替换和审计。

## 证据

- 提交 `d65319e`；`npm test` 490/490（新增 7 个 deps 用例）。
- `moveVideo` 在假 fs 下断言 `rename → copyFile → rm` 回退序列；
  `resolveFfmpeg` 在假 `access` 下断言探测次数与来源。
- 四个目录的导入守卫在 `test/deps.test.ts` 中逐文件扫描，当前违规数为 0。

## 未决 / 例外

- `deps/types.ts` 的 `import type` 会在编译后擦除，不计入运行时直连；守卫只拦截
  运行时代码路径。
- 尚未迁移浏览器自动化与部分报告/安全模块：它们要么依赖 Playwright 自带生命周期，
  要么是纯计算；后续按任务单独立项，不在本 ADR 扩大范围。
