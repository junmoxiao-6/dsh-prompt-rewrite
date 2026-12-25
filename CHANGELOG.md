# Changelog

## 0.3.1 — 2026-12-25

- **修复「重启会话」后模型变回默认/官方模型**：`保存并重跑` 现在会读取原会话当前的
  `modelSelection` 投影（`pending` 优先，其次 `lastUsed`，含 `reasoningEffort`），
  在 fork（或 Turn Rewind 文件回退创建子会话）之后、发送新指令之前，通过
  `remote.session.selectModel` 写进新会话；这样即使模型切换事件发生在被改消息之后，
  或全局默认模型已经不同，新会话仍沿用原会话的模型与思考强度。
- 若设置模型失败，会明确报错并取消本次重跑（不会悄悄用默认/官方模型跑掉对话）。
- 依赖新增 `remote` / `remote.session` 客户端服务。

## 0.3.0 — 2026-12-23

- **适配 DSH 0.3.0-rc.4 / 0.3.0**：不再遮蔽 `conversation.chat.node` 的 `user` 渲染器，改用官方
  `conversation.chat.user-actions` 动作插槽注册 ✏️；保存链路改用 `sessions.using()` +
  `reference.binding.ctx.get('conversation').send()` 与 `reference.binding.session.rename()`。
- **编辑框改为弹窗**：点击立即打开，预填原文并自动聚焦；后台再查询文件检查点，不挡打字。
- **融合 Turn Rewind 的文件回退思路**：若 `@anionex/dsh-turn-rewind` 的 `/turn-rewind` 检查点可用，
  编辑框出现「同时把项目文件恢复到这条消息之前（N 个文件）」（默认勾选）；保存时先经
  `POST /turn-rewind`（`mode:'both'`）恢复文件并保存救援快照，再把新指令发进新会话。
- **优雅降级**：未装/未启用 Turn Rewind、旧消息没有检查点、其他会话正在占用项目目录时，
  提示「只改写指令并重跑」，不会阻塞编辑。
- 启用本插件时隐藏 Turn Rewind 自己注入的 DOM 回退按钮，每条消息只保留一个 ✏️ 入口。
- 保留版本还原条（`/api/prompt-rewrite/*` 与 `conversation.input.dock`）。

## 0.2.0 — 2026-11-28

- **还原 / 重做版本**：改写后，输入框上方出现版本条（`版本 2/2`），可一键「还原上一版」，
  回到之前的版本；也可「重做下一版」前进。切换通过归档/取消归档会话 + Host 版本链完成。
- **Host 版本链存储**：新增 `/api/prompt-rewrite/{chain,record,move}` 同源路由与
  `$DSH_HOME/prompt-rewrite/chains.json`（只记会话 id 与索引，不存对话内容）。
- **影响范围提示**：改最新一条时明确「只会重跑这一条指令，它前面的对话与结果完整保留」；
  改更早的指令时提示「这条之后还有 N 条指令会被一并替换」，并需要二次确认。
- **原地重开**：保存后自动切到新版本、旧版本自动归档，侧栏不出现分叉。
- 失败清理：改写中途失败时归档掉半成品会话，避免留下空分支。

## 0.1.0 — 2026-11-20

- 首版：用户消息悬停出现 `时间 · 复制 · 改写`，编辑框预填原文，保存后从该消息之前回退并重跑。
- 任务进行中禁用改写；会话第一条消息不可回退。
- 复用宿主 `conversation.chat.user.content` Factory 渲染用户内容（Markdown / 图片 / 文件 / 引用）。
- 中英文案、主题变量样式、原生 SVG 图标。
