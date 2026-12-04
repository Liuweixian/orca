import { describe, expect, it } from 'vitest'
import { createDraftPasteReadyScanner, resolvePasteReadySignal } from './draft-paste-ready-scanner'
import { createDraftPasteReadyScannerGroup } from './draft-paste-ready-scanner-group'
import type { DraftPasteReadySignal } from '../../catalog/tui-agent-config-types'
import { OPENCODE_AGENT_ROW_GRACE_MS } from './opencode-agent-row-scanner'
import { TUI_AGENT_CONFIG } from '../../catalog/tui-agent-config'

const DECSET_BRACKETED_PASTE = '\x1b[?2004h'
const DECRST_BRACKETED_PASTE = '\x1b[?2004l'
const SHOW_CURSOR = '\x1b[?25h'
const HIDE_CURSOR = '\x1b[?25l'
const CODEX_PROMPT = '\x1b[1m›\x1b[0m Ask Codex to do anything'
const CODEX_DYNAMIC_PROMPT = '\x1b[1m›\x1b[0m Implement {feature}'
const ALT_SCREEN_ENTER = '\x1b[?1049h'
const ALT_SCREEN_LEAVE = '\x1b[?1049l'
const GROK_ALT_SCREEN_ENTER = '\x1b[?1049h\x1b[?2004h\x1b[?25l'
const GROK_ALT_SCREEN_LEAVE = '\x1b[?1049l\x1b[?25h'
const GROK_COMPOSER_FRAME = '\x1b[38;2;80;80;88m│\x1b[38;2;200;200;200m❯ \x1b[0m'

