(function() {
  'use strict';

  // House rules for Stake Originals Blackjack as observed on the live table.
  // The dealer Monte Carlo (calculateDealerOutcomes) already stops at any total >= 17,
  // which is S17 behavior; the strategy chart below also reflects S17.
  // Stake's UI offers no surrender button, so RULES.surrender is false and the chart's
  // H/R cells fall back to plain hit at decision time.
  const RULES = {
    surrender: false,
    s17: true,
    das: true
  };

  // Generation counter — re-pasting the script bumps this so the prior IIFE's
  // setInterval can detect it's been superseded and exit cleanly. Necessary when the
  // file is also installed as a content script *and* pasted into the console: without
  // this, two loops would race against the same DOM nodes.
  const gen = (window.__bjHelperGen || 0) + 1;
  window.__bjHelperGen = gen;
  const isCurrent = () => window.__bjHelperGen === gen;

  function readCards() {
    const player = [];
    const dealer = [];

    const dealerContainer = document.querySelector('[data-testid="dealer"]');
    const playerContainer = document.querySelector('[data-testid="player"]');

    const parseCardValue = (spanElement) => {
      if (!spanElement) return null;
      const text = spanElement.textContent.trim();

      if (text === 'A' || text === 'a') return "A";
      if (text === 'K' || text === 'k') return 10;
      if (text === 'Q' || text === 'q') return 10;
      if (text === 'J' || text === 'j') return 10;

      const num = parseInt(text);
      if (!isNaN(num) && num >= 2 && num <= 10) return num;
      return null;
    };

    if (dealerContainer) {
      const dealerCards = dealerContainer.querySelectorAll('[data-testid^="card-"]');
      for (const card of dealerCards) {
        const faceContent = card.querySelector('.face-content');
        if (faceContent) {
          const span = faceContent.querySelector('span');
          // The face-down hole card has an empty span, so the inner check skips it
          // naturally. After the player's decision the dealer flips the hole and draws
          // more cards — those all become face-up and we want to read them so the panel
          // can show the full hand once the round plays out.
          if (span && span.textContent.trim()) {
            const value = parseCardValue(span);
            if (value !== null) {
              dealer.push(value);
            }
          }
        }
      }
    }

    if (playerContainer) {
      // Split detection: when the player splits, Stake renders multiple `.hand-wrap`
      // children inside `[data-testid="player"]`, each with its own `card-1` / `card-2`
      // testids (numbering restarts per hand). The currently-active hand is the one
      // whose card faces carry the `.active` class (inactive hands' faces have `.none`).
      // Scope the card scan to just that hand-wrap, otherwise we'd read both hands flat
      // and compute a nonsense bust total.
      const handWraps = playerContainer.querySelectorAll('.hand-wrap');
      let playerScope = playerContainer;
      if (handWraps.length > 1) {
        // Split in progress: REQUIRE an identifiable active hand. If we can't find one
        // (transient animation frame between hands), return empty so the loop holds the
        // prior frame — much safer than reading both hands flat.
        const activeFace = playerContainer.querySelector('.hand-wrap .face.active');
        const activeHand = activeFace ? activeFace.closest('.hand-wrap') : null;
        if (!activeHand) {
          return { player: [], dealer: dealer.length > 0 ? dealer[0] : null, dealerAll: dealer };
        }
        playerScope = activeHand;
      }
      const playerCards = playerScope.querySelectorAll('[data-testid^="card-"]');
      for (const card of playerCards) {
        const faceContent = card.querySelector('.face-content');
        if (faceContent) {
          const span = faceContent.querySelector('span');
          if (span && span.textContent.trim()) {
            const value = parseCardValue(span);
            if (value !== null) {
              player.push(value);
            }
          }
        }
      }
    }

    // `dealer` is the single up-card (what strategy + EV math need at decision time).
    // `dealerAll` is the full face-up dealer hand (just `[upCard]` during the player's
    // turn, grows as the dealer flips the hole and draws on a settled round). The
    // overlay shows dealerAll so the user can see the dealer's full play-out.
    return {
      player,
      dealer: dealer.length > 0 ? dealer[0] : null,
      dealerAll: dealer
    };
  }

  // True iff Stake currently has any action button enabled — i.e. we're awaiting the
  // player's decision. Between rounds all four action buttons are `disabled` and only
  // Bet is live.
  function isPlayerTurn() {
    const actions = document.querySelectorAll('button[data-testid="action"]');
    for (const b of actions) {
      if (!b.disabled) return true;
    }
    return false;
  }

  // True iff the Bet button is enabled — only true when the round is truly settled and
  // Stake is waiting for the player to wager again. During deal animations and dealer
  // play-out the Bet button is also disabled, so this is the clean "round over" signal.
  function isBetEnabled() {
    const b = document.querySelector('button[data-testid="bet-button"]');
    return !!(b && !b.disabled);
  }

  // True iff Stake is currently prompting for an insurance decision. The signal is an
  // *enabled* action button whose label contains "insurance" (Accept insurance / No
  // insurance). The outer `[data-testid="actions-insurance"]` container persists in the
  // DOM even after the decision (it's the same container that later hosts Hit/Stand/
  // Split/Double), so we can't gate on the container's presence — we have to look at
  // the actual buttons.
  function isInsurancePrompt() {
    const buttons = document.querySelectorAll('button[data-testid="action"]');
    for (const b of buttons) {
      if (!b.disabled && /insurance/i.test(b.textContent)) return true;
    }
    return false;
  }

  const hardStrategy = {
    8:  {2:"H",3:"H",4:"H",5:"H",6:"H",7:"H",8:"H",9:"H",10:"H","A":"H"},
    9:  {2:"H",3:"DD",4:"DD",5:"DD",6:"DD",7:"H",8:"H",9:"H",10:"H","A":"H"},
    10: {2:"DD",3:"DD",4:"DD",5:"DD",6:"DD",7:"DD",8:"DD",9:"DD",10:"H","A":"H"},
    11: {2:"DD",3:"DD",4:"DD",5:"DD",6:"DD",7:"DD",8:"DD",9:"DD",10:"DD","A":"H"},
    12: {2:"H",3:"H",4:"S",5:"S",6:"S",7:"H",8:"H",9:"H",10:"H","A":"H"},
    13: {2:"S",3:"S",4:"S",5:"S",6:"S",7:"H",8:"H",9:"H",10:"H","A":"H"},
    14: {2:"S",3:"S",4:"S",5:"S",6:"S",7:"H",8:"H",9:"H",10:"H","A":"H"},
    15: {2:"S",3:"S",4:"S",5:"S",6:"S",7:"H",8:"H",9:"H",10:"H/R","A":"H"},
    16: {2:"S",3:"S",4:"S",5:"S",6:"S",7:"H",8:"H",9:"H/R",10:"H/R","A":"H"},
    17: {2:"S",3:"S",4:"S",5:"S",6:"S",7:"S",8:"S",9:"S",10:"S","A":"S"}
  };

  const softStrategy = {
    13: {2:"H",3:"H",4:"DD",5:"DD",6:"DD",7:"H",8:"H",9:"H",10:"H","A":"H"},
    14: {2:"H",3:"H",4:"DD",5:"DD",6:"DD",7:"H",8:"H",9:"H",10:"H","A":"H"},
    15: {2:"H",3:"H",4:"DD",5:"DD",6:"DD",7:"H",8:"H",9:"H",10:"H","A":"H"},
    16: {2:"H",3:"H",4:"DD",5:"DD",6:"DD",7:"H",8:"H",9:"H",10:"H","A":"H"},
    17: {2:"H",3:"DD",4:"DD",5:"DD",6:"DD",7:"H",8:"H",9:"H",10:"H","A":"H"},
    18: {2:"S",3:"DD",4:"DD",5:"DD",6:"DD",7:"S",8:"S",9:"H",10:"H","A":"S"},
    19: {2:"S",3:"S",4:"S",5:"S",6:"S",7:"S",8:"S",9:"S",10:"S","A":"S"},
    20: {2:"S",3:"S",4:"S",5:"S",6:"S",7:"S",8:"S",9:"S",10:"S","A":"S"}
  };

  const splitStrategy = {
    "A": {2:"P",3:"P",4:"P",5:"P",6:"P",7:"P",8:"P",9:"P",10:"P","A":"P"},
    10:  {2:"S",3:"S",4:"S",5:"S",6:"S",7:"S",8:"S",9:"S",10:"S","A":"S"},
    9:   {2:"P",3:"P",4:"P",5:"P",6:"P",7:"S",8:"P",9:"P",10:"S","A":"S"},
    8:   {2:"P",3:"P",4:"P",5:"P",6:"P",7:"P",8:"P",9:"P",10:"P","A":"P"},
    7:   {2:"P",3:"P",4:"P",5:"P",6:"P",7:"P",8:"H",9:"H",10:"H","A":"H"},
    6:   {2:"H/P",3:"P",4:"P",5:"P",6:"P",7:"H",8:"H",9:"H",10:"H","A":"H"},
    5:   {2:"DD",3:"DD",4:"DD",5:"DD",6:"DD",7:"DD",8:"DD",9:"DD",10:"H","A":"H"},
    4:   {2:"H",3:"H",4:"H/P",5:"H/P",6:"H/P",7:"H",8:"H",9:"H",10:"H","A":"H"},
    3:   {2:"H/P",3:"H/P",4:"P",5:"P",6:"P",7:"P",8:"H",9:"H",10:"H","A":"H"},
    2:   {2:"H/P",3:"H/P",4:"P",5:"P",6:"P",7:"P",8:"H",9:"H",10:"H","A":"H"}
  };

  // handState collapses any 11-valued aces to 1 when the hand would otherwise bust.
  // `soft` reflects whether an ace is still being counted as 11 *after* demotion, so
  // A+6+7 = 14 is correctly classified as hard (the ace had to demote), not soft.
  function handState(cards) {
    let sum = 0, aces = 0;
    for (const c of cards) {
      if (c === "A") { aces++; sum += 11; } else { sum += c; }
    }
    while (sum > 21 && aces > 0) { sum -= 10; aces--; }
    return { total: sum, soft: aces > 0 };
  }

  function handTotal(cards) { return handState(cards).total; }
  function isSoft(cards) { return handState(cards).soft; }

  function getMove(player, dealer) {
    const { total, soft } = handState(player);

    if (total > 21) return "STAND";

    const canSplit = player.length === 2 && player[0] === player[1];
    const canDouble = player.length === 2;
    const canSurrender = RULES.surrender && player.length === 2;

    let code = null;
    if (canSplit) {
      const rank = player[0];
      if (splitStrategy[rank] && splitStrategy[rank][dealer]) {
        code = splitStrategy[rank][dealer];
      }
    }
    if (!code && soft) {
      const strat = softStrategy[total];
      if (strat && strat[dealer]) code = strat[dealer];
    }
    if (!code) {
      const strat = hardStrategy[total];
      if (strat && strat[dealer]) code = strat[dealer];
    }
    if (!code) return total >= 18 ? "STAND" : "HIT";

    if (code === "DD") {
      if (canDouble) return "DOUBLE";
      return (soft && total === 18) ? "STAND" : "HIT";
    }
    if (code === "H/R") return canSurrender ? "SURRENDER" : "HIT";
    if (code === "H/P") return canSplit ? "SPLIT" : "HIT";
    if (code === "P")   return canSplit ? "SPLIT" : "HIT";
    if (code === "R")   return canSurrender ? "SURRENDER" : "HIT";
    if (code === "H")   return "HIT";
    if (code === "S")   return "STAND";
    return "HIT";
  }

  const cardProbs = {
    2: 1/13, 3: 1/13, 4: 1/13, 5: 1/13, 6: 1/13, 7: 1/13, 8: 1/13, 9: 1/13,
    10: 4/13,
    "A": 1/13
  };

  function calculateDealerOutcomes(dealerUpCard) {
    const outcomes = {};
    const simulations = 10000;

    for (let i = 0; i < simulations; i++) {
      let total = dealerUpCard;
      let hasAce = dealerUpCard === 11;

      while (total < 17) {
        const rand = Math.random();
        let card = null;
        let cumProb = 0;

        for (const [c, prob] of Object.entries(cardProbs)) {
          cumProb += prob;
          if (rand <= cumProb) { card = c; break; }
        }
        if (!card) card = "10";

        if (card === "A") { total += 11; hasAce = true; }
        else { total += parseInt(card); }

        if (total > 21 && hasAce) { total -= 10; hasAce = false; }
        if (total < 7) break;
      }

      if (total > 21) outcomes.bust = (outcomes.bust || 0) + 1;
      else outcomes[total] = (outcomes[total] || 0) + 1;
    }

    for (const key in outcomes) outcomes[key] /= simulations;
    return outcomes;
  }

  function standOutcome(playerTotal, dealerOutcomes) {
    let win = dealerOutcomes.bust || 0;
    let push = 0;
    let loss = 0;
    for (const [t, p] of Object.entries(dealerOutcomes)) {
      if (t === "bust") continue;
      const dt = parseInt(t);
      if (dt < playerTotal) win += p;
      else if (dt === playerTotal) push += p;
      else loss += p;
    }
    return { win, push, loss, ev: win - loss };
  }

  function drawCard(total, soft, card) {
    if (card === "A") {
      if (total + 11 <= 21) return { total: total + 11, soft: true, bust: false };
      return { total: total + 1, soft: soft, bust: false };
    }
    const t = total + card;
    if (t <= 21) return { total: t, soft: soft, bust: false };
    if (soft) return { total: t - 10, soft: false, bust: false };
    return { total: t, soft: false, bust: true };
  }

  function calculateDoubleEV(player, dealerOutcomes) {
    const { total, soft } = handState(player);
    let ev = 0;
    for (const [card, prob] of Object.entries(cardProbs)) {
      const c = card === "A" ? "A" : parseInt(card);
      const next = drawCard(total, soft, c);
      if (next.bust) ev += prob * (-1);
      else ev += prob * standOutcome(next.total, dealerOutcomes).ev;
    }
    return 2 * ev;
  }

  function calculateHitEV(player, dealerOutcomes) {
    const { total, soft } = handState(player);
    const memo = new Map();

    function best(t, s) {
      if (t >= 21) return standOutcome(t, dealerOutcomes).ev;
      const key = t + "|" + (s ? 1 : 0);
      if (memo.has(key)) return memo.get(key);

      const standEV = standOutcome(t, dealerOutcomes).ev;
      let hitEV = 0;
      for (const [card, prob] of Object.entries(cardProbs)) {
        const c = card === "A" ? "A" : parseInt(card);
        const next = drawCard(t, s, c);
        if (next.bust) hitEV += prob * (-1);
        else hitEV += prob * best(next.total, next.soft);
      }
      const result = Math.max(standEV, hitEV);
      memo.set(key, result);
      return result;
    }

    let firstHitEV = 0;
    for (const [card, prob] of Object.entries(cardProbs)) {
      const c = card === "A" ? "A" : parseInt(card);
      const next = drawCard(total, soft, c);
      if (next.bust) firstHitEV += prob * (-1);
      else firstHitEV += prob * best(next.total, next.soft);
    }
    return firstHitEV;
  }

  function calculateEVs(player, dealer) {
    const { total } = handState(player);
    const dealerValue = dealer === "A" ? 11 : dealer;
    const dealerOutcomes = calculateDealerOutcomes(dealerValue);
    return {
      evStand: standOutcome(total, dealerOutcomes).ev,
      evHit: calculateHitEV(player, dealerOutcomes),
      evDouble: calculateDoubleEV(player, dealerOutcomes)
    };
  }

  let overlayBox = null;

  function createOverlay() {
    // Re-mounting (e.g. after a console re-paste) must not stack overlays. Remove
    // any prior one before creating a fresh element.
    const prior = document.getElementById("bj-helper-overlay");
    if (prior) prior.remove();

    overlayBox = document.createElement("div");
    overlayBox.id = "bj-helper-overlay";
    overlayBox.innerHTML = `
      <div class="bj-content">
        <div class="bj-hand-info">
          <div class="bj-hand-row">
            <span class="bj-label">Your Hand:</span>
            <span class="bj-value" id="bj-player-hand">-</span>
          </div>
          <div class="bj-hand-row">
            <span class="bj-label">Dealer:</span>
            <span class="bj-value" id="bj-dealer-card">-</span>
          </div>
        </div>
        <div class="bj-insurance" id="bj-insurance" style="display: none;">
          <div class="bj-insurance-label">Insurance Offered</div>
          <div class="bj-insurance-recommendation" id="bj-insurance-rec">-</div>
        </div>
        <div class="bj-recommendation">
          <div class="bj-move-label">Recommended Move</div>
          <div class="bj-move" id="bj-move">-</div>
        </div>
        <div class="bj-probabilities">
          <div class="bj-prob-title">Expected Value (per unit bet)</div>
          <div class="bj-prob-grid">
            <div class="bj-prob-item">
              <span class="bj-prob-label">Stand:</span>
              <span class="bj-prob-value" id="bj-prob-stand">-</span>
            </div>
            <div class="bj-prob-item">
              <span class="bj-prob-label">Hit:</span>
              <span class="bj-prob-value" id="bj-prob-hit">-</span>
            </div>
            <div class="bj-prob-item">
              <span class="bj-prob-label">Double:</span>
              <span class="bj-prob-value" id="bj-prob-double">-</span>
            </div>
          </div>
        </div>
      </div>
    `;

    const style = document.createElement("style");
    style.textContent = `
      #bj-helper-overlay {
        position: fixed;
        top: 80px;
        right: 20px;
        width: 320px;
        background: linear-gradient(135deg, #1a1a2e 0%, #16213e 100%);
        border-radius: 16px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.1);
        z-index: 999999999;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif;
        color: #ffffff;
        overflow: hidden;
        backdrop-filter: blur(10px);
      }
      .bj-content { padding: 20px; }
      .bj-hand-info { margin-bottom: 20px; }
      .bj-hand-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 8px;
        font-size: 14px;
      }
      .bj-label { color: #94a3b8; font-weight: 500; }
      .bj-value { color: #ffffff; font-weight: 600; font-size: 16px; }
      .bj-recommendation {
        background: linear-gradient(135deg, rgba(74, 222, 128, 0.15) 0%, rgba(34, 197, 94, 0.1) 100%);
        border: 2px solid rgba(74, 222, 128, 0.3);
        border-radius: 12px;
        padding: 16px;
        margin-bottom: 20px;
        text-align: center;
      }
      .bj-move-label {
        font-size: 11px;
        color: #94a3b8;
        text-transform: uppercase;
        letter-spacing: 1px;
        margin-bottom: 8px;
        font-weight: 600;
      }
      .bj-move {
        font-size: 28px;
        font-weight: 800;
        color: #4ade80;
        text-shadow: 0 0 10px rgba(74, 222, 128, 0.5);
        letter-spacing: 1px;
      }
      .bj-probabilities {
        background: rgba(255, 255, 255, 0.05);
        border-radius: 12px;
        padding: 16px;
        margin-bottom: 0;
      }
      .bj-prob-title {
        font-size: 12px;
        color: #94a3b8;
        text-transform: uppercase;
        letter-spacing: 1px;
        margin-bottom: 12px;
        font-weight: 600;
        text-align: center;
      }
      .bj-prob-grid { display: grid; grid-template-columns: 1fr; gap: 10px; }
      .bj-prob-item {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 8px 12px;
        background: rgba(255, 255, 255, 0.05);
        border-radius: 8px;
        font-size: 13px;
        transition: background 120ms ease, box-shadow 120ms ease;
      }
      .bj-prob-item.best {
        background: rgba(74, 222, 128, 0.18);
        box-shadow: inset 0 0 0 1px rgba(74, 222, 128, 0.4);
      }
      .bj-prob-label { color: #cbd5e1; font-weight: 500; }
      .bj-prob-value {
        font-weight: 700;
        font-size: 14px;
        font-variant-numeric: tabular-nums;
      }
      .bj-prob-value.pos { color: #4ade80; }
      .bj-prob-value.neg { color: #ef4444; }
      .bj-prob-value.na  { color: #64748b; font-weight: 500; }
      .bj-insurance {
        background: linear-gradient(135deg, rgba(239, 68, 68, 0.15) 0%, rgba(220, 38, 38, 0.1) 100%);
        border: 2px solid rgba(239, 68, 68, 0.3);
        border-radius: 12px;
        padding: 16px;
        margin-bottom: 20px;
        text-align: center;
      }
      .bj-insurance-label {
        font-size: 11px;
        color: #94a3b8;
        text-transform: uppercase;
        letter-spacing: 1px;
        margin-bottom: 8px;
        font-weight: 600;
      }
      .bj-insurance-recommendation {
        font-size: 24px;
        font-weight: 800;
        color: #ef4444;
        text-shadow: 0 0 10px rgba(239, 68, 68, 0.5);
        letter-spacing: 1px;
      }
    `;
    document.head.appendChild(style);
    document.body.appendChild(overlayBox);
  }

  function shouldShowInsurance() {
    // Real DOM signal — only show the insurance section while Stake is actually
    // prompting for the decision. The previous heuristic (dealer A + 2-card player)
    // over-fired across the whole hand instead of just the prompt window.
    return isInsurancePrompt();
  }

  function getInsuranceRecommendation() {
    return "DECLINE";
  }

  function formatEV(ev) {
    const pct = ev * 100;
    const sign = pct >= 0 ? "+" : "";
    return sign + pct.toFixed(1) + "%";
  }

  function setEVCell(id, ev, available) {
    const el = document.getElementById(id);
    const item = el.closest(".bj-prob-item");
    el.classList.remove("pos", "neg", "na");
    if (!available) {
      el.textContent = "n/a";
      el.classList.add("na");
      item.classList.remove("best");
      return;
    }
    el.textContent = formatEV(ev);
    el.classList.add(ev >= 0 ? "pos" : "neg");
  }

  function updateOverlay(move, playerHand, dealerCard, evs, legality, dealerAll) {
    if (!overlayBox) createOverlay();

    const formatHand = (cards) => cards.map(c => c === "A" ? "A" : c).join(", ");

    document.getElementById("bj-player-hand").textContent =
      playerHand ? formatHand(playerHand) : "-";

    // Prefer the full dealer hand for display so the user can see the play-out after
    // the round; fall back to the single up-card during decision time.
    const dealerEl = document.getElementById("bj-dealer-card");
    if (dealerAll && dealerAll.length > 1) {
      dealerEl.textContent = formatHand(dealerAll);
    } else if (dealerCard) {
      dealerEl.textContent = dealerCard === "A" ? "A" : dealerCard;
    } else {
      dealerEl.textContent = "-";
    }

    document.getElementById("bj-move").textContent = move || "-";

    const insuranceEl = document.getElementById("bj-insurance");
    const insuranceRecEl = document.getElementById("bj-insurance-rec");
    if (shouldShowInsurance()) {
      insuranceEl.style.display = "block";
      insuranceRecEl.textContent = getInsuranceRecommendation();
    } else {
      insuranceEl.style.display = "none";
    }

    if (evs) {
      const canDouble = !!(legality && legality.canDouble);
      setEVCell("bj-prob-stand", evs.evStand, true);
      setEVCell("bj-prob-hit", evs.evHit, true);
      setEVCell("bj-prob-double", evs.evDouble, canDouble);

      const candidates = [
        { id: "bj-prob-stand", ev: evs.evStand },
        { id: "bj-prob-hit", ev: evs.evHit }
      ];
      if (canDouble) candidates.push({ id: "bj-prob-double", ev: evs.evDouble });
      const bestEV = Math.max(...candidates.map(c => c.ev));
      for (const c of candidates) {
        const item = document.getElementById(c.id).closest(".bj-prob-item");
        item.classList.toggle("best", c.ev === bestEV);
      }
      if (!canDouble) {
        document.getElementById("bj-prob-double").closest(".bj-prob-item")
          .classList.remove("best");
      }
    } else {
      for (const id of ["bj-prob-stand", "bj-prob-hit", "bj-prob-double"]) {
        const el = document.getElementById(id);
        el.textContent = "-";
        el.classList.remove("pos", "neg", "na");
        el.closest(".bj-prob-item").classList.remove("best");
      }
    }
  }

  let lastCardState = null;
  let stableCount = 0;
  const STABLE_THRESHOLD = 3;
  const CHECK_INTERVAL = 500;

  function getCardState() {
    const { player, dealer } = readCards();
    return JSON.stringify({ player, dealer });
  }

  createOverlay();

  function loop() {
    if (!isCurrent()) return;
    try {
      const currentState = getCardState();
      const { player, dealer, dealerAll } = readCards();
      const hasCards = player.length > 0 || dealer;

      if (currentState !== lastCardState) {
        lastCardState = currentState;
        stableCount = 0;
        updateOverlay(hasCards ? "Reading cards..." : "Waiting...", null, null, null, null);
        return;
      }

      if (!hasCards) {
        updateOverlay("Waiting...", null, null, null, null);
        return;
      }

      stableCount++;
      if (stableCount < STABLE_THRESHOLD) {
        updateOverlay(`Reading... (${stableCount}/${STABLE_THRESHOLD})`, null, null, null, null);
        return;
      }

      if (!player.length || !dealer) {
        updateOverlay("Waiting...", null, null, null, null);
        return;
      }

      // Resting states after cards have stabilized:
      //   - insurance prompt active → recommend DECLINE, suppress regular move/EV
      //   - any other action button enabled → player's normal decision → compute and show
      //   - all actions disabled + Bet enabled → round truly settled → "Round complete"
      //   - everything disabled → mid-animation (deal / dealer play-out) → hold prior frame
      // The last case is what was causing the overlay flash: Stake briefly disables all
      // action buttons during card-dealing animation, which made the overlay flip to
      // "Round complete" and back.
      if (isInsurancePrompt()) {
        // Accept/No insurance buttons share `data-testid="action"`, so isPlayerTurn()
        // also fires here — but the real decision is yes/no on insurance, not Hit/Stand.
        updateOverlay("DECLINE", player, dealer, null, null, dealerAll);
      } else if (isPlayerTurn()) {
        const move = getMove(player, dealer);
        const evs = calculateEVs(player, dealer);
        const legality = { canDouble: player.length === 2 };
        updateOverlay(move, player, dealer, evs, legality, dealerAll);
      } else if (isBetEnabled()) {
        updateOverlay("Round complete", player, dealer, null, null, dealerAll);
      }
      // else: animating — leave the overlay unchanged this tick.
    } catch (e) {
    }
  }

  loop();
  setInterval(loop, CHECK_INTERVAL);
})();
