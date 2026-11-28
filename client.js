/**
 * dsh-prompt-rewrite — browser half.
 *
 * ## What it does
 *
 * Every durable *user* message in the conversation gets a small action strip
 * (time · copy · edit). The edit action replaces the bubble with an inline
 * editor seeded with the literal text that was sent. Saving:
 *
 *   1. forks the Session at the event *before* that message (`atSeq = seq - 1`),
 *      so the replacement inherits every earlier turn but not this instruction;
 *   2. submits the rewritten text through the Session-scoped `conversation`
 *      service (the same path the composer uses: Host admission, delivery, a
 *      fresh Turn — i.e. the task really starts over from the edited prompt);
 *   3. gives the replacement the same title, opens it, and archives the replaced
 *      conversation, so the sidebar keeps one conversation without a branch.
 *
 * DSH session logs are append-only and expose no in-place rewrite, so a fork is
 * the only supported rewind; hiding the replaced copy is what makes it feel like
 * editing the same conversation. The archived copy stays recoverable.
 *
 * ## Why the node renderer is replaced
 *
 * Chat exposes no action seat on user rows (`conversation.chat.assistant-actions`
 * is assistant-only and `conversation.chat.user.before` is a source-decoration
 * chain that carries no message identity). The supported way to own one keyed
 * Chat node is to register the same key — `conversation.chat.node` key `user` —
 * and the node payload (`seq`, `time`, `content`, `source`) is exactly what the
 * editor needs. The shipped user content (text transforms, image attachments,
 * file cards, reference chips) is reused through the
 * `conversation.chat.user.content` Factory, so nothing about message rendering
 * is re-implemented here.
 *
 * ## When editing is refused
 *
 * - the Session's Turn is running (`useSession(...).running`) — the action stays
 *   read-only until it settles, matching "only edit while not executing";
 * - the message is the first event of the log (no prefix to fork from).
 *
 * Queued instructions that have not started yet are already editable in the
 * shipped Queue Dock above the composer; this plugin covers the sent transcript.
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
      hint: '保存后会回退到这条消息之前、重新开始任务；旧版本自动归档，之后可在输入框上方一键「还原上一版」。',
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
      empty: '指令不能为空',
      saveFailed: '改写失败：{message}',
    };

    const EN = {
      copy: 'Copy',
      copied: 'Copied',
      edit: 'Edit this instruction',
      editRunning: 'A task is running; edit once it finishes',
      editFirst: 'This is the first message of the session; there is no history to rewind',
      hint: 'Saving rewinds to before this message and restarts the task. The previous version is archived and can be restored from the bar above the composer.',
      attachmentsHint: 'Attachments of the original message are not carried over.',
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
      empty: 'The instruction cannot be empty',
      saveFailed: 'Rewrite failed: {message}',
    };

    // ── Styles ────────────────────────────────────────────────────────────────
    // Theme tokens only; the action strip mirrors the shipped user-row actions
    // (28px hit boxes, tertiary label color, hover reveal) so the addition looks
    // like a built-in control.
    const CSS = `
      .dpr_row{flex-direction:column;align-items:flex-end;gap:6px;display:flex}
      .dpr_actions{height:calc(28px + var(--dsh-content-font-delta,0px));align-items:center;gap:8px;display:flex;opacity:0;transition:opacity 80ms}
      .dpr_row:hover .dpr_actions,.dpr_row:focus-within .dpr_actions{opacity:1}
      @media (hover:none){.dpr_actions{opacity:1}}
      .dpr_time{font-size:var(--dsh-content-font-size-secondary,13px);line-height:calc(24px + var(--dsh-content-font-delta,0px));color:var(--dsw-alias-label-tertiary);white-space:nowrap;padding-right:12px}
      .dpr_action{width:calc(28px + var(--dsh-content-font-delta,0px));height:calc(28px + var(--dsh-content-font-delta,0px));border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-tertiary);cursor:pointer;background:0 0;border:none;justify-content:center;align-items:center;padding:6px;display:inline-flex}
      .dpr_action svg{width:calc(15px + var(--dsh-content-font-delta,0px));height:calc(15px + var(--dsh-content-font-delta,0px))}
      .dpr_action:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
      .dpr_action[data-unavailable]{cursor:default;opacity:.4}
      .dpr_action[data-unavailable]:hover{color:var(--dsw-alias-label-tertiary);background:0 0}
      .dpr_action:focus-visible{outline:calc(var(--dsw-focus-ring-width,2px)) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:1px}
      .dpr_editor{width:min(calc(var(--dsh-chat-content-width,748px) * .702),92%);box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:12px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-1);text-align:left}
      .dpr_textarea{width:100%;box-sizing:border-box;min-height:72px;max-height:320px;resize:vertical;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:var(--dsh-content-font-size,14px);line-height:calc(22px + var(--dsh-content-font-delta,0px));padding:10px 12px}
      .dpr_textarea:focus{outline:none;border-color:var(--dsw-alias-border-l3);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary)}
      .dpr_hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
      .dpr_scope{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
      .dpr_scopeWarn{color:var(--dsw-alias-state-warn-primary,var(--dsw-alias-label-primary))}
      .dpr_keys{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-caption)}
      .dpr_error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
      .dpr_buttons{display:flex;justify-content:flex-end;align-items:center;gap:8px}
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
      .dpr_fallbackBubble{max-width:min(calc(var(--dsh-chat-content-width,748px) * .702),82%);white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary);font-size:var(--dsh-content-font-size,14px);line-height:calc(22px + var(--dsh-content-font-delta,0px))}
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

    const IconCopy = () => h('svg', iconBase, [
      h('rect', { key: 'a', x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.8 }),
      h('path', { key: 'b', d: 'M10.5 5.5V4.3c0-1-.8-1.8-1.8-1.8H4.3c-1 0-1.8.8-1.8 1.8v4.4c0 1 .8 1.8 1.8 1.8h1.2' }),
    ]);

    const IconCheck = () => h('svg', iconBase, [
      h('path', { key: 'a', d: 'M3.2 8.6l3 3 6.6-7' }),
    ]);

    const IconPencil = () => h('svg', iconBase, [
      h('path', { key: 'a', d: 'M11.1 2.6a1.7 1.7 0 0 1 2.4 2.4l-7.6 7.6-3.2.8.8-3.2z' }),
      h('path', { key: 'b', d: 'M9.9 3.8l2.3 2.3' }),
    ]);

    // ── Content helpers (mirror the shipped user row) ─────────────────────────
    /**
     * Split durable prompt blocks into the three shapes the user-content Factory
     * consumes. Kept byte-compatible with the shipped splitter.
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

    function pad2(value) {
      return value < 10 ? '0' + value : String(value);
    }

    /** 24-hour clock, with the date when the message is not from today. */
    function formatClock(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return '';
      const d = new Date(ms);
      const now = new Date();
      const clock = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
      if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) return clock;
      const date = d.getFullYear() === now.getFullYear() ? d.getMonth() + 1 + '/' + d.getDate() : d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate();
      return date + ' ' + clock;
    }

    /** Copy text through the clipboard API, falling back to a hidden textarea. */
    async function copyText(text) {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch {
        // fall through to the selection fallback
      }
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        return ok;
      } catch {
        return false;
      }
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
       * Replacement renderer for the durable `user` Chat node.
       * @param {any} props owner currency (node, loadImage, renderFactorySlot,
       *   t) plus standard Session props.
       */
      function PromptRow(props) {
        const node = props.node;
        const data = (node && node.data) || {};
        const sessionId = props.sessionId;
        const tr = typeof props.t === 'function' ? props.t : bound;

        const [editing, setEditing] = useState(false);
        const [draft, setDraft] = useState('');
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState('');
        const [copied, setCopied] = useState(false);
        const [confirmArmed, setConfirmArmed] = useState(false);
        const areaRef = useRef(null);
        const copyTimer = useRef(null);

        // Running state decides editability: a Turn in flight must settle first.
        const useSessionHook = props.useSession;
        const running = typeof useSessionHook === 'function'
          ? useSessionHook(snapshot => snapshot !== undefined && snapshot.running === true) === true
          : false;

        useEffect(() => () => {
          if (copyTimer.current !== null) clearTimeout(copyTimer.current);
        }, []);

        const content = Array.isArray(data.content) ? data.content : [];
        const parts = useMemo(() => contentParts(content), [content]);
        const text = parts.text;
        const seq = typeof data.seq === 'number' ? data.seq : undefined;
        const rewritable = typeof seq === 'number' && seq > 0;
        const canEdit = rewritable && !running;
        const reason = !rewritable ? tr('editFirst') : running ? tr('editRunning') : '';

        // How many later instructions a rewind would replace. The selector stays
        // cheap while the editor is closed, so each row costs one stored value.
        const useChatHook = props.useChat;
        const laterInstructions = typeof useChatHook === 'function'
          ? (useChatHook(snapshot => {
            if (!editing || typeof seq !== 'number' || snapshot === undefined || snapshot === null) return 0;
            const nodes = snapshot.nodes;
            if (!nodes || typeof nodes.values !== 'function') return 0;
            let count = 0;
            for (const candidate of nodes.values()) {
              if (candidate === undefined || (candidate.kind !== 'user' && candidate.kind !== 'steering')) continue;
              const nodeSeq = candidate.data && typeof candidate.data.seq === 'number' ? candidate.data.seq : undefined;
              if (nodeSeq !== undefined && nodeSeq > seq) count += 1;
            }
            return count;
          }) ?? 0)
          : 0;

        const prepared = useMemo(() => ({
          text: parts.text,
          attachments: parts.attachments,
          extraBlocks: parts.rest,
          ...(data.referenceLabels === undefined ? {} : { referenceLabels: data.referenceLabels }),
        }), [parts, data.referenceLabels]);

        const facts = useMemo(() => ({
          ...(data.referenceLabels === undefined ? {} : { sessionLabels: data.referenceLabels }),
          ...(data.skillNames === undefined ? {} : { skillNames: data.skillNames }),
        }), [data.referenceLabels, data.skillNames]);

        const contentNode = typeof props.renderFactorySlot === 'function'
          ? props.renderFactorySlot('conversation.chat.user.content', {
            content: prepared,
            loadImage: props.loadImage,
            facts,
            interactive: true,
          })
          : h('div', { className: 'dpr_fallbackBubble' }, parts.text);

        const onCopy = useCallback(() => {
          copyText(text).then(ok => {
            if (!ok) return;
            setCopied(true);
            if (copyTimer.current !== null) clearTimeout(copyTimer.current);
            copyTimer.current = setTimeout(() => setCopied(false), 1500);
          });
        }, [text]);

        const beginEdit = useCallback(() => {
          if (!canEdit) return;
          setDraft(text);
          setError('');
          setConfirmArmed(false);
          setEditing(true);
        }, [canEdit, text]);

        const cancelEdit = useCallback(() => {
          if (busy) return;
          setEditing(false);
          setError('');
          setConfirmArmed(false);
        }, [busy]);

        useEffect(() => {
          if (!editing) return;
          const area = areaRef.current;
          if (!area) return;
          area.focus();
          const end = area.value.length;
          area.setSelectionRange(end, end);
        }, [editing]);

        const save = useCallback(async () => {
          if (busy || !canEdit || typeof sessionId !== 'string') return;
          const next = draft;
          if (next.trim() === '') {
            setError(tr('empty'));
            return;
          }
          setBusy(true);
          setError('');
          const uiWorkspace = workspaceService(ctx);
          let childId;
          let handedOver = false;
          try {
            // DSH session logs are append-only: the closest supported operation to
            // an in-place rewind is a fork at the prefix before the edited message.
            // To make it feel in place, the replacement takes the same title where
            // the title generator allows it, and the replaced conversation is
            // archived instead of left beside it.
            childId = await sessions.fork({ sessionId, atSeq: seq - 1 });
            await sessions.using(childId, { source: 'prompt-rewrite' }, async () => {
              const scoped = sessions.scope(childId);
              const conversation = scoped && typeof scoped.get === 'function' ? scoped.get('conversation') : undefined;
              if (!conversation || typeof conversation.send !== 'function') {
                throw new Error('conversation service unavailable in the forked session');
              }
              await conversation.send(next);
            });
            // Best effort: the title generator may retitle the replacement from the
            // edited prompt, which still reads as one conversation.
            try {
              const row = sessions.list && typeof sessions.list.getSnapshot === 'function'
                ? sessions.list.getSnapshot().byId[sessionId]
                : undefined;
              const title = row && (typeof row.title === 'string' && row.title !== '' ? row.title : row.displayTitle);
              if (typeof title === 'string' && title !== '' && typeof sessions.rename === 'function') {
                await sessions.rename(childId, title);
              }
            } catch (error) {
              console.warn('[dsh-prompt-rewrite] could not keep the conversation title', error);
            }
            // Remember which conversation this one replaced, so the replacement
            // can offer 「还原上一版」/「重做」 through the Host chain store.
            try {
              const recorded = await hostJson('/record', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ from: sessionId, to: childId, seq }),
              });
              if (recorded && recorded.error) console.warn('[dsh-prompt-rewrite] could not record the rewrite', recorded.error);
            } catch (error) {
              console.warn('[dsh-prompt-rewrite] could not record the rewrite', error);
            }
            setEditing(false);
            setDraft('');
            setConfirmArmed(false);
            handedOver = true;
            try {
              if (uiWorkspace && typeof uiWorkspace.openSession === 'function') uiWorkspace.openSession(childId);
            } catch (error) {
              console.warn('[dsh-prompt-rewrite] could not open the replacement conversation', error);
            }
            // Retire the replaced conversation so no second branch sits in the list.
            try {
              if (uiWorkspace && typeof uiWorkspace.archiveSession === 'function') {
                await uiWorkspace.archiveSession(sessionId, { stopActivity: true });
              }
            } catch (error) {
              console.warn('[dsh-prompt-rewrite] could not archive the replaced conversation', error);
            }
          } catch (cause) {
            const message = cause && cause.message ? cause.message : String(cause);
            setError(tr('saveFailed', { message }));
            // A fork that never received the rewritten prompt is a dead branch:
            // retire it so a failed attempt leaves the conversation list unchanged.
            if (!handedOver && typeof childId === 'string' && uiWorkspace && typeof uiWorkspace.archiveSession === 'function') {
              try { await uiWorkspace.archiveSession(childId, { stopActivity: true }); } catch { /* best effort */ }
            }
          } finally {
            setBusy(false);
          }
        }, [busy, canEdit, draft, sessionId, seq, sessions, ctx, tr]);

        const onKeyDown = useCallback(event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            cancelEdit();
            return;
          }
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.stopPropagation();
            void save();
          }
        }, [cancelEdit, save]);

        const actions = h('div', { className: 'dpr_actions' }, [
          h('span', { key: 'time', className: 'dpr_time' }, formatClock(data.time)),
          h('button', {
            key: 'copy',
            type: 'button',
            className: 'dpr_action',
            title: copied ? tr('copied') : tr('copy'),
            'aria-label': copied ? tr('copied') : tr('copy'),
            onClick: onCopy,
          }, copied ? h(IconCheck) : h(IconCopy)),
          h('button', {
            key: 'edit',
            type: 'button',
            className: 'dpr_action',
            title: canEdit ? tr('edit') : reason,
            'aria-label': tr('edit'),
            'aria-disabled': canEdit ? undefined : true,
            'data-unavailable': canEdit ? undefined : true,
            onClick: beginEdit,
          }, h(IconPencil)),
        ]);

        const editor = h('div', { className: 'dpr_editor', role: 'group', 'aria-label': tr('edit') }, [
          h('textarea', {
            key: 'area',
            ref: areaRef,
            className: 'dpr_textarea',
            value: draft,
            rows: Math.min(10, Math.max(3, draft.split('\n').length)),
            spellCheck: false,
            'aria-label': tr('edit'),
            onChange: event => {
              setDraft(event.target.value);
              setConfirmArmed(false);
              if (error !== '') setError('');
            },
            onKeyDown,
          }),
          parts.attachments.length > 0
            ? h('p', { key: 'attachments', className: 'dpr_hint' }, tr('attachmentsHint'))
            : null,
          laterInstructions > 0
            ? h('p', { key: 'scope', className: 'dpr_scope dpr_scopeWarn' }, tr('scopeReplace', { n: laterInstructions }) + ' ' + tr('scopeReplaceHint'))
            : h('p', { key: 'scope', className: 'dpr_scope' }, tr('scopeKeep')),
          h('p', { key: 'hint', className: 'dpr_hint' }, tr('hint')),
          h('p', { key: 'keys', className: 'dpr_keys' }, tr('keys')),
          error !== '' ? h('p', { key: 'error', className: 'dpr_error', role: 'alert' }, error) : null,
          h('div', { key: 'buttons', className: 'dpr_buttons' }, [
            h('button', {
              key: 'cancel',
              type: 'button',
              className: 'dpr_btn',
              disabled: busy,
              onClick: cancelEdit,
            }, tr('cancel')),
            h('button', {
              key: 'save',
              type: 'button',
              className: 'dpr_btn dpr_btnPrimary',
              disabled: busy || draft.trim() === '' || draft === text,
              onClick: () => {
                // Replacing later instructions is not undoable from the editor, so
                // older edits ask for a second click; the latest one does not.
                if (laterInstructions > 0 && !confirmArmed) {
                  setConfirmArmed(true);
                  return;
                }
                void save();
              },
            }, busy ? tr('saving') : (laterInstructions > 0 && confirmArmed ? tr('confirmReplace') : tr('save'))),
          ]),
        ]);

        return h('div', { className: 'dpr_row' }, editing
          ? [h(React.Fragment, { key: 'editor' }, editor)]
          : [
            h(React.Fragment, { key: 'content' }, contentNode),
            h(React.Fragment, { key: 'actions' }, actions),
          ]);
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

      // A keyed slot refuses a duplicate key at the same priority; shadow the
      // shipped occupant (priority 0) explicitly — the lowest priority renders.
      ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
        name: 'conversation.chat.node',
        key: 'user',
        priority: -100,
        locale: NS,
      }, PromptRow));

      exports.__test = { contentParts, formatClock, ZH, EN };
    }

    exports.inject = ['slots', 'locale', 'sessions', 'uiWorkspace'];
    exports.apply = apply;
    exports.name = 'dsh-prompt-rewrite';
    return module.exports;
  },
});