describe('createDraftPasteReadyScanner', () => {
  describe('render-cursor-after-bracketed-paste (opencode / mimo-code)', () => {
    it('is ready when show-cursor renders after bracketed paste in one chunk', () => {
      const scanner = createDraftPasteReadyScanner('render-cursor-after-bracketed-paste')
      expect(scanner.observe(`${DECSET_BRACKETED_PASTE}${SHOW_CURSOR}`)).toEqual({
        ready: true,
        armQuietTimer: false
      })
    })

    it('does not fire on bracketed paste alone, then fires once show-cursor arrives', () => {
      const scanner = createDraftPasteReadyScanner('render-cursor-after-bracketed-paste')
      // OpenCode is silent 1.5–2s after enabling paste before composer mount; cursor gating must not arm an early quiet timer.
      expect(scanner.observe(DECSET_BRACKETED_PASTE)).toEqual({
        ready: false,
        armQuietTimer: false
      })
      expect(scanner.observe('startup banner output')).toEqual({
        ready: false,
        armQuietTimer: false
      })
      expect(scanner.observe(SHOW_CURSOR)).toEqual({ ready: true, armQuietTimer: false })
    })

    it('resolves from a single replayed buffer holding both markers (SSH/remote replay path)', () => {
      // Remote waiters replay cached paste/cursor markers in one observe call; combined buffers must resolve.
      const scanner = createDraftPasteReadyScanner('render-cursor-after-bracketed-paste')
      expect(
        scanner.observe(`banner\n${DECSET_BRACKETED_PASTE}composer\n${SHOW_CURSOR}rest`)
      ).toEqual({ ready: true, armQuietTimer: false })
    })

    it('detects a bracketed-paste handshake split across a chunk boundary', () => {
      // Rejoin handshake bytes split across PTY packets before cursor gating.
      const scanner = createDraftPasteReadyScanner('render-cursor-after-bracketed-paste')
      expect(scanner.observe('\x1b[?20')).toEqual({ ready: false, armQuietTimer: false })
      expect(scanner.observe('04h')).toEqual({ ready: false, armQuietTimer: false })
      expect(scanner.observe(SHOW_CURSOR)).toEqual({ ready: true, armQuietTimer: false })
    })

    it('detects show-cursor split across a later chunk boundary', () => {
      const scanner = createDraftPasteReadyScanner('render-cursor-after-bracketed-paste')
      scanner.observe(DECSET_BRACKETED_PASTE)
      expect(scanner.observe('render noise \x1b[?')).toEqual({ ready: false, armQuietTimer: false })
      expect(scanner.observe('25h')).toEqual({ ready: true, armQuietTimer: false })
    })

    it('never arms the quiet window during the silent pre-composer gap', () => {
      const scanner = createDraftPasteReadyScanner('render-cursor-after-bracketed-paste')
      scanner.observe(DECSET_BRACKETED_PASTE)
      // Wait for show-cursor within hard timeout; startup silence must not pre-empt composer mount.
      for (let i = 0; i < 5; i += 1) {
        expect(scanner.observe(`setup output ${i}`)).toEqual({ ready: false, armQuietTimer: false })
      }
    })

    it('does not treat hide-cursor as the ready signal', () => {
      const scanner = createDraftPasteReadyScanner('render-cursor-after-bracketed-paste')
      // \x1b[?25l (hide) must not be mistaken for \x1b[?25h (show).
      expect(scanner.observe(`${DECSET_BRACKETED_PASTE}${HIDE_CURSOR}`)).toEqual({
        ready: false,
        armQuietTimer: false
      })
    })

    it('never joins a show-cursor across a chunk seam from bytes it already scanned', () => {
      // Why: the stream holds only a hide-cursor; re-reading carried chars used to assemble a show.
      const scanner = createDraftPasteReadyScanner('render-cursor-after-bracketed-paste')
      expect(scanner.observe(DECSET_BRACKETED_PASTE).ready).toBe(false)
      expect(scanner.observe('Search \x1b[?25').ready).toBe(false)
      expect(scanner.observe('l more text').ready).toBe(false)
    })

    it('ignores a show-cursor after the shell turns bracketed paste back off to run a command', () => {
      // zsh disables paste on accept-line before launcher spinner cursor toggles (synthetic).
      const scanner = createDraftPasteReadyScanner('render-cursor-after-bracketed-paste')
      expect(scanner.observe(`${DECSET_BRACKETED_PASTE}% opencode`).ready).toBe(false)
      expect(scanner.observe(`${DECRST_BRACKETED_PASTE}\r\n`).ready).toBe(false)
      expect(scanner.observe(`${HIDE_CURSOR}resolving${SHOW_CURSOR}`).ready).toBe(false)
      expect(scanner.observe(`${DECSET_BRACKETED_PASTE}${SHOW_CURSOR}`)).toEqual({
        ready: true,
        armQuietTimer: false
      })
    })

    it('ignores show-cursor that appears before bracketed paste is enabled', () => {
      const scanner = createDraftPasteReadyScanner('render-cursor-after-bracketed-paste')
      expect(scanner.observe(SHOW_CURSOR)).toEqual({ ready: false, armQuietTimer: false })
      expect(scanner.observe(DECSET_BRACKETED_PASTE)).toEqual({
        ready: false,
        armQuietTimer: false
      })
    })
  })

  describe('opencode-agent-row', () => {
    // OpenCode 2.0.21 cold-start shape: row-25 box corner, then row-24 agent/model text.
    const frame = (body: string): string =>
      `\x1b[?2026h${HIDE_CURSOR}${body}\x1b[22;27H${SHOW_CURSOR}\x1b[?2026l`
    const BOX = `${ALT_SCREEN_ENTER}${DECSET_BRACKETED_PASTE}${frame(
      '\x1b[21;24H┃\x1b[22;24H┃\x1b[23;24H┃\x1b[24;24H┃\x1b[25;24H╹'
    )}`
    const AGENT_ROW = frame('\x1b[24;27HBuild\x1b[24;33H\u00b7\x1b[24;35HSome Model')
    const GRACE = { ready: false, armQuietTimer: false, readyAfterMs: OPENCODE_AGENT_ROW_GRACE_MS }

    it('is not ready on the input box and its cursor alone, and asks for the grace timer', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      expect(scanner.observe(BOX)).toEqual(GRACE)
    })

    it('is ready once the row directly above the box corner paints its separator', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      scanner.observe(BOX)
      expect(scanner.observe(AGENT_ROW)).toEqual({
        ready: true,
        armQuietTimer: false,
        readyAfterMs: null
      })
    })

    it('is ready when OpenCode 1 paints the row before the corner in the same frame', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      const opencode1Box = frame('\x1b[23;27HBuild\x1b[23;33H\u00b7\x1b[24;24H╹')
      expect(
        scanner.observe(`${ALT_SCREEN_ENTER}${DECSET_BRACKETED_PASTE}${opencode1Box}`).ready
      ).toBe(true)
    })

    it('pairs a separator with a later corner only inside the same synchronized frame', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      const separatorFrame = frame('\x1b[23;33H\u00b7')
      const cornerFrame = frame('\x1b[24;24H╹')
      expect(
        scanner.observe(
          `${ALT_SCREEN_ENTER}${DECSET_BRACKETED_PASTE}${separatorFrame}${cornerFrame}`
        ).ready
      ).toBe(false)
    })

    it('ignores a separator in the footer path under the box', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      scanner.observe(BOX)
      expect(scanner.observe(frame('\x1b[26;24H~/col\u00b7lecció/work'))).toEqual(GRACE)
    })

    it('ignores a separator in a session tab title', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      scanner.observe(BOX)
      expect(scanner.observe(frame('\x1b[1;4Hx\x1b[1;5H\u00b7\x1b[1;6Hy'))).toEqual(GRACE)
    })

    it('ignores a separator a shell prompt draws before OpenCode enters the alternate screen', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      expect(
        scanner.observe(
          `${DECSET_BRACKETED_PASTE}~ \u00b7 main % opencode${DECRST_BRACKETED_PASTE}`
        )
      ).toEqual({ ready: false, armQuietTimer: false, readyAfterMs: null })
      expect(scanner.observe(BOX).ready).toBe(false)
    })

    it('does not keep a row from an earlier alternate-screen session', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      expect(scanner.observe(BOX + AGENT_ROW).ready).toBe(true)
      expect(scanner.observe(ALT_SCREEN_LEAVE).ready).toBe(false)
      expect(scanner.observe(BOX)).toEqual(GRACE)
    })

    it('does not latch a part an earlier session established and then revoked', () => {
      // Probe preceding sessions: an alt-screen app leaves after a separator; a shell toggles paste/cursor off.
      const leftApp = createDraftPasteReadyScanner('opencode-agent-row')
      leftApp.observe(`${ALT_SCREEN_ENTER}x \u00b7 y${ALT_SCREEN_LEAVE}`)
      expect(leftApp.observe(BOX)).toEqual(GRACE)
      const shell = createDraftPasteReadyScanner('opencode-agent-row')
      shell.observe(`${DECSET_BRACKETED_PASTE}% ${SHOW_CURSOR}${DECRST_BRACKETED_PASTE}`)
      expect(
        shell.observe(`${ALT_SCREEN_ENTER}${DECSET_BRACKETED_PASTE}footer \u00b7 path`).ready
      ).toBe(false)
    })

    it('withdraws the grace when OpenCode leaves the alternate screen before its row', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      expect(scanner.observe(BOX)).toEqual(GRACE)
      const shellPrompt = `${DECSET_BRACKETED_PASTE}% ${SHOW_CURSOR}`
      expect(scanner.observe(`${ALT_SCREEN_LEAVE}${shellPrompt}`)).toEqual({
        ready: false,
        armQuietTimer: false,
        readyAfterMs: null
      })
      expect(scanner.observe(BOX)).toEqual(GRACE)
    })

    it('withdraws readiness and the grace timer when bracketed paste is turned off', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      expect(scanner.observe(BOX + AGENT_ROW).ready).toBe(true)
      expect(scanner.observe(DECRST_BRACKETED_PASTE)).toEqual({
        ready: false,
        armQuietTimer: false,
        readyAfterMs: null
      })
      const graced = createDraftPasteReadyScanner('opencode-agent-row')
      expect(graced.observe(BOX).readyAfterMs).toBe(OPENCODE_AGENT_ROW_GRACE_MS)
      expect(graced.observe(DECRST_BRACKETED_PASTE).readyAfterMs).toBeNull()
    })

    it('needs the box cursor shown while bracketed paste is held, not one a shell showed', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      scanner.observe(`${DECSET_BRACKETED_PASTE}% ${SHOW_CURSOR}${DECRST_BRACKETED_PASTE}`)
      const rowWithoutCursor = '\x1b[25;24H╹\x1b[24;33H\u00b7'
      expect(
        scanner.observe(`${ALT_SCREEN_ENTER}${DECSET_BRACKETED_PASTE}${rowWithoutCursor}`).ready
      ).toBe(false)
    })

    it('never arms the quiet window', () => {
      const scanner = createDraftPasteReadyScanner('opencode-agent-row')
      expect(scanner.observe(BOX).armQuietTimer).toBe(false)
      expect(scanner.observe('more frames').armQuietTimer).toBe(false)
    })
  })

  describe('codex-composer-prompt', () => {
    it('is ready on the composer glyph after bracketed paste and never arms the quiet timer', () => {
      const scanner = createDraftPasteReadyScanner('codex-composer-prompt')
      expect(scanner.observe(DECSET_BRACKETED_PASTE)).toEqual({
        ready: false,
        armQuietTimer: false
      })
      expect(scanner.observe(CODEX_PROMPT)).toEqual({ ready: true, armQuietTimer: false })
    })

    it('detects the composer glyph inside a large first render chunk', () => {
      const scanner = createDraftPasteReadyScanner('codex-composer-prompt')
      expect(scanner.observe(`${DECSET_BRACKETED_PASTE}${CODEX_PROMPT}${'x'.repeat(900)}`)).toEqual(
        { ready: true, armQuietTimer: false }
      )
    })

    it('is ready when Codex renders its composer before enabling bracketed paste', () => {
      const scanner = createDraftPasteReadyScanner('codex-composer-prompt')
      expect(scanner.observe(`${ALT_SCREEN_ENTER}${CODEX_DYNAMIC_PROMPT}`)).toEqual({
        ready: false,
        armQuietTimer: false
      })
      expect(scanner.observe(DECSET_BRACKETED_PASTE)).toEqual({
        ready: true,
        armQuietTimer: false
      })
    })

    it('forgets a pre-anchor glyph when Codex leaves the alternate screen', () => {
      const scanner = createDraftPasteReadyScanner('codex-composer-prompt')
      scanner.observe(`${ALT_SCREEN_ENTER}${CODEX_DYNAMIC_PROMPT}${ALT_SCREEN_LEAVE}`)
      expect(scanner.observe(DECSET_BRACKETED_PASTE)).toEqual({
        ready: false,
        armQuietTimer: false
      })
    })

    it('ignores a stale shell glyph before bracketed paste is enabled', () => {
      const scanner = createDraftPasteReadyScanner('codex-composer-prompt')
      expect(scanner.observe('› codex\r\nstartup output')).toEqual({
        ready: false,
        armQuietTimer: false
      })
      expect(scanner.observe(DECSET_BRACKETED_PASTE)).toEqual({
        ready: false,
        armQuietTimer: false
      })
    })

    it('never arms the quiet-window fallback', () => {
      const scanner = createDraftPasteReadyScanner('codex-composer-prompt')
      expect(scanner.observe(DECSET_BRACKETED_PASTE)).toEqual({
        ready: false,
        armQuietTimer: false
      })
      expect(scanner.observe('noise')).toEqual({ ready: false, armQuietTimer: false })
    })
  })

  describe('grok-composer-prompt', () => {
    it('is ready on the composer glyph after the alternate-screen switch', () => {
      const scanner = createDraftPasteReadyScanner('grok-composer-prompt')
      expect(scanner.observe(GROK_ALT_SCREEN_ENTER)).toEqual({ ready: false, armQuietTimer: true })
      expect(scanner.observe(GROK_COMPOSER_FRAME)).toEqual({ ready: true, armQuietTimer: false })
    })

    it('ignores a shell prompt glyph emitted before grok takes the screen', () => {
      // Shells also draw ❯ under paste mode; require alt-screen ownership to avoid pasting into shell. Keep the default quiet floor.
      const scanner = createDraftPasteReadyScanner('grok-composer-prompt')
      expect(scanner.observe(`${DECSET_BRACKETED_PASTE}\x1b[32m❯\x1b[0m grok\r\n`)).toEqual({
        ready: false,
        armQuietTimer: true
      })
      expect(scanner.observe(GROK_ALT_SCREEN_ENTER)).toEqual({ ready: false, armQuietTimer: true })
      expect(scanner.observe(GROK_COMPOSER_FRAME)).toEqual({ ready: true, armQuietTimer: false })
    })

    it('resolves from a single replayed buffer holding both markers (SSH/remote replay path)', () => {
      const scanner = createDraftPasteReadyScanner('grok-composer-prompt')
      expect(scanner.observe(`${GROK_ALT_SCREEN_ENTER}logo frames${GROK_COMPOSER_FRAME}`)).toEqual({
        ready: true,
        armQuietTimer: false
      })
    })

    it('keeps arming the quiet window so a missed composer frame still delivers', () => {
      // Differential rendering paints the glyph once; late observers need quiet fallback after startup settles.
      const scanner = createDraftPasteReadyScanner('grok-composer-prompt')
      scanner.observe(GROK_ALT_SCREEN_ENTER)
      expect(scanner.observe('logo shimmer frame')).toEqual({ ready: false, armQuietTimer: true })
    })

    it('arms the quiet window from DECSET 2004 when grok renders inline', () => {
      // Inline/minimal grok lacks 1049h; arm quiet from 2004 or main drops the draft.
      const scanner = createDraftPasteReadyScanner('grok-composer-prompt')
      expect(scanner.observe(DECSET_BRACKETED_PASTE)).toEqual({ ready: false, armQuietTimer: true })
      expect(scanner.observe(GROK_COMPOSER_FRAME)).toEqual({ ready: false, armQuietTimer: true })
    })

    it('does not treat a legacy-console `> ` prompt as the glyph', () => {
      // Legacy Windows grok uses generic > instead of ❯, so rely on quiet fallback.
      const scanner = createDraftPasteReadyScanner('grok-composer-prompt')
      scanner.observe(GROK_ALT_SCREEN_ENTER)
      expect(scanner.observe('\x1b[38;2;80;80;88m│\x1b[0m> ')).toEqual({
        ready: false,
        armQuietTimer: true
      })
    })

    it('disarms when grok leaves the alternate screen before painting a composer', () => {
      // An exited grok returns alt-screen ownership to shell; revoke the glyph anchor before shell draws ❯.
      const scanner = createDraftPasteReadyScanner('grok-composer-prompt')
      scanner.observe(GROK_ALT_SCREEN_ENTER)
      expect(scanner.observe(GROK_ALT_SCREEN_LEAVE)).toEqual({
        ready: false,
        armQuietTimer: true
      })
      expect(scanner.observe(`\x1b[32m❯\x1b[0m `)).toEqual({ ready: false, armQuietTimer: true })
    })

    it('ignores a shell prompt after an rc-file program used the alternate screen', () => {
      // rc-file pagers may use/leave alt screen before grok starts; their anchor cannot authorize shell prompts.
      const scanner = createDraftPasteReadyScanner('grok-composer-prompt')
      expect(
        scanner.observe(`rc pager${GROK_ALT_SCREEN_ENTER}paged${GROK_ALT_SCREEN_LEAVE}`)
      ).toEqual({ ready: false, armQuietTimer: true })
      expect(scanner.observe(`${DECSET_BRACKETED_PASTE}\x1b[32m❯\x1b[0m grok\r\n`)).toEqual({
        ready: false,
        armQuietTimer: true
      })
      expect(scanner.observe(GROK_ALT_SCREEN_ENTER)).toEqual({ ready: false, armQuietTimer: true })
      expect(scanner.observe(GROK_COMPOSER_FRAME)).toEqual({ ready: true, armQuietTimer: false })
    })

    it('ignores a glyph that precedes the alt-screen switch inside one chunk', () => {
      const scanner = createDraftPasteReadyScanner('grok-composer-prompt')
      expect(scanner.observe(`❯ ${GROK_ALT_SCREEN_ENTER}`)).toEqual({
        ready: false,
        armQuietTimer: true
      })
    })

    it('does not fire on a glyph that lands after the leave inside one chunk', () => {
      const scanner = createDraftPasteReadyScanner('grok-composer-prompt')
      scanner.observe(GROK_ALT_SCREEN_ENTER)
      expect(scanner.observe(`${GROK_ALT_SCREEN_LEAVE}\x1b[32m❯\x1b[0m `)).toEqual({
        ready: false,
        armQuietTimer: true
      })
    })

    it('detects the alt-screen anchor split across a chunk boundary', () => {
      const scanner = createDraftPasteReadyScanner('grok-composer-prompt')
      expect(scanner.observe('\x1b[?10')).toEqual({ ready: false, armQuietTimer: false })
      expect(scanner.observe('49h')).toEqual({ ready: false, armQuietTimer: false })
      expect(scanner.observe(GROK_COMPOSER_FRAME)).toEqual({ ready: true, armQuietTimer: false })
    })
  })

  describe('codely-composer-cursor-after-bracketed-paste (codely)', () => {
    const DECRST_BRACKETED_PASTE = '\x1b[?2004l'
    // The shell prompt's own reverse-video glyph (zsh's `%`) — must not read
    // as the composer's reverse-video space cursor.
    const ZSH_PROMPT = '\x1b[7m%\x1b[27m \x1b[32m~/worktree\x1b[0m '
    const CODELY_COMPOSER_CURSOR = '\x1b[7m \x1b[27m'

    it('does not fire while the spawn shell owns the bracketed-paste window', () => {
      // Why: zsh enables 2004h at its prompt and revokes it when it execs the
      // agent. The shell's own reverse-video prompt glyphs must not read as
      // the composer cursor, or the paste would fire at the shell prompt.
      const scanner = createDraftPasteReadyScanner('codely-composer-cursor-after-bracketed-paste')
      expect(scanner.observe(`${DECSET_BRACKETED_PASTE}${ZSH_PROMPT}`)).toEqual({
        ready: false,
        armQuietTimer: false
      })
      expect(scanner.observe('codely -y\r\n')).toEqual({ ready: false, armQuietTimer: false })
      expect(scanner.observe(DECRST_BRACKETED_PASTE)).toEqual({
        ready: false,
        armQuietTimer: false
      })
    })

    it('never arms the quiet window during the silent boot gap before the composer', () => {
      // Why: the regression this signal exists for — under load the gap between
      // the shell prompt and the TUI exceeds the quiet window, firing a paste
      // into a Codely that discards stdin before its composer mounts.
      const scanner = createDraftPasteReadyScanner('codely-composer-cursor-after-bracketed-paste')
      scanner.observe(`${DECSET_BRACKETED_PASTE}${ZSH_PROMPT}`)
      scanner.observe(DECRST_BRACKETED_PASTE)
      for (let i = 0; i < 5; i += 1) {
        expect(scanner.observe(`boot-gap silence chunk ${i}`)).toEqual({
          ready: false,
          armQuietTimer: false
        })
      }
    })

    it('is ready when the composer cursor renders after the agent enables bracketed paste', () => {
      const scanner = createDraftPasteReadyScanner('codely-composer-cursor-after-bracketed-paste')
      scanner.observe(`${DECSET_BRACKETED_PASTE}${ZSH_PROMPT}`)
      scanner.observe(DECRST_BRACKETED_PASTE)
      expect(scanner.observe(`${DECSET_BRACKETED_PASTE}Codely banner\r\n1 CODELY.md file`)).toEqual(
        { ready: false, armQuietTimer: false }
      )
      expect(scanner.observe(`> ${CODELY_COMPOSER_CURSOR} Type your message`)).toEqual({
        ready: true,
        armQuietTimer: false
      })
    })

    it('resolves from a single replayed buffer holding the whole startup (remote replay path)', () => {
      // Why: the runtime waiter feeds accumulated output as one observe() call
      // when the startup raced the subscription attach; the shell h/l pair and
      // the agent's own enable must both parse in one pass.
      const scanner = createDraftPasteReadyScanner('codely-composer-cursor-after-bracketed-paste')
      expect(
        scanner.observe(
          `${DECSET_BRACKETED_PASTE}${ZSH_PROMPT}${DECRST_BRACKETED_PASTE}` +
            `${DECSET_BRACKETED_PASTE}banner\r\n> ${CODELY_COMPOSER_CURSOR} Type your message`
        )
      ).toEqual({ ready: true, armQuietTimer: false })
    })

    it('detects the composer cursor split across a chunk boundary', () => {
      const scanner = createDraftPasteReadyScanner('codely-composer-cursor-after-bracketed-paste')
      scanner.observe(DECSET_BRACKETED_PASTE)
      expect(scanner.observe('> \x1b[7m')).toEqual({ ready: false, armQuietTimer: false })
      expect(scanner.observe(` \x1b[27m Type your message`)).toEqual({
        ready: true,
        armQuietTimer: false
      })
    })

    it('ignores a stray reverse-video cursor while no bracketed-paste window is held', () => {
      // Why: after the shell revoked its window and before the agent enables
      // its own, stray reverse-video output must not read as the composer.
      const scanner = createDraftPasteReadyScanner('codely-composer-cursor-after-bracketed-paste')
      scanner.observe(`${DECSET_BRACKETED_PASTE}${DECRST_BRACKETED_PASTE}`)
      expect(scanner.observe(`noise ${CODELY_COMPOSER_CURSOR} more noise`)).toEqual({
        ready: false,
        armQuietTimer: false
      })
    })

    it('detects the agent anchor split across a chunk boundary', () => {
      const scanner = createDraftPasteReadyScanner('codely-composer-cursor-after-bracketed-paste')
      expect(scanner.observe('\x1b[?20')).toEqual({ ready: false, armQuietTimer: false })
      expect(scanner.observe('04h')).toEqual({ ready: false, armQuietTimer: false })
      expect(scanner.observe(`> ${CODELY_COMPOSER_CURSOR}`)).toEqual({
        ready: true,
        armQuietTimer: false
      })
    })
  })

  describe('a stream that never carries DECSET 2004', () => {
    // These signals require 2004; lost remote replay/ConPTY handshakes reach hard timeout (terminal-agent-paste-bracketing.ts).
    const ANCHORLESS_OPENCODE_FRAME = `${HIDE_CURSOR}\x1b[2J\x1b[H opencode ${SHOW_CURSOR}`

    it('never reports opencode ready from show-cursor frames alone', () => {
      const scanner = createDraftPasteReadyScanner('render-cursor-after-bracketed-paste')
      for (let frame = 0; frame < 5; frame += 1) {
        expect(scanner.observe(ANCHORLESS_OPENCODE_FRAME)).toEqual({
          ready: false,
          armQuietTimer: false
        })
      }
    })

    it('never arms the default quiet window either', () => {
      const scanner = createDraftPasteReadyScanner('render-quiet-after-bracketed-paste')
      expect(scanner.observe(ANCHORLESS_OPENCODE_FRAME)).toEqual({
        ready: false,
        armQuietTimer: false
      })
    })

    it('never reports the Codex composer glyph ready without its anchor', () => {
      const scanner = createDraftPasteReadyScanner('codex-composer-prompt')
      expect(scanner.observe(`${ALT_SCREEN_ENTER}${CODEX_PROMPT}`)).toEqual({
        ready: false,
        armQuietTimer: false
      })
    })
  })

  describe('render-quiet-after-bracketed-paste (default)', () => {
    it('arms the quiet timer after bracketed paste and never reports a signal', () => {
      const scanner = createDraftPasteReadyScanner('render-quiet-after-bracketed-paste')
      expect(scanner.observe(DECSET_BRACKETED_PASTE)).toEqual({ ready: false, armQuietTimer: true })
      // Show-cursor is not a signal for the default path; it just keeps arming.
      expect(scanner.observe(SHOW_CURSOR)).toEqual({ ready: false, armQuietTimer: true })
    })

    it('does nothing until bracketed paste is enabled', () => {
      const scanner = createDraftPasteReadyScanner('render-quiet-after-bracketed-paste')
      expect(scanner.observe('pre-handshake output')).toEqual({
        ready: false,
        armQuietTimer: false
      })
    })
  })
})

