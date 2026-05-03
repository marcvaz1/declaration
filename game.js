// ============================================================
//  FISH — GAME LOGIC
//  All game state lives in Firebase. This file handles:
//    1. Firebase config & connection
//    2. Card / half-suit helpers
//    3. Lobby (create room, join room, start game)
//    4. Game rendering (turn bar, score, hand, player chips)
//    5. Ask flow  (pick half-suit → pick card → pick opponent → ASK)
//    6. Claim flow (pick half-suit → assign cards → CONFIRM CLAIM)
//    7. Game-over screen
// ============================================================


// ============================================================
//  SECTION 1 — FIREBASE CONFIG
//  Replace these values with your own from the Firebase console:
//  Firebase Console → Project Settings → Your Apps → SDK Setup
// ============================================================
const FIREBASE_CONFIG = {
  apiKey:            "AIzaSyD0SER6x-XwAUoV9SHT_cZ9QRnv-8XfOp0",
  authDomain:        "declaration-ea505.firebaseapp.com",
  databaseURL:       "https://declaration-ea505-default-rtdb.firebaseio.com",
  projectId:         "declaration-ea505",
  storageBucket:     "declaration-ea505.firebasestorage.app",
  messagingSenderId: "69966465241",
  appId:             "1:69966465241:web:c91ad83748234737b456c8"
};
// ============================================================


// ============================================================
//  SECTION 2 — CARD & HALF-SUIT HELPERS
//
//  The deck has 48 cards (standard 52 minus the four 8s).
//  Each suit is split into two "half-suits":
//    Low:  2 3 4 5 6 7
//    High: 9 10 J Q K A
//  Card IDs look like: "2H", "10S", "QD", "AC", etc.
//  Half-suit IDs look like: "H-lo", "S-hi", "D-lo", etc.
// ============================================================

const SUITS     = ['H', 'D', 'S', 'C'];
const RANKS     = ['2','3','4','5','6','7','9','10','J','Q','K','A'];
const LOW_RANKS = ['2','3','4','5','6','7'];
const HI_RANKS  = ['9','10','J','Q','K','A'];

const SUIT_SYMBOL = { H:'♥', D:'♦', S:'♠', C:'♣' };
const SUIT_ORDER  = { H:0, D:1, S:2, C:3 };   // for sorting cards in hand

// All 8 half-suit IDs  e.g. ["H-lo","H-hi","D-lo","D-hi", ...]
const HALF_SUITS = SUITS.flatMap(s => [`${s}-lo`, `${s}-hi`]);

// Returns the 6 card IDs that belong to a half-suit
// e.g. hsCards("H-lo") → ["2H","3H","4H","5H","6H","7H"]
function hsCards(halfSuitID) {
  const [suit, level] = halfSuitID.split('-');
  const ranks = (level === 'lo') ? LOW_RANKS : HI_RANKS;
  return ranks.map(r => r + suit);
}

// Returns the half-suit ID that a card belongs to
// e.g. cardHS("QS") → "S-hi"
function cardHS(cardID) {
  const suit = cardID.slice(-1);
  const rank = cardID.slice(0, -1);
  return suit + '-' + (LOW_RANKS.includes(rank) ? 'lo' : 'hi');
}

// Short display label for a half-suit
// e.g. hsLabel("H-lo") → "♥LO"
function hsLabel(halfSuitID) {
  const [suit, level] = halfSuitID.split('-');
  return SUIT_SYMBOL[suit] + (level === 'lo' ? 'LO' : 'HI');
}

// Short display label for a card
// e.g. cardLabel("10H") → "10♥"
function cardLabel(cardID) {
  return cardID.slice(0, -1) + SUIT_SYMBOL[cardID.slice(-1)];
}

// Returns true if a card is a red suit (hearts or diamonds)
function isRed(cardID) {
  const suit = cardID.slice(-1);
  return suit === 'H' || suit === 'D';
}


// ============================================================
//  SECTION 3 — APP STATE
//  These variables track who you are and what room you're in.
//  GS (game state) is a local cache of what's in Firebase.
// ============================================================

let db = null;        // Firebase database reference (set at bottom of file)
let roomRef = null;   // Firebase ref for the current room e.g. db.ref("rooms/ABCD")

let ME          = null;   // my player ID (random string)
let ROOM        = null;   // 4-letter room code
let MY_NAME     = null;   // my display name
let IS_CREATOR  = false;  // true if I created this room

