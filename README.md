# dsh-prompt-rewrite · 指令改写与版本还原

> 给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的插件：**改写已经发送的指令，可选把项目文件一起回退到发送前，重新跑任务，并支持一键还原/重做历史版本。**
>
> Edit a sent instruction in DeepSeek Harness, optionally restore project files to before that turn, rerun the task, and restore previous versions.

![编辑已发送的指令](docs/images/editor.png)

![版本还原条](docs/images/restore.png)

## 功能

- **改写已发送指令**：悬停任意一条用户消息，点新增的 ✏️（宿主官方 `conversation.chat.user-actions` 插槽），
  立刻弹出编辑框（预填当时发出的原文）。`Ctrl/⌘ + Enter` 保存，`Esc` 取消。
- **可选回退项目文件（融合 Turn Rewind 思路）**：编辑框打开后**在后台**向 Turn Rewind 的变更账本
  查询这条消息发送前有没有文件检查点——不挡打字。有检查点且文件确实不同时，出现勾选项
  「同时把项目文件恢复到这条消息之前（N 个文件）」（默认勾选；保存前自动保存救援快照）。
  没有检查点、旧消息或别的会话正在占用该目录时，只提示并以「只改指令重跑」方式保存，不会假装恢复了文件。
- **原地重开任务**：保存后从这条消息之前回退，用改写后的指令重新执行；自动切到新版本，
  被替换的旧版本自动归档——侧栏不会多出一个分支。
- **继承原会话模型**：重开前读取原会话当前的模型选择（`modelSelection`，含思考强度），
  在子会话里用 `session.selectModel` 显式写回，再发送新指令——不会因为复制会话而掉回全局默认/官方模型。
  设置失败会报错并取消重跑，不会偷偷换模型继续跑。与手动切换模型一样，这次选择也会成为新的默认模型。
- **还原 / 重做**：改写后输入框上方出现版本条（`版本 2/2`），点「还原上一版」回到之前的版本，
  点「重做下一版」再前进。版本之间是同一段对话的不同快照，来回切换不丢内容。
- **影响范围提示**：改**最新一条**指令时明确提示「只会重跑这一条指令，它前面的对话与结果完整保留」；
  改**更早**的指令时提示「这条之后还有 N 条指令会被一并替换」，并需要点第二次确认，避免误回退。
- **安全边界**：会话正在跑任务时铅笔置灰（结束后才能改）；会话第一条消息没有可回退历史，置灰并提示。
- **单一入口**：插件启用时用 CSS 隐藏 Turn Rewind 自己注入的 DOM「回退」按钮（`button.dcl-rewind-trigger`），
  每条消息只保留一个 ✏️；Turn Rewind 的 Host 引擎和 `/turn-rewind` 路由继续作为文件回退引擎运行。
- **保留原生渲染**：用户消息正文仍由宿主的 `conversation.chat.user.content` Factory 渲染，
  Markdown、图片附件、文件卡片、引用芯片的样式与宿主一致。
- 跟随宿主主题变量、中英文案、原生 SVG 图标。

## 安装

这是一个 DSH **bundle** 包（`package.json` 里有 `dsh.bundle.patch`）。

1. 把本仓库克隆到本地任意目录，例如：

   ```bash
   git clone https://github.com/junmoxiao-6/dsh-prompt-rewrite.git
   ```

2. 在 DSH 里安装这个目录（任选其一）：
   - 让 DSH 智能体执行：`安装 <克隆目录>/dsh-prompt-rewrite 这个 bundle`；
   - 或使用插件管理器 API：`plugin_manager({ action: "install_bundle", target: "<克隆目录>/dsh-prompt-rewrite" })`。

安装会在当前 profile 里插入 `prompt-rewrite` 插件行。首次安装后如果界面没变化，重开一次窗口即可。

### 可选：文件回退引擎

