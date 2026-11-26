# Preview-Traceability 仓库审查报告（Superpowers 流程）

**Date:** 2026-11-26 · **Baseline:** [`505f28f`](https://github.com/annrey/Preview-Traceability/tree/505f28fa14a879e80bb91c0f314bea399ad6ff41) · **Author:** Devin session using `obra/superpowers` review skills

## Stepwise contract

- **Requested outcome**：对 `annrey/Preview-Traceability` 当前仓库状态做只读代码审查，并验证主要基线。
- **Pinned revision**：`505f28f`（`main` / `origin/main`）。
- **Allowed side effects during review**：审查阶段只允许 `/tmp` 中的临时探针和测试输出；不允许修改仓库、index、HEAD、分支或创建 PR。本文件是审查完成后的单独文档提交。
- **Result states**：Verified / Failed / Unknown-not-run / Not applicable。
- **Negative case**：错误 bundle、错误 finding、陈旧异步错误、块注释 import 均被单独构造或执行，避免把“看起来成功”误判为正确行为。

## Superpowers 使用说明与流程偏差

已安装并激活 `obra/superpowers` 的个人云端插件，并调用了：

- `superpowers:using-superpowers`
- `superpowers:requesting-code-review`
- `superpowers:verification-before-completion`

`requesting-code-review` 原计划派发独立的 general-purpose reviewer。当前环境没有原生 general-purpose subagent；尝试创建隔离子 Devin 会话时组织返回 `out_of_quota`。因此本报告是在当前云端会话内按同一模板顺序执行的降级 review，而不是独立 reviewer 报告。模板原本面向 diff；本次按用户要求适配为 pinned HEAD 的全仓库当前状态审查。

## Strengths

1. **验证基线完整且可重复。** Rust、Web、Clippy、构建、CLI/HTTP parity 均有覆盖；CI 也执行同类检查。
2. **bundle/finding 的精确字节约束较强。** 服务端保留原始 bundle bytes，browser readback 会重新计算 digest；`review` 对错误 digest 拒绝生成报告。
3. **确认生命周期边界清晰。** `inferred`、`unresolved`、`stale` 与 `confirmed/declared` 在 Rust 与 TypeScript 中共享语义，dependency 与 candidate 不混算。
4. **本地安全边界有意识。** 服务只绑定 loopback，Host guard 防 DNS rebinding；POST findings 要求 `application/json`，跨站表单无法直接写入。
5. **输入校验细。** Bundle 有 256 MiB 上限、ID/文本/边端点校验；capture 只接受尺寸匹配的受限 PNG data；review 输出不泄露 `source`、`pluginData`、`codeLinks` 等控制通道。
6. **异步与持久化设计有明显改进。** Finding ID 由提交字节派生，丢失 acknowledgement 后按 ID readback；写入使用 create-new + rename，不覆盖不同内容。

## Declined to judge

- **真实浏览器 UX**：本次未重新驱动 Chrome 验证窄屏、键盘、picker、3D 渲染；只审查源码并运行非浏览器测试。
- **真实项目证据链**：未接入真实私有项目或真实 agent export；V4 仍无法判断。
- **跨平台便携安装**：未在 Windows 或源码 checkout 外启动 portable package。
- **Mermaid/Three.js 实际渲染效果**：只检查绑定与安全边界，不做视觉评价。

## Issues

### Critical (Must Fix)

无已证实的 Critical finding。

### Important (Should Fix)

#### 1. 陈旧 path 查询错误仍可覆盖较新的查询状态

- **Expectation**：最新提交应赢；过期请求无论成功还是失败都不能改变当前面板状态。`web/src/path-query.ts:21-23` 也明确写明“newest submission wins”。
- **Trigger**：用户连续提交两个 path 查询；第一个请求未被 AbortError 终止，而是在第二个成功后以普通错误（例如服务器错误、 malformed response、响应不符合 query）reject。
- **Defect**：`createPathQuery` 只在 fulfillment 分支检查 `id===ticket`（`web/src/path-query.ts:30-37`），rejection 直接传给调用者；调用者只排除 `AbortError`，不检查该 rejection 是否属于当前 ticket（`web/src/views/paths.ts:65-68`）。
- **Evidence**：我用 `/tmp/stale-path-probe.mjs` 构造“旧请求在新请求成功后 reject”的执行，并让 rejection 经过与 view 相同的 non-`AbortError` catch 路径，输出：`stale non-abort rejection reaches view after newer success: stale server failure`。浏览器 DOM 覆写本身未在本轮复现。
- **Impact**：用户先看到新查询结果，随后可能被旧查询的错误文本覆盖，造成当前对象/路径状态误读。
- **Refutation checked**：AbortController 通常会让旧请求以 `AbortError` 结束，但这不是协议保证；fetch 已 resolve、body parse 或业务校验失败后， rejection 可以是非 AbortError。现有测试只覆盖 stale success 和 invalidate 后的 success（`web/test/path-query.test.mjs:44-70`），没有覆盖 stale non-Abort rejection。
- **Remedy**：让 `createPathQuery` 统一包装 success/error outcome，并仅在 `id===ticket` 时交付错误；或返回带 ticket 的 promise/句柄，使 view 能识别陈旧 rejection。增加“旧请求非 Abort 错误晚于新成功到达”的回归测试。
- **Verification**：源码构造 + 临时 probe 已证实；未做浏览器复现。

#### 2. CLI contract 还不是机器可读，违反 V3 trustworthy-contract 门槛

- **Expectation**：RPD V3 要求“every CLI output is machine-readable”（`docs/rpd.md:76`）。
- **Trigger**：调用常见成功或失败路径。
- **Defect**：`validate` 成功只打印 `Valid bundle`（`src/main.rs:1159-1162`）；错误通过 Rust error chain 以人读文本返回，例如 `Error: Custom { kind: InvalidData, ... }`（`src/main.rs:1216-1221`）。
- **Evidence**：本次执行：
  - `cargo run --locked --quiet -- validate examples/demo.bundle.json` → exit 0，stdout 为 `Valid bundle`。
  - invalid bundle → exit 1，stderr 为人读 Rust error，不是 JSON。
  - invalid finding review → exit 1，stderr 同样不是 JSON。
- **Impact**：agent/CI 只能解析字符串或 exit code，无法稳定区分 invalid input、digest mismatch、missing anchor、I/O failure；这和项目“agent-ready handoff”的目标冲突。
- **Refutation checked**：部分查询成功输出确实是 JSON（如 `index`/`impact`/`path`/`review`），但 V3 写的是 every CLI output，且 validate 与 failure 是自动化最依赖的分支。RPD 自己也把 machine-readable CLI failures 标为 open（`docs/rpd.md:88`）。
- **Remedy**：定义 versioned CLI result envelope，例如 `{schemaVersion,status,code,message,details}`；至少先覆盖 `validate` 与所有 nonzero exits。若要兼容人读输出，可增加 `--format json`，但 agent 路径应有稳定 JSON 模式。
- **Verification**：命令级实测已证实。

#### 3. Runtime run/candidate 引用是不可解析的裸 ID，完整 review loop 仍断裂

- **Expectation**：RPD V2 要求 author → mark → export → handoff → readback 端到端工作，并且 original run 可区别于 later reproduction（`docs/rpd.md:75`）。
- **Trigger**：用户运行 synthetic assembly，选择 run/candidate，导出或保存 finding，然后 reload 或由另一个 reviewer 打开。
- **Defect**：finding 只序列化 `runId`/`candidateId`（`web/src/finding.ts:53-67`）；表单也只把这两个 ID 放入 anchor（`web/src/views/finding.ts:96-100`、`123-129`）。实际 `AssemblyRun` 与 observations 只存在页面内存 `runs` map（`web/src/shell.ts:122-124`），不会随 finding 持久化。
- **Impact**：接收方能看见一个 run/candidate 名称，却无法验证当时观察到的 candidate cells、overlap/no-edge-contact/placed 结果、occupied cells，也不能区分原始运行与后来重跑。RPD 当前状态也承认“observations and the submitted finding bytes are missing on readback”（`docs/rpd.md:87`）。
- **Refutation checked**：UI 文案明确“Runtime references do not create a development evidence link”，所以这不会伪装成 confirmed evidence；但 V2 的问题不是 evidence 分类，而是 handoff/readback 是否有可核验 receipt。该免责声明不能恢复丢失的原始运行内容。
- **Remedy**：按 `docs/original-run-receipt-design.md` 实现 finding v2：冻结并序列化选定 run 的 receipt，使 browser/Rust readback 使用同一 bytes，并覆盖 two-run 与 contradictory-receipt 场景。
- **Verification**：源码审查证实；未重新跑浏览器原症状。该项是已知开放缺口，不是本次新发现。

#### 4. Release engineering 不满足 v1 发布门槛

- **Expectation**：V5 要求 single-command install/run、version tags、release notes、README 反映当前能力（`docs/rpd.md:78`）。
- **Defect**：当前仓库没有 git tags（`git tag --list` 返回 0 行）；运行路径仍依赖源码 checkout：Rust 使用 compile-time `env!("CARGO_MANIFEST_DIR")` 作为 root（`src/main.rs:1151`），静态资源从该 root 下的 `web/dist` serving（`src/main.rs:1496`）。
- **Impact**：从源码树外复制二进制或做普通安装包时，bundle demo 与 frontend assets 不能按当前路径模型可靠解析；无法执行真正的 install/upgrade/rollback 验证。
- **Refutation checked**：README 明确说 Requires Node/Rust source build，因此这不是当前开发流程中的 bug；但它是 v1 release criterion 的实质阻塞。RPD 也将 V5 标为 Not established（`docs/rpd.md:90`）。
- **Remedy**：先定义 portable layout 与 asset lookup（embed 或 install-relative），再发布 tag/release notes，并在 checkout 外重复完整 handoff。
- **Verification**：仓库与源码静态检查；未尝试打包。

### Minor (Nice to Have)

#### 1. `scan` 会把块注释里的 import 文本误识别为候选依赖

- **Expectation**：注释掉的 import 不应产生结构候选；`scan` 的注释处理只明确排除 `//` line comment（`src/scan.rs:83-90`）。
- **Trigger**：源码中存在 `/* import './b' */`。
- **Evidence**：本次在 `/tmp/scan-fixture` 构造仅含该块注释的 `a.ts` 和空 `b.ts`；`scan` 仍输出 `module:a.ts -> module:b.ts` 的 `dependsOn` inferred edge。
- **Impact**：因为所有 scan edges 都是 `inferred`，不会直接污染 confirmed graph；但会增加 reviewer 的噪音和错误确认机会。
- **Remedy**：扫描器至少跳过 block comments；更稳妥是使用 TS/JS parser 或 tree-sitter，而不是 string scanning。
- **Verification**：命令级实测已证实。

#### 2. 文档审计信息有历史漂移风险

- `docs/review-findings.md` 的“verified baseline”仍记录较早的 10/27 tests 与旧缺陷（例如无 LICENSE、无 CI），而当前仓库已有 LICENSE、CI、50/76 tests。它作为历史审计可以保留，但标题“current `main` revision”容易被误读。
- **Remedy**：给历史审计加清晰日期/revision 标签，或移到 `docs/reviews/` 历史目录；当前状态统一由 RPD/readiness 文档承载。

## Recommendations

1. 先修 path stale rejection：这是小规模、可测试、用户可见 correctness bug。
2. 定义 CLI JSON envelope 与 finding v2 receipt schema；两者都是 agent handoff 的核心 contract。
3. 把 RPD 中已知 open gates 转成带验收测试的 implementation plan，避免文档反复记录同一缺口但没有关闭路径。
4. 为 scan 引入真正 parser 前，不要将 scan 用于高置信自动确认；保持人工 confirm 门槛。
5. 若准备 v1 release，先单独做 packaging milestone，不要把 release verification 混在 feature PR 中。

## Assessment

**Ready to merge? With fixes**（针对当前 main 作为持续开发分支）；**Not ready for v1.0 release**。

理由：核心测试、lint、build 与 CLI/HTTP parity 均通过，且没有发现数据丢失或远程利用级别的 Critical 缺陷；但 stale async error、CLI machine contract、run receipt/readback、portable release engineering 都直接影响项目承诺的 agent-ready review loop。

## Verification table

| Check | Result | Evidence |
| --- | --- | --- |
| Scope pinned to `main` with no tracked working-tree changes | **Verified** | `git rev-parse --short HEAD` → `505f28f`；`git status --short` 行数为 0。该命令不统计被 `.gitignore` 隐藏的 `target/`、`web/dist/` 等构建输出，因此这里只证明 tracked tree 状态，不证明没有 ignored build output。 |
| Rust tests | **Verified** | `cargo test --locked` exit 0；50 passed / 0 failed |
| Web tests | **Verified** | `npm --prefix web test` exit 0；76 pass / 0 fail |
| Rust lints | **Verified** | `cargo clippy --locked --all-targets -- -D warnings` exit 0 |
| Web typecheck/build | **Verified** | `npm --prefix web run build` exit 0 |
| CLI/HTTP parity | **Verified** | `node tests/cli-http-parity.mjs` exit 0；path、impact、index parity均输出 match |
| Stale non-Abort path error | **Failed** | `/tmp/stale-path-probe.mjs` 证明旧错误的 promise rejection 在新成功后仍到达 view 使用的 non-`AbortError` 错误处理边界；浏览器 DOM 覆写未在本轮实测。 |
| Machine-readable validate/failure output | **Failed** | `validate` 输出 `Valid bundle`；失败输出为人读 Rust error |
| Scan block-comment negative case | **Failed** | 仅含 `/* import './b' */` 的 fixture 仍产生 inferred edge |
| Browser end-to-end rendering | **Unknown / not run** | 本次未启动 Chrome/UI 测试 |
| Portable install outside checkout | **Unknown / not run** | 无 tags；未执行打包/安装 |
| Real-world project proof | **Not applicable** | 需要授权真实项目材料；本次不使用私有数据 |

## Repository side effects

审查过程本身未修改仓库、未创建分支、提交或 PR；临时 probe 和 fixture 仅位于 `/tmp`。本文件是审查完成后经用户确认的单独文档提交。