// Local cache of everything in Firebase for this room.
// Updated by Firebase listeners as data changes.
const GS = {
  players:    {},   // { playerID: { name, team, cardCount, joinOrder } }
  hands:      {},   // { playerID: { cardID: true } }  (all players' hands)
  score:      { teamA: 0, teamB: 0 },
  meta:       {},   // { status, currentTurn, createdAt, creatorID }
  lastAction: null, // { text, ts }
  claimed:    {}    // { halfSuitID: "A" | "B" }
};

// Tracks which turn was last rendered, to detect "it just became my turn"
let prevTurn = null;

// List of active Firebase listeners, so we can remove them when needed
const listeners = [];

// UI state for the Ask flow (what the player has selected so far)
const ASK = {
  hs:   null,   // selected half-suit ID
  card: null,   // selected card to ask for
  opp:  null    // selected opponent player ID
};

// UI state for the Claim flow
const CLAIM = {
  hs:      null,  // selected half-suit ID to claim
  assigns: {}     // { cardID: playerID }  — who you think holds each card
};


// ============================================================
//  SECTION 4 — UTILITY FUNCTIONS
// ============================================================

// Generate a random 4-letter room code (no ambiguous letters like I/O)
function randCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

// Generate a random player ID
function randID() {
  return 'p' + Math.random().toString(36).slice(2, 10);
}

// Shuffle an array in place (Fisher-Yates)
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Show one screen, hide all others
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById('screen-' + id).classList.add('active');
}

// Show the big fullscreen result banner (claim correct / claim failed)
function showBanner(html, isSuccess, durationMs = 2800) {
  const banner = document.getElementById('banner');
  const box    = document.getElementById('bx');
  document.getElementById('btxt').innerHTML = html;
  box.className = 'bx ' + (isSuccess ? 'ok' : 'fail');
  banner.classList.add('show');
  setTimeout(() => banner.classList.remove('show'), durationMs);
}

// Show a small error toast at the bottom of the screen
function showErr(message, durationMs = 2500) {
  const toast = document.getElementById('err-toast');
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), durationMs);
}

// Close all modals (create / join dialogs)
function closeModals() {
  document.querySelectorAll('.modal-overlay').forEach(m => m.classList.remove('active'));
}


// ============================================================
//  SECTION 5 — MODAL OPEN / INPUT SETUP
// ============================================================

// Auto-uppercase all text inputs as the user types
['inp-cname', 'inp-jname', 'inp-jcode'].forEach(id => {
  const el = document.getElementById(id);
  el.addEventListener('input', e => {
    e.target.value = e.target.value.toUpperCase();
  });
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      if (id === 'inp-cname') doCreate();
      else if (id === 'inp-jname') doJoin();
      else if (id === 'inp-jcode') document.getElementById('inp-jname').focus();
    }
  });
});

function openCreate() {
  document.getElementById('modal-create').classList.add('active');
  document.getElementById('inp-cname').focus();
}

function openJoin() {
  document.getElementById('modal-join').classList.add('active');
  document.getElementById('inp-jcode').focus();
}


// ============================================================
//  SECTION 6 — CREATE GAME
//  Generates a room code, writes the initial room data to
//  Firebase, then takes the creator to the lobby.
// ============================================================
async function doCreate() {
  if (!db) { showErr('FIREBASE NOT CONNECTED'); return; }

  const name = (document.getElementById('inp-cname').value.trim() || 'PLAYER1').toUpperCase().slice(0, 10);
  MY_NAME    = name;
  ME         = randID();
  ROOM       = randCode();
  IS_CREATOR = true;
  roomRef    = db.ref('rooms/' + ROOM);

  // Guard against the (extremely unlikely) case of a room code collision
  const existing = await roomRef.once('value');
  if (existing.exists()) {
    ROOM    = randCode();
    roomRef = db.ref('rooms/' + ROOM);
  }

  // Write the initial room structure to Firebase
  await roomRef.set({
    meta: {
      createdAt:  Date.now(),
      status:     'lobby',      // "lobby" | "playing" | "finished"
      currentTurn: null,
      creatorID:  ME
    },
    players: {
      [ME]: { name: MY_NAME, team: 'A', cardCount: 0, joinOrder: 0 }
    },
    score:      { teamA: 0, teamB: 0 },
    lastAction: { text: '—', ts: Date.now() },
    claimed:    {}
  });

  closeModals();
  enterLobby();
}


