# Calibur — Progression & Economy Architecture

A technical blueprint for the leveling, gold economy, attribute mapping, and Character Sheet UI. Naming aligns with the existing Calibur app: attributes are **Strength / Vitality / Agility (STR/VIT/AGI)**, currency is **GP (Gold)**, and rank **Tiers** run F → S.

> **Security principle that drives the whole design:** the client is never trusted. The app sends *raw evidence of a behavior* ("I logged a set: 100 lb × 5 reps") to the backend. The backend — and only the backend — converts that into XP, GP, and stat gains, writes them inside a transaction, and returns the new authoritative state. The client renders what it's told.

---

## 1. Database Schema (PostgreSQL)

A relational store fits this domain well: the economy needs **atomic transactions** (award XP + GP + stat + check level-up as one unit) and an **auditable ledger** (anti-cheat, refunds, support). Below is Postgres; a NoSQL alternative is sketched at the end.

```sql
-- ============ IDENTITY ============
CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  moniker       TEXT NOT NULL,
  email         CITEXT UNIQUE,
  role          TEXT NOT NULL DEFAULT 'user',      -- 'user' | 'admin'
  active_theme  TEXT NOT NULL DEFAULT 'adventurer',-- adventurer | celestial | cyberpunk
  character_class TEXT,                            -- Vanguard | Scout | Sage
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============ PROGRESSION (1:1 with user) ============
CREATE TABLE user_progression (
  user_id       UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  level         INT  NOT NULL DEFAULT 1,
  xp_total      BIGINT NOT NULL DEFAULT 0,         -- lifetime cumulative XP (source of truth)
  tier          CHAR(1) NOT NULL DEFAULT 'F',
  gold_balance  BIGINT NOT NULL DEFAULT 0 CHECK (gold_balance >= 0),
  xp_boost_mult NUMERIC NOT NULL DEFAULT 1.0,       -- active temporary XP boost (2.0 = +100%)
  xp_boost_expires_at TIMESTAMPTZ,                  -- NULL = no boost active
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============ ATTRIBUTES (1:1 with user) ============
-- Each attribute tracks a cumulative real-world metric + a derived stat level/tier.
CREATE TABLE user_attributes (
  user_id          UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- raw cumulative metrics (the ground truth the stat is derived from)
  strength_volume  NUMERIC NOT NULL DEFAULT 0,  -- cumulative weight lifted (kg)
  vitality_meals   INT     NOT NULL DEFAULT 0,  -- cumulative meals logged
  agility_distance NUMERIC NOT NULL DEFAULT 0,  -- cumulative distance run (km)
  -- derived stat levels (recomputed from the metrics above)
  strength_level   INT NOT NULL DEFAULT 0,
  vitality_level   INT NOT NULL DEFAULT 0,
  agility_level    INT NOT NULL DEFAULT 0
);

-- ============ STREAKS ============
CREATE TABLE user_streaks (
  user_id        UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  current_streak INT NOT NULL DEFAULT 0,
  longest_streak INT NOT NULL DEFAULT 0,
  last_active_on DATE
);

-- ============ ACTIVITY LOG (evidence of behavior) ============
CREATE TABLE workout_logs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,                      -- 'lift' | 'run' | 'meal' | 'checkin'
  payload      JSONB NOT NULL,                     -- {sets:[{weightKg,reps}]} | {distanceKm,minutes} | {mealName,...}
  client_uuid  TEXT NOT NULL,                      -- idempotency key from client
  logged_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, client_uuid)                    -- replay protection / anti double-grant
);

-- ============ ECONOMY LEDGER (append-only, auditable) ============
CREATE TABLE economy_ledger (
  id          BIGSERIAL PRIMARY KEY,
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  xp_delta    BIGINT NOT NULL DEFAULT 0,
  gold_delta  BIGINT NOT NULL DEFAULT 0,
  reason      TEXT NOT NULL,                        -- 'workout:lift' | 'streak_bonus' | 'shop:purchase' | 'admin:grant'
  ref_id      UUID,                                 -- e.g. originating workout_logs.id
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============ ITEMS & INVENTORY ============
CREATE TABLE items (
  id           TEXT PRIMARY KEY,                    -- 'theme_celestial', 'title_marathoner', 'xp_boost_2x_24h'
  name         TEXT NOT NULL,
  category     TEXT NOT NULL,                        -- 'theme' | 'armor' | 'badge' | 'title' | 'consumable'
  cost_gold    BIGINT NOT NULL DEFAULT 0,
  -- gating: NULL = always available; otherwise requires a stat threshold
  required_attr  TEXT,                               -- 'agility' | 'strength' | 'vitality' | NULL
  required_level INT
);

CREATE TABLE user_inventory (
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id     TEXT NOT NULL REFERENCES items(id),
  quantity    INT NOT NULL DEFAULT 1,               -- consumables stack; cosmetics = 1
  equipped    BOOLEAN NOT NULL DEFAULT false,
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_id)
);

-- ============ MILESTONES / ACHIEVEMENTS ============
CREATE TABLE user_milestones (
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  milestone_id TEXT NOT NULL,                        -- 'agility_20', 'streak_30', 'first_blood'
  unlocked_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, milestone_id)
);
```

