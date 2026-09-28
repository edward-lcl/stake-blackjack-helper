# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A single-file overlay (`console-script.js`) that displays basic-strategy recommendations on Stake's blackjack game by scraping the live DOM. No package manager, no build, no tests.

Two ways to run it:

1. **Chrome extension (preferred for daily use)** — `manifest.json` at the repo root makes the project loadable as an MV3 unpacked extension. It mounts `console-script.js` as a content script on `https://stake.com/casino/games/blackjack*` at `document_idle`. To install: open `chrome://extensions`, toggle Developer mode, click "Load unpacked", select this directory. Reloading the blackjack tab will mount the overlay automatically — no pasting.
2. **Paste into DevTools console** — open the blackjack page, open DevTools, paste the contents of `console-script.js` into the console. Useful during development (changes take effect on the next paste without an extension reload). The gen counter and `#bj-helper-overlay` dedup make repeated pastes safe.

Both flows load the exact same file, so there's nothing to keep in sync.

## Architecture

The whole script is one IIFE in `console-script.js`. The sections, in execution order:

1. **DOM scraping (`readCards`)** — Reads `[data-testid="dealer"]` and `[data-testid="player"]` containers, finds `[data-testid^="card-"]` children, and pulls the rank from `.face-content > span`. Returns `{ player: [...], dealer: <single up-card or null>, dealerAll: [...all face-up dealer cards] }`. The dealer loop reads **all** face-up cards (no early `break`) — the face-down hole card has an empty span and is skipped naturally by the inner text check. `dealer` (single up-card) is what the strategy/EV math need at decision time; `dealerAll` is what the overlay shows so the user can see the dealer's full hand once it plays out after the round. **Split handling:** when the player splits, `[data-testid="player"]` contains multiple `.hand-wrap` direct children (each with its own `card-1` / `card-2` testids — they restart per hand). The active hand is identified by `.face.active` on its cards (inactive hands carry `.face.none`). `readCards` scopes the player scan to just the active `.hand-wrap` so we read only the hand under decision; if there are multiple hand-wraps but no identifiable active hand (transient animation frame), it returns an empty player array so the loop holds the prior frame instead of reading both hands as one nonsense bust total. **Any change to Stake's markup breaks this.**

2. **Strategy tables** — `hardStrategy`, `softStrategy`, `splitStrategy` map `playerTotal → dealerUpCard → code`. Codes: `H` hit, `S` stand, `DD` double, `P` split, `R` surrender, `H/R` surrender-else-hit, `H/P` split-else-hit. The chart is **S17** (dealer stands on soft 17) — matters in two cells vs an H17 chart: `hardStrategy[11]["A"] = H` (not DD) and `softStrategy[18]["A"] = S` (not H). `getMove` resolves a code in the context of what's actually legal: `DD` becomes `HIT` (or `STAND` for soft 18) when `player.length !== 2`; `H/R` and `R` become `HIT` when surrender isn't allowed (`RULES.surrender = false` on Stake — no surrender button); `P` and `H/P` become `HIT` when the hand isn't a 2-card pair. House rules live in the `RULES` constant at the top of the file.

3. **Card representation** — Aces are the string `"A"` everywhere (tables, hands, probability maps). 10/J/Q/K all collapse to the integer `10` at parse time. `handState(cards)` returns `{total, soft}` after demoting (11→1) any aces in a busted hand; `isSoft` and `handTotal` are thin wrappers. So `A+6+7` is correctly classified as **hard 14**, not soft 14 — important because soft 14 vs 6 is a DD in the table while hard 14 vs 6 is STAND.

4. **EV engine** — `calculateDealerOutcomes` runs a 10,000-iter Monte Carlo of the dealer playing to 17 from their up-card, assuming an infinite shoe (`10` weighted 4/13). `standOutcome(playerTotal, dealerOutcomes)` returns `{win, push, loss, ev}` where `ev = win - loss` in units of the initial bet. `calculateHitEV` recurses through optimal stand-vs-hit choices; `calculateDoubleEV` forces one draw, stands, then **multiplies by 2** to reflect the doubled stake — this is why Double's number on the overlay is on the same scale as Stand/Hit (e.g. hard 10 vs 6 shows Hit ≈ +22% and Double ≈ +44%, not the identical win-probabilities you'd get without the 2× factor). Bust → -1 contribution. The natural-BJ 3:2 payout isn't modeled because a 2-card 21 skips the action panel entirely.