// ============================================================
//  SECTION 7 — JOIN GAME
//  Looks up an existing room by code, validates it, and adds
//  the player to it, then goes to the lobby.
// ============================================================
async function doJoin() {
  if (!db) { showErr('FIREBASE NOT CONNECTED'); return; }

  const code = document.getElementById('inp-jcode').value.trim().toUpperCase();
  const name = (document.getElementById('inp-jname').value.trim() || 'PLAYER').toUpperCase().slice(0, 10);

  if (code.length !== 4) { showErr('ENTER 4-LETTER ROOM CODE'); return; }

  ME      = randID();
  MY_NAME = name;
  ROOM    = code;
  roomRef = db.ref('rooms/' + ROOM);

  const snap = await roomRef.once('value');
  if (!snap.exists())                    { showErr('ROOM ' + code + ' NOT FOUND'); return; }
  if (snap.val().meta.status !== 'lobby') { showErr('GAME ALREADY STARTED');       return; }

  const existingPlayers = snap.val().players || {};
  const playerCount     = Object.keys(existingPlayers).length;
  if (playerCount >= 6) { showErr('ROOM IS FULL'); return; }

  // First 3 players → Team A, next 3 → Team B
  const joinOrder = playerCount;
  const team      = joinOrder < 3 ? 'A' : 'B';

  await roomRef.child('players/' + ME).set({
    name: MY_NAME, team, cardCount: 0, joinOrder
  });

  closeModals();
  enterLobby();
}


// ============================================================
//  SECTION 8 — LOBBY
//  Shows a live list of joined players.
//  Once 6 are in, the creator sees the START button.
// ============================================================
function enterLobby() {
  document.getElementById('lcode').textContent = ROOM;
  showScreen('lobby');

  // Listen for player list changes (updates in real time as people join)
  db.ref('rooms/' + ROOM + '/players').on('value', snap => {
    renderLobby(snap.val() || {});
  });

  // Listen for the game to start (creator clicks START)
  db.ref('rooms/' + ROOM + '/meta/status').on('value', snap => {
    if (snap.val() === 'playing') enterGame();
  });
}

function renderLobby(players) {
  const sorted = Object.entries(players).sort((a, b) => a[1].joinOrder - b[1].joinOrder);
  document.getElementById('lstatus').textContent =
    `PLAYERS: ${sorted.length}/6${sorted.length < 6 ? ' — WAITING' : '  — READY!'}`;

  // Rebuild the player list
  const list = document.getElementById('lplayers');
  list.innerHTML = '';
  sorted.forEach(([pid, p], i) => {
    const div = document.createElement('div');
    div.className = 'p-card t' + p.team.toLowerCase();
    div.innerHTML =
      `<span class="p-num">${i + 1}</span>` +
      `<span class="p-name">${p.name}${pid === ME ? ' <span style="color:var(--yellow);font-size:6px">(YOU)</span>' : ''}</span>` +
      `<span class="p-team">TEAM ${p.team}</span>`;
    list.appendChild(div);
  });

  // Show START button only for the creator when all 6 players are in
  const startBtn = document.getElementById('start-btn');
  const waitMsg  = document.getElementById('lwait');
  const need     = 6 - sorted.length;

  if (IS_CREATOR && sorted.length === 6) {
    startBtn.style.display = 'block';
    waitMsg.style.display  = 'none';
  } else {
    startBtn.style.display = 'none';
    waitMsg.style.display  = 'block';
    waitMsg.textContent = IS_CREATOR
      ? `WAITING FOR ${need} MORE PLAYER${need !== 1 ? 'S' : ''}...`
      : 'WAITING FOR HOST TO START...';
  }
}


// ============================================================
//  SECTION 9 — START GAME
//  Only the creator calls this.
//  Shuffles the deck, deals 8 cards to each player, and
//  writes everything to Firebase to kick off the game.
// ============================================================
async function doStart() {
  const snap    = await roomRef.child('players').once('value');
  const players = snap.val();

  if (Object.keys(players).length !== 6) { showErr('NEED EXACTLY 6 PLAYERS'); return; }

  // Build and shuffle the 48-card deck (no 8s)
  let deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push(rank + suit);
    }
  }
  deck = shuffle(deck);

  // Sort players by join order and deal 8 cards each
  const sorted  = Object.entries(players).sort((a, b) => a[1].joinOrder - b[1].joinOrder);
  const updates = {};

  sorted.forEach(([pid], i) => {
    const hand    = deck.slice(i * 8, i * 8 + 8);
    const handObj = {};
    hand.forEach(card => { handObj[card] = true; });
    updates[`hands/${pid}`]              = handObj;
    updates[`players/${pid}/cardCount`]  = 8;
  });

  // First player to have joined goes first
  const firstPlayerID = sorted[0][0];
  updates['meta/currentTurn'] = firstPlayerID;
  updates['meta/status']      = 'playing';
  updates['lastAction']       = { text: `${players[firstPlayerID].name} GOES FIRST`, ts: Date.now() };

  await roomRef.update(updates);
}