**Why these choices**
- `xp_total` is the single source of truth; `level` and `tier` are *derived* from it, so they can never silently drift. (Store `level` too as a denormalized cache for fast queries/leaderboards.)
- `workout_logs.client_uuid` + the `UNIQUE` constraint give **idempotency** — a retried or replayed request can't double-award.
- `economy_ledger` is append-only. Current balance should always equal `SUM(gold_delta)`; you can re-derive or audit it at any time.
- Raw metrics (`strength_volume`, etc.) are kept separately from the derived `*_level`, so you can re-tune the stat curve later and recompute without losing history.

**NoSQL alternative (e.g., Firestore/Mongo):** one `users/{uid}` document holding `progression`, `attributes`, `streaks`, and equipped cosmetics for fast reads; subcollections `users/{uid}/ledger` and `users/{uid}/workouts` for the append-only history. You lose multi-document ACID guarantees, so wrap each award in a transaction and keep the idempotency key on the workout doc id.

---

## 2. XP Curve & Level Table

**Formula (per-level cost — quadratic, cumulative is cubic):**

```
xpToNext(L)   = 100 * L^2          // XP to go from level L → L+1
xpToReach(L)  = Σ (k=1 .. L-1) 100*k^2
              = 100 * (L-1)·L·(2L-1) / 6
```

Quadratic per-level cost means **early levels fly by** (L1→2 is just 100 XP) while later levels demand real commitment (L19→20 is 36,100 XP) — fast onboarding, durable long-term grind.

**Closed-form inverse** (compute level from total XP without a loop) is handy for migrations/leaderboards: invert the cubic `xpToReach` numerically (binary search) or just iterate — see code below.

### Levels 1–20

| Level | XP to next (`100·L²`) | Total XP to reach level |
|------:|----------------------:|------------------------:|
| 1 | 100 | 0 |
| 2 | 400 | 100 |
| 3 | 900 | 500 |
| 4 | 1,600 | 1,400 |
| 5 | 2,500 | 3,000 |
| 6 | 3,600 | 5,500 |
| 7 | 4,900 | 9,100 |
| 8 | 6,400 | 14,000 |
| 9 | 8,100 | 20,400 |
| 10 | 10,000 | 28,500 |
| 11 | 12,100 | 38,500 |
| 12 | 14,400 | 50,600 |
| 13 | 16,900 | 65,000 |
| 14 | 19,600 | 81,900 |
| 15 | 22,500 | 101,500 |
| 16 | 25,600 | 124,000 |
| 17 | 28,900 | 149,600 |
| 18 | 32,400 | 178,500 |
| 19 | 36,100 | 210,900 |
| 20 | 40,000 | 247,000 |

> Tip: if 247k XP to hit level 20 feels too steep for your reward cadence, scale the base constant (e.g., `60 * L²`) rather than changing the exponent — the exponent sets the *shape*, the constant sets the *pace*.

**XP fountains (suggested values)**

| Tier | Source | XP | Gold |
|------|--------|---:|-----:|
| Low | Daily check-in, single routine/meal log | 10 | 5 |
| Medium | Complete a workout session / hit a daily limit | 50–80 | 20–30 |
| High | Milestone achievement | 250 | 100 |
| High | Multi-day streak bonus | streak-scaled (see §3) | streak-scaled |

---

## 3. Backend Logic — Logging a Workout (Node.js)

Authoritative, transactional, idempotent. This is the pattern for *every* economy mutation.