5. **Overlay UI** — `createOverlay` injects a fixed-position card on the **top-right** (offset 80px down to clear Stake's wallet/balance header) with inline `<style>`. IDs are namespaced `bj-*` and the root is `#bj-helper-overlay`. There's no title/status header; the panel jumps straight to Your Hand / Dealer. On every call it first removes any prior `#bj-helper-overlay`, so re-pasting the script into a fresh IIFE is safe (no stacked duplicates). `updateOverlay` is the single mutation entry point and highlights the highest-EV legal action via the `.best` class on its `.bj-prob-item`. Double's EV cell switches to "n/a" when `player.length !== 2`. Insurance section uses the real DOM signal — `isInsurancePrompt()` returns true iff there's an *enabled* `button[data-testid="action"]` whose text matches `/insurance/i` (i.e. "Accept insurance" / "No insurance"). The outer `[data-testid="actions-insurance"]` container is *not* a reliable signal because Stake re-uses the same container to host Hit/Stand/Split/Double afterward; it persists even when no insurance prompt is active. `getInsuranceRecommendation` is hardcoded to `DECLINE` (correct under basic strategy with no count). When the insurance prompt is up, the loop short-circuits to `DECLINE` as the recommended move and suppresses the regular EV panel, because the Accept/No insurance buttons share `data-testid="action"` with Hit/Stand — without this branch, `isPlayerTurn()` would also fire and the overlay would misleadingly recommend Hit/Stand based on the player total even though those moves aren't actually available yet.

6. **Polling loop** — `setInterval(loop, 500)` re-reads the DOM. **Stability gating:** the loop only computes a recommendation after `STABLE_THRESHOLD` (3) consecutive identical reads — i.e. the card state hasn't changed for ~1.5s. This is what prevents acting mid-deal-animation; don't remove it. `lastCardState` is a JSON string for cheap equality. **Three settled states** are distinguished after stability: `isPlayerTurn()` (any action button enabled) → compute and show the move; `isBetEnabled()` (Bet button enabled, no actions) → "Round complete"; everything disabled → mid-animation, hold the prior frame (do NOT repaint). The hold case is what stops the flash that occurs when Stake briefly disables all action buttons during card-deal/dealer-playout animation.

## Things to keep in mind when editing

- **Don't add a build step.** The deliverable is a paste-into-console file; everything has to survive being eval'd in a page-side context with no module loader.
- **Re-pasting is safe** — two-layer defense: (a) `createOverlay` removes any prior `#bj-helper-overlay` before mounting, and (b) a `window.__bjHelperGen` counter is bumped on each paste, and `loop()` exits early if its generation is no longer current. So re-pasting cleanly retires the prior IIFE's `setInterval` instead of letting two loops fight over the same DOM nodes.
- **The `try/catch` in `loop` swallows everything silently** — if you're debugging, log inside the catch or temporarily remove it; otherwise broken selectors look identical to "no cards yet."
- **Selector coupling**: `data-testid` values come from Stake's frontend and aren't under our control. If they change, only `readCards` needs to be updated.

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **stake-blackjack-helper** (128 symbols, 196 relationships, 5 execution flows). Use the GitNexus MCP tools to understand code, assess impact, and navigate safely.

> If any GitNexus tool warns the index is stale, run `npx gitnexus analyze` in terminal first.

## Always Do

- **MUST run impact analysis before editing any symbol.** Before modifying a function, class, or method, run `gitnexus_impact({target: "symbolName", direction: "upstream"})` and report the blast radius (direct callers, affected processes, risk level) to the user.
- **MUST run `gitnexus_detect_changes()` before committing** to verify your changes only affect expected symbols and execution flows.
- **MUST warn the user** if impact analysis returns HIGH or CRITICAL risk before proceeding with edits.
- When exploring unfamiliar code, use `gitnexus_query({query: "concept"})` to find execution flows instead of grepping. It returns process-grouped results ranked by relevance.
- When you need full context on a specific symbol — callers, callees, which execution flows it participates in — use `gitnexus_context({name: "symbolName"})`.

## Never Do

- NEVER edit a function, class, or method without first running `gitnexus_impact` on it.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis.
- NEVER rename symbols with find-and-replace — use `gitnexus_rename` which understands the call graph.
- NEVER commit changes without running `gitnexus_detect_changes()` to check affected scope.

## Resources

| Resource | Use for |
|----------|---------|
| `gitnexus://repo/stake-blackjack-helper/context` | Codebase overview, check index freshness |
| `gitnexus://repo/stake-blackjack-helper/clusters` | All functional areas |
| `gitnexus://repo/stake-blackjack-helper/processes` | All execution flows |
| `gitnexus://repo/stake-blackjack-helper/process/{name}` | Step-by-step execution trace |

## CLI

| Task | Read this skill file |
|------|---------------------|
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->