// ============================================================
//  SECTION 10 — ENTER GAME
//  Switches to the game screen and sets up all Firebase
//  listeners that keep the UI in sync with the database.
// ============================================================
function enterGame() {
  // Remove lobby listeners so they don't fire anymore
  db.ref('rooms/' + ROOM + '/players').off();
  db.ref('rooms/' + ROOM + '/meta/status').off();

  showScreen('game');
  setupListeners();
}

// Helper: register a Firebase listener and remember it so we can remove it later
function addListener(ref, event, handler) {
  ref.on(event, handler);
  listeners.push({ ref, event, handler });
}

function setupListeners() {
  // Remove any existing listeners first
  listeners.forEach(({ ref, event, handler }) => ref.off(event, handler));
  listeners.length = 0;

  // Players list — updates chips row and turn bar
  addListener(db.ref(`rooms/${ROOM}/players`), 'value', snap => {
    GS.players = snap.val() || {};
    renderChips();
    renderTurnBar();
    renderActionPanel();
  });

  // All hands — trust-based: every client can read all hands.
  // We need this to show the claim UI and validate claims.
  addListener(db.ref(`rooms/${ROOM}/hands`), 'value', snap => {
    GS.hands = snap.val() || {};
    renderHand();
    renderActionPanel();
  });

  // Score
  addListener(db.ref(`rooms/${ROOM}/score`), 'value', snap => {
    GS.score = snap.val() || { teamA: 0, teamB: 0 };
    renderScore();
  });

  // Meta (current turn, status)
  addListener(db.ref(`rooms/${ROOM}/meta`), 'value', snap => {
    GS.meta = snap.val() || {};
    renderTurnBar();
    renderActionPanel();
    if (GS.meta.status === 'finished') showGameOver();
  });

  // Last action log
  addListener(db.ref(`rooms/${ROOM}/lastAction`), 'value', snap => {
    GS.lastAction = snap.val();
    if (GS.lastAction?.text) {
      document.getElementById('last-act').textContent = GS.lastAction.text;
    }
  });

  // Claimed half-suits
  addListener(db.ref(`rooms/${ROOM}/claimed`), 'value', snap => {
    GS.claimed = snap.val() || {};
    renderScore();
    renderActionPanel();
  });
}


// ============================================================
//  SECTION 11 — RENDER FUNCTIONS
//  These read from GS (the local cache) and update the DOM.
// ============================================================

// Update the "X's TURN" bar at the top
function renderTurnBar() {
  const currentTurnID = GS.meta?.currentTurn;
  const player        = GS.players[currentTurnID];
  if (!player) return;

  const isMyTurn = currentTurnID === ME;
  const el = document.getElementById('turn-bar');
  el.className  = 'turn-bar t' + player.team.toLowerCase();
  el.textContent = isMyTurn ? '▶ YOUR TURN!' : `${player.name}'S TURN`;

  // Flash the screen border when it first becomes my turn
  if (isMyTurn && prevTurn !== currentTurnID) {
    const screen = document.getElementById('screen-game');
    const flashClass = 'flash-' + player.team.toLowerCase();
    screen.classList.remove('flash-a', 'flash-b');
    void screen.offsetWidth;  // force reflow so the animation restarts
    screen.classList.add(flashClass);
    setTimeout(() => screen.classList.remove(flashClass), 2200);
  }

  prevTurn = currentTurnID;
  renderChips();
}

// Update the row of small player chips at the top of the game screen
function renderChips() {
  const currentTurnID = GS.meta?.currentTurn;
  const container     = document.getElementById('chips-row');
  container.innerHTML = '';

  Object.entries(GS.players)
    .sort((a, b) => a[1].joinOrder - b[1].joinOrder)
    .forEach(([pid, player]) => {
      const chip = document.createElement('div');
      chip.className = `chip t${player.team.toLowerCase()}${currentTurnID === pid ? ' active-turn' : ''}`;
      chip.innerHTML =
        `<span class="chip-name t${player.team.toLowerCase()}">${player.name.slice(0, 7)}</span>` +
        `<span class="chip-cnt">${player.cardCount}c</span>` +
        (pid === ME ? '<span class="chip-you">YOU</span>' : '');
      container.appendChild(chip);
    });
}