```js
// xp.js — pure, testable curve math (shared client+server for display only;
// server is the only one that WRITES).
const xpToNext  = (lvl) => 100 * lvl * lvl;
function levelFromTotalXp(xpTotal) {
  let level = 1, spent = 0;
  while (xpTotal >= spent + xpToNext(level)) { spent += xpToNext(level); level++; }
  return { level, xpIntoLevel: xpTotal - spent, xpForThisLevel: xpToNext(level) };
}
const tierForLevel = (lvl) =>
  lvl >= 55 ? 'S' : lvl >= 42 ? 'A' : lvl >= 30 ? 'B' :
  lvl >= 20 ? 'C' : lvl >= 12 ? 'D' : lvl >= 5 ? 'E' : 'F';

// rewards.js — convert raw behavior → XP/Gold/stat. Server-side ONLY.
const STRENGTH_PER_LEVEL = 5000;   // kg of cumulative volume per Strength level
const AGILITY_PER_LEVEL  = 25;     // km of cumulative distance per Agility level
const VITALITY_PER_LEVEL = 50;     // meals logged per Vitality level

function streakMultiplier(streak) {
  // +5% per day, capped at +50%
  return 1 + Math.min(0.5, streak * 0.05);
}

function scoreWorkout(kind, payload) {
  // returns { baseXp, baseGold, attr, attrDelta }
  if (kind === 'lift') {
    const volumeKg = payload.sets.reduce((s, set) => s + set.weightKg * set.reps, 0);
    return { baseXp: 50, baseGold: 20, attr: 'strength', attrDelta: volumeKg };
  }
  if (kind === 'run') {
    return { baseXp: 40 + Math.round(payload.distanceKm * 5), baseGold: 15,
             attr: 'agility', attrDelta: payload.distanceKm };
  }
  if (kind === 'meal')    return { baseXp: 10, baseGold: 5, attr: 'vitality', attrDelta: 1 };
  if (kind === 'checkin') return { baseXp: 10, baseGold: 5, attr: null, attrDelta: 0 };
  throw new Error('unknown workout kind');
}
```

```js
// handler.js — the transactional award flow (Express + pg).
async function logWorkout(req, res) {
  const userId = req.auth.userId;                 // from verified session/JWT — NOT the body
  const { kind, payload, clientUuid } = req.body;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1) Idempotency: a repeated clientUuid is a no-op that returns prior state.
    const dupe = await client.query(
      'SELECT id FROM workout_logs WHERE user_id=$1 AND client_uuid=$2', [userId, clientUuid]);
    if (dupe.rowCount) { await client.query('ROLLBACK'); return res.json(await loadState(userId)); }

    // 2) Persist the evidence.
    const log = await client.query(
      `INSERT INTO workout_logs (user_id, kind, payload, client_uuid)
       VALUES ($1,$2,$3,$4) RETURNING id`, [userId, kind, payload, clientUuid]);

    // 3) Score it server-side. The client's numbers are never trusted.
    const { baseXp, baseGold, attr, attrDelta } = scoreWorkout(kind, payload);

    // 4) Multipliers: consistency streak × any active temporary XP boost.
    const streak = await bumpStreak(client, userId);          // returns current_streak (int)
    const mult   = streakMultiplier(streak);
    const boost  = await activeXpBoost(client, userId);       // 1.0 if none / expired
    const xpGain   = Math.round(baseXp   * mult * boost);
    const goldGain = Math.round(baseGold * mult);             // gold scales with streak only

    // 5) Apply attribute metric + recompute that stat's derived level.
    let leveledStats = [];
    if (attr) leveledStats = await applyAttribute(client, userId, attr, attrDelta);

    // 6) Apply XP/Gold via the ledger, then recompute level/tier from xp_total.
    await client.query(
      `INSERT INTO economy_ledger (user_id, xp_delta, gold_delta, reason, ref_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [userId, xpGain, goldGain, `workout:${kind}`, log.rows[0].id]);

    const prog = await client.query(
      `UPDATE user_progression
         SET xp_total = xp_total + $2,
             gold_balance = gold_balance + $3,
             updated_at = now()
       WHERE user_id = $1
       RETURNING xp_total, level, gold_balance`, [userId, xpGain, goldGain]);

    const before = prog.rows[0].level;
    const after  = levelFromTotalXp(Number(prog.rows[0].xp_total));
    const tier   = tierForLevel(after.level);
    if (after.level !== before) {
      await client.query('UPDATE user_progression SET level=$2, tier=$3 WHERE user_id=$1',
        [userId, after.level, tier]);
    }

    // 7) Unlock any milestones crossed (level, stat thresholds, streaks).
    const unlocked = await checkMilestones(client, userId, { level: after.level, leveledStats, streak });

    await client.query('COMMIT');
    return res.json({
      xpGain, goldGain, multiplier: mult, streak,
      leveledUp: after.level > before, level: after.level, tier,
      xpIntoLevel: after.xpIntoLevel, xpForThisLevel: after.xpForThisLevel,
      statLevelUps: leveledStats, milestonesUnlocked: unlocked
    });
  } catch (e) {
    await client.query('ROLLBACK');
    return res.status(500).json({ error: 'award_failed' });
  } finally {
    client.release();
  }
}

