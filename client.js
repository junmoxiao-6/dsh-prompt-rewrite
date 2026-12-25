/**
 * dsh-prompt-rewrite — browser half (DSH 0.3.0-rc.4).
 *
 * Adds a pencil action to every durable user message through the official
 * `conversation.chat.user-actions` list slot. Clicking it opens an editor
 * modal pre-filled with the literal sent text:
 *
 *   - text is editable immediately; nothing is scanned on open;
 *   - in the background a Turn Rewind checkpoint preview is requested, so when
 *     a pre-turn file snapshot exists the modal offers "restore project files
 *     too" (enabled by default when files actually differ);
 *   - saving forks the Session at the prefix before the edited message, sends
 *     the rewritten prompt, opens the replacement and archives the old copy.
 *
 * File restore uses the Change Ledger engine of @anionex/dsh-turn-rewind
 * (host routes `/turn-rewind`) when that plugin is installed. Without it (or
 * for old turns without a checkpoint) editing & rerunning still works; only the
 * optional file restore is skipped. Turn Rewind's own DOM "回退" trigger is
 * hidden while this plugin is enabled so every message has one edit entry.
 *
 * @module dsh-prompt-rewrite/client
 */

window.__ModuleLoader__.load({
  id: 'dsh-prompt-rewrite',
  factory: require => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;
    const { createPortal } = require('react-dom');

    /** Locale namespace owned by this plugin. */
    const NS = 'promptRewrite';

    /** Same-origin routes served by this bundle's Host half. */
    const ROUTE_PREFIX = '/api/prompt-rewrite';

    // ── Copy ──────────────────────────────────────────────────────────────────
    const ZH = {
      copy: '复制',
      copied: '已复制',
      edit: '改写这条指令',
      editRunning: '任务进行中，结束后才能改写',
      editFirst: '这是会话里的第一条消息，没有可回退的历史',
      dialogTitle: '改写这条指令',
      dialogDesc: '修改后保存，会回退到这条消息之前并重新开始任务。',
      hint: '保存后会从这条消息之前开一个新会话重新执行；旧对话会自动归档，输入框上方可一键「还原上一版」。',
      attachmentsHint: '原消息的附件不会带入新指令。',
      scopeKeep: '只会重跑这一条指令，它前面的对话与结果完整保留。',
      scopeReplace: '这条之后还有 {n} 条指令，会被一并替换。',
      scopeReplaceHint: '旧版本自动归档，可找回。',
      keys: 'Ctrl/⌘ + Enter 保存 · Esc 取消',
      cancel: '取消',
      save: '保存并重跑',
      confirmReplace: '再点一次确认替换',
      historyLabel: '版本 {index}/{total}',
      undo: '还原上一版',
      redo: '重做下一版',
      restoreBusy: '切换中…',
      restoreFailed: '还原失败：{message}',
      saving: '重启中…',
      restoring: '正在恢复项目文件并重启…',
      empty: '指令不能为空',
      saveFailed: '改写失败：{message}',
      saveFailedAfterRestore: '项目文件已恢复，但新指令没能发送：{message}',
      fileSection: '项目文件',
      fileChecking: '正在后台检查可恢复的项目文件…（不影响先改字）',
      fileAvailable: '同时把项目文件恢复到这条消息之前（{n} 个文件）',
      fileAvailableHint: '使用 Turn Rewind 变更账本；保存时先自动保存救援快照，恢复后再重跑新指令。',
      fileNone: '这条消息发送前的项目文件与当前完全一致，无需恢复。',
      fileUnavailable: '这条消息没有可用的文件检查点；保存时只改写指令并重跑。',
      fileBlocked: '其他会话正在使用这个项目目录，暂时不能恢复文件；保存时只改写指令并重跑。',
      fileFailed: '文件检查点不可用：{message}',
      fileRestored: '项目文件已恢复。',
    };

    const EN = {
      copy: 'Copy',
      copied: 'Copied',
      edit: 'Edit this instruction',
      editRunning: 'The task is running; it can be edited after it settles',
      editFirst: 'This is the first message in the session; there is no earlier history to fork from',
      dialogTitle: 'Edit this instruction',
      dialogDesc: 'Saving rewinds to before this message and starts the task again.',
      hint: 'Saving starts a new conversation from before this message; the old one is archived and can be restored from the bar above the composer.',
      attachmentsHint: 'Attachments from the original message are not carried into the new instruction.',
      scopeKeep: 'Only this instruction reruns; the earlier conversation and results are preserved.',
      scopeReplace: '{n} later instruction(s) will be replaced too.',
      scopeReplaceHint: 'The old version is archived and can be recovered.',
      keys: 'Ctrl/⌘ + Enter to save · Esc to cancel',
      cancel: 'Cancel',
      save: 'Save and rerun',
      confirmReplace: 'Click again to confirm replacement',
      historyLabel: 'Version {index}/{total}',
      undo: 'Restore previous',
      redo: 'Redo next',
      restoreBusy: 'Switching…',
      restoreFailed: 'Restore failed: {message}',
      saving: 'Restarting…',
      restoring: 'Restoring project files and restarting…',
      empty: 'The instruction cannot be empty',
      saveFailed: 'Rewrite failed: {message}',
      saveFailedAfterRestore: 'Project files were restored, but the new instruction could not be sent: {message}',
      fileSection: 'Project files',
      fileChecking: 'Checking recoverable project files in the background… (you can edit meanwhile)',
      fileAvailable: 'Also restore project files to before this message ({n} files)',
      fileAvailableHint: 'Uses the Turn Rewind change ledger; a rescue snapshot is saved before restoring, then the new instruction reruns.',
      fileNone: 'Project files already match the state before this message; nothing to restore.',
      fileUnavailable: 'No file checkpoint is available for this message; only the instruction will be rewritten and rerun.',
      fileBlocked: 'Another conversation is using this project directory, so files cannot be restored right now; only the instruction will rerun.',
      fileFailed: 'File checkpoint unavailable: {message}',
      fileRestored: 'Project files restored.',
    };

    // ── Styles ────────────────────────────────────────────────────────────────
    // Theme tokens only; the action button mirrors the shipped user-row actions
    // (28px hit boxes, tertiary label color, hover reveal).
    const CSS = `
      .dpr_action{width:calc(28px + var(--dsh-content-font-delta,0px));height:calc(28px + var(--dsh-content-font-delta,0px));border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-tertiary);cursor:pointer;background:0 0;border:none;justify-content:center;align-items:center;padding:6px;display:inline-flex}
      .dpr_action svg{width:calc(15px + var(--dsh-content-font-delta,0px));height:calc(15px + var(--dsh-content-font-delta,0px))}
      .dpr_action:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
      .dpr_action[data-unavailable]{cursor:default;opacity:.4}
      .dpr_action[data-unavailable]:hover{color:var(--dsw-alias-label-tertiary);background:0 0}
      .dpr_action:focus-visible{outline:calc(var(--dsw-focus-ring-width,2px)) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
      .dpr_overlay{position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.36);display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
      .dpr_modal{width:min(700px,100%);max-height:88vh;overflow:auto;box-sizing:border-box;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);box-shadow:0 16px 48px rgba(0,0,0,.28);padding:18px 18px 16px;display:flex;flex-direction:column;gap:10px;text-align:left}
      .dpr_title{margin:0;font-size:16px;line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary)}
      .dpr_desc{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
      .dpr_textarea{width:100%;box-sizing:border-box;min-height:104px;max-height:320px;resize:vertical;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:var(--dsh-content-font-size,14px);line-height:calc(22px + var(--dsh-content-font-delta,0px));padding:10px 12px}
      .dpr_textarea:focus{outline:none;border-color:var(--dsw-alias-border-l3);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary)}
      .dpr_hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
      .dpr_scope{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
      .dpr_scopeWarn{color:var(--dsw-alias-state-warn-primary,var(--dsw-alias-label-primary))}
      .dpr_keys{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-caption)}
      .dpr_error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);white-space:pre-wrap;word-break:break-word}
      .dpr_fileBox{margin-top:2px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1));display:flex;flex-direction:column;gap:6px}
      .dpr_fileCheck{display:flex;align-items:flex-start;gap:8px;font-size:13px;line-height:19px;color:var(--dsw-alias-label-primary);cursor:pointer}
      .dpr_fileCheck[data-disabled]{cursor:default;color:var(--dsw-alias-label-tertiary)}
      .dpr_fileCheck input{margin-top:2px;flex:none}
      .dpr_fileStatus{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
      .dpr_buttons{display:flex;justify-content:flex-end;align-items:center;gap:8px;margin-top:2px}
      .dpr_btn{height:32px;padding:0 14px;border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l4);background:0 0;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer}
      .dpr_btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
      .dpr_btnPrimary{background:var(--dsw-alias-button-primary-fill);border-color:transparent;color:var(--dsw-alias-label-primary-foreground)}
      .dpr_btnPrimary:hover:not(:disabled){background:var(--dsw-alias-button-primary-fill);filter:brightness(1.06)}
      .dpr_btn:disabled{opacity:.5;cursor:default}
      .dpr_btn:focus-visible{outline:calc(var(--dsw-focus-ring-width,2px)) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
      .dpr_history{width:fit-content;max-width:100%;box-sizing:border-box;margin:0 auto;display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
      .dpr_historyBtn{height:26px;padding:0 10px;border-radius:var(--dsw-radius-sm);border:.5px solid var(--dsw-alias-border-l4);background:0 0;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
      .dpr_historyBtn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
      .dpr_historyBtn:disabled{opacity:.45;cursor:default}
      .dpr_historyError{color:var(--dsw-alias-state-error-primary)}
      /* One edit entry per message: hide Turn Rewind's own DOM trigger while this plugin is enabled. Its host engine & routes stay available. */
      button.dcl-rewind-trigger{display:none!important}
    `;

    // ── Icons (stroke = currentColor) ─────────────────────────────────────────
    const iconBase = {
      viewBox: '0 0 16 16',
      width: 16,
      height: 16,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.4,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': true,
      focusable: false,
    };

    const IconPencil = () => h('svg', iconBase, [
      h('path', { key: 'a', d: 'M11.1 2.6a1.7 1.7 0 0 1 2.4 2.4l-7.6 7.6-3.2.8.8-3.2z' }),
      h('path', { key: 'b', d: 'M9.9 3.8l2.3 2.3' }),
    ]);

    // ── Content helpers ───────────────────────────────────────────────────────
    /**
     * Split durable prompt blocks into text, attachments and other blocks.
     * @param {unknown} content durable message content blocks.
     * @returns {{text: string, attachments: unknown[], rest: unknown[]}}
     */
    function contentParts(content) {
      const texts = [];
      const attachments = [];
      const rest = [];
      const blocks = Array.isArray(content) ? content : [];
      for (const block of blocks) {
        const b = block || {};
        if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
        else if (b.type === 'image' && b.attachment !== undefined) attachments.push({ type: 'image', image: { attachment: b.attachment } });
        else if (b.type === 'file' && b.attachment !== undefined) attachments.push({ type: 'file', file: b.attachment });
        else rest.push(block);
      }
      return { text: texts.join(''), attachments, rest };
    }

    /** Call one Host route, folding transport and HTTP failures into `{ error }`. */
    async function hostJson(path, init) {
      try {
        const response = await fetch(ROUTE_PREFIX + path, init);
        if (!response.ok) {
          let detail = 'HTTP ' + String(response.status);
          try {
            const body = await response.json();
            if (body && typeof body.error === 'string' && body.error !== '') detail = body.error;
          } catch {
            // keep the status text
          }
          return { error: detail };
        }
        return await response.json();
      } catch (error) {
        return { error: (error && error.message) || String(error) };
      }
    }

    /** Read a Turn Rewind JSON response, folding HTTP errors into `{ error, code }`. */
    async function rewindJson(path, init) {
      try {
        const response = await fetch(path, init);
        const text = await response.text();
        let body;
        try { body = text === '' ? undefined : JSON.parse(text); } catch { body = undefined; }
        if (!response.ok) {
          const raw = body && typeof body.error === 'string' ? body.error : 'HTTP ' + String(response.status);
          const code = body && typeof body.code === 'string' ? body.code : '';
          return { error: raw.replace(/^\[[A-Z_]+\]\s*/, ''), raw, code };
        }
        if (body === null || typeof body !== 'object') return { error: 'invalid response' };
        return body;
      } catch (error) {
        return { error: (error && error.message) || String(error) };
      }
    }

    /** Resolve the workspace navigation service lazily: it may activate after us. */
    function workspaceService(ctx) {
      try {
        if (ctx.uiWorkspace) return ctx.uiWorkspace;
      } catch {
        // fall through
      }
      try {
        return ctx.get('uiWorkspace');
      } catch {
        return undefined;
      }
    }

    /** Find the durable user node currently projected for a message id. */
    function findUserNode(snapshot, messageId) {
      if (!snapshot || !snapshot.nodes || typeof snapshot.nodes.values !== 'function') return undefined;
      for (const node of snapshot.nodes.values()) {
        if (node && node.kind === 'user' && node.data && node.data.messageId === messageId) return node;
      }
      return undefined;
    }

    /**
     * Client plugin entry point.
     * @param {any} ctx Client root Cordis context.
     */
    function apply(ctx) {
      const sessions = ctx.sessions;
      const bound = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : key => key;

      ctx.effect(() => {
        const style = document.createElement('style');
        style.setAttribute('data-plugin', 'dsh-prompt-rewrite');
        style.textContent = CSS;
        document.head.appendChild(style);
        return () => style.remove();
      }, 'dsh-prompt-rewrite: styles');

      ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'dsh-prompt-rewrite: zh dictionary');
      ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'dsh-prompt-rewrite: en dictionary');

      /**
       * Pencil action for `conversation.chat.user-actions` plus its editor modal.
       * @param {any} props owner currency (`messageId`) plus standard Session props.
       */
      function EditAction(props) {
        const messageId = props.messageId;
        const sessionId = props.sessionId;
        const tr = typeof props.t === 'function' ? props.t : bound;
        const useChatHook = props.useChat;
        const useSessionHook = props.useSession;
        const useSessionsHook = props.useSessions;
        const useProjectionHook = props.useProjection;

        // Primitive selectors keep the external-store reads identity-stable.
        const seq = typeof useChatHook === 'function'
          ? useChatHook(snapshot => {
            const node = findUserNode(snapshot, messageId);
            return node && typeof node.data.seq === 'number' ? node.data.seq : undefined;
          })
          : undefined;
        const text = typeof useChatHook === 'function'
          ? (useChatHook(snapshot => {
            const node = findUserNode(snapshot, messageId);
            return node ? contentParts(node.data.content).text : '';
          }) ?? '')
          : '';
        const time = typeof useChatHook === 'function'
          ? (useChatHook(snapshot => {
            const node = findUserNode(snapshot, messageId);
            return node && typeof node.data.time === 'number' ? node.data.time : 0;
          }) ?? 0)
          : 0;
        const attachmentCount = typeof useChatHook === 'function'
          ? (useChatHook(snapshot => {
            const node = findUserNode(snapshot, messageId);
            return node ? contentParts(node.data.content).attachments.length : 0;
          }) ?? 0)
          : 0;

        const running = typeof useSessionHook === 'function'
          ? useSessionHook(snapshot => snapshot !== undefined && snapshot.running === true) === true
          : false;
        const title = typeof useSessionsHook === 'function'
          ? (useSessionsHook(snapshot => {
            const row = snapshot && snapshot.byId ? snapshot.byId[sessionId] : undefined;
            return row && typeof row.title === 'string' && row.title !== '' ? row.title : '';
          }) ?? '')
          : '';
        // Effective model of the source session (latest pending choice wins).
        // Captured here so the replacement session can explicitly inherit it:
        // host fork() only copies events up to the cut and seeds agentOptions
        // from the global default, so a selection recorded after the edited
        // message (or a changed default) would otherwise be lost.
        const sourceModelProjection = typeof useProjectionHook === 'function' ? useProjectionHook('modelSelection') : undefined;
        const sourceModel = (() => {
          if (!sourceModelProjection || typeof sourceModelProjection !== 'object') return null;
          const candidate = sourceModelProjection.next && typeof sourceModelProjection.next === 'object'
            ? sourceModelProjection.next
            : (sourceModelProjection.lastUsed && typeof sourceModelProjection.lastUsed === 'object' ? sourceModelProjection.lastUsed : null);
          if (!candidate || typeof candidate.provider !== 'string' || candidate.provider === '' || typeof candidate.model !== 'string' || candidate.model === '') return null;
          return {
            provider: candidate.provider,
            model: candidate.model,
            ...(typeof candidate.reasoningEffort === 'string' && candidate.reasoningEffort !== '' ? { reasoningEffort: candidate.reasoningEffort } : {}),
          };
        })();

        const [open, setOpen] = useState(false);
        const [draft, setDraft] = useState('');
        const [busy, setBusy] = useState(false);
        const [phase, setPhase] = useState('');
        const [error, setError] = useState('');
        const [confirmArmed, setConfirmArmed] = useState(false);
        const [fileCheck, setFileCheck] = useState({ status: 'idle' });
        const [restoreFiles, setRestoreFiles] = useState(false);
        const areaRef = useRef(null);

        const rewritable = typeof seq === 'number' && seq > 0;
        const canEdit = rewritable && !running;
        const reason = !rewritable ? tr('editFirst') : running ? tr('editRunning') : '';

        // Count later instructions only while the editor is open.
        const laterInstructions = typeof useChatHook === 'function'
          ? (useChatHook(snapshot => {
            if (!open || typeof seq !== 'number' || !snapshot || !snapshot.nodes || typeof snapshot.nodes.values !== 'function') return 0;
            let count = 0;
            for (const candidate of snapshot.nodes.values()) {
              if (!candidate || (candidate.kind !== 'user' && candidate.kind !== 'steering')) continue;
              const nodeSeq = candidate.data && typeof candidate.data.seq === 'number' ? candidate.data.seq : undefined;
              if (nodeSeq !== undefined && nodeSeq > seq) count += 1;
            }
            return count;
          }) ?? 0)
          : 0;

        const beginEdit = useCallback(() => {
          if (!canEdit) return;
          setDraft(text);
          setError('');
          setPhase('');
          setConfirmArmed(false);
          setFileCheck({ status: 'checking' });
          setRestoreFiles(false);
          setOpen(true);
        }, [canEdit, text]);

        const closeEditor = useCallback(() => {
          if (busy) return;
          setOpen(false);
          setError('');
          setConfirmArmed(false);
          setFileCheck({ status: 'idle' });
        }, [busy]);

        // Autofocus the textarea when the modal opens.
        useEffect(() => {
          if (!open) return;
          const area = areaRef.current;
          if (!area) return;
          area.focus();
          const end = area.value.length;
          try { area.setSelectionRange(end, end); } catch { /* ignore */ }
        }, [open]);

        // Background file-checkpoint preview: never blocks opening/typing, and
        // only requests a restore plan when the user actually opens the editor.
        useEffect(() => {
          if (!open || typeof seq !== 'number' || typeof sessionId !== 'string') return undefined;
          let aborted = false;
          setFileCheck({ status: 'checking' });
          setRestoreFiles(false);
          (async () => {
            const preview = await rewindJson('/turn-rewind?sessionId=' + encodeURIComponent(sessionId) + '&messageSeq=' + String(seq), { cache: 'no-store' });
            if (aborted) return;
            if (preview && preview.error !== undefined) {
              setFileCheck({ status: 'unavailable', reason: preview.error });
              return;
            }
            if (preview.status === 'ready') {
              const blocked = (Array.isArray(preview.activeSessionIds) && preview.activeSessionIds.length > 0) || preview.operationChanged === true;
              if (preview.totalChanges === 0) {
                setFileCheck({ status: 'none' });
              } else if (blocked) {
                setFileCheck({ status: 'blocked' });
              } else if (typeof preview.planId === 'string' && typeof preview.confirmation === 'string') {
                setFileCheck({ status: 'ready', preview });
                setRestoreFiles(true);
              } else {
                setFileCheck({ status: 'blocked' });
              }
              return;
            }
            setFileCheck({ status: 'unavailable', reason: preview.reason || preview.status || 'checkpoint unavailable' });
          })().catch(cause => {
            if (!aborted) setFileCheck({ status: 'unavailable', reason: (cause && cause.message) || String(cause) });
          });
          return () => { aborted = true; };
        }, [open, seq, sessionId]);

        const save = useCallback(async () => {
          if (busy || !canEdit || typeof sessionId !== 'string') return;
          const next = draft;
          if (next.trim() === '') {
            setError(tr('empty'));
            return;
          }
          const filePreview = restoreFiles && fileCheck.status === 'ready' ? fileCheck.preview : null;
          setBusy(true);
          setError('');
          setPhase(filePreview ? 'restoring' : 'saving');
          const uiWorkspace = workspaceService(ctx);
          let childId;
          let handedOver = false;
          let filesRestored = false;
          try {
            if (filePreview !== null) {
              const restored = await rewindJson('/turn-rewind', {
                method: 'POST',
                headers: { accept: 'application/json', 'content-type': 'application/json' },
                body: JSON.stringify({
                  mode: 'both',
                  sessionId,
                  messageSeq: seq,
                  checkpointId: filePreview.checkpointId,
                  planId: filePreview.planId,
                  confirmation: filePreview.confirmation,
                }),
              });
              if (restored === null || typeof restored !== 'object' || restored.error !== undefined || typeof restored.sessionId !== 'string') {
                throw new Error('文件恢复失败：' + ((restored && restored.error) || 'unknown error'));
              }
              childId = restored.sessionId;
              filesRestored = true;
            } else {
              // DSH session logs are append-only: fork at the prefix before the message.
              childId = await sessions.fork({ sessionId, atSeq: seq - 1 });
            }
            // Carry the source session's current model selection into the new
            // session. Do this after fork/rewind and before the prompt is sent,
            // so the rerun uses the same provider/model/effort as the conversation
            // the user was looking at, not the global default.
            if (sourceModel !== null) {
              const remote = (() => {
                try { return ctx.remote; } catch { return undefined; }
              })() || (typeof ctx.get === 'function' ? ctx.get('remote') : undefined);
              const selectModel = remote && remote.session && typeof remote.session.selectModel === 'function' ? remote.session.selectModel : undefined;
              if (typeof selectModel !== 'function') {
                throw new Error('当前客户端缺少 remote.session.selectModel，无法继承原会话的模型；已取消重跑');
              }
              const selected = await selectModel.call(remote.session, {
                sessionId: childId,
                provider: sourceModel.provider,
                model: sourceModel.model,
                ...(sourceModel.reasoningEffort === undefined ? {} : { reasoningEffort: sourceModel.reasoningEffort }),
              });
              if (!selected || selected.ok !== true) {
                const detail = selected && selected.error
                  ? `${selected.error.code || 'model-select-failed'}: ${selected.error.message || ''}`.trim()
                  : 'unknown error';
                throw new Error(`无法让新会话继承原会话模型 ${sourceModel.provider}/${sourceModel.model}：${detail}`);
              }
            }
            await sessions.using(childId, { source: 'controllerOperation' }, async reference => {
              const scoped = reference.binding.ctx;
              const conversation = scoped && typeof scoped.get === 'function' ? scoped.get('conversation') : undefined;
              if (!conversation || typeof conversation.send !== 'function') {
                throw new Error('conversation service unavailable in the forked session');
              }
              await conversation.send(next);
              if (typeof title === 'string' && title !== '') {
                try {
                  const renamed = await reference.binding.session.rename(title);
                  if (renamed && renamed.ok === false) console.warn('[dsh-prompt-rewrite] could not keep the conversation title', renamed.error);
                } catch (cause) {
                  console.warn('[dsh-prompt-rewrite] could not keep the conversation title', cause);
                }
              }
            });
            // Remember which conversation this one replaced (for the history bar).
            try {
              const recorded = await hostJson('/record', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ from: sessionId, to: childId, seq }),
              });
              if (recorded && recorded.error) console.warn('[dsh-prompt-rewrite] could not record the rewrite', recorded.error);
            } catch (cause) {
              console.warn('[dsh-prompt-rewrite] could not record the rewrite', cause);
            }
            handedOver = true;
            setOpen(false);
            setDraft('');
            setConfirmArmed(false);
            try {
              if (uiWorkspace && typeof uiWorkspace.openSession === 'function') uiWorkspace.openSession(childId);
            } catch (cause) {
              console.warn('[dsh-prompt-rewrite] could not open the replacement conversation', cause);
            }
            // Retire the replaced conversation so no second branch sits in the list.
            try {
              if (uiWorkspace && typeof uiWorkspace.archiveSession === 'function') {
                await uiWorkspace.archiveSession(sessionId, { stopActivity: true });
              }
            } catch (cause) {
              console.warn('[dsh-prompt-rewrite] could not archive the replaced conversation', cause);
            }
          } catch (cause) {
            const message = cause && cause.message ? cause.message : String(cause);
            setError(tr(filesRestored ? 'saveFailedAfterRestore' : 'saveFailed', { message }));
            // A fork that never received the rewritten prompt is a dead branch.
            if (!handedOver && typeof childId === 'string' && uiWorkspace && typeof uiWorkspace.archiveSession === 'function') {
              try { await uiWorkspace.archiveSession(childId, { stopActivity: true }); } catch { /* best effort */ }
            }
          } finally {
            setBusy(false);
            setPhase('');
          }
        }, [busy, canEdit, draft, sessionId, seq, sessions, ctx, tr, restoreFiles, fileCheck, title, sourceModel]);

        const onKeyDown = useCallback(event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeEditor();
            return;
          }
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.stopPropagation();
            if (draft.trim() !== '' && draft !== text && !(laterInstructions > 0 && !confirmArmed)) void save();
            else if (laterInstructions > 0 && !confirmArmed) setConfirmArmed(true);
          }
        }, [closeEditor, save, draft, text, laterInstructions, confirmArmed]);

        // Keep the standard action-row look: a single icon button.
        const trigger = h('button', {
          key: 'edit',
          type: 'button',
          className: 'dpr_action',
          title: canEdit ? tr('edit') : reason,
          'aria-label': tr('edit'),
          'aria-disabled': canEdit ? undefined : true,
          'data-unavailable': canEdit ? undefined : true,
          onClick: beginEdit,
        }, h(IconPencil));

        let modal = null;
        if (open) {
          let fileBlock = null;
          if (fileCheck.status === 'checking') {
            fileBlock = h('p', { className: 'dpr_fileStatus' }, tr('fileChecking'));
          } else if (fileCheck.status === 'ready') {
            const n = fileCheck.preview.totalChanges;
            fileBlock = h('label', { className: 'dpr_fileCheck' }, [
              h('input', {
                key: 'cb',
                type: 'checkbox',
                checked: restoreFiles,
                disabled: busy,
                onChange: event => setRestoreFiles(event.target.checked),
              }),
              h('span', { key: 'label' }, [
                h('div', { key: 't' }, tr('fileAvailable', { n })),
                h('div', { key: 'h', className: 'dpr_fileStatus', style: { marginTop: '2px' } }, tr('fileAvailableHint')),
              ]),
            ]);
          } else if (fileCheck.status === 'none') {
            fileBlock = h('p', { className: 'dpr_fileStatus' }, tr('fileNone'));
          } else if (fileCheck.status === 'blocked') {
            fileBlock = h('p', { className: 'dpr_fileStatus' }, tr('fileBlocked'));
          } else if (fileCheck.status === 'unavailable') {
            fileBlock = h('p', { className: 'dpr_fileStatus' }, tr('fileUnavailable'));
          }

          modal = createPortal(h('div', {
            className: 'dpr_overlay',
            onMouseDown: event => {
              if (event.target === event.currentTarget) closeEditor();
            },
          }, h('div', {
            className: 'dpr_modal',
            role: 'dialog',
            'aria-modal': true,
            'aria-label': tr('dialogTitle'),
            onKeyDown,
          }, [
            h('h2', { key: 'title', className: 'dpr_title' }, tr('dialogTitle')),
            h('p', { key: 'desc', className: 'dpr_desc' }, tr('dialogDesc')),
            h('textarea', {
              key: 'area',
              ref: areaRef,
              className: 'dpr_textarea',
              value: draft,
              rows: Math.min(10, Math.max(4, draft.split('\n').length)),
              spellCheck: false,
              'aria-label': tr('edit'),
              disabled: busy,
              onChange: event => {
                setDraft(event.target.value);
                setConfirmArmed(false);
                if (error !== '') setError('');
              },
            }),
            attachmentCount > 0
              ? h('p', { key: 'attachments', className: 'dpr_hint' }, tr('attachmentsHint'))
              : null,
            laterInstructions > 0
              ? h('p', { key: 'scope', className: 'dpr_scope dpr_scopeWarn' }, tr('scopeReplace', { n: laterInstructions }) + ' ' + tr('scopeReplaceHint'))
              : h('p', { key: 'scope', className: 'dpr_scope' }, tr('scopeKeep')),
            h('p', { key: 'hint', className: 'dpr_hint' }, tr('hint')),
            h('div', { key: 'files', className: 'dpr_fileBox' }, [
              h('div', { key: 'fs', className: 'dpr_scope' }, tr('fileSection')),
              fileBlock,
            ]),
            h('p', { key: 'keys', className: 'dpr_keys' }, tr('keys')),
            error !== '' ? h('p', { key: 'error', className: 'dpr_error', role: 'alert' }, error) : null,
            h('div', { key: 'buttons', className: 'dpr_buttons' }, [
              h('button', {
                key: 'cancel',
                type: 'button',
                className: 'dpr_btn',
                disabled: busy,
                onClick: closeEditor,
              }, tr('cancel')),
              h('button', {
                key: 'save',
                type: 'button',
                className: 'dpr_btn dpr_btnPrimary',
                disabled: busy || draft.trim() === '' || draft === text,
                onClick: () => {
                  // Replacing later instructions asks for a second click; the latest edit does not.
                  if (laterInstructions > 0 && !confirmArmed) {
                    setConfirmArmed(true);
                    return;
                  }
                  void save();
                },
              }, busy ? tr(fileCheck.status === 'ready' && restoreFiles ? 'restoring' : 'saving') : (laterInstructions > 0 && confirmArmed ? tr('confirmReplace') : tr('save'))),
            ]),
          ])), document.body);
        }

        return h(React.Fragment, null, trigger, modal);
      }

      /**
       * Restore bar above the composer: shows the rewrite version and moves one
       * version back/forward by unarchiving the target conversation, opening it
       * and archiving the one being left. Renders nothing outside a chain.
       * @param {any} props session-scoped slot props (sessionId, t).
       */
      function RestoreBar(props) {
        const sessionId = props.sessionId;
        const tr = typeof props.t === 'function' ? props.t : bound;
        const [chain, setChain] = useState(null);
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState('');

        const refresh = useCallback(async () => {
          if (typeof sessionId !== 'string' || sessionId === '') return;
          const info = await hostJson('/chain?session=' + encodeURIComponent(sessionId));
          if (info && typeof info.error !== 'string') setChain(info);
        }, [sessionId]);

        useEffect(() => {
          setChain(null);
          setError('');
          void refresh();
        }, [refresh]);

        const move = useCallback(async direction => {
          if (busy) return;
          setBusy(true);
          setError('');
          try {
            const result = await hostJson('/move', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ session: sessionId, dir: direction }),
            });
            if (result === null || typeof result !== 'object' || typeof result.target !== 'string') {
              throw new Error((result && result.error) || 'no target version');
            }
            const uiWorkspace = workspaceService(ctx);
            if (uiWorkspace === undefined || typeof uiWorkspace.openSession !== 'function') {
              throw new Error('workspace service unavailable');
            }
            try { await uiWorkspace.unarchiveSession(result.target); } catch { /* already active */ }
            uiWorkspace.openSession(result.target);
            try { await uiWorkspace.archiveSession(sessionId, { stopActivity: true }); } catch { /* best effort */ }
          } catch (cause) {
            setError(tr('restoreFailed', { message: (cause && cause.message) || String(cause) }));
            void refresh();
          } finally {
            setBusy(false);
          }
        }, [busy, ctx, refresh, sessionId, tr]);

        if (chain === null || typeof chain.versions !== 'number' || chain.versions < 2) return null;
        return h('div', { className: 'dpr_history' }, [
          h('span', { key: 'label' }, tr('historyLabel', { index: Number(chain.index) + 1, total: chain.versions })),
          h('button', {
            key: 'undo',
            type: 'button',
            className: 'dpr_historyBtn',
            disabled: busy || chain.canUndo !== true,
            onClick: () => { void move('undo'); },
          }, tr('undo')),
          h('button', {
            key: 'redo',
            type: 'button',
            className: 'dpr_historyBtn',
            disabled: busy || chain.canRedo !== true,
            onClick: () => { void move('redo'); },
          }, tr('redo')),
          error !== ''
            ? h('span', { key: 'error', className: 'dpr_historyError', role: 'alert' }, error)
            : busy ? h('span', { key: 'busy' }, tr('restoreBusy')) : null,
        ]);
      }

      ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
        name: 'conversation.input.dock',
        id: 'prompt-rewrite-history',
        order: 5,
        locale: NS,
      }, RestoreBar));

      // DSH 0.3.0 exposes an official list slot on every durable user message.
      ctx.slots.inject('conversation.chat.user-actions', () => ctx.slots.register({
        name: 'conversation.chat.user-actions',
        id: 'prompt-rewrite-edit',
        order: 10,
        locale: NS,
      }, EditAction));

      exports.__test = { contentParts, ZH, EN };
    }

    exports.inject = ['slots', 'locale', 'sessions', 'uiWorkspace', 'remote', 'remote.session'];
    exports.apply = apply;
    exports.name = 'dsh-prompt-rewrite';
    return module.exports;
  },
});