// Update the score bar
function renderScore() {
  const claimedCount = Object.keys(GS.claimed).length;
  document.getElementById('sa').textContent    = `A: ${GS.score.teamA || 0}`;
  document.getElementById('sb').textContent    = `B: ${GS.score.teamB || 0}`;
  document.getElementById('sleft').textContent = `${8 - claimedCount} LEFT`;
}

// Render your hand (the cards at the bottom of the screen)
function renderHand() {
  const hand  = GS.hands[ME] || {};
  const cards = Object.keys(hand);

  document.getElementById('hcount').textContent = cards.length;

  const grid = document.getElementById('hand-grid');
  grid.innerHTML = '';

  // Sort cards by suit, then by rank within each suit
  cards
    .sort((a, b) => {
      const suitA = a.slice(-1), suitB = b.slice(-1);
      if (SUIT_ORDER[suitA] !== SUIT_ORDER[suitB]) {
        return SUIT_ORDER[suitA] - SUIT_ORDER[suitB];
      }
      return RANKS.indexOf(a.slice(0, -1)) - RANKS.indexOf(b.slice(0, -1));
    })
    .forEach(cardID => {
      const suit = cardID.slice(-1);
      const rank = cardID.slice(0, -1);
      const tile = document.createElement('div');
      tile.className    = 'card ' + suit;
      tile.dataset.cid  = cardID;
      tile.innerHTML    = `<span class="c-rank">${rank}</span><span class="c-suit">${SUIT_SYMBOL[suit]}</span>`;
      tile.onclick      = () => tapCard(cardID);
      grid.appendChild(tile);
    });
}


// ============================================================
//  SECTION 12 — ACTION PANEL
//  Only shown when it is your turn.
//  Contains the ASK tab and the CLAIM tab.
// ============================================================

function renderActionPanel() {
  const isMyTurn = GS.meta?.currentTurn === ME;
  const panel    = document.getElementById('action-panel');

  if (isMyTurn) {
    panel.classList.add('open');
    // Re-render all pickers so they reflect current hand state
    renderHSPicker();
    renderCardPicker();
    renderOppPicker();
    renderClaimHSPicker();
    renderClaimList();
    updateAskBtn();
    updateClaimBtn();
  } else {
    panel.classList.remove('open');
  }
}

// Switch between the ASK tab and CLAIM tab
function switchTab(tabName) {
  document.getElementById('tab-ask').className   = 'tab' + (tabName === 'ask'   ? ' on' : '');
  document.getElementById('tab-claim').className = 'tab' + (tabName === 'claim' ? ' on' : '');
  document.getElementById('tc-ask').className    = 'tcontent' + (tabName === 'ask'   ? ' on' : '');
  document.getElementById('tc-claim').className  = 'tcontent' + (tabName === 'claim' ? ' on' : '');
}


// ============================================================
//  SECTION 13 — ASK FLOW
//  Step 1: pick a half-suit you hold a card in
//  Step 2: pick a specific card from that half-suit (one you DON'T hold)
//  Step 3: pick an opponent to ask
//  Then click ASK.
// ============================================================

// Step 1: show all 8 half-suits; highlight ones where you hold at least 1 card
function renderHSPicker() {
  const myCards   = Object.keys(GS.hands[ME] || {});
  const container = document.getElementById('hs-pick');
  container.innerHTML = '';

  HALF_SUITS.forEach(hsID => {
    if (GS.claimed[hsID]) return;  // already claimed — skip

    const youHaveACard = myCards.some(c => hsCards(hsID).includes(c));
    const btn = document.createElement('button');
    btn.className  = `hs-btn${youHaveACard ? ' hc' : ''}${ASK.hs === hsID ? ' sel' : ''}`;
    btn.textContent = hsLabel(hsID);
    btn.disabled   = !youHaveACard;  // can only ask from a half-suit you hold
    btn.onclick    = () => {
      ASK.hs   = hsID;
      ASK.card = null;  // reset downstream selections
      ASK.opp  = null;
      renderHSPicker();
      renderCardPicker();
      renderOppPicker();
      updateAskBtn();
    };
    container.appendChild(btn);
  });
}