// Recompute a derived stat level from its cumulative metric; return {attr, from, to} if it rose.
async function applyAttribute(client, userId, attr, delta) {
  const col   = { strength: 'strength_volume', vitality: 'vitality_meals', agility: 'agility_distance' }[attr];
  const lvlCol= { strength: 'strength_level',  vitality: 'vitality_level',  agility: 'agility_level'  }[attr];
  const per   = { strength: STRENGTH_PER_LEVEL, vitality: VITALITY_PER_LEVEL, agility: AGILITY_PER_LEVEL }[attr];

  const r = await client.query(
    `UPDATE user_attributes SET ${col} = ${col} + $2 WHERE user_id=$1 RETURNING ${col} AS metric, ${lvlCol} AS lvl`,
    [userId, delta]);
  const newLevel = Math.floor(Number(r.rows[0].metric) / per);
  const oldLevel = r.rows[0].lvl;
  if (newLevel > oldLevel) {
    await client.query(`UPDATE user_attributes SET ${lvlCol}=$2 WHERE user_id=$1`, [userId, newLevel]);
    return [{ attr, from: oldLevel, to: newLevel }];
  }
  return [];
}

// Returns the live XP-boost multiplier, transparently clearing an expired one.
async function activeXpBoost(client, userId) {
  const r = await client.query(
    `SELECT xp_boost_mult, xp_boost_expires_at FROM user_progression WHERE user_id=$1`, [userId]);
  const row = r.rows[0];
  if (!row || !row.xp_boost_expires_at) return 1.0;
  if (new Date(row.xp_boost_expires_at) <= new Date()) {        // expired → reset to neutral
    await client.query(
      `UPDATE user_progression SET xp_boost_mult=1.0, xp_boost_expires_at=NULL WHERE user_id=$1`, [userId]);
    return 1.0;
  }
  return Number(row.xp_boost_mult);
}
```

**Spending (sink) — same transactional pattern, reversed:** check `gold_balance >= cost` inside the transaction, decrement via a negative ledger row, grant the item to `user_inventory`. The `CHECK (gold_balance >= 0)` constraint is a final guardrail against race conditions.

**Activating an XP Boost (consumable):** in one transaction, verify the user owns the item, decrement `user_inventory.quantity` (delete the row at 0), and set `xp_boost_mult` + `xp_boost_expires_at = now() + interval` (e.g. `'2.0'` for 24h). Every subsequent `logWorkout` automatically multiplies XP via `activeXpBoost()` until it lapses — no per-call bookkeeping needed. Reward-multiplier variants work the same way with a shorter window or a use-count column.

---

## 4. Character Sheet UI (HTML / CSS)

A drop-in mockup matching Calibur's flat, theme-variable styling (uses the same `--blue`, `--gold`, `--panel` CSS variables, so it reskins automatically across the adventurer / celestial / cyberpunk themes). The stat tiers each show an icon, derived stat level, a progress bar toward the next stat level, and a milestone chip when a threshold cosmetic is unlocked.

```html
<section class="char-sheet panel">
  <!-- Identity header -->
  <header class="cs-head">
    <img class="cs-avatar" src="avatar.png" alt="">
    <div class="cs-id">
      <div class="cs-name">RAGNAR <span class="cs-title">[Marathoner]</span></div>
      <div class="cs-meta">LV.<b id="csLevel">14</b> · TIER <b id="csTier">D</b> · <b class="cs-gold">2,310</b> GP</div>
      <!-- account XP bar -->
      <div class="cs-xp-row"><span>XP</span><span id="csXpText">15,400 / 19,600</span></div>
      <div class="cs-bar"><div id="csXpBar" style="width:78%"></div></div>
    </div>
  </header>

  <!-- Stat tiers -->
  <div class="cs-stats">
    <div class="cs-stat str">
      <div class="cs-stat-top"><span class="cs-ico">💪</span><span class="cs-stat-name">STRENGTH</span><span class="cs-stat-lvl">Lv 18</span></div>
      <div class="cs-bar red"><div style="width:64%"></div></div>
      <div class="cs-stat-sub">112,300 / 125,000 kg lifted · next at Lv 19 → unlocks <b>Titan Pauldrons</b></div>
    </div>
    <div class="cs-stat vit">
      <div class="cs-stat-top"><span class="cs-ico">❤️</span><span class="cs-stat-name">VITALITY</span><span class="cs-stat-lvl">Lv 11</span></div>
      <div class="cs-bar green"><div style="width:30%"></div></div>
      <div class="cs-stat-sub">565 / 600 meals logged · consistency metric</div>
    </div>
    <div class="cs-stat agi">
      <div class="cs-stat-top"><span class="cs-ico">⚡</span><span class="cs-stat-name">AGILITY</span><span class="cs-stat-lvl">Lv 20</span>
        <span class="cs-milestone">★ MILESTONE</span></div>
      <div class="cs-bar"><div style="width:100%"></div></div>
      <div class="cs-stat-sub">500 / 500 km run · <b>Agility 20</b> unlocked the <b>“Marathoner”</b> title</div>
    </div>
  </div>
