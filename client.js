/**
 * Session board, browser half.
 *
 * Surfaces:
 * - a compact trigger under the composer;
 * - a floating board panel (portal to `document.body`), or the same board
 *   docked as a native right-sidebar page tab, chosen by the user;
 * - a small "＋ 看板" action beside a text selection in the chat flow.
 *
 * Data lives on the Host half behind the `/session-board` RPC channel; this
 * module only renders it and forwards user intent. Visible copy goes through
 * the client locale service under the `sessionBoard` namespace.
 *
 * The module imports nothing from DSH packages: React comes from the browser
 * module table, as the plugin template requires.
 *
 * @module dsh-session-board
 */

window.__ModuleLoader__.load({
  id: 'dsh-session-board',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback, useMemo } = React

    /** Locale namespace for every visible string. */
    const NS = 'sessionBoard'
    /** Host tab type id; also the key of the two keyed slot registrations. */
    const TAB_ID = 'session-board'
    const TAB_KIND = 'session-board'
    /** localStorage key for the user's last chosen presentation. */
    const MODE_KEY = 'session-board.preferred-mode'

    const ZH = {
      tabTitle: '对话看板',
      open: '看板',
      panelSubtitle: '{outline} 条大纲 · {snippets} 条摘录',
      outline: '大纲',
      snippets: '摘录',
      generate: '生成本轮大纲',
      generating: '生成中…',
      round: '第 {n} 轮',
      outlineEmpty: '还没有大纲。点“生成本轮大纲”，把最近一轮回答压缩成几条要点。',
      snippetsEmpty: '还没有摘录。在回复里选中文字，点浮动出现的“＋ 看板”。',
      addCard: '加入看板',
      selectHint: '勾选卡片后，可以加入上下文或只插入输入框',
      selected: '已选 {n} 条',
      selectAll: '全选',
      selectHintShort: '勾选后可加入上下文',
      addContext: '加入上下文',
      removeContext: '移出上下文',
      oneShot: '仅本条消息',
      delete: '删除',
      deleteSelected: '删除选中',
      clear: '清空',
      confirmClear: '再点一次清空',
      inContext: '上下文中',
      contextStrip: '{n} 条已加入上下文',
      removeAllContext: '全部移出',
      close: '关闭',
      dock: '停靠右栏',
      float: '浮窗显示',
      added: '已加入看板',
      inserted: '已插入输入框',
      addedContext: '已加入上下文',
      removedContext: '已移出上下文',
      deleted: '已删除选中卡片',
      cleared: '看板已清空',
      outlineReady: '大纲已生成',
      loadError: '看板加载失败：{message}',
      actionFailed: '操作失败：{message}',
      outlineFailed: '生成大纲失败：{message}',
      insertFailed: '插入失败：输入框可能正在发送，稍后再试',
      retry: '重试',
      view: '查看看板',
      generateHint: '用当前会话模型总结最近一轮，不会写入聊天记录',
      loadFailed: '看板加载失败',
      loading: '加载中…',
      panelLabel: '对话看板面板',
    }

    const EN = {
      tabTitle: 'Session board',
      open: 'Board',
      panelSubtitle: '{outline} outline · {snippets} excerpts',
      outline: 'Outline',
      snippets: 'Excerpts',
      generate: 'Outline this round',
      generating: 'Generating…',
      round: 'Round {n}',
      outlineEmpty: 'No outline yet. Select “Outline this round” to compress the latest answer into a few points.',
      snippetsEmpty: 'No excerpts yet. Select text in an answer and use the floating “Add to board” action.',
      addCard: 'Add to board',
      selectHint: 'Select cards to add them to context, or insert them into the composer',
      selected: '{n} selected',
      selectAll: 'Select all',
      selectHintShort: 'Select cards to add to context',
      addContext: 'Add to context',
      removeContext: 'Remove from context',
      oneShot: 'One message only',
      delete: 'Delete',
      deleteSelected: 'Delete selected',
      clear: 'Clear',
      confirmClear: 'Click again to clear',
      inContext: 'In context',
      contextStrip: '{n} in context',
      removeAllContext: 'Remove all',
      close: 'Close',
      dock: 'Dock in sidebar',
      float: 'Show floating',
      added: 'Added to the board',
      inserted: 'Inserted into composer',
      addedContext: 'Added to context',
      removedContext: 'Removed from context',
      deleted: 'Selected cards deleted',
      cleared: 'Board cleared',
      outlineReady: 'Outline generated',
      loadError: 'Could not load the board: {message}',
      actionFailed: 'Operation failed: {message}',
      outlineFailed: 'Could not generate the outline: {message}',
      insertFailed: 'Could not insert: the composer may be busy, try again',
      retry: 'Retry',
      view: 'View board',
      generateHint: 'Summarizes the latest round with the session model; nothing is written to the chat.',
      loadFailed: 'Could not load the board',
      loading: 'Loading…',
      panelLabel: 'Session board panel',
    }

    /** CSS injected once by apply and removed with the plugin. */
    const CSS = [
      '.sb-dock{display:flex;align-items:center;gap:8px;min-height:26px;padding:2px 4px 0;font:var(--dsw-font-xxs-12,12px/18px system-ui,sans-serif);color:var(--dsw-alias-label-secondary,#5b6472)}',
      '.sb-dock-btn{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 8px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));background:transparent;color:var(--dsw-alias-label-secondary,#5b6472);cursor:pointer;font:inherit;transition:background-color .12s ease,color .12s ease}',
      '.sb-dock-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));color:var(--dsw-alias-label-primary,#111)}',
      '.sb-dock-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#3b82f6);outline-offset:2px}',
      '.sb-mark{color:var(--dsw-alias-state-business-primary,#2f7ee5);font-size:13px;line-height:1}',
      '.sb-badge{min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:var(--dsw-alias-state-business-primary,#2f7ee5);color:var(--dsw-alias-label-primary-inverted,#fff);font-size:11px;line-height:16px;text-align:center}',
      '.sb-dock-meta{font-size:11px;color:var(--dsw-alias-label-tertiary,#8a93a3)}',
      '.sb-dock-spacer{flex:1}',
      '.sb-toast{display:inline-flex;align-items:center;gap:8px;min-width:0;color:var(--dsw-alias-label-primary,#111)}',
      '.sb-toast-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.sb-toast-action{border:0;background:transparent;padding:0;color:var(--dsw-alias-state-business-primary,#2f7ee5);cursor:pointer;font:inherit;text-decoration:underline;text-underline-offset:2px}',
      '.sb-toast-action:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#3b82f6);outline-offset:2px}',
      '.sb-pill{position:fixed;z-index:90;display:flex;align-items:center;gap:4px;padding:4px;border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.14));box-shadow:var(--dsw-elevation-panel,0 8px 24px rgba(0,0,0,.18))}',
      '.sb-pill button{height:26px;padding:0 10px;border:0;border-radius:7px;background:var(--dsw-alias-state-business-primary,#2f7ee5);color:var(--dsw-alias-label-primary-inverted,#fff);font:var(--dsw-font-xs-13,13px/18px system-ui,sans-serif);cursor:pointer;white-space:nowrap}',
      '.sb-pill button:hover{filter:brightness(1.05)}',
      '.sb-pill button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#3b82f6);outline-offset:2px}',
      '.sb-panel{position:fixed;z-index:60;top:76px;right:20px;bottom:96px;width:min(560px,calc(100vw - 40px));display:flex;flex-direction:column;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));box-shadow:var(--dsw-elevation-panel,0 12px 40px rgba(0,0,0,.22));color:var(--dsw-alias-label-primary,#111);overflow:hidden}',
      '.sb-head{display:flex;align-items:flex-start;gap:10px;padding:12px 14px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1));flex:none}',
      '.sb-title{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}',
      '.sb-title-row{display:flex;align-items:center;gap:8px;font:var(--dsw-font-sm-strong-14,600 14px/20px system-ui,sans-serif);color:var(--dsw-alias-label-primary,#111)}',
      '.sb-sub{font:var(--dsw-font-xxs-12,12px/18px system-ui,sans-serif);color:var(--dsw-alias-label-tertiary,#8a93a3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.sb-head-actions{display:flex;align-items:center;gap:4px;flex:none}',
      '.sb-icon-btn{display:inline-grid;place-items:center;width:26px;height:26px;border-radius:7px;border:0;background:transparent;color:var(--dsw-alias-label-secondary,#5b6472);font:var(--dsw-font-xs-13,13px/1 system-ui,sans-serif);cursor:pointer}',
      '.sb-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#111)}',
      '.sb-icon-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#3b82f6);outline-offset:1px}',
      '.sb-text-btn{border:0;background:transparent;color:var(--dsw-alias-state-business-primary,#2f7ee5);font:var(--dsw-font-xxs-12,12px/16px system-ui,sans-serif);cursor:pointer;padding:2px 4px;border-radius:6px}',
      '.sb-text-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}',
      '.sb-text-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#3b82f6);outline-offset:1px}',
      '.sb-context-strip{display:flex;align-items:center;gap:8px;padding:8px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));background:var(--dsw-alias-interactive-bg-hover,rgba(47,126,229,.06));font:var(--dsw-font-xxs-12,12px/18px system-ui,sans-serif)}',
      '.sb-context-strip b{font-weight:600;color:var(--dsw-alias-label-primary,#111)}',
      '.sb-error{display:flex;align-items:center;gap:8px;margin:8px 12px 0;padding:8px 10px;border:1px solid var(--dsw-alias-state-error-primary,#d14343);border-radius:8px;color:var(--dsw-alias-state-error-primary,#d14343);font:var(--dsw-font-xxs-12,12px/18px system-ui,sans-serif);word-break:break-word}',
      '.sb-error button{margin-left:auto;flex:none;border:1px solid currentColor;background:transparent;color:inherit;border-radius:6px;padding:2px 8px;font:inherit;cursor:pointer}',
      '.sb-lanes{display:grid;grid-template-columns:1.35fr 1fr;gap:10px;padding:10px 12px;flex:1;min-height:0}',
      '.sb-lane{display:flex;flex-direction:column;min-height:0;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1));border-radius:10px;background:var(--dsw-alias-bg-base,#fff);overflow:hidden}',
      '.sb-lane-head{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));flex:none}',
      '.sb-lane-title{font:var(--dsw-font-xs-strong-13,600 13px/18px system-ui,sans-serif);color:var(--dsw-alias-label-primary,#111)}',
      '.sb-lane-count{font:var(--dsw-font-xxs-12,12px/16px system-ui,sans-serif);color:var(--dsw-alias-label-tertiary,#8a93a3)}',
      '.sb-lane-head-spacer{flex:1}',
      '.sb-lane-body{flex:1;min-height:0;overflow:auto;padding:6px;scrollbar-width:thin}',
      '.sb-round-head{display:flex;align-items:baseline;gap:8px;padding:6px 6px 2px;font:var(--dsw-font-xxs-12,12px/16px system-ui,sans-serif);color:var(--dsw-alias-label-tertiary,#8a93a3)}',
      '.sb-round-head b{color:var(--dsw-alias-label-secondary,#5b6472);font-weight:600}',
      '.sb-card{display:flex;align-items:flex-start;gap:8px;padding:7px 8px;border-radius:8px;border:1px solid transparent;transition:background-color .1s ease}',
      '.sb-card:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05))}',
      '.sb-card.sb-selected{background:var(--dsw-alias-interactive-bg-hover,rgba(47,126,229,.1));border-color:var(--dsw-alias-border-l2,rgba(47,126,229,.28))}',
      '.sb-check{flex:none;margin:2px 0 0;accent-color:var(--dsw-alias-state-business-primary,#2f7ee5);width:14px;height:14px;cursor:pointer}',
      '.sb-card-main{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}',
      '.sb-card-text{font:var(--dsw-font-xs-13,13px/1.5 system-ui,sans-serif);color:var(--dsw-alias-label-primary,#111);word-break:break-word;white-space:pre-wrap}',
      '.sb-card-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
      '.sb-chip{display:inline-flex;align-items:center;height:16px;padding:0 6px;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover,rgba(47,126,229,.14));color:var(--dsw-alias-state-business-primary,#2f7ee5);font:var(--dsw-font-xxs-12,11px/16px system-ui,sans-serif);white-space:nowrap}',
      '.sb-card-del{flex:none;border:0;background:transparent;color:var(--dsw-alias-label-tertiary,#8a93a3);font:var(--dsw-font-xxs-12,13px/1 system-ui,sans-serif);cursor:pointer;padding:2px 4px;border-radius:5px;opacity:.75}',
      '.sb-card-del:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.08));color:var(--dsw-alias-label-primary,#111);opacity:1}',
      '.sb-card-del:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#3b82f6);outline-offset:1px}',
      '.sb-empty{margin:6px;padding:16px 12px;border:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.16));border-radius:8px;color:var(--dsw-alias-label-tertiary,#8a93a3);font:var(--dsw-font-xxs-12,12px/1.6 system-ui,sans-serif);text-align:center}',
      '.sb-foot{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 12px;border-top:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1));flex:none}',
      '.sb-foot-hint{font:var(--dsw-font-xxs-12,12px/16px system-ui,sans-serif);color:var(--dsw-alias-label-tertiary,#8a93a3);flex:1;min-width:120px}',
      '.sb-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.14));background:transparent;color:var(--dsw-alias-label-secondary,#5b6472);font:var(--dsw-font-xxs-12,12px/16px system-ui,sans-serif);cursor:pointer;white-space:nowrap}',
      '.sb-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.05));color:var(--dsw-alias-label-primary,#111)}',
      '.sb-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,#3b82f6);outline-offset:1px}',
      '.sb-btn:disabled{opacity:.55;cursor:default}',
      '.sb-btn-primary{background:var(--dsw-alias-state-business-primary,#2f7ee5);border-color:transparent;color:var(--dsw-alias-label-primary-inverted,#fff)}',
      '.sb-btn-primary:hover{background:var(--dsw-alias-state-business-primary,#2f7ee5);filter:brightness(1.06);color:var(--dsw-alias-label-primary-inverted,#fff)}',
      '.sb-btn-danger{color:var(--dsw-alias-state-error-primary,#d14343);border-color:var(--dsw-alias-border-l1,rgba(0,0,0,.14))}',
      '.sb-btn-danger:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(209,67,67,.08));color:var(--dsw-alias-state-error-primary,#d14343)}',
      '.sb-btn-small{height:24px;padding:0 8px;font-size:11px}',
      '.sb-stack{padding:10px 12px;overflow:auto;flex:1;min-height:0;display:flex;flex-direction:column;gap:10px}',
      '.sb-stack .sb-lane{overflow:visible}',
      '.sb-stack .sb-lane-body{overflow:visible}',
      '.sb-tab-toast{display:flex;align-items:center;gap:8px;padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));font:var(--dsw-font-xxs-12,12px/16px system-ui,sans-serif);color:var(--dsw-alias-label-secondary,#5b6472)}',
      '.sb-tab-head{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1));flex:none;font:var(--dsw-font-xxs-12,12px/16px system-ui,sans-serif);color:var(--dsw-alias-label-tertiary,#8a93a3)}',
      '.sb-tab-head-spacer{flex:1}',
      '.sb-spinner{display:inline-block;width:10px;height:10px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2,rgba(0,0,0,.2));border-top-color:var(--dsw-alias-state-business-primary,#2f7ee5);animation:sb-spin .8s linear infinite}',
      '@keyframes sb-spin{to{transform:rotate(360deg)}}',
      '@media (prefers-reduced-motion:reduce){.sb-spinner{animation:none}.sb-card,.sb-btn,.sb-dock-btn{transition:none}}',
      '@media (max-width:640px){.sb-panel{top:64px;right:8px;left:8px;width:auto;bottom:80px}.sb-lanes{grid-template-columns:1fr;grid-template-rows:minmax(0,1fr) minmax(0,1fr)}}',
      '.sb-board{display:flex;flex-direction:column;height:100%;min-height:0}',
      '.sb-panel>.sb-board{flex:1;height:auto;min-height:0}',
    ].join('')

    /** Opens the native right-sidebar tab; null while the sidebar service is unavailable. */
    let openDock = null
    /** Whether the right-sidebar seat exists in this composition. */
    let dockAvailable = false

    /** Call one Host endpoint on the plugin's exact `/api` route. */
    function call(endpoint, payload) {
      return fetch('api/session-board', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint, payload }),
      }).then(async (response) => {
        if (!response.ok) {
          const detail = await response.text().catch(() => '')
          throw new Error(`session board request failed: HTTP ${response.status}${detail === '' ? '' : ` (${detail.slice(0, 120)})`}`)
        }
        const result = await response.json()
        if (result !== null && typeof result === 'object' && result.ok === true) return result.value
        const error = new Error(result?.error?.message ?? 'session board request failed')
        error.code = result?.error?.code
        throw error
      })
    }

    /** Request an open in the user's last chosen presentation. */
    function requestOpen(sessionId) {
      let preferred = 'float'
      try {
        preferred = window.localStorage.getItem(MODE_KEY) === 'dock' ? 'dock' : 'float'
      } catch {
        preferred = 'float'
      }
      if (preferred === 'dock' && openDock !== null) {
        try {
          openDock()
          modeStore.set(sessionId, 'dock')
          modeStore.remember('dock')
          return
        } catch {
          // Fall through to the floating panel when the sidebar refuses.
        }
      }
      modeStore.set(sessionId, 'float')
      modeStore.remember('float')
    }

    /** Open the native sidebar tab from inside the panel, remembering the choice. */
    function dockBoard(sessionId) {
      if (openDock === null) return false
      try {
        openDock()
      } catch {
        return false
      }
      modeStore.set(sessionId, 'dock')
      modeStore.remember('dock')
      return true
    }

    /** Per-session presentation state shared by the composer bar and the tab body. */
    const modeStore = (() => {
      const modes = new Map()
      const listeners = new Set()
      return {
        get(sessionId) {
          return modes.get(sessionId) ?? null
        },
        set(sessionId, mode) {
          if (mode === null) modes.delete(sessionId)
          else modes.set(sessionId, mode)
          for (const listener of [...listeners]) {
            try { listener() } catch { /* one subscriber must not break the others */ }
          }
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
        remember(mode) {
          try {
            window.localStorage.setItem(MODE_KEY, mode)
          } catch {
            // A blocked localStorage must not break the board.
          }
        },
      }
    })()

    /** Subscribe one component to this Session's presentation state. */
    function useBoardMode(sessionId) {
      const read = useCallback(() => modeStore.get(sessionId), [sessionId])
      const [mode, setMode] = useState(read)
      useEffect(() => {
        setMode(read())
        return modeStore.subscribe(() => { setMode(read()) })
      }, [read])
      return mode
    }

    /** Present a short-lived feedback line inside the composer bar. */
    function useFlash() {
      const [toast, setToast] = useState(null)
      const timer = useRef(0)
      useEffect(() => () => { window.clearTimeout(timer.current) }, [])
      const flash = useCallback((message, action) => {
        window.clearTimeout(timer.current)
        setToast({ message, action })
        timer.current = window.setTimeout(() => { setToast(null) }, 5000)
      }, [])
      const dismiss = useCallback(() => { window.clearTimeout(timer.current); setToast(null) }, [])
      return { toast, flash, dismiss }
    }

    /** Load the board for one session and expose a mutation updater. */
    function useBoard(sessionId) {
      const [state, setState] = useState({ board: null, loading: true, error: null })
      const alive = useRef(true)
      const requestSeq = useRef(0)
      useEffect(() => {
        alive.current = true
        return () => { alive.current = false }
      }, [])
      const load = useCallback(async () => {
        if (sessionId === undefined || sessionId === null) return
        const request = ++requestSeq.current
        setState(previous => ({ ...previous, loading: true, error: null }))
        try {
          const value = await call('state', { sessionId })
          if (alive.current && requestSeq.current === request) {
            setState({ board: value.board, loading: false, error: null })
          }
        } catch (error) {
          if (alive.current && requestSeq.current === request) {
            setState({ board: null, loading: false, error })
          }
        }
      }, [sessionId])
      useEffect(() => {
        setState({ board: null, loading: true, error: null })
        void load()
      }, [load])
      const setBoard = useCallback((board) => {
        setState({ board, loading: false, error: null })
      }, [])
      return { ...state, refresh: load, setBoard }
    }

    /** Format one stored timestamp as a short local clock time. */
    function timeOf(iso) {
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return ''
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    }

    /** All cards of a board in display order. */
    function cardsOf(board) {
      if (board === null) return []
      const cards = []
      for (const round of board.rounds) {
        for (const item of round.items) cards.push({ id: item.id, text: item.text, kind: 'outline', round: round.round })
      }
      for (const item of board.snippets) cards.push({ id: item.id, text: item.text, kind: 'snippet' })
      return cards
    }

    /** Number of cards a board holds. */
    function countOf(board) {
      return cardsOf(board).length
    }

    /** Count cards outside a set (kept for selection pruning). */
    function existingIds(board) {
      return new Set(cardsOf(board).map(card => card.id))
    }

    /** One checkbox card row. */
    function CardRow({ card, checked, inContext, t, onToggle, onDelete }) {
      return h('div', { className: `sb-card${checked ? ' sb-selected' : ''}` },
        h('input', {
          type: 'checkbox',
          className: 'sb-check',
          checked,
          'aria-label': card.text.slice(0, 60),
          onChange: (event) => onToggle(card.id, event.target.checked),
        }),
        h('div', { className: 'sb-card-main' },
          h('div', { className: 'sb-card-text' }, card.text),
          inContext ? h('div', { className: 'sb-card-meta' }, h('span', { className: 'sb-chip' }, t('inContext'))) : null,
        ),
        h('button', {
          type: 'button',
          className: 'sb-card-del',
          'aria-label': `${t('delete')}: ${card.text.slice(0, 40)}`,
          title: t('delete'),
          onClick: () => onDelete(card.id),
        }, '×'),
      )
    }

    /** One outline round block. */
    function RoundBlock({ round, isSelected, contextIds, t, ...actions }) {
      return h('div', { className: 'sb-round' },
        h('div', { className: 'sb-round-head' },
          h('b', null, t('round', { n: round.round })),
          h('span', null, timeOf(round.createdAt)),
        ),
        round.items.map(item => h(CardRow, {
          key: item.id,
          card: { id: item.id, text: item.text, kind: 'outline', round: round.round },
          checked: isSelected(item.id),
          inContext: contextIds.has(item.id),
          t,
          onToggle: actions.onToggle,
          onDelete: actions.onDelete,
        })),
      )
    }

    /** Primary actions available on a board surface. */
    function useBoardActions({ sessionId, t, setBoard, flash }) {
      const [busy, setBusy] = useState(null)
      const [error, setError] = useState(null)
      const run = useCallback(async (label, operation, successText) => {
        setBusy(label)
        setError(null)
        try {
          const value = await operation()
          if (value !== undefined && value.board !== undefined) setBoard(value.board)
          if (successText) flash(successText, null)
          return value
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : String(cause)
          setError(message)
          return undefined
        } finally {
          setBusy(null)
        }
      }, [setBoard, flash])
      return { busy, error, run, setError }
    }

    /** The shared board body used by the floating panel and the sidebar tab. */
    function BoardBody(props) {
      const {
        sessionId, board, setBoard, refresh, inputActions, t, variant, onClose, requestDock, requestFloat,
      } = props
      const [selection, setSelection] = useState([])
      const [confirmClear, setConfirmClear] = useState(false)
      const [generating, setGenerating] = useState(false)
      const [actionError, setActionError] = useState(null)
      const { busy, error, run, setError } = useBoardActions({ sessionId, t, setBoard, flash: props.flash })

      const cards = useMemo(() => cardsOf(board), [board])
      const contextIds = useMemo(() => new Set(board?.contextIds ?? []), [board])
      const selected = useMemo(() => new Set(selection), [selection])
      const selectedCards = useMemo(() => cards.filter(card => selected.has(card.id)), [cards, selected])
      const selectedInContext = useMemo(() => selectedCards.filter(card => contextIds.has(card.id)), [selectedCards, contextIds])
      const contextCount = contextIds.size

      // Prune ids whose cards were removed by another surface or a mutation.
      useEffect(() => {
        const ids = existingIds(board)
        setSelection(previous => previous.filter(id => ids.has(id)))
      }, [board])

      useEffect(() => {
        if (!confirmClear) return
        const timer = window.setTimeout(() => { setConfirmClear(false) }, 4000)
        return () => { window.clearTimeout(timer) }
      }, [confirmClear])

      const toggle = useCallback((id, checked) => {
        setSelection(previous => checked ? [...new Set([...previous, id])] : previous.filter(item => item !== id))
      }, [])

      const selectAll = useCallback(() => {
        setSelection(previous => previous.length === cards.length ? [] : cards.map(card => card.id))
      }, [cards])

      const remove = useCallback(async (ids) => {
        await run('remove', () => call('removeItems', { sessionId, ids }), t('deleted'))
        setSelection(previous => previous.filter(id => !ids.includes(id)))
      }, [run, sessionId, t])

      const generate = useCallback(async () => {
        setGenerating(true)
        setActionError(null)
        try {
          const value = await call('outline', { sessionId })
          setBoard(value.board)
          props.flash(t('outlineReady'), { label: t('view'), onClick: () => props.requestFloat?.(sessionId) })
        } catch (cause) {
          setActionError(cause instanceof Error ? cause.message : String(cause))
        } finally {
          setGenerating(false)
        }
      }, [sessionId, setBoard, props, t])

      const addContext = useCallback(async (ids) => {
        const value = await run('context', () => call('setContext', { sessionId, ids, inContext: true }), t('addedContext'))
        if (value !== undefined) setSelection([])
      }, [run, sessionId, t])

      const removeContext = useCallback(async (ids) => {
        const value = await run('context', () => call('setContext', { sessionId, ids, inContext: false }), t('removedContext'))
        if (value !== undefined) setSelection([])
      }, [run, sessionId, t])

      const insertOneShot = useCallback(() => {
        if (selectedCards.length === 0) return
        if (inputActions === undefined || typeof inputActions.insertQuote !== 'function') {
          setActionError(t('insertFailed'))
          return
        }
        let accepted = true
        for (const card of selectedCards) {
          if (!inputActions.insertQuote(card.text)) { accepted = false; break }
        }
        if (!accepted) { setActionError(t('insertFailed')); return }
        setSelection([])
        if (onClose) onClose()
        props.flash(t('inserted'), null)
      }, [selectedCards, inputActions, onClose, props, t])

      const clear = useCallback(async () => {
        if (!confirmClear) { setConfirmClear(true); return }
        setConfirmClear(false)
        await run('clear', () => call('clear', { sessionId }), t('cleared'))
        setSelection([])
      }, [confirmClear, run, sessionId, t])

      const rounds = board?.rounds ?? []
      const snippets = board?.snippets ?? []
      const outlineCount = rounds.reduce((total, round) => total + round.items.length, 0)
      const view = variant === 'dock' ? 'dock' : 'float'

      const laneHead = (title, count, extra) => h('div', { className: 'sb-lane-head' },
        h('span', { className: 'sb-lane-title' }, title),
        h('span', { className: 'sb-lane-count' }, String(count)),
        h('span', { className: 'sb-lane-head-spacer' }),
        extra,
      )

      const outlineLane = h('section', { className: 'sb-lane', 'aria-label': t('outline') },
        laneHead(t('outline'), outlineCount,
          h('button', {
            type: 'button',
            className: 'sb-btn sb-btn-small',
            disabled: generating,
            title: t('generateHint'),
            onClick: () => { void generate() },
          }, generating ? h('span', { className: 'sb-spinner' }) : null, generating ? t('generating') : t('generate')),
        ),
        h('div', { className: 'sb-lane-body' },
          rounds.length === 0
            ? h('div', { className: 'sb-empty' }, t('outlineEmpty'))
            : [...rounds].reverse().map(round => h(RoundBlock, {
              key: round.id,
              round,
              isSelected: (id) => selected.has(id),
              contextIds,
              t,
              onToggle: toggle,
              onDelete: (id) => { void remove([id]) },
            })),
        ),
      )

      const snippetLane = h('section', { className: 'sb-lane', 'aria-label': t('snippets') },
        laneHead(t('snippets'), snippets.length),
        h('div', { className: 'sb-lane-body' },
          snippets.length === 0
            ? h('div', { className: 'sb-empty' }, t('snippetsEmpty'))
            : snippets.map(item => h(CardRow, {
              key: item.id,
              card: { id: item.id, text: item.text, kind: 'snippet' },
              checked: selected.has(item.id),
              inContext: contextIds.has(item.id),
              t,
              onToggle: toggle,
              onDelete: (id) => { void remove([id]) },
            })),
        ),
      )

      const strip = contextCount > 0
        ? h('div', { className: 'sb-context-strip' },
          h('b', null, t('contextStrip', { n: contextCount })),
          h('span', { className: 'sb-lane-head-spacer' }),
          h('button', {
            type: 'button',
            className: 'sb-text-btn',
            onClick: () => { void removeContext([...contextIds]) },
          }, t('removeAllContext')),
        )
        : null

      const feedback = (actionError ?? error) !== null && (actionError ?? error) !== undefined
        ? h('div', { className: 'sb-error', role: 'alert' },
          h('span', null, (actionError ?? error)),
          h('button', { type: 'button', onClick: () => { setActionError(null); setError(null) } }, '×'),
        )
        : null

      const footer = selectedCards.length === 0
        ? h('div', { className: 'sb-foot' },
          h('span', { className: 'sb-foot-hint' }, t('selectHint')),
          h('button', {
            type: 'button',
            className: 'sb-btn sb-btn-danger',
            disabled: busy !== null || cards.length === 0,
            onClick: () => { void clear() },
          }, confirmClear ? t('confirmClear') : t('clear')),
        )
        : h('div', { className: 'sb-foot' },
          h('span', { className: 'sb-foot-hint' }, t('selected', { n: selectedCards.length })),
          h('button', { type: 'button', className: 'sb-text-btn', onClick: selectAll }, t('selectAll')),
          h('button', {
            type: 'button',
            className: 'sb-btn sb-btn-primary',
            disabled: busy !== null,
            onClick: () => { void addContext([...selected]) },
          }, t('addContext')),
          h('button', {
            type: 'button',
            className: 'sb-btn',
            disabled: busy !== null,
            onClick: insertOneShot,
          }, t('oneShot')),
          selectedInContext.length > 0
            ? h('button', {
              type: 'button',
              className: 'sb-btn',
              disabled: busy !== null,
              onClick: () => { void removeContext(selectedInContext.map(card => card.id)) },
            }, t('removeContext'))
            : null,
          h('button', {
            type: 'button',
            className: 'sb-btn sb-btn-danger',
            disabled: busy !== null,
            onClick: () => { void remove([...selected]) },
          }, t('deleteSelected')),
        )

      const body = h('div', { className: 'sb-board' },
        strip,
        feedback,
        (board === null && props.loading)
          ? h('div', { className: 'sb-empty' }, props.loadError !== null ? t('loadError', { message: props.loadError }) : t('loading'))
          : (props.loadError !== null
            ? h('div', { className: 'sb-error', role: 'alert' },
              h('span', null, t('loadError', { message: props.loadError })),
              h('button', { type: 'button', onClick: () => { void refresh() } }, t('retry')))
            : h('div', { className: view === 'dock' ? 'sb-stack' : 'sb-lanes' }, outlineLane, snippetLane)),
        footer,
      )

      if (view === 'dock') {
        return h('div', { className: 'sb-board', 'data-session-board': '' },
          h('div', { className: 'sb-tab-head' },
            h('span', null, t('selectHintShort')),
            h('span', { className: 'sb-tab-head-spacer' }),
            h('button', { type: 'button', className: 'sb-text-btn', onClick: () => { if (requestFloat) requestFloat(sessionId) } }, t('float')),
            onClose ? h('button', { type: 'button', className: 'sb-icon-btn', title: t('close'), 'aria-label': t('close'), onClick: onClose }, '×') : null,
          ),
          body,
        )
      }
      return body
    }

    /** Floating panel shell rendered through a body portal. */
    function FloatingPanel({ sessionId, t, ...boardProps }) {
      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') boardProps.onClose?.()
        }
        document.addEventListener('keydown', onKey, true)
        return () => { document.removeEventListener('keydown', onKey, true) }
      }, [boardProps.onClose])
      const outlineCount = boardProps.board?.rounds?.reduce((total, round) => total + round.items.length, 0) ?? 0
      const snippetCount = boardProps.board?.snippets?.length ?? 0
      return ReactDOM.createPortal(
        h('div', {
          className: 'sb-panel',
          role: 'dialog',
          'aria-modal': false,
          'aria-label': t('panelLabel'),
          'data-session-board': '',
        },
        h('div', { className: 'sb-head' },
          h('div', { className: 'sb-title' },
            h('div', { className: 'sb-title-row' },
              h('span', { className: 'sb-mark', 'aria-hidden': true }, '▦'),
              t('tabTitle'),
            ),
            h('div', { className: 'sb-sub' }, t('panelSubtitle', { outline: outlineCount, snippets: snippetCount })),
          ),
          h('div', { className: 'sb-head-actions' },
            dockAvailable
              ? h('button', {
                type: 'button',
                className: 'sb-icon-btn',
                title: t('dock'),
                'aria-label': t('dock'),
                onClick: () => {
                  if (dockBoard(sessionId)) boardProps.onClose?.()
                },
              }, '⇥')
              : null,
            h('button', {
              type: 'button',
              className: 'sb-icon-btn',
              title: t('close'),
              'aria-label': t('close'),
              onClick: boardProps.onClose,
            }, '×'),
          ),
        ),
        h(BoardBody, { ...boardProps, sessionId, variant: 'float', t }),
        ),
        document.body,
      )
    }


    /** Composer-dock trigger plus the floating panel and selection action it owns. */
    function ComposerDock(props) {
      const { sessionId, inputActions, t } = props
      const board = useBoard(sessionId)
      const mode = useBoardMode(sessionId)
      const { toast, flash, dismiss } = useFlash()
      const [pill, setPill] = useState(null)
      const pillRef = useRef(null)

      const closePanel = useCallback(() => { modeStore.set(sessionId, null) }, [sessionId])

      const open = useCallback(() => {
        if (mode === 'float') { closePanel(); return }
        requestOpen(sessionId)
      }, [mode, sessionId, closePanel])

      const addSnippet = useCallback(async (text) => {
        try {
          const value = await call('addSnippets', { sessionId, items: [text] })
          board.setBoard(value.board)
          flash(t('added'), { label: t('view'), onClick: () => { modeStore.set(sessionId, 'float') } })
          return true
        } catch (error) {
          flash(t('actionFailed', { message: error instanceof Error ? error.message : String(error) }), null)
          return false
        }
      }, [sessionId, board, flash, t])

      // Selection action: an independent, area-local pill. The Chat quote
      // popover owns the native text-interaction seat, so this plugin draws
      // its own small action beside a selection instead of competing for it.
      useEffect(() => {
        let frame = 0
        const clear = () => { setPill(null) }
        const update = () => {
          frame = 0
          const selection = window.getSelection()
          if (!selection || selection.isCollapsed || selection.rangeCount === 0) { clear(); return }
          const text = selection.toString().replace(/\r\n?/g, '\n').trim()
          if (text === '' || text.length > 2000) { clear(); return }
          const node = selection.anchorNode
          const element = node instanceof Element ? node : node?.parentElement
          if (!element || !element.closest('[data-chat-flow]')) { clear(); return }
          if (element.closest('[data-text-interaction-exclude], [contenteditable="true"], [data-session-board]')) { clear(); return }
          if (!element.closest('[data-text-interaction-source]')) { clear(); return }
          const range = selection.getRangeAt(0)
          const rects = [...range.getClientRects()]
          const rect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect()
          if (rect.width === 0 && rect.height === 0) { clear(); return }
          const width = 96
          const height = 34
          let left = Math.min(Math.max(8, rect.right - width), window.innerWidth - width - 8)
          let top = rect.bottom + 8
          if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 8)
          setPill({ left, top, text })
        }
        const schedule = () => {
          if (frame !== 0) return
          frame = window.requestAnimationFrame(update)
        }
        const onPointerDown = (event) => {
          if (pillRef.current !== null && pillRef.current.contains(event.target)) return
          clear()
        }
        const onScroll = () => { clear() }
        document.addEventListener('selectionchange', schedule)
        document.addEventListener('mouseup', schedule)
        document.addEventListener('keyup', schedule)
        document.addEventListener('pointerdown', onPointerDown, true)
        window.addEventListener('scroll', onScroll, true)
        window.addEventListener('resize', onScroll)
        return () => {
          if (frame !== 0) window.cancelAnimationFrame(frame)
          document.removeEventListener('selectionchange', schedule)
          document.removeEventListener('mouseup', schedule)
          document.removeEventListener('keyup', schedule)
          document.removeEventListener('pointerdown', onPointerDown, true)
          window.removeEventListener('scroll', onScroll, true)
          window.removeEventListener('resize', onScroll)
        }
      }, [])

      if (sessionId === undefined || sessionId === null) return null

      const total = countOf(board.board)
      const contextCount = board.board?.contextIds?.length ?? 0

      const trigger = h('div', { className: 'sb-dock', 'data-session-board': '' },
        h('button', {
          type: 'button',
          className: 'sb-dock-btn',
          'aria-expanded': mode !== null,
          onClick: open,
        },
        h('span', { className: 'sb-mark', 'aria-hidden': true }, '▦'),
        t('open'),
        total > 0 ? h('span', { className: 'sb-badge' }, String(total)) : null,
        ),
        contextCount > 0 ? h('span', { className: 'sb-dock-meta' }, t('contextStrip', { n: contextCount })) : null,
        toast !== null
          ? h(React.Fragment, null,
            h('span', { className: 'sb-dock-spacer' }),
            h('span', { className: 'sb-toast' }, h('span', { className: 'sb-toast-text' }, toast.message),
              toast.action !== null
                ? h('button', {
                  type: 'button',
                  className: 'sb-toast-action',
                  onClick: () => { toast.action.onClick(); dismiss() },
                }, toast.action.label)
                : null,
            ),
          )
          : null,
      )

      return h(React.Fragment, null,
        trigger,
        mode === 'float'
          ? h(FloatingPanel, {
            sessionId,
            t,
            board: board.board,
            loading: board.loading,
            loadError: board.error,
            setBoard: board.setBoard,
            refresh: board.refresh,
            inputActions,
            flash,
            onClose: closePanel,
            requestFloat: () => { modeStore.set(sessionId, 'float') },
            requestDock: () => { dockBoard(sessionId) },
          })
          : null,
        pill === null
          ? null
          : ReactDOM.createPortal(
            h('div', { className: 'sb-pill', ref: pillRef, style: { left: `${pill.left}px`, top: `${pill.top}px` } },
              h('button', {
                type: 'button',
                onPointerDown: (event) => { event.preventDefault() },
                onClick: () => {
                  const text = pill.text
                  setPill(null)
                  window.getSelection()?.removeAllRanges()
                  void addSnippet(text)
                },
              }, t('addCard')),
            ),
            document.body,
          ),
      )
    }

    /** Native right-sidebar tab body: the same board without the floating chrome. */
    function DockBoard(props) {
      const { sessionId, inputActions, t } = props
      const board = useBoard(sessionId)
      const { toast, flash, dismiss } = useFlash()
      const info = typeof props.useTabInfo === 'function' ? props.useTabInfo() : null
      const close = useCallback(() => {
        if (info?.tab?.actions?.close) info.tab.actions.close()
        modeStore.set(sessionId, null)
      }, [info, sessionId])
      const float = useCallback(() => {
        if (info?.tab?.actions?.close) info.tab.actions.close()
        modeStore.set(sessionId, 'float')
        modeStore.remember('float')
      }, [info, sessionId])
      return h('div', { className: 'sb-board', 'data-session-board': '' },
        toast !== null
          ? h('div', { className: 'sb-tab-toast', role: 'status' }, toast.message,
            toast.action !== null
              ? h('button', { type: 'button', className: 'sb-text-btn', onClick: () => { toast.action.onClick(); dismiss() } }, toast.action.label)
              : null,
          )
          : null,
        h(BoardBody, {
          sessionId,
          board: board.board,
          loading: board.loading,
          loadError: board.error,
          setBoard: board.setBoard,
          refresh: board.refresh,
          inputActions,
          flash,
          t,
          variant: 'dock',
          onClose: close,
          requestFloat: () => float(),
          requestDock: () => {},
        }),
      )
    }

    /** Install one stylesheet for the lifetime of the plugin. */
    function installStyles() {
      const existing = document.querySelector('style[data-plugin-css="session-board"]')
      if (existing !== null) return () => {}
      const style = document.createElement('style')
      style.dataset.plugin = 'dsh-session-board'
      style.dataset.pluginCss = 'session-board'
      style.textContent = CSS
      document.head.appendChild(style)
      return () => { style.remove() }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(installStyles, 'session-board: styles')
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'session-board: dictionaries')

        ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
          dockAvailable = true
          openDock = () => { scope.sidebarRight.openTab(TAB_KIND) }
          scope.effect(() => scope.sidebarRightTabs.register({
            id: TAB_ID,
            kind: TAB_KIND,
            priority: 'extension',
            title: () => ctx.locale.bind(NS)('tabTitle'),
          }), 'session-board: sidebar tab type')
        })

        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          locale: NS,
        }, DockBoard))

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'session-board',
          order: 10,
          locale: NS,
        }, ComposerDock))
      },
    }
  },
})