// Step 2: show the 6 cards in the selected half-suit
// Cards you already hold are dimmed (you can't ask for your own card)
function renderCardPicker() {
  const container = document.getElementById('ac-pick');
  container.innerHTML = '';
  if (!ASK.hs) return;

  const myCards = new Set(Object.keys(GS.hands[ME] || {}));

  hsCards(ASK.hs).forEach(cardID => {
    const iAlreadyHaveIt = myCards.has(cardID);
    const colorClass     = isRed(cardID) ? 'rc' : 'bc';
    const btn = document.createElement('button');
    btn.className  = `acard-btn${!iAlreadyHaveIt ? ' askable ' + colorClass : '  mine'}${ASK.card === cardID ? ' sel' : ''}`;
    btn.textContent = cardLabel(cardID);
    if (!iAlreadyHaveIt) {
      btn.onclick = () => {
        ASK.card = cardID;
        renderCardPicker();
        updateAskBtn();
      };
    }
    container.appendChild(btn);
  });
}

// Step 3: show the 3 opponents (the other team)
function renderOppPicker() {
  const container = document.getElementById('opp-pick');
  container.innerHTML = '';

  const myTeam = GS.players[ME]?.team;

  Object.entries(GS.players)
    .filter(([pid, p]) => p.team !== myTeam)  // only show opponents
    .sort((a, b) => a[1].joinOrder - b[1].joinOrder)
    .forEach(([pid, player]) => {
      const btn = document.createElement('button');
      btn.className   = `opp-btn${ASK.opp === pid ? ' sel' : ''}`;
      btn.textContent = player.name.slice(0, 8);
      btn.disabled    = (player.cardCount || 0) === 0;  // can't ask someone with no cards
      btn.onclick     = () => {
        ASK.opp = pid;
        renderOppPicker();
        updateAskBtn();
      };
      container.appendChild(btn);
    });
}

// Tapping a card in your hand pre-selects its half-suit in the ASK picker
function tapCard(cardID) {
  if (GS.meta?.currentTurn !== ME) return;  // not your turn

  switchTab('ask');
  ASK.hs   = cardHS(cardID);
  ASK.card = null;
  ASK.opp  = null;
  renderHSPicker();
  renderCardPicker();
  renderOppPicker();
  updateAskBtn();

  // Visually highlight the tapped card
  document.querySelectorAll('.card').forEach(c => c.classList.remove('sel'));
  document.querySelector(`.card[data-cid="${cardID}"]`)?.classList.add('sel');
}

// Enable the ASK button only when all 3 selections are made
function updateAskBtn() {
  document.getElementById('ask-btn').disabled = !(ASK.hs && ASK.card && ASK.opp);
}

// Execute the ask: read the target's hand from Firebase, transfer the card (or pass the turn)
async function doAsk() {
  if (!ASK.hs || !ASK.card || !ASK.opp) return;
  document.getElementById('ask-btn').disabled = true;

  const asker  = GS.players[ME];
  const target = GS.players[ASK.opp];
  const cardID = ASK.card;

  // Read the target player's actual hand directly from Firebase
  const snap     = await db.ref(`rooms/${ROOM}/hands/${ASK.opp}`).once('value');
  const tgtHand  = snap.val() || {};
  const gotCard  = !!tgtHand[cardID];
  const cardStr  = cardLabel(cardID);
  const updates  = {};

  if (gotCard) {
    // Transfer the card from target to me, I ask again
    updates[`hands/${ASK.opp}/${cardID}`]       = null;
    updates[`hands/${ME}/${cardID}`]             = true;
    updates[`players/${ASK.opp}/cardCount`]      = Math.max(0, (target.cardCount || 1) - 1);
    updates[`players/${ME}/cardCount`]           = (asker.cardCount || 0) + 1;
    updates['meta/currentTurn']                  = ME;
    updates['lastAction'] = { text: `${asker.name} asked ${target.name} for ${cardStr} — GOT IT!`, ts: Date.now() };
  } else {
    // Denied — turn passes to the person who was just asked
    updates['meta/currentTurn'] = ASK.opp;
    updates['lastAction'] = { text: `${asker.name} asked ${target.name} for ${cardStr} — DENIED!`, ts: Date.now() };
  }

  await roomRef.update(updates);

  // Reset ask state and re-render pickers
  ASK.hs = null; ASK.card = null; ASK.opp = null;
  document.querySelectorAll('.card').forEach(c => c.classList.remove('sel'));
  renderHSPicker();
  renderCardPicker();
  renderOppPicker();
  updateAskBtn();
}


// ============================================================
//  SECTION 14 — CLAIM FLOW
//  Step 1: pick a half-suit your team holds cards in
//  Step 2: for each of the 6 cards, tap which teammate holds it
//  Then click CONFIRM CLAIM.
//  The system reads Firebase to check if your assignments are correct.
// ============================================================