</section>
```

```css
.char-sheet { max-width: 480px; }
.cs-head { display: flex; gap: 14px; align-items: center; }
.cs-avatar { width: 72px; height: 80px; object-fit: cover; border: 2px solid var(--blue);
  clip-path: polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%); background: var(--panel2); }
.cs-id { flex: 1; min-width: 0; }
.cs-name { font-size: 20px; font-weight: 700; letter-spacing: .5px; }
.cs-title { font-family: var(--mono); font-size: 12px; color: var(--purple); }
.cs-meta { font-family: var(--mono); font-size: 11px; color: var(--dim); letter-spacing: 1px; margin-top: 4px; }
.cs-gold { color: var(--gold); }
.cs-xp-row { display: flex; justify-content: space-between; font-family: var(--mono);
  font-size: 10px; color: var(--dim); margin: 12px 0 4px; }
.cs-bar { height: 14px; background: #0d1120; border: 1px solid var(--line); overflow: hidden;
  clip-path: polygon(5px 0,100% 0,100% calc(100% - 5px),calc(100% - 5px) 100%,0 100%,0 5px); }
.cs-bar > div { height: 100%; background: var(--blue); transition: width .5s cubic-bezier(.2,.8,.2,1); }
.cs-bar.red > div { background: var(--red); }
.cs-bar.green > div { background: var(--green); }
.cs-stats { margin-top: 16px; display: grid; gap: 12px; }
.cs-stat { border: 1px solid var(--line); background: var(--panel2); padding: 10px 12px;
  clip-path: polygon(8px 0,100% 0,100% calc(100% - 8px),calc(100% - 8px) 100%,0 100%,0 8px); }
.cs-stat-top { display: flex; align-items: center; gap: 8px; margin-bottom: 7px; }
.cs-ico { font-size: 16px; }
.cs-stat-name { font-family: var(--mono); font-size: 11px; letter-spacing: 1.5px; flex: 1; }
.cs-stat-lvl { font-family: var(--mono); font-size: 12px; color: var(--blue); }
.cs-stat.str .cs-stat-lvl { color: var(--red); }
.cs-stat.vit .cs-stat-lvl { color: var(--green); }
.cs-stat-sub { font-family: var(--mono); font-size: 9.5px; color: var(--dim); margin-top: 6px; line-height: 1.5; }
.cs-milestone { font-family: var(--mono); font-size: 8px; letter-spacing: 1px; color: var(--gold);
  border: 1px solid var(--gold); padding: 1px 5px; }
```

**Wiring it to live data:** populate `width` on each `.cs-bar > div` from `(metric % perLevel) / perLevel * 100`, fill the account XP bar from the server's `xpIntoLevel / xpForThisLevel`, and render a `.cs-milestone` chip whenever `user_milestones` contains the stat-threshold id. The "unlocks" copy in `.cs-stat-sub` is driven by the `items` rows whose `required_attr`/`required_level` match the next threshold.

---

## How this maps onto your current app

Calibur today computes XP/GP/stats client-side in `localStorage` (fine for a solo prototype). To adopt this design you'd move the award math behind the serverless function you already started (`/.netlify/functions/calibur-ai` is the same pattern — add `/.netlify/functions/log-workout`), keep the client as a pure renderer of server responses, and migrate the existing `S.attrs` (STR/VIT/AGI), `S.profile` (level/xp/gold/tier), and shop ownership into the tables above. The F–S tier thresholds in §3 already match your app's `TIERS` array.
