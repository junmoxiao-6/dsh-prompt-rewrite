# dsh-prompt-rewrite · 指令改写与版本还原

> 给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的插件：**改写已经发送的指令，原地重新跑任务，并支持一键还原/重做历史版本。**
>
> Edit a sent instruction in DeepSeek Harness, rerun the task in place, and restore previous versions.

![编辑已发送的指令](docs/images/editor.png)

![版本还原条](docs/images/restore.png)

## 功能

- **改写已发送指令**：悬停任意一条用户消息，点 ✏️，气泡原地变成编辑框（预填当时发出的原文）。
  `Ctrl/⌘ + Enter` 保存，`Esc` 取消。
- **原地重开任务**：保存后从这条消息之前回退，用改写后的指令重新执行；自动切到新版本，
  被替换的旧版本自动归档——侧栏不会多出一个分支。
- **还原 / 重做**：改写后输入框上方出现版本条（`版本 2/2`），点「还原上一版」回到之前的版本，
  点「重做下一版」再前进。版本之间是同一段对话的不同快照，来回切换不丢内容。
- **影响范围提示**：改**最新一条**指令时明确提示「只会重跑这一条指令，它前面的对话与结果完整保留」；
  改**更早**的指令时提示「这条之后还有 N 条指令会被一并替换」，并需要点第二次确认，避免误回退。
- **安全边界**：会话正在跑任务时铅笔置灰（结束后才能改）；会话第一条消息没有可回退历史，置灰并提示。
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

## 工作原理

DSH 的会话日志是 **append-only**，官方没有「原地删改消息」的 API，所以「回退」用官方支持的
`session.fork` 实现：

1. 以被改消息的前一个事件为界分叉会话（`atSeq = seq - 1`），新会话继承此前全部历史；
2. 通过会话作用域的 `conversation` 服务把改写后的文本重新提交（与输入框发送同一条路径），
   任务从这条指令重新开始；
3. 自动切到新会话，并归档被替换的旧会话；
4. Host 半身把「谁替换了谁」记进版本链（`$DSH_HOME/prompt-rewrite/chains.json`，只存会话 id
   与索引，不存对话内容），并通过同源路由 `GET /api/prompt-rewrite/chain`、
   `POST /api/prompt-rewrite/record`、`POST /api/prompt-rewrite/move` 提供给前端。

「还原上一版」= 取消归档目标版本 → 打开它 → 归档当前版本；「重做下一版」是反向操作。
因此版本可以来回切换，旧内容不会丢。

核心扩展点是 `conversation.chat.node` 的 `user` 渲染位（用显式 `priority` 遮蔽宿主渲染器）和
`conversation.input.dock` 的版本条入口；没有修改 DSH 本身。

## 已知限制

- 改写必然产生一个新的会话 id（日志不可变），插件用「旧会话归档 + 自动切换」让它看起来是原地重开；
  被归档的版本可从归档恢复，也可用版本条还原。
- 「回退」只回退**对话上下文**：之前任务在工作区里已经产生的文件/命令结果不会被撤销。
- 只处理轮次之间的用户消息；任务进行中投递的 steering 行仍由宿主渲染。
  已经在排队、尚未开始执行的指令由宿主自带的 Queue Dock 负责编辑。
- 消息自带的图片/文件附件不会带进改写后的指令（编辑框会提示）。
- 版本链依赖 Host 路由；如果 Host 没有 `webServer`，编辑仍可用，但版本条不出现。
- 与 DSH 的插槽 API 绑定：`conversation.chat.node`（`user` key）、
  `conversation.chat.user.content` Factory、`conversation.input.dock`。
  宿主大版本改动时需要跟进适配（开发时基于 DSH Desktop 0.2.2-rc.1）。
- 非 DeepSeek 官方项目，仅为社区插件。

## 许可证

本项目采用 **GNU Affero General Public License v3.0 or later（AGPL-3.0-or-later）**：
强制公开源码的强 copyleft 协议。分发、修改，或把它作为网络服务提供时，
都必须以同一协议公开对应源码。详见 [LICENSE](LICENSE)。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