// Step 1: show all unclaimed half-suits; highlight ones your team can claim
function renderClaimHSPicker() {
  const myTeam = GS.players[ME]?.team;

  // Collect all cards held by my team
  const teamCards = new Set();
  Object.entries(GS.players)
    .filter(([, p]) => p.team === myTeam)
    .forEach(([pid]) => {
      Object.keys(GS.hands[pid] || {}).forEach(c => teamCards.add(c));
    });

  const container = document.getElementById('chs-pick');
  container.innerHTML = '';

  HALF_SUITS.forEach(hsID => {
    if (GS.claimed[hsID]) return;  // already claimed — skip

    const teamCanClaim = hsCards(hsID).some(c => teamCards.has(c));
    const btn = document.createElement('button');
    btn.className   = `claim-hs-btn${teamCanClaim ? ' claimable' : ''}${CLAIM.hs === hsID ? ' sel' : ''}`;
    btn.textContent = hsLabel(hsID);
    btn.disabled    = !teamCanClaim;
    btn.onclick     = () => {
      CLAIM.hs      = hsID;
      CLAIM.assigns = {};  // reset card assignments
      renderClaimHSPicker();
      renderClaimList();
      updateClaimBtn();
    };
    container.appendChild(btn);
  });
}

// Step 2: for each of the 6 cards in the selected half-suit,
// show 3 buttons (one per teammate) to assign who holds that card
function renderClaimList() {
  const container = document.getElementById('clist');
  container.innerHTML = '';
  if (!CLAIM.hs) return;

  const myTeam   = GS.players[ME]?.team;
  const teammates = Object.entries(GS.players)
    .filter(([, p]) => p.team === myTeam)
    .sort((a, b) => a[1].joinOrder - b[1].joinOrder);

  hsCards(CLAIM.hs).forEach(cardID => {
    const row = document.createElement('div');
    row.className = 'claim-row';

    // Card label on the left
    const label = document.createElement('span');
    label.className  = 'claim-clbl ' + (isRed(cardID) ? 'rc' : 'bc');
    label.textContent = cardLabel(cardID);
    row.appendChild(label);

    // Teammate buttons on the right
    const playerButtons = document.createElement('div');
    playerButtons.className = 'claim-psels';

    teammates.forEach(([pid, player]) => {
      const btn = document.createElement('button');
      btn.className   = 'cp-btn' + (CLAIM.assigns[cardID] === pid ? ' sel' : '');
      btn.textContent = player.name.slice(0, 6);
      btn.onclick     = () => {
        CLAIM.assigns[cardID] = pid;
        renderClaimList();
        updateClaimBtn();
      };
      playerButtons.appendChild(btn);
    });

    row.appendChild(playerButtons);
    container.appendChild(row);
  });
}

// Enable CONFIRM CLAIM only when every card has been assigned
function updateClaimBtn() {
  if (!CLAIM.hs) { document.getElementById('claim-btn').disabled = true; return; }
  const allAssigned = hsCards(CLAIM.hs).every(c => CLAIM.assigns[c]);
  document.getElementById('claim-btn').disabled = !allAssigned;
}

