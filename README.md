# Preview-Traceability · 预览与溯源

Determine why it is here, when it was modified, and the basis for that change.

一个用来审阅设计原型的工作台。在 H5 或流程图上点一个对象，可以展开它的规则、版本改动与可复查的来源；也可以从证据反查它影响了哪些对象。

首例是合成的「自动拼装」演示。没有真实会话、外部日志、账号凭据或个人信息。

## 本地运行

需要 Node.js 22.12+（或新版 Node.js 24）以及当前稳定版 Rust。

```sh
npm --prefix web ci
npm --prefix web run build
cargo run
```

用浏览器打开终端打印的本地地址。Rust 默认只监听回环地址，提供 `GET /api/bundle` 与前端静态文件。也可以单独运行 `npm --prefix web run dev`，查看内置合成案例；不需要接 API 或模型。

## 试一遍

1. 在 v2 点击「自动拼装」，打开需求和改动证据。
2. 从改动证据反查引入的两个设计对象。
3. 切到 v1，继续查看同一个按钮的早期文案。
4. 试着点没有来源记录的标题，再切到 3D 透视。没有证据的对象不会得到自动补写的理由。

## 目录

- `web/`：TypeScript、Vite、Mermaid 和 Three.js 的可视化工作台。
- `src/`：Rust/Axum 本地读取、校验与 HTTP 服务。
- `examples/demo.bundle.json`：v1、v2 的合成数据。
- [产品规格](docs/product-spec.md)。

## 数据约定

`schemaVersion: 1`，每个版本拥有节点与边。对象跨版本复用稳定 ID；引用只指向当前版本已知的节点。边按「对象指向支持它的证据或决策」存储，便于反向检查影响范围。当前样例是人工链接，后端只验证数据结构和引用，不判断证据的真实性。

公开演示应只使用合成样例。首版不会自动搜集会话、执行任意上传的页面、对外发布本地项目或替审阅人作决定。