describe('resolvePasteReadySignal', () => {
  it.each(['opencode', 'opencode2'] as const)(
    '%s: only a paste that Enter follows waits for the agent row',
    (agent) => {
      expect(resolvePasteReadySignal(TUI_AGENT_CONFIG[agent], false)).toBe(
        'render-cursor-after-bracketed-paste'
      )
      expect(resolvePasteReadySignal(TUI_AGENT_CONFIG[agent], true)).toBe('opencode-agent-row')
    }
  )

  it('falls back to the draft signal, then the quiet window', () => {
    expect(resolvePasteReadySignal(TUI_AGENT_CONFIG.codex, true)).toBe('codex-composer-prompt')
    expect(resolvePasteReadySignal(null, true)).toBe('render-quiet-after-bracketed-paste')
  })

  describe('antigravity-composer-prompt', () => {
    it('fires on the composer rows when a custom statusLine replaces the hint row', () => {
      const rule = `\x1b[38;2;65;72;104m${'─'.repeat(80)}\x1b[m\r\n`
      // agy 1.5.2 with a two-line command statusLine, after its startup splash.
      const startup = `${DECSET_BRACKETED_PASTE}${ALT_SCREEN_ENTER} ⣾  Signing in...\r\ncustom-status-one\x1b[?1049l\r\n\n${rule}\x1b[38;2;122;162;247m>\x1b[m\r\n${rule}custom-status-one\r\ncustom-status-two\r\x1b[3A\x1b[2C${SHOW_CURSOR}`
      expect(
        createDraftPasteReadyScanner('antigravity-composer-prompt').observe(startup).ready
      ).toBe(true)
      expect(
        createDraftPasteReadyScanner('antigravity-composer-prompt').observe(
          startup.replace(DECSET_BRACKETED_PASTE, '')
        ).ready
      ).toBe(false)
    })

    it('never arms the quiet window from the shell prompt that launches agy (#18088)', () => {
      const scanner = createDraftPasteReadyScanner('antigravity-composer-prompt')
      // zsh enables paste at its prompt, echoes the command, then disables paste before exec.
      expect(
        scanner.observe(`${DECSET_BRACKETED_PASTE}% agy '--dangerously-skip-permissions'`)
      ).toEqual({ ready: false, armQuietTimer: false })
      expect(scanner.observe(`${DECRST_BRACKETED_PASTE}\r\r\n? for shortcuts`).ready).toBe(false)
    })
  })
})