「同时恢复项目文件」复用 [`@anionex/dsh-turn-rewind`](https://github.com/Anionex/dsh-turn-rewind)
（BSD-3-Clause）的 Change Ledger 引擎：本插件读取并调用它注册的 `GET /turn-rewind` 与
`POST /turn-rewind`（`mode: "both"`）。没安装或禁用它时，指令改写与版本还原照常工作，
编辑框会提示「没有可用的文件检查点」。

- 需要在 Turn Rewind 的设置/配置里给检查点留足时间：大工作区建议
  `turnCheckpointMode: legacy`、`turnCheckpointTimeoutMs: 180000`（本机 profile 已这样配）。
- 还需要给它「拍快照」的时间：新消息的**下一轮开始前**若没有检查点，就只能只改指令。
  大目录可在 `.git/info/exclude`（Git 工作区）或 `.dsh-rewindignore`（普通目录）排除
  `work/`、构建缓存等可再生大目录，检查点会快很多。
- Turn Rewind 的检查点记录在 `~/.dsh/change-ledger/`，不写项目仓库、不改 Git 提交。

## 工作原理

DSH 的会话日志是 **append-only**，官方没有「原地删改消息」的 API，所以「回退」用官方支持的
`session.fork` 实现：

1. 勾选文件回退且检查点可用时，先 `GET /turn-rewind` 取得 `planId`/`confirmation`，保存时
   `POST /turn-rewind`（`mode:'both'`）让变更账本恢复文件、生成救援快照并分出子会话；
   否则自己以 `atSeq = seq - 1` 分叉；
2. 通过会话作用域的 `conversation` 服务把改写后的文本重新提交（与输入框发送同一条路径），
   任务从这条指令重新开始；
3. 自动切到新会话，并归档被替换的旧会话；
4. Host 半身把「谁替换了谁」记进版本链（`$DSH_HOME/prompt-rewrite/chains.json`，只存会话 id
   与索引，不存对话内容），并通过同源路由 `GET /api/prompt-rewrite/chain`、
   `POST /api/prompt-rewrite/record`、`POST /api/prompt-rewrite/move` 提供给前端。

「还原上一版」= 取消归档目标版本 → 打开它 → 归档当前版本；「重做下一版」是反向操作。
因此版本可以来回切换，旧内容不会丢。

核心扩展点（DSH 0.3.0-rc.4）：官方 `conversation.chat.user-actions` 动作列表插槽、
`conversation.input.dock` 的版本条入口，以及 `@anionex/dsh-turn-rewind` 的可选 `/turn-rewind` 路由；
没有修改 DSH 本身，也不再遮蔽宿主的 `conversation.chat.node` 渲染器。

## 已知限制

- 改写必然产生一个新的会话 id（日志不可变），插件用「旧会话归档 + 自动切换」让它看起来是原地重开；
  被归档的版本可从归档恢复，也可用版本条还原。
- 默认只回退**对话上下文**；项目文件回退是可选勾选项，依赖 Turn Rewind 的检查点是否可用。
  不可用时不会撤销之前任务产生的文件/命令结果。
- 只处理轮次之间的用户消息；任务进行中投递的 steering 行仍由宿主渲染。
  已经在排队、尚未开始执行的指令由宿主自带的 Queue Dock 负责编辑。
- 消息自带的图片/文件附件不会带进改写后的指令（编辑框会提示）。
- 版本链依赖 Host 路由；如果 Host 没有 `webServer`，编辑仍可用，但版本条不出现。
- 与 DSH 的插槽 API 绑定：`conversation.chat.user-actions`、`conversation.input.dock`。
  宿主大版本改动时需要跟进适配（开发时基于 DSH Desktop 0.3.0-rc.4）。
- 非 DeepSeek 官方项目，仅为社区插件。

## 许可证

本项目采用 **GNU Affero General Public License v3.0 or later（AGPL-3.0-or-later）**：
强制公开源码的强 copyleft 协议。分发、修改，或把它作为网络服务提供时，
都必须以同一协议公开对应源码。详见 [LICENSE](LICENSE)。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