// Execute the claim: verify against Firebase, update score, remove cards
async function doClaim() {
  if (!CLAIM.hs) return;
  const cards = hsCards(CLAIM.hs);
  if (!cards.every(c => CLAIM.assigns[c])) { showErr('ASSIGN ALL 6 CARDS FIRST'); return; }

  document.getElementById('claim-btn').disabled = true;

  // Fetch the authoritative hand data from Firebase to check correctness
  const handsSnap  = await db.ref(`rooms/${ROOM}/hands`).once('value');
  const allHands   = handsSnap.val() || {};

  // Check each assignment: is the card actually in that player's hand?
  let claimIsCorrect = true;
  for (const cardID of cards) {
    const assignedPlayerID = CLAIM.assigns[cardID];
    if (!(allHands[assignedPlayerID] || {})[cardID]) {
      claimIsCorrect = false;
      break;
    }
  }

  const myTeam      = GS.players[ME].team;
  const scoringTeam = claimIsCorrect ? myTeam : (myTeam === 'A' ? 'B' : 'A');

  // Get fresh player data
  const playersSnap = await db.ref(`rooms/${ROOM}/players`).once('value');
  const players     = playersSnap.val();

  const updates = {};

  // Update score and mark the half-suit as claimed
  updates[`score/team${scoringTeam}`] = ((GS.score || {})[`team${scoringTeam}`] || 0) + 1;
  updates[`claimed/${CLAIM.hs}`]      = scoringTeam;

  // Remove all 6 cards from every player's hand
  cards.forEach(cardID => {
    Object.keys(players).forEach(pid => {
      updates[`hands/${pid}/${cardID}`] = null;
    });
  });

  // Recalculate each player's card count after the removal
  Object.entries(players).forEach(([pid]) => {
    const hand      = allHands[pid] || {};
    const remaining = Object.keys(hand).filter(c => !cards.includes(c)).length;
    updates[`players/${pid}/cardCount`] = remaining;
  });

  // Last action text
  updates['lastAction'] = {
    text: `${GS.players[ME].name} CLAIMED ${hsLabel(CLAIM.hs)} — ${claimIsCorrect ? '✓ CORRECT' : '✗ WRONG'} → TEAM ${scoringTeam} +1`,
    ts: Date.now()
  };

  // Determine who goes next:
  // Stay with the claimer if they still have cards.
  // Otherwise find a teammate with cards.
  // If no teammates have cards either, pass to the opposing team.
  const myRemaining = Object.keys(allHands[ME] || {}).filter(c => !cards.includes(c)).length;
  let nextTurn = ME;

  if (myRemaining === 0) {
    const teammateWithCards = Object.entries(players)
      .filter(([pid, p]) => p.team === myTeam && pid !== ME)
      .find(([pid]) => Object.keys(allHands[pid] || {}).filter(c => !cards.includes(c)).length > 0);

    if (teammateWithCards) {
      nextTurn = teammateWithCards[0];
    } else {
      const opponentWithCards = Object.entries(players)
        .filter(([, p]) => p.team !== myTeam)
        .find(([pid]) => Object.keys(allHands[pid] || {}).filter(c => !cards.includes(c)).length > 0);
      if (opponentWithCards) nextTurn = opponentWithCards[0];
    }
  }
  updates['meta/currentTurn'] = nextTurn;

  // Check if all 8 half-suits are now claimed → game over
  const totalClaimedAfterThis = Object.keys(GS.claimed).length + 1;
  if (totalClaimedAfterThis === 8) {
    const newScoreA = ((GS.score || {}).teamA || 0) + (scoringTeam === 'A' ? 1 : 0);
    const newScoreB = ((GS.score || {}).teamB || 0) + (scoringTeam === 'B' ? 1 : 0);
    updates['meta/status'] = 'finished';
    updates['meta/winner'] = newScoreA > newScoreB ? 'A' : newScoreB > newScoreA ? 'B' : 'TIE';
  }

  await roomRef.update(updates);

  // Show the big result banner
  showBanner(
    claimIsCorrect
      ? `✓ CLAIM CORRECT!<br><br>TEAM ${myTeam} SCORES +1`
      : `✗ CLAIM FAILED!<br><br>TEAM ${scoringTeam} SCORES +1`,
    claimIsCorrect
  );

  // Reset claim state
  CLAIM.hs = null;
  CLAIM.assigns = {};
  renderClaimHSPicker();
  renderClaimList();
  updateClaimBtn();
}


// ============================================================
//  SECTION 15 — GAME OVER
// ============================================================
function showGameOver() {
  const scoreA = GS.score.teamA || 0;
  const scoreB = GS.score.teamB || 0;

  document.getElementById('go-sa').textContent = `TEAM A: ${scoreA}`;
  document.getElementById('go-sb').textContent = `TEAM B: ${scoreB}`;

  const winnerEl = document.getElementById('go-win');
  if (scoreA > scoreB) {
    winnerEl.textContent = '🏆 TEAM A WINS!';
    winnerEl.style.color = 'var(--green)';
  } else if (scoreB > scoreA) {
    winnerEl.textContent = '🏆 TEAM B WINS!';
    winnerEl.style.color = 'var(--orange)';
  } else {
    winnerEl.textContent = "IT'S A TIE!";
    winnerEl.style.color = 'var(--yellow)';
  }

  document.getElementById('gameover').classList.add('show');
}


// ============================================================
//  SECTION 16 — FIREBASE INIT
//  This runs last so that all functions above are defined
//  before anything can potentially throw an error.
// ============================================================
try {
  firebase.initializeApp(FIREBASE_CONFIG);
  db = firebase.database();
  console.log('Firebase connected ✓');
} catch (e) {
  console.error('Firebase init failed:', e);
  const errEl = document.createElement('div');
  errEl.style.cssText = 'position:fixed;inset:0;background:#0a0a0a;color:#ff2244;font-family:monospace;font-size:13px;display:flex;align-items:center;justify-content:center;padding:30px;text-align:center;z-index:9999';
  errEl.textContent   = 'FIREBASE ERROR: ' + e.message;
  document.body.appendChild(errEl);
}