type SingleSignal = Exclude<DraftPasteReadySignal, 'opencode-agent-row' | 'codex-composer-prompt'>

const SGR_RUN = '(?:\\x1b\\[[0-9;:]*m)*'
const ANTIGRAVITY_RE = new RegExp(
  `\\? for shortcuts|─{8}${SGR_RUN}\\r?\\n${SGR_RUN}>(?:\\s+[A-Za-z][A-Za-z-]*\\s+mode:[^\\n]*)?${SGR_RUN}\\r?\\n${SGR_RUN}─{8}`
)
const COPILOT_RE = new RegExp(`─{8}${SGR_RUN}\\r*\\n${SGR_RUN}❯`)

type LegacySpec = {
  markerAnchors: readonly { enter: string; exit: string }[] | null
  marker: string | RegExp | null
  quietAnchor: string | null
}

const LEGACY_SPECS: Record<SingleSignal, LegacySpec> = {
  'render-cursor-after-bracketed-paste': {
    markerAnchors: [{ enter: '\x1b[?2004h', exit: '\x1b[?2004l' }],
    marker: '\x1b[?25h',
    quietAnchor: null
  },
  'grok-composer-prompt': {
    markerAnchors: [{ enter: '\x1b[?1049h', exit: '\x1b[?1049l' }],
    marker: '❯',
    quietAnchor: '\x1b[?2004h'
  },
  'codely-composer-cursor-after-bracketed-paste': {
    markerAnchors: [{ enter: '\x1b[?2004h', exit: '\x1b[?2004l' }],
    marker: '\x1b[7m \x1b[27m',
    quietAnchor: null
  },
  'dsh-composer-prompt': {
    markerAnchors: [{ enter: '\x1b[?1049h', exit: '\x1b[?1049l' }],
    marker: '❯',
    quietAnchor: '\x1b[?2004h'
  },
  'claude-composer-prompt': {
    markerAnchors: [{ enter: '\x1b[?2031h', exit: '\x1b[?2031l' }],
    marker: '❯\u00a0',
    quietAnchor: '\x1b[?2004h'
  },
  'zcode-composer-prompt': {
    markerAnchors: [
      { enter: '\x1b[?1049h', exit: '\x1b[?1049l' },
      { enter: '\x1b[?2026h\x1b[2J', exit: '\x1b[?2026l' }
    ],
    marker: '╭',
    quietAnchor: '\x1b[?2004h'
  },
  'antigravity-composer-prompt': {
    markerAnchors: [{ enter: '\x1b[?2004h', exit: '\x1b[?2004l' }],
    marker: ANTIGRAVITY_RE,
    quietAnchor: null
  },
  'copilot-composer-prompt': {
    markerAnchors: [{ enter: '\x1b[?1049h', exit: '\x1b[?1049l' }],
    marker: COPILOT_RE,
    quietAnchor: '\x1b[?2004h'
  },
  'render-quiet-after-bracketed-paste': {
    markerAnchors: null,
    marker: null,
    quietAnchor: '\x1b[?2004h'
  }
}

/** Exact pre-prefilter single-signal scanner copied as a differential oracle. */
function createLegacySingleSignalScanner(signal: SingleSignal) {
  let quietCarry = ''
  let sawQuietAnchor = false
  const { markerAnchors, marker, quietAnchor } = LEGACY_SPECS[signal]
  const states =
    marker === null
      ? []
      : (markerAnchors ?? []).map((v) => ({
          ...v,
          marker,
          carryChars: Math.max(v.enter.length, v.exit.length) - 1,
          sawMarkerAnchor: false,
          postAnchorRecent: '',
          anchorCarry: ''
        }))
  const scanVariant = (state: (typeof states)[number], data: string): boolean => {
    const carriedLength = state.anchorCarry.length
    const window = state.anchorCarry + data
    state.anchorCarry = window.slice(-state.carryChars)
    let cursor = 0
    let fired = false
    while (cursor < window.length) {
      if (!state.sawMarkerAnchor) {
        const enterIndex = window.indexOf(state.enter, cursor)
        if (enterIndex === -1) {
          return fired
        }
        state.sawMarkerAnchor = true
        state.postAnchorRecent = ''
        cursor = enterIndex + state.enter.length
        continue
      }
      const leaveIndex = window.indexOf(state.exit, cursor)
      const segmentStart = Math.max(cursor, carriedLength)
      const segment =
        leaveIndex === -1 ? window.slice(segmentStart) : window.slice(segmentStart, leaveIndex)
      const text = state.postAnchorRecent + segment
      const hit =
        typeof state.marker === 'string' ? text.includes(state.marker) : state.marker.test(text)
      fired ||= hit
      if (leaveIndex === -1) {
        if (!hit) {
          state.postAnchorRecent = text.slice(-512)
        }
        return fired
      }
      state.sawMarkerAnchor = false
      state.postAnchorRecent = ''
      cursor = leaveIndex + state.exit.length
    }
    return fired
  }
  return {
    observe(data: string) {
      if (!sawQuietAnchor && quietAnchor !== null) {
        const window = quietCarry + data
        sawQuietAnchor = window.includes(quietAnchor)
        quietCarry = window.slice(-(quietAnchor.length - 1))
      }
      let ready = false
      for (const state of states) {
        ready = scanVariant(state, data) || ready
      }
      return ready
        ? { ready: true, armQuietTimer: false }
        : { ready: false, armQuietTimer: sawQuietAnchor }
    }
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const TOKENS = [
  '\x1b[32mINFO\x1b[0m log line\r\n',
  '\r\x1b[2K⠋ working…\r\n',
  '\x1b]0;agent title\x07',
  '\x1b]2;st title\x1b\\',
  '\x1b',
  '\x1b[',
  '\x1b[?',
  '\x1b[?2004h',
  '\x1b[?2004l',
  '\x1b[?1049h',
  '\x1b[?1049l',
  '\x1b[?2031h',
  '\x1b[?2031l',
  '\x1b[?2026h\x1b[2J',
  '\x1b[?2026l',
  '\x1b[?25h',
  '❯',
  '❯\u00a0',
  '╭',
  '? for shortcuts',
  '────────\x1b[0m\r\n> plan mode: on\r\n────────',
  '────────\r\n❯',
  'plain text without escapes ',
  '\n'
]

function randomChunks(rand: () => number, tokenCount: number): string[] {
  let stream = ''
  for (let i = 0; i < tokenCount; i += 1) {
    stream += TOKENS[Math.floor(rand() * TOKENS.length)]
  }
  const chunks: string[] = []
  let pos = 0
  while (pos < stream.length) {
    // Bias toward tiny 1–4 char splits to exercise every split-anchor seam.
    const size = rand() < 0.65 ? 1 + Math.floor(rand() * 4) : 5 + Math.floor(rand() * 20)
    chunks.push(stream.slice(pos, pos + size))
    pos += size
  }
  return chunks
}

const ALL_SINGLE_SIGNALS: readonly SingleSignal[] = [
  'render-cursor-after-bracketed-paste',
  'grok-composer-prompt',
  'codely-composer-cursor-after-bracketed-paste',
  'dsh-composer-prompt',
  'claude-composer-prompt',
  'zcode-composer-prompt',
  'antigravity-composer-prompt',
  'copilot-composer-prompt',
  'render-quiet-after-bracketed-paste'
]
type SingleMarkerSignal = Exclude<SingleSignal, 'render-quiet-after-bracketed-paste'>
const GROUP_SIGNALS: readonly SingleMarkerSignal[] = ALL_SINGLE_SIGNALS.filter(
  (s): s is SingleMarkerSignal => s !== 'render-quiet-after-bracketed-paste'
)

describe('DraftPasteReadyScanner old-vs-new differential equivalence', () => {
  it('matches the pre-prefilter scanner across randomized realistic streams and chunk splits', () => {
    const rand = mulberry32(0x53428_01)
    for (let trial = 0; trial < 40; trial += 1) {
      const chunks = randomChunks(rand, 25)
      for (const signal of ALL_SINGLE_SIGNALS) {
        const legacy = createLegacySingleSignalScanner(signal)
        const current = createDraftPasteReadyScanner(signal)
        for (const chunk of chunks) {
          expect(current.observe(chunk)).toEqual(legacy.observe(chunk))
        }
      }
    }
  })

  it('matches individual legacy scanners in createDraftPasteReadyScannerGroup across random splits', () => {
    const rand = mulberry32(0x53428_02)
    for (let trial = 0; trial < 50; trial += 1) {
      const chunks = randomChunks(rand, 28)
      const legacyBySignal = new Map(
        GROUP_SIGNALS.map((signal) => [
          signal,
          { scanner: createLegacySingleSignalScanner(signal), seen: false }
        ])
      )
      const group = createDraftPasteReadyScannerGroup(GROUP_SIGNALS)
      for (const chunk of chunks) {
        group.observe(chunk)
        for (const [signal, entry] of legacyBySignal) {
          if (!entry.seen && entry.scanner.observe(chunk).ready) {
            entry.seen = true
          }
          expect(group.hasSeen(signal)).toBe(entry.seen)
        }
      }
    }
  })
})
