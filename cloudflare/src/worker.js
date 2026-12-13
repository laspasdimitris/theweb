// THE WEB Ευόσμου · Season Pass · Cloudflare Worker + D1
// Ίδιο API με το Apps Script: GET ?api=public|players|player|tv και POST {api: login|checkin|me|savegames|register|badge|admin}
// Το frontend δεν αλλάζει: αρκεί στο config.js το SEASON_API να δείχνει στο URL του Worker.

import ADMIN_HTML from './admin.html';

const TZ = 'Europe/Athens';
const CODE_WINDOW = 3 * 60 * 1000;        // κάθε πόσο αλλάζει ο κωδικός του PC
const SESSION_DAYS = 180;
const PUB_TTL = 20 * 1000;                 // cache δημόσιων δεδομένων ανά isolate
const LB_LIMIT = 50;
const GAME_NAMES = { LOL: 'League of Legends', CS2: 'Counter-Strike 2', PUBG: 'PUBG', TFT: 'Teamfight Tactics', DOTA: 'Dota 2' };
const M_NOM = ['Ιανουάριος', 'Φεβρουάριος', 'Μάρτιος', 'Απρίλιος', 'Μάιος', 'Ιούνιος', 'Ιούλιος', 'Αύγουστος', 'Σεπτέμβριος', 'Οκτώβριος', 'Νοέμβριος', 'Δεκέμβριος'];
const M_ACC = ['Ιανουάριο', 'Φεβρουάριο', 'Μάρτιο', 'Απρίλιο', 'Μάιο', 'Ιούνιο', 'Ιούλιο', 'Αύγουστο', 'Σεπτέμβριο', 'Οκτώβριο', 'Νοέμβριο', 'Δεκέμβριο'];

// Σήματα που μπορεί να διαλέξει ο παίκτης: ίδια whitelist με το site (backend/badge-backend.md)
export const BADGES = ['🎮', '🕹️', '👾', '🤖', '👽', '👻', '💀', '🧟', '🥷', '🧙', '🐉', '🦊', '🐺', '🦁', '🐼', '🦈',
  '⚔️', '🛡️', '🎯', '💣', '🍗', '🪂', '🔫', '🏹', '🔥', '⚡', '💎', '👑', '🚀', '🏆', '😎', '🤡',
  'px-sword', 'px-heart', 'px-skull', 'px-potion', 'px-slime', 'px-chest', 'px-shield', 'px-aim',
  'px-crown', 'px-pad', 'px-helm', 'px-bolt'];
// Εμβλήματα του Community Goal (πρωτότυπα pixel): μένουν μόνιμα στην καρτέλα όποιου τα κέρδισε. ΔΕΝ είναι σήματα (δεν επιλέγονται)
export const XBADGES = ['xp-snow', 'xp-star', 'xp-gift', 'xp-cup', 'xp-medal', 'xp-sun', 'xp-leaf', 'xp-gem', 'xp-gear'];

/* ---------------- χρόνος (ώρα Αθήνας) ---------------- */
// Ώρα Αθήνας χωρίς Intl: το new Intl.DateTimeFormat με timeZone φορτώνει δεδομένα ζωνών ώρας και καίει ~10 ms CPU
// σε κάθε νέο isolate (με λίγη κίνηση, σχεδόν κάθε αίτημα). Ελλάδα = UTC+2, θερινή ώρα (UTC+3) από την τελευταία
// Κυριακή του Μαρτίου 01:00 UTC ως την τελευταία Κυριακή του Οκτωβρίου 01:00 UTC (κανόνας ΕΕ).
const pad = n => String(n).padStart(2, '0');
const lastSun = (y, m) => { const d = new Date(Date.UTC(y, m, 0, 1)); return d.getTime() - d.getUTCDay() * 864e5; }; // m = 3 ή 10
function athOff(ts) {
  const y = new Date(ts).getUTCFullYear();
  return ts >= lastSun(y, 3) && ts < lastSun(y, 10) ? 3 * 36e5 : 2 * 36e5;
}
function parts(ts) {
  const d = new Date(Math.floor(ts / 1000) * 1000 + athOff(ts));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds(), wd: (d.getUTCDay() + 6) % 7 };
}
function tzOffset(ts) { const p = parts(ts); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ts / 1000) * 1000; }
function localMidnight(y, m, d) { // ms της 00:00 ώρας Αθήνας (δέχεται και υπερχείλιση ημέρας/μήνα)
  const base = Date.UTC(y, m - 1, d);
  let g = base - tzOffset(base);
  return base - tzOffset(g);
}
function ymd(ts) { const p = parts(ts); return p.y + '-' + pad(p.m) + '-' + pad(p.d); }
function clock(now) {
  const p = parts(now);
  const mon = new Date(Date.UTC(p.y, p.m - 1, p.d - p.wd));
  const weekTs = localMidnight(mon.getUTCFullYear(), mon.getUTCMonth() + 1, mon.getUTCDate());
  const prevMonTs = localMidnight(mon.getUTCFullYear(), mon.getUTCMonth() + 1, mon.getUTCDate() - 7);
  const prevMonth = p.m === 1 ? (p.y - 1) + '-12' : p.y + '-' + pad(p.m - 1);
  return {
    now, p,
    day: p.y + '-' + pad(p.m) + '-' + pad(p.d),
    prevDay: ymd(localMidnight(p.y, p.m, p.d - 1) + 12 * 36e5),
    month: p.y + '-' + pad(p.m),
    prevMonth,
    week: ymd(weekTs + 12 * 36e5),
    prevWeek: ymd(prevMonTs + 12 * 36e5),
    weekTs,
    nextWeekTs: localMidnight(mon.getUTCFullYear(), mon.getUTCMonth() + 1, mon.getUTCDate() + 7),
    monthStart: localMidnight(p.y, p.m, 1),
    monthEnd: localMidnight(p.y, p.m + 1, 1)
  };
}
const monthName = key => M_NOM[+key.slice(5, 7) - 1] + ' ' + key.slice(0, 4);
const monthKey = ts => ymd(ts + 12 * 36e5).slice(0, 7);

/* ---------------- δοκιμαστική σεζόν (beta) ---------------- */
// Από beta_from (11/12/2026) ως season_start (1/1/2027) όλα δουλεύουν σαν κανονική σεζόν, για λίγους πελάτες.
// Η κανονική σεζόν ξεκινά καθαρά: το XP είναι ούτως ή άλλως ανά μήνα. Αν beta_reset != '0', στην 1/1 σβήνουν
// και επιτεύγματα, σερί και κορώνες της δοκιμαστικής. Το Hall of Fame κρατά την τριάδα ως «Δοκιμαστική σεζόν».
function seasonOf(S, now) {
  const real = Number(S.season_start || 0), b = Number(S.beta_from || 0);
  const hasBeta = b > 0 && b < real, beta = hasBeta && now >= b && now < real, start = beta ? b : real;
  return { real, hasBeta, beta, start, pre: now < start, first: hasBeta ? b : real, reset: S.beta_reset !== '0', gifts: S.beta_gifts === '1' };
}
function hofLabel(S, month) {
  const so = seasonOf(S, 0);
  return so.hasBeta && month < monthKey(so.real) ? 'Δοκιμαστική σεζόν · ' + monthName(month) : monthName(month);
}
let SEASON_T = 0; // ως πότε δεν χρειάζεται νέος έλεγχος (ανά isolate)
async function ensureSeason(db) {
  const now = Date.now();
  if (now < SEASON_T) return;
  const S = await settingsMap(db), real = Number(S.season_start || 0), st = [];
  const set = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, String(v));
  if (!S.beta_v) {
    if (now < real) {
      // Έναρξη δοκιμαστικής: ό,τι έγινε πριν τις 11/12 ήταν δοκιμές. Σβήνονται XP/κινήσεις/επιτεύγματα πριν από αυτή τη μέρα·
      // οι λογαριασμοί, τα PC και οι ρυθμίσεις μένουν. Τα συγκεντρωτικά ξαναϋπολογίζονται από ό,τι έμεινε.
      const B = localMidnight(2026, 12, 11), BD = '2026-12-11', CMP = "SUM(CASE WHEN kind IN ('challenge','bounty','tournament') THEN 1 ELSE 0 END)";
      await ensureAch(db); await ensurePresence(db); await ensureGoals(db);
      st.push(
        db.prepare('DELETE FROM events WHERE ts < ?').bind(B),
        db.prepare('DELETE FROM xp_month'),
        db.prepare('INSERT INTO xp_month (nick, month, xp, completions) SELECT nick, month, SUM(pts), ' + CMP + ' FROM events GROUP BY nick, month'),
        db.prepare('DELETE FROM xp_week'),
        db.prepare('INSERT INTO xp_week (nick, week, xp) SELECT nick, week, SUM(pts) FROM events GROUP BY nick, week'),
        db.prepare('DELETE FROM totals'),
        db.prepare('INSERT INTO totals (nick, completions) SELECT nick, ' + CMP + ' FROM events GROUP BY nick'),
        db.prepare('DELETE FROM claims WHERE ts < ?').bind(B),
        db.prepare('DELETE FROM achievements WHERE ts < ?').bind(B),
        db.prepare('DELETE FROM api_rows WHERE day < ?').bind(BD),
        db.prepare('DELETE FROM game_stats'),
        db.prepare('INSERT INTO game_stats (nick, month, g, wins, kills, matches, top4) SELECT nick, substr(day, 1, 7), g, SUM(wins), SUM(kills), SUM(matches), SUM(top4) FROM api_rows GROUP BY nick, substr(day, 1, 7), g'),
        db.prepare('UPDATE players SET streak = CASE WHEN last_day >= ?1 THEN 1 ELSE 0 END, streak_best = CASE WHEN last_day >= ?1 THEN 1 ELSE 0 END').bind(BD),
        db.prepare('DELETE FROM goal_wins'),
        // Έμβλημα «Beta Tester»: μόνιμο, για όποιον έκανε check-in στη δοκιμαστική (βλ. winsOf)
        db.prepare("INSERT OR REPLACE INTO goal_wins (gkey, title, hours, xbadge, xname, from_ts, to_ts, ts) VALUES ('BETA', 'Δοκιμαστική σεζόν', 0, 'xp-gear', 'Beta Tester · Δεκ 2026', ?, ?, ?)").bind(B, real - 1, now),
        db.prepare('UPDATE goals SET progress = 0 WHERE from_ts >= ?').bind(real),
        db.prepare('DELETE FROM hof'),
        set('beta_from', B), set('ach_from', B)
      );
      if (S.beta_gifts == null) st.push(set('beta_gifts', '0'));
      if (S.beta_reset == null) st.push(set('beta_reset', '1'));
    }
    st.push(set('beta_v', 1));
  }
  const so = seasonOf(S, now); // η 1/1 έρχεται πάντα σε επόμενη κλήση από την έναρξη της δοκιμαστικής
  if (so.hasBeta && now >= real && S.season_v !== '1') {
    // 1/1: ξεκινά η κανονική σεζόν
    if (so.reset) {
      await ensureAch(db);
      st.push(
        db.prepare('DELETE FROM achievements'),
        db.prepare('DELETE FROM totals'),
        db.prepare('UPDATE players SET streak = 0, streak_best = 0'),
        set('ach_from', real)
      );
    }
    st.push(set('season_v', 1));
  }
  if (st.length) { await db.batch(st); bust(); }
  SEASON_T = now < real ? real : now + 864e5 * 365;
}

/* ---------------- βοηθητικά ---------------- */
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, CORS) });
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
const enc = new TextEncoder();
async function sha256(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
function randHex(n) { const a = new Uint8Array(n); crypto.getRandomValues(a); return hex(a); }
async function pinHash(salt, pin) { return sha256(salt + ':' + pin); }
function tierOf(tiers, xp) { let t = 0; for (const x of tiers) if (xp >= x.pts && x.n > t) t = x.n; return t; }
function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
const clean = (s, n) => String(s == null ? '' : s).trim().slice(0, n);
// Streak = συνεχόμενες ΜΕΡΕΣ με check-in (από 11/12/2026, πριν ήταν εβδομάδες). Σβήνει αν χαθεί μία μέρα.
function effStreak(p, c) { return p.last_day === c.day || p.last_day === c.prevDay ? p.streak : 0; }

async function settingsMap(db) {
  const r = await db.prepare('SELECT key, value FROM settings').all();
  const o = {}; for (const x of r.results) o[x.key] = x.value; return o;
}
async function getTiers(db) { return (await db.prepare('SELECT n, pts, emoji, reward FROM tiers ORDER BY n').all()).results; }

/* ---------------- κωδικοί PC ---------------- */
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
let HKEY = null; // το κλειδί HMAC φτιάχνεται μία φορά ανά isolate (όχι σε κάθε PC/κωδικό)
async function pcCode(secret, k, win) {
  if (!HKEY || HKEY.s !== secret) HKEY = { s: secret, p: crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']) };
  const key = await HKEY.p;
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(k + ':' + win)));
  let s = ''; for (let i = 0; i < 6; i++) s += ALPHA[sig[i] % ALPHA.length];
  return s;
}

/* ---------------- XP ---------------- */
// Γράφει μία κίνηση XP και ενημερώνει όλα τα συγκεντρωτικά σε ένα batch
function awardStmts(db, c, nick, kind, pts, o) {
  o = o || {};
  const completion = kind === 'challenge' || kind === 'bounty' || kind === 'tournament' ? 1 : 0;
  const goal = o.goal ? 1 : 0;
  const st = [
    db.prepare('INSERT INTO events (nick, ts, month, week, day, kind, ref_id, pts, em, txt, goal) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind(nick, c.now, c.month, c.week, c.day, kind, o.ref_id || '', pts, o.em || '', o.txt || '', goal),
    db.prepare('INSERT INTO xp_month (nick, month, xp, completions) VALUES (?,?,?,?) ON CONFLICT(nick, month) DO UPDATE SET xp = xp + excluded.xp, completions = completions + excluded.completions')
      .bind(nick, c.month, pts, completion),
    db.prepare('INSERT INTO xp_week (nick, week, xp) VALUES (?,?,?) ON CONFLICT(nick, week) DO UPDATE SET xp = xp + excluded.xp').bind(nick, c.week, pts),
    db.prepare('INSERT INTO totals (nick, completions) VALUES (?,?) ON CONFLICT(nick) DO UPDATE SET completions = completions + excluded.completions').bind(nick, completion)
  ];
  // Το community goal μετράει ολοκληρωμένα challenges (π.χ. «200 challenges μέσα στον μήνα»), όχι πόντους
  if (goal && completion) st.push(db.prepare('UPDATE goals SET progress = progress + 1 WHERE from_ts <= ? AND to_ts >= ?').bind(c.now, c.now));
  return st;
}

/* ---------------- Happy Hour ---------------- */
// Ρύθμιση στο settings.happy (JSON): { on, days: [0-6, 0 = Κυριακή], from, to (ώρες Αθήνας), mult }
// Πολλαπλασιάζει μόνο το XP της επίσκεψης (check-in), για να γεμίζουν τα PC τις νεκρές ώρες.
function happyCfg(S) {
  let h = {}; try { h = JSON.parse(S.happy || '{}') || {}; } catch (e) {}
  const days = Array.isArray(h.days) ? h.days.map(Number).filter(d => d >= 0 && d <= 6) : [1, 2, 3, 4, 5];
  const from = Math.min(23, Math.max(0, Math.round(Number(h.from == null ? 12 : h.from)))), to = Math.min(24, Math.max(0, Math.round(Number(h.to == null ? 16 : h.to))));
  const mult = Math.min(5, Math.max(1, Number(h.mult) || 2));
  return { on: !!h.on && mult > 1 && from !== to && days.length > 0, days, from, to, mult };
}
function happyNow(S, c) {
  const h = happyCfg(S);
  const out = { on: h.on, days: h.days, from: h.from, to: h.to, mult: h.mult, active: false, today: false, until: 0 };
  if (!h.on) return out;
  const wrap = h.from > h.to, js = (c.p.wd + 1) % 7, mid = localMidnight(c.p.y, c.p.m, c.p.d);
  out.active = timeHit({ from: h.from, to: h.to, days: h.days }, c);
  if (out.active) out.until = wrap && c.p.h >= h.from ? localMidnight(c.p.y, c.p.m, c.p.d + 1) + h.to * 36e5 : mid + h.to * 36e5;
  // «σήμερα»: έχει happy hour σήμερα που δεν έχει τελειώσει ακόμα (για ανακοίνωση πριν ξεκινήσει)
  out.today = out.active || (h.days.indexOf(js) >= 0 && c.p.h < h.from);
  return out;
}

/* ---------------- δημόσια δεδομένα ---------------- */
let PUB = { t: 0, d: null };
const bust = () => { PUB = { t: 0, d: null }; };

function chOut(x) { return { id: x.id, title: x.title, desc: x.descr, emoji: x.emoji, cat: x.cat, pts: x.pts, limit: x.lim, per: x.per, auto: !!x.auto, api: apiLabel(x) || x.api || '', bounty: x.kind === 'bounty' }; }

async function ensureHof(db, c, S) {
  // Κλείνει τον προηγούμενο μήνα στο Hall of Fame, αν δεν έχει κλείσει ήδη
  const first = seasonOf(S, c.now).first; // η δοκιμαστική σεζόν (Δεκέμβριος 2026) μπαίνει κι αυτή στο Hall of Fame
  if (c.now < first) return;
  if (c.monthStart <= first) return; // πρώτος μήνας σεζόν: δεν υπάρχει προηγούμενος
  const have = await db.prepare('SELECT month FROM hof WHERE month = ?').bind(c.prevMonth).first();
  if (have) return;
  const top = (await db.prepare("SELECT x.nick, x.xp FROM xp_month x JOIN players p ON p.nick = x.nick WHERE x.month = ? AND x.xp > 0 AND p.status = 'approved' ORDER BY x.xp DESC, x.nick LIMIT 3").bind(c.prevMonth).all()).results;
  const g = i => top[i] ? [top[i].nick, top[i].xp] : [null, null];
  await db.prepare('INSERT OR IGNORE INTO hof (month, season, p1, x1, p2, x2, p3, x3) VALUES (?,?,?,?,?,?,?,?)')
    .bind(c.prevMonth, hofLabel(S, c.prevMonth), ...g(0), ...g(1), ...g(2)).run();
}

async function buildPublic(env) {
  const db = env.DB, c = clock(Date.now());
  const S = await settingsMap(db);
  await ensureHof(db, c, S);
  await snapWins(db, c.now);
  const so = seasonOf(S, c.now), start = so.start, pre = so.pre;
  const [tiersR, monthR, weekR, powR, chR, goalR, feedR, hofR, avR, totR, joinR] = await db.batch([
    db.prepare('SELECT n, pts, emoji, reward FROM tiers ORDER BY n'),
    db.prepare("SELECT x.nick, x.xp, x.completions, p.streak, p.last_day FROM xp_month x JOIN players p ON p.nick = x.nick WHERE x.month = ? AND x.xp > 0 AND p.status = 'approved' ORDER BY x.xp DESC, x.nick").bind(c.month),
    db.prepare('SELECT nick, xp FROM xp_week WHERE week = ?').bind(c.week),
    db.prepare("SELECT w.nick, w.xp FROM xp_week w JOIN players p ON p.nick = w.nick WHERE w.week = ? AND w.xp > 0 AND p.status = 'approved' ORDER BY w.xp DESC LIMIT 1").bind(c.prevWeek),
    db.prepare('SELECT * FROM challenges ORDER BY rowid'),
    db.prepare('SELECT * FROM goals ORDER BY (CASE WHEN from_ts <= ?1 AND to_ts >= ?1 THEN 0 WHEN from_ts > ?1 THEN 1 ELSE 2 END), ABS(from_ts - ?1) LIMIT 1').bind(c.now),
    // Live feed: από την έναρξη της σεζόν και μετά (οι δοκιμές πριν την 1η μέρα δεν φαίνονται)
    db.prepare('SELECT nick, em, txt, pts, ts, kind FROM events WHERE ts >= ? ORDER BY id DESC LIMIT 10').bind(pre ? 0 : start),
    db.prepare('SELECT * FROM hof ORDER BY month DESC LIMIT 24'),
    db.prepare("SELECT nick, badge FROM players WHERE badge != '' AND status = 'approved'"),
    db.prepare("SELECT COUNT(*) AS n FROM players WHERE status = 'approved'"),
    db.prepare("SELECT nick FROM players WHERE status = 'approved' ORDER BY created_at DESC LIMIT 10")
  ]);
  const tiers = tiersR.results;
  const wk = {}; for (const r of weekR.results) wk[r.nick] = r.xp;
  const all = monthR.results.map((r, i) => ({ rank: i + 1, nick: r.nick, xp: r.xp, tier: tierOf(tiers, r.xp), streak: effStreak(r, c), _c: r.completions }));
  // ▲▼: θέση τώρα vs θέση στην αρχή της εβδομάδας (XP μήνα μείον XP εβδομάδας)
  const startRank = {};
  all.map(r => ({ nick: r.nick, x: Math.max(0, r.xp - (wk[r.nick] || 0)) })).filter(r => r.x > 0)
    .sort((a, b) => b.x - a.x || (a.nick < b.nick ? -1 : 1)).forEach((r, i) => { startRank[r.nick] = i + 1; });
  for (const r of all) if (startRank[r.nick]) r.delta = startRank[r.nick] - r.rank;
  const completions = all.reduce((s, r) => s + r._c, 0);
  const lb = all.slice(0, LB_LIMIT).map(r => { delete r._c; return r; });

  const A = activeSet(env, chR.results, pre ? clock(start + 36e5) : c);
  const g = goalR.results[0];
  const goal = g ? goalOut(g, c) : null;

  const hof = hofR.results.filter(h => h.p1);
  let last = hofR.results.find(h => h.month === c.prevMonth);
  const crowns = {};
  // Αν η δοκιμαστική μηδενίζει, η τριάδα του Δεκεμβρίου μένει στο Hall of Fame αλλά δεν παίρνει κορώνες τον Ιανουάριο
  if (last && so.hasBeta && so.reset && last.month < monthKey(so.real)) last = null;
  if (last) { if (last.p1) crowns[last.p1] = 1; if (last.p2) crowns[last.p2] = 2; if (last.p3) crowns[last.p3] = 3; }
  const badges = {}; for (const r of avR.results) badges[r.nick] = r.badge;
  const pw = powR.results[0];
  for (const r of lb) r.badge = badges[r.nick] || '';

  return {
    season: { name: so.beta ? 'Δοκιμαστική σεζόν' : monthName(pre ? monthKey(start) : c.month), status: pre ? 'pre' : 'live', start, end: pre ? start : c.monthEnd, weekEnd: Math.min(c.nextWeekTs, c.monthEnd),
      beta: so.beta, month: monthName(c.month), real: so.real, gifts: !so.beta || so.gifts },
    tiers, lb, total: totR.results[0].n, completions,
    goal, pow: pw ? { nick: pw.nick, xp: pw.xp } : null,
    bounty: pre || !A.bounty ? null : chOut(A.bounty),
    weekly: A.weekly.map(chOut),
    // Επίσκεψη / Έφερα φίλο: οι πόντοι που δίνονται στην πράξη είναι στις ρυθμίσεις (visit_pts, friend_pts)
    always: A.always.slice().sort((a, b) => (a.cat === 'Τουρνουά') - (b.cat === 'Τουρνουά')).map(x => Object.assign(chOut(x), x.id === 'A_VISIT' ? { pts: Number(S.visit_pts || 100) } : x.id === 'A_FRIEND' ? { pts: Number(S.friend_pts || 0) } : {})),
    feed: feedR.results.map(e => ({ nick: e.nick, em: e.em || '🎮', txt: e.txt, pts: e.pts, t: e.ts })),
    hof: hof.map(h => ({ season: h.season, p1: h.p1, x1: h.x1, p2: h.p2, x2: h.x2, p3: h.p3, x3: h.x3 })),
    crowns, crownsFrom: last && last.p1 ? M_ACC[+last.month.slice(5, 7) - 1] : '',
    discord: S.discord || '',
    _happy: S.happy || '',
    badges,
    joined: joinR.results.map(r => r.nick) // τελευταίοι εγκεκριμένοι: η TV τους δείχνει με 0 XP όταν το leaderboard είναι άδειο/μικρό
  };
}
async function publicData(env) {
  if (PUB.d && Date.now() - PUB.t < PUB_TTL) return PUB.d;
  const d = await buildPublic(env);
  PUB = { t: Date.now(), d };
  return d;
}
// Το happy υπολογίζεται σε κάθε κλήση, ώστε να ανάβει/σβήνει ακριβώς στην ώρα του
async function publicOut(env) {
  const d = await publicData(env);
  const o = Object.assign({}, d, { happy: happyNow({ happy: d._happy }, clock(Date.now())) });
  delete o._happy;
  return o;
}

/* ---------------- έπαθλο Community Goal ---------------- */
// Κάθε goal έχει: hours (δωρεάν ώρες, τις δίνει ο πάγκος) και xbadge/xname (έμβλημα στην καρτέλα του παίκτη).
// Τα παίρνει όποιος έκανε τουλάχιστον 1 challenge (ή bounty) μέσα στις μέρες του goal, ΑΝ πιαστεί ο στόχος.
// Όταν πιαστεί, κρατιέται αντίγραφο στο goal_wins, ώστε να μη χαθεί όταν μπει το goal του επόμενου μήνα.
// Δικό του κλειδί goal_v (όχι schema_v).
const JAN27 = 1798754400000 + 12 * 36e5;
let GOAL_READY = false;
async function ensureGoals(db) {
  if (GOAL_READY) return;
  const v = await db.prepare("SELECT value FROM settings WHERE key = 'goal_v'").first().catch(() => null);
  if (!v || Number(v.value) < 1) {
    for (const q of ["ALTER TABLE goals ADD COLUMN hours INTEGER NOT NULL DEFAULT 0", "ALTER TABLE goals ADD COLUMN xbadge TEXT NOT NULL DEFAULT ''", "ALTER TABLE goals ADD COLUMN xname TEXT NOT NULL DEFAULT ''"]) {
      try { await db.prepare(q).run(); } catch (e) { /* υπάρχει ήδη */ }
    }
    await db.batch([
      db.prepare('CREATE TABLE IF NOT EXISTS goal_wins (gkey TEXT PRIMARY KEY, title TEXT NOT NULL, hours INTEGER NOT NULL DEFAULT 0, xbadge TEXT NOT NULL DEFAULT \'\', xname TEXT NOT NULL DEFAULT \'\', from_ts INTEGER NOT NULL, to_ts INTEGER NOT NULL, ts INTEGER NOT NULL)'),
      // Το έπαθλο που διάλεξε ο υπεύθυνος για τον Ιανουάριο 2027
      db.prepare("UPDATE goals SET hours = 2, xbadge = 'xp-snow', xname = 'Ιανουάριος 2027', reward = '' WHERE from_ts <= ? AND to_ts >= ? AND hours = 0 AND xbadge = ''").bind(JAN27, JAN27),
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('goal_v', '1')")
    ]);
  }
  GOAL_READY = true;
}
async function snapWins(db, now) {
  await ensureGoals(db);
  await db.prepare("INSERT INTO goal_wins (gkey, title, hours, xbadge, xname, from_ts, to_ts, ts) SELECT CAST(from_ts AS TEXT), title, hours, xbadge, xname, from_ts, to_ts, ? FROM goals WHERE target > 0 AND progress >= target AND (hours > 0 OR xbadge != '') " +
    'ON CONFLICT(gkey) DO UPDATE SET title = excluded.title, hours = excluded.hours, xbadge = excluded.xbadge, xname = excluded.xname, to_ts = excluded.to_ts').bind(now).run();
}
const GOAL_KINDS = "('challenge', 'bounty')";
// Τα έπαθλα (πιασμένα goals) που κέρδισε ένας παίκτης
async function winsOf(db, nick) {
  const [w, cl] = await db.batch([
    // BETA = έμβλημα Beta Tester: αρκεί ένα check-in στη δοκιμαστική (όχι οι λογαριασμοί TEST_…)
    db.prepare("SELECT * FROM goal_wins w WHERE EXISTS (SELECT 1 FROM events e WHERE e.nick = ?1 AND e.ts >= w.from_ts AND e.ts <= w.to_ts AND (e.kind IN " + GOAL_KINDS + " OR (w.gkey = 'BETA' AND e.kind = 'visit' AND lower(?1) NOT LIKE 'test\\_%' ESCAPE '\\'))) ORDER BY from_ts").bind(nick),
    db.prepare("SELECT code FROM claims WHERE nick = ? AND month = 'GOAL'").bind(nick)
  ]);
  const got = cl.results.map(r => r.code);
  return w.results.map(r => ({ k: r.gkey, title: r.title, hours: r.hours, xbadge: r.xbadge, xname: r.xname, claimed: got.indexOf('G' + r.gkey) >= 0 }));
}
function goalOut(g, c) {
  return { title: g.title, target: g.target, progress: g.progress, reward: g.reward, hours: g.hours || 0, xbadge: g.xbadge || '', xname: g.xname || '', reached: g.target > 0 && g.progress >= g.target,
    from: g.from_ts, to: g.to_ts, pct: Math.min(100, Math.round(g.progress / Math.max(1, g.target) * 100)), status: c.now < g.from_ts ? 'pre' : c.now > g.to_ts ? 'ended' : 'active' };
}

/* ---------------- κάρτα παίκτη ---------------- */
async function playerByNick(db, nick) { return db.prepare('SELECT * FROM players WHERE nick_lc = ?').bind(String(nick || '').trim().toLowerCase()).first(); }
async function playerByTok(db, tok) {
  if (!tok || typeof tok !== 'string') return null;
  const s = await db.prepare('SELECT nick, expires_at FROM sessions WHERE tok = ?').bind(tok).first();
  if (!s || s.expires_at < Date.now()) return null;
  const p = await db.prepare('SELECT * FROM players WHERE nick = ?').bind(s.nick).first();
  return p && p.status === 'approved' ? p : null;
}
async function card(db, p, c, tiers) {
  tiers = tiers || await getTiers(db);
  const [xmR, rankR, totR, clR, evR] = await db.batch([
    db.prepare('SELECT xp, completions FROM xp_month WHERE nick = ? AND month = ?').bind(p.nick, c.month),
    db.prepare("SELECT COUNT(*) AS n FROM xp_month x JOIN players q ON q.nick = x.nick WHERE x.month = ?1 AND q.status = 'approved' AND x.xp > COALESCE((SELECT xp FROM xp_month WHERE nick = ?2 AND month = ?1), 0)").bind(c.month, p.nick),
    db.prepare("SELECT COUNT(*) AS n FROM players WHERE status = 'approved'"),
    db.prepare('SELECT code FROM claims WHERE nick = ? AND month = ?').bind(p.nick, c.month),
    db.prepare("SELECT ref_id, day, kind FROM events WHERE nick = ? AND week = ? AND ref_id != ''").bind(p.nick, c.week)
  ]);
  const xm = xmR.results[0] || { xp: 0, completions: 0 };
  const done = {}, today = {};
  for (const e of evR.results) { done[e.ref_id] = true; if (e.day === c.day) today[e.ref_id] = true; }
  return {
    nick: p.nick, xp: xm.xp, tier: tierOf(tiers, xm.xp), rank: xm.xp > 0 ? rankR.results[0].n + 1 : null, total: totR.results[0].n,
    streak: effStreak(p, c), claimed: clR.results.map(r => r.code), done, today, badge: p.badge || '',
    _completions: xm.completions
  };
}

/* ---------------- επιτεύγματα (μόνιμα, δεν μηδενίζονται με τον μήνα) ---------------- */
// Δίνονται μόνα τους από δεδομένα που ήδη υπάρχουν. Δικός τους πίνακας + δικό κλειδί ach_v (όχι schema_v).
// [id, emoji, όνομα, περιγραφή, μέτρηση, στόχος, στο live feed]
const ACH = [
  ['V1', '🎮', 'Πρώτο check-in', 'Η πρώτη σου επίσκεψη στο Season Pass.', 'visits', 1, 0],
  ['V10', '🪑', 'Θαμώνας', '10 επισκέψεις στο μαγαζί.', 'visits', 10, 1],
  ['V50', '🏠', 'Σαν στο σπίτι σου', '50 επισκέψεις στο μαγαζί.', 'visits', 50, 1],
  ['V100', '💯', 'Εκατοστάρης', '100 επισκέψεις στο μαγαζί.', 'visits', 100, 1],
  ['S4', '🔥', 'Μία βδομάδα σερί', 'Check-in 7 μέρες στη σειρά.', 'streak', 7, 1],
  ['S8', '☄️', 'Δύο βδομάδες σερί', 'Check-in 14 μέρες στη σειρά.', 'streak', 14, 1],
  ['S16', '🌋', 'Ασταμάτητος', 'Check-in 30 μέρες στη σειρά.', 'streak', 30, 1],
  ['EARLY', '🌅', 'Πρωινός τύπος', '5 check-in πριν τις 12:00.', 'early', 5, 1],
  ['NIGHT', '🦉', 'Νυχτοπούλι', '5 check-in μετά τις 23:00.', 'night', 5, 1],
  ['C10', '🎯', 'Σε φόρμα', '10 challenges ολοκληρωμένα.', 'chall', 10, 1],
  ['C50', '🏹', 'Σκοπευτής', '50 challenges ολοκληρωμένα.', 'chall', 50, 1],
  ['C100', '🧠', 'Μηχανή', '100 challenges ολοκληρωμένα.', 'chall', 100, 1],
  ['B10', '⚡', 'Κυνηγός bounty', '10 bounties της ημέρας.', 'bounty', 10, 1],
  ['G_TFT', '👑', 'Πρώτος σε TFT', 'Βγήκες 1ος σε ματς TFT στο μαγαζί.', 'TFT.wins', 1, 1],
  ['G_PUBG', '🍗', 'Chicken dinner', 'Νίκη σε PUBG στο μαγαζί.', 'PUBG.wins', 1, 1],
  ['G_LOL', '⚔️', 'Άρχοντας του Rift', '10 νίκες σε LoL στο μαγαζί.', 'LOL.wins', 10, 1],
  ['G_CS2', '💣', 'Clutch king', '10 νίκες σε CS2 στο μαγαζί.', 'CS2.wins', 10, 1],
  ['G_DOTA', '🛡️', 'Ancient breaker', '10 νίκες σε Dota 2 στο μαγαζί.', 'DOTA.wins', 10, 1],
  ['K500', '💀', 'Θεριστής', '500 kills στο μαγαζί (όλα τα παιχνίδια).', 'kills', 500, 1],
  ['M100', '🕹️', 'Grinder', '100 ματς στο μαγαζί (όλα τα παιχνίδια).', 'matches', 100, 1],
  ['F1', '🤝', 'Έφερε φίλο', 'Ένας φίλος σου γράφτηκε και ήρθε.', 'friends', 1, 1],
  ['F3', '👥', 'Η παρέα', '3 φίλοι σου γράφτηκαν και ήρθαν.', 'friends', 3, 1],
  ['TOUR', '🏁', 'Τουρνουάς', 'Πήρες πόντους σε τουρνουά του μαγαζιού.', 'tour', 1, 1],
  ['LEGEND', '💎', 'Legend', 'Έφτασες το τελευταίο tier σε έναν μήνα.', 'legend', 1, 1],
  ['PODIUM', '🥉', 'Βάθρο', 'Top 3 του μήνα στο Hall of Fame.', 'podium', 1, 1],
  ['CHAMP', '🥇', 'Πρωταθλητής μήνα', '1η θέση του μήνα στο Hall of Fame.', 'champ', 1, 1]
];
let ACH_READY = false;
async function ensureAch(db) {
  if (ACH_READY) return;
  const v = await db.prepare("SELECT value FROM settings WHERE key = 'ach_v'").first().catch(() => null);
  if (!v || Number(v.value) < 1) {
    await db.batch([
      db.prepare('CREATE TABLE IF NOT EXISTS achievements (nick TEXT NOT NULL, id TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (nick, id))'),
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ach_v', '1')")
    ]);
  }
  ACH_READY = true;
}
// Υπολογίζει πρόοδο, γράφει όσα ξεκλειδώθηκαν τώρα (και τα βάζει στο live feed). Επιστρέφει { list, fresh }.
async function checkAch(env, p, c, tiers) {
  const db = env.DB;
  await ensureAch(db);
  tiers = tiers || await getTiers(db);
  const top = tiers.length ? Math.max(...tiers.map(t => t.pts)) : 0;
  // Μετράνε μόνο όσα έγιναν από ach_from και μετά (έναρξη δοκιμαστικής, ή 1/1 αν η δοκιμαστική μηδενίζει)
  const af = await db.prepare("SELECT value FROM settings WHERE key = 'ach_from'").first();
  const from = af ? Number(af.value) || 0 : 0, fm = from ? monthKey(from) : '0000-00';
  const [kindR, visR, totR, gsR, xmR, hofR, haveR] = await db.batch([
    db.prepare('SELECT kind, COUNT(*) AS n FROM events WHERE nick = ? AND ts >= ? GROUP BY kind').bind(p.nick, from),
    db.prepare("SELECT ts FROM events WHERE nick = ? AND kind = 'visit' AND ts >= ?").bind(p.nick, from),
    db.prepare('SELECT completions FROM totals WHERE nick = ?').bind(p.nick),
    db.prepare('SELECT g, SUM(wins) AS wins, SUM(kills) AS kills, SUM(matches) AS matches FROM game_stats WHERE nick = ? AND month >= ? GROUP BY g').bind(p.nick, fm),
    db.prepare('SELECT MAX(xp) AS xp FROM xp_month WHERE nick = ? AND month >= ?').bind(p.nick, fm),
    db.prepare('SELECT p1, p2, p3 FROM hof WHERE (p1 = ?1 OR p2 = ?1 OR p3 = ?1) AND month >= ?2').bind(p.nick, fm),
    db.prepare('SELECT id, ts FROM achievements WHERE nick = ?').bind(p.nick)
  ]);
  const k = {}; for (const r of kindR.results) k[r.kind] = r.n;
  let early = 0, night = 0;
  for (const r of visR.results) { const h = parts(r.ts).h; if (h >= 6 && h < 12) early++; if (h >= 23 || h < 5) night++; }
  const S = { visits: k.visit || 0, streak: p.streak_best || 0, early, night, chall: (totR.results[0] || {}).completions || 0, bounty: k.bounty || 0, friends: k.friend || 0, tour: k.tournament || 0, kills: 0, matches: 0 };
  for (const r of gsR.results) { S[r.g + '.wins'] = r.wins || 0; S.kills += r.kills || 0; S.matches += r.matches || 0; }
  S.legend = top > 0 && ((xmR.results[0] || {}).xp || 0) >= top ? 1 : 0;
  S.podium = hofR.results.length ? 1 : 0;
  S.champ = hofR.results.some(h => h.p1 === p.nick) ? 1 : 0;
  const have = {}; for (const r of haveR.results) have[r.id] = r.ts;
  const st = [], fresh = [], feed = [];
  const list = ACH.map(a => {
    const cur = S[a[4]] || 0, o = { id: a[0], em: a[1], name: a[2], desc: a[3], cur: Math.min(cur, a[5]), need: a[5], got: have[a[0]] || 0 };
    if (!o.got && cur >= a[5]) {
      o.got = c.now; fresh.push(o);
      st.push(db.prepare('INSERT OR IGNORE INTO achievements (nick, id, ts) VALUES (?,?,?)').bind(p.nick, a[0], c.now));
      if (a[6]) feed.push(a);
    }
    return o;
  });
  // Στο live feed χωρίς XP (kind 'ach', κενό ref_id: δεν μετράει πουθενά αλλού). Πολλά μαζί = μία γραμμή, για να μη γεμίζει το feed.
  const ev = (em, txt) => db.prepare("INSERT INTO events (nick, ts, month, week, day, kind, ref_id, pts, em, txt, goal) VALUES (?,?,?,?,?,'ach','',0,?,?,0)").bind(p.nick, c.now, c.month, c.week, c.day, em, txt);
  if (feed.length > 2) st.push(ev('🏅', 'ξεκλείδωσε ' + feed.length + ' επιτεύγματα'));
  else for (const a of feed) st.push(ev(a[1], 'ξεκλείδωσε το επίτευγμα «' + a[2] + '»'));
  if (st.length) { await db.batch(st); bust(); }
  return { list, fresh };
}
async function checkAchNicks(env, c, nicks) {
  const tiers = await getTiers(env.DB);
  for (const n of nicks) { const p = await playerByNick(env.DB, n); if (p && p.status === 'approved') await checkAch(env, p, c, tiers); }
}

/* ---------------- handlers ---------------- */
async function hLogin(env, b) {
  const db = env.DB, p = await playerByNick(db, b.nick), now = Date.now();
  if (!p) return { ok: false, notFound: true, msg: 'Δεν βρέθηκε αυτό το nickname.' };
  if (p.status === 'pending') return { ok: false, msg: 'Η εγγραφή σου περιμένει έγκριση από τον πάγκο.' };
  if (p.status !== 'approved') return { ok: false, msg: 'Ο λογαριασμός δεν είναι ενεργός. Μίλα με τον πάγκο.' };
  if (p.locked_until > now) return { ok: false, msg: 'Πολλές λάθος προσπάθειες. Δοκίμασε ξανά σε ' + Math.ceil((p.locked_until - now) / 6e4) + ' λεπτά.' };
  if (!/^\d{4}$/.test(String(b.pin || '')) || await pinHash(p.pin_salt, String(b.pin)) !== p.pin_hash) {
    const f = p.fails + 1;
    await db.prepare('UPDATE players SET fails = ?, locked_until = ? WHERE nick = ?').bind(f >= 5 ? 0 : f, f >= 5 ? now + 10 * 6e4 : 0, p.nick).run();
    return { ok: false, msg: 'Λάθος PIN.' };
  }
  const tok = randHex(24);
  await db.batch([
    db.prepare('INSERT INTO sessions (tok, nick, expires_at) VALUES (?,?,?)').bind(tok, p.nick, now + SESSION_DAYS * 864e5),
    db.prepare('UPDATE players SET fails = 0, locked_until = 0 WHERE nick = ?').bind(p.nick),
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now)
  ]);
  return { ok: true, tok, nick: p.nick };
}

async function hMe(env, b) {
  const db = env.DB, p = await playerByTok(db, b.tok);
  if (!p) return { error: 'LOGIN' };
  const c = clock(Date.now());
  const cd = await card(db, p, c);
  const [totR, gsR] = await db.batch([
    db.prepare('SELECT completions FROM totals WHERE nick = ?').bind(p.nick),
    db.prepare('SELECT g, month, wins, kills, matches, top4 FROM game_stats WHERE nick = ?').bind(p.nick)
  ]);
  const linked = { riot: p.riot || '', steam: p.steam || '', pubg: p.pubg || '', dota: p.dota || '' };
  // Το TFT φαίνεται μόνο αν έχει παίξει (ίδιο Riot ID με το LoL)
  const hasTft = gsR.results.some(r => r.g === 'TFT' && r.matches > 0);
  const want = [linked.riot && 'LOL', linked.riot && hasTft && 'TFT', linked.steam && 'CS2', linked.pubg && 'PUBG', linked.dota && 'DOTA'].filter(Boolean);
  const games = want.map(g => {
    const rows = gsR.results.filter(r => r.g === g), z = () => ({ wins: 0, kills: 0, matches: 0, top4: 0 });
    const m = z(), a = z();
    for (const r of rows) { for (const k of ['wins', 'kills', 'matches', 'top4']) { a[k] += r[k] || 0; if (r.month === c.month) m[k] += r[k] || 0; } }
    return { g, name: GAME_NAMES[g], m, a };
  });
  const comp = cd._completions; delete cd._completions;
  const ach = await checkAch(env, p, c);
  await snapWins(db, c.now);
  const wins = await winsOf(db, p.nick);
  return { wins, achievements: ach.list, card: cd, challenges: { m: comp, a: (totR.results[0] || { completions: 0 }).completions }, streak: { now: cd.streak, best: p.streak_best }, games, linked, gamesOpen: !!p.games_open };
}

async function hCheckin(env, b) {
  const db = env.DB;
  if (!b.tok || typeof b.tok !== 'string') return { ok: false, login: true, msg: 'Κάνε login με το PIN σου.' };
  const p = await playerByTok(db, b.tok);
  if (!p) return { ok: false, login: true, msg: 'Κάνε ξανά login με το PIN σου.' };
  if (!env.CODE_SECRET) return { ok: false, msg: 'Λείπει το CODE_SECRET στον server.' };
  const code = String(b.code || '').trim().toUpperCase();
  const win = Math.floor(Date.now() / CODE_WINDOW);
  const pcs = (await db.prepare('SELECT k, name FROM pcs').all()).results;
  let pc = null;
  for (const x of pcs) {
    if (code === await pcCode(env.CODE_SECRET, x.k, win) || code === await pcCode(env.CODE_SECRET, x.k, win - 1)) { pc = x; break; }
  }
  if (!pc) return { ok: false, msg: 'Ο κωδικός έληξε ή είναι λάθος. Σκάναρε ξανά το QR στο PC.' };
  const c = clock(Date.now());
  await notePresence(db, p.nick, c.now, pc);
  if (p.last_day === c.day) {
    // Ξανασκανάρισμα: μόνο τα challenges ώρας (π.χ. Night owl για όποιον είναι μέσα από νωρίς)
    const st = [], extra = await checkinChallenges(env, c, p, p.streak, st, true);
    if (st.length) { await db.batch(st); bust(); }
    await steamBaseline(env, p.nick, p.steam, c).catch(e => console.error(e));
    const xm = await db.prepare('SELECT xp FROM xp_month WHERE nick = ? AND month = ?').bind(p.nick, c.month).first();
    return { ok: true, already: !extra.length, msg: extra.length ? extra.map(x => x.emoji + ' ' + x.title + ' +' + x.pts + '!').join(' ') : 'Έχεις ήδη κάνει check-in σήμερα. Καλό παιχνίδι!', xp: xm ? xm.xp : 0 };
  }
  const S = await settingsMap(db);
  const hh = happyNow(S, c), base = Number(S.visit_pts || 100), fp = Number(S.friend_pts || 0);
  const vp = hh.active ? Math.round(base * hh.mult) : base, hx = hh.active ? ' · Happy Hour x' + hh.mult : '';
  const streak = p.last_day === c.prevDay ? p.streak + 1 : 1;
  const st = awardStmts(db, c, p.nick, 'visit', vp, { em: hh.active ? '⚡' : '🎮', txt: 'έκανε check-in' + hx, ref_id: '' });
  st.push(db.prepare('UPDATE players SET last_day = ?, last_week = ?, streak = ?, streak_best = MAX(streak_best, ?) WHERE nick = ?').bind(c.day, c.week, streak, streak, p.nick));
  // A_FRIEND: ο φίλος που τον έφερε παίρνει πόντους στο πρώτο check-in (υπόθεση, βλ. ODIGOS.md)
  if (p.ref && !p.ref_paid) { // και με 0 πόντους γράφεται, για τα επιτεύγματα «Έφερε φίλο»
    const r = await playerByNick(db, p.ref);
    if (r && r.status === 'approved') {
      st.push(...awardStmts(db, c, r.nick, 'friend', fp, { em: '🤝', txt: 'έφερε τον ' + p.nick, ref_id: 'A_FRIEND' }));
      st.push(db.prepare('UPDATE players SET ref_paid = 1 WHERE nick = ?').bind(p.nick));
    }
  }
  const extra = await checkinChallenges(env, c, p, streak, st, false);
  await db.batch(st);
  bust();
  await steamBaseline(env, p.nick, p.steam, c).catch(e => console.error(e));
  const xm = await db.prepare('SELECT xp FROM xp_month WHERE nick = ? AND month = ?').bind(p.nick, c.month).first();
  // Επιτεύγματα: με το νέο streak_best (το p είναι από πριν το check-in)
  const ach = await checkAch(env, Object.assign({}, p, { streak_best: Math.max(p.streak_best || 0, streak) }), c).catch(e => { console.error(e); return { fresh: [] }; });
  return { ok: true, msg: '+' + vp + ' XP για την επίσκεψη' + (hh.active ? ' (⚡ Happy Hour x' + hh.mult + ')' : '') + '.' + extra.map(x => ' ' + x.emoji + ' ' + x.title + ' +' + x.pts + '!').join('') + ach.fresh.map(a => ' 🏅 Νέο επίτευγμα: ' + a.em + ' ' + a.name + '!').join('') + ' Καλό παιχνίδι!', xp: xm ? xm.xp : vp, newAch: ach.fresh };
}

/* ---------------- challenges: σειρά εβδομάδων, bounty, κανόνες (όπως στο Apps Script) ---------------- */
// kind: always (slot 0) · weekly (slot 1..5: «Εβδ. 1..5» του μήνα, αλλάζει κάθε Δευτέρα) · bounty (ένα τη μέρα)
// rule (ίδια σύνταξη με τη στήλη «API» του Sheet):
//   "ANY WIN 3", "PUBG KILL 5", "LOL,CS2 MATCH 4"   → από τα παιχνίδια (cron κάθε 15')
//   "TFT TOP4 2", "TFT WIN 1", "DOTA WIN 1"         → TFT: WIN = 1η θέση, TOP4 = θέσεις 1-4 · DOTA: WIN/KILL/MATCH
//   Παιχνίδια: LOL, TFT, PUBG, CS2, DOTA, ANY (όλα· στο KILL χωρίς TFT, στο TOP4 μόνο TFT)
//   "CHECKIN 6-15", "CHECKIN FRI,SAT 18-05"         → ώρα/μέρα check-in
//   "STREAK 7"                                       → 7 συνεχόμενες μέρες με check-in
// visits = N: check-in N διαφορετικές μέρες μέσα στην εβδομάδα. lim/per: όριο ανά ΗΜΕΡΑ/ΕΒΔΟΜΑΔΑ/ΣΕΖΟΝ (μήνας), 0 = χωρίς όριο.
const GAMES = ['PUBG', 'LOL', 'CS2', 'TFT', 'DOTA'];
const GAME_SHORT = { PUBG: 'PUBG', LOL: 'LoL', CS2: 'CS2', TFT: 'TFT', DOTA: 'Dota 2' };
const GAME_KEY = { PUBG: 'PUBG_KEY', LOL: 'RIOT_KEY', CS2: 'STEAM_KEY', TFT: 'RIOT_KEY', DOTA: 'OPENDOTA_KEY' };
const METRIC_COL = { WIN: 'wins', KILL: 'kills', MATCH: 'matches', TOP4: 'top4' };
const DOWS = { SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6 };
function parseRule(x) {
  const s = String(x.rule || '').trim();
  if (s.charAt(0) === '{') { try { return JSON.parse(s); } catch (e) { return null; } }
  const u = s.toUpperCase();
  let m = u.match(/^CHECKIN(?:\s+([A-Z,]+))?\s+(\d{1,2})-(\d{1,2})$/);
  if (m) { const d = m[1] ? m[1].split(',').map(k => DOWS[k.trim()]).filter(v => v !== undefined) : null; return { type: 'time', days: d && d.length ? d : null, from: +m[2] % 24, to: +m[3] % 24 }; }
  if ((m = u.match(/^STREAK\s+(\d+)$/))) return { type: 'streak', n: +m[1] };
  if ((m = u.match(/^([A-Z0-9,\s]+?)\s+(WIN|KILL|MATCH|TOP4)\s+(\d+)$/))) {
    const g = m[1].split(/[,\s]+/).filter(Boolean).map(v => v === 'DOTA2' ? 'DOTA' : v);
    let games = g.indexOf('ANY') >= 0 ? GAMES.slice() : g.filter(v => GAMES.indexOf(v) >= 0);
    if (m[2] === 'KILL') games = games.filter(v => v !== 'TFT');   // στο TFT δεν υπάρχουν kills
    if (m[2] === 'TOP4') games = games.filter(v => v === 'TFT');   // top 4 υπάρχει μόνο στο TFT
    if (games.length && +m[3] > 0) return { type: 'api', games, metric: m[2], n: +m[3] };
  }
  if (Number(x.visits) > 0) return { type: 'visits', n: Number(x.visits) };
  return null;
}
// Το OpenDota (Dota 2) δουλεύει και χωρίς κλειδί· αν μπει OPENDOTA_KEY, χρησιμοποιείται για περισσότερες κλήσεις
function apiKey(env, g) { const k = String(env[GAME_KEY[g]] || '').trim(); return k || (g === 'DOTA' ? 'free' : ''); }
function apiLabel(x) { const r = parseRule(x); return !r ? '' : r.type === 'api' ? r.games.map(g => GAME_SHORT[g]).join(' / ') : r.type === 'time' ? 'check-in' : r.type === 'streak' ? 'streak' : r.type === 'visits' ? 'check-in' : ''; }
// Εβδομάδα του μήνα: πόσες Δευτέρες έχουν περάσει από την 1η (τουλάχιστον 1)
function monthSlot(c) { let n = 0; for (let d = 1; d <= c.p.d; d++) if (new Date(Date.UTC(c.p.y, c.p.m - 1, d)).getUTCDay() === 1) n++; return Math.max(1, n); }
function bountyPick(pool, day) {
  if (!pool.length) return null;
  let h = 7; for (let i = 0; i < day.length; i++) h = (h * 31 + day.charCodeAt(i)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0; h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0; h = (h ^ (h >>> 15)) >>> 0;
  return pool[h % pool.length];
}
// Από όλα τα challenges: όσα ισχύουν τώρα (πάντα + εβδομάδας + bounty ημέρας)
function activeSet(env, all, c) {
  const wk = all.filter(x => x.kind === 'weekly');
  const n = Math.max(1, ...wk.map(x => Number(x.slot) || 0));
  const slot = ((monthSlot(c) - 1) % n) + 1;
  const weekly = wk.filter(x => (x.week_from || x.week_to) ? (!x.week_from || x.week_from <= c.week) && (!x.week_to || x.week_to >= c.week) : (Number(x.slot) || 1) === slot);
  const pool = all.filter(x => x.kind === 'bounty').filter(x => { const r = parseRule(x); return r && (r.type === 'time' || (r.type === 'api' && r.games.some(g => apiKey(env, g)))); });
  return { always: all.filter(x => x.kind === 'always'), weekly, bounty: bountyPick(pool, c.day), slot };
}
const activeList = a => a.always.concat(a.weekly, a.bounty ? [a.bounty] : []);
async function allChallenges(db) { return (await db.prepare('SELECT * FROM challenges ORDER BY rowid').all()).results; }
// Πόσες φορές το έχει πάρει μέσα στην περίοδο του ορίου
function usedIn(evs, x, c) {
  const per = String(x.per || '').toUpperCase();
  return evs.filter(e => e.ref_id === x.id && (per === 'ΗΜΕΡΑ' ? e.day === c.day : per === 'ΕΒΔΟΜΑΔΑ' ? e.week === c.week : e.month === c.month)).length;
}
const capOf = x => x.lim === null || x.lim === undefined || x.lim === '' ? 1 : Number(x.lim);
// Στο community goal μετράνε μόνο τα «skill» challenges: όχι ώρας, streak ή μέρες check-in
function goalOf(x, r) { return !!x.goal && !(r && (r.type === 'time' || r.type === 'streak' || r.type === 'visits' || r.type === 'checkin_before' || r.type === 'checkin_days')); }
function timeHit(r, c) {
  const h = c.p.h, wrap = r.from > r.to;
  if (!(wrap ? (h >= r.from || h < r.to) : (h >= r.from && h < r.to))) return false;
  if (!r.days) return true;
  let js = (c.p.wd + 1) % 7;               // 0 = Κυριακή
  if (wrap && h < r.to) js = (js + 6) % 7;  // μετά τα μεσάνυχτα μετράει για το βράδυ της προηγούμενης
  return r.days.indexOf(js) >= 0;
}
// Challenges που κρίνονται από το check-in. onlyTime = ξανασκανάρισμα την ίδια μέρα (μόνο τα ώρας).
async function checkinChallenges(env, c, p, streak, st, onlyTime) {
  const db = env.DB;
  const [chR, evR, dayR] = await db.batch([
    db.prepare('SELECT * FROM challenges'),
    db.prepare("SELECT ref_id, day, week, month FROM events WHERE nick = ? AND month = ? AND ref_id != ''").bind(p.nick, c.month),
    db.prepare("SELECT COUNT(DISTINCT day) AS n FROM events WHERE nick = ? AND week = ? AND kind = 'visit' AND day != ?").bind(p.nick, c.week, c.day)
  ]);
  const days = dayR.results[0].n + 1, out = [];
  for (const x of activeList(activeSet(env, chR.results, c))) {
    const r = parseRule(x); if (!r) continue;
    if (onlyTime && r.type !== 'time') continue;
    const cap = capOf(x);
    if (cap > 0 && usedIn(evR.results, x, c) >= cap) continue;
    const hit = r.type === 'time' ? timeHit(r, c)
      : r.type === 'visits' ? days >= r.n
      : r.type === 'streak' ? streak === r.n
      : r.type === 'checkin_before' ? c.p.h < r.hour
      : r.type === 'checkin_days' ? days >= r.n : false;
    if (!hit) continue;
    st.push(...awardStmts(db, c, p.nick, x.kind === 'bounty' ? 'bounty' : 'challenge', x.pts, { em: x.emoji, txt: 'ολοκλήρωσε «' + x.title + '»', ref_id: x.id, goal: goalOf(x, r) }));
    out.push(x);
  }
  return out;
}

/* ---------------- αυτόματα από τα παιχνίδια (cron κάθε 15') ---------------- */
// Κλειδιά ως Secrets του Worker: RIOT_KEY (LoL + TFT), STEAM_KEY, PUBG_KEY. Όποιο λείπει, εκείνο το παιχνίδι δεν ελέγχεται. Dota 2 (OpenDota): χωρίς κλειδί.
// Μετράνε μόνο ματς που ξεκίνησαν μετά το πρώτο check-in της μέρας και μέσα σε 10 ώρες από αυτό (WINDOW_MS).
// Ο έλεγχος συνεχίζει 1 ώρα ακόμα (SESSION_MS), για ματς που ξεκίνησαν μέσα στο παράθυρο και τελείωσαν λίγο μετά.
// Δωρεάν πλάνο: έως 50 εξωτερικές κλήσεις ανά εκτέλεση, οπότε κάθε φορά κάνουμε λίγες και συνεχίζουμε στο επόμενο τέταρτο.
const WINDOW_MS = 10 * 3600e3, SESSION_MS = WINDOW_MS + 3600e3, BEFORE_MS = 0, FETCH_BUDGET = 36;
const inWindow = (r, t) => t >= r.from_ts && t <= r.from_ts + WINDOW_MS;
function httpErr(g, code) {
  if (code === 401 || code === 403) return g === 'CS2' ? 'Κλειστό προφίλ ή λάθος κλειδί (' + code + ')' : g === 'TFT' ? 'Το Riot κλειδί δεν έχει πρόσβαση στο TFT (' + code + ')' : 'Λάθος/ληγμένο κλειδί (' + code + ')';
  if (code === 404) return 'Δεν βρέθηκε ο λογαριασμός';
  if (code === 429) return 'Όριο κλήσεων, ξαναδοκιμάζει μετά';
  return 'Σφάλμα ' + code;
}
function makeHttp() {
  const H = { n: 0 };
  H.get = async (url, headers) => {
    if (H.n >= FETCH_BUDGET) throw new Error('BUDGET');
    H.n++;
    const r = await fetch(url, { headers: headers || {} });
    let body = null; try { body = await r.json(); } catch (e) {}
    return { code: r.status, body };
  };
  H.left = () => FETCH_BUDGET - H.n;
  return H;
}
async function cacheGet(db, k) { const r = await db.prepare('SELECT v FROM idcache WHERE k = ?').bind(k).first(); return r ? r.v : ''; }
async function cacheSet(db, k, v) { await db.prepare('INSERT OR REPLACE INTO idcache (k, v) VALUES (?,?)').bind(k, v).run(); }
const lc = s => String(s || '').trim().toLowerCase();

async function pollPubg(env, H, rows) {
  const key = apiKey(env, 'PUBG'), hd = { Authorization: 'Bearer ' + key, Accept: 'application/vnd.api+json' };
  for (let i = 0; i < rows.length; i += 10) {
    if (H.left() < 2) return;
    const chunk = rows.slice(i, i + 10);
    const res = await H.get('https://api.pubg.com/shards/steam/players?filter%5BplayerNames%5D=' + chunk.map(r => encodeURIComponent(r.handle)).join(','), hd);
    chunk.forEach(r => { r.touched = true; });
    if (res.code !== 200) { chunk.forEach(r => r.err = httpErr('PUBG', res.code)); continue; }
    const acc = {}; for (const d of (res.body && res.body.data) || []) acc[lc(d.attributes.name)] = d;
    for (const r of chunk) {
      const d = acc[lc(r.handle)];
      if (!d) { r.err = 'Δεν βρέθηκε ο λογαριασμός PUBG «' + r.handle + '» (θέλει ακριβώς το in-game όνομα)'; continue; }
      r.err = '';
      r.touched = true;
      const ids = (((d.relationships || {}).matches || {}).data || []).map(m => m.id); // τα νεότερα πρώτα
      r.base = Object.assign({}, r.base, { n: ids.length }); // για τον πάγκο: πόσα ματς δίνει το PUBG και πότε το τελευταίο
      if (!ids.length) r.base.last = 0;
      let older = false, stopped = false;
      const failed = [];
      for (const id of ids) {
        if (r.seen.indexOf(id) >= 0) continue;
        if (H.left() < 1) { stopped = true; break; }
        const m = await H.get('https://api.pubg.com/shards/steam/matches/' + id, { Accept: 'application/vnd.api+json' });
        if (m.code !== 200 || !m.body || !m.body.data) { failed.push(id); continue; } // ξαναδοκιμάζει στον επόμενο έλεγχο
        r.seen.push(id);
        const mt = new Date(m.body.data.attributes.createdAt).getTime();
        if (id === ids[0]) r.base.last = mt, r.base.mode = String(m.body.data.attributes.gameMode || '');
        if (mt < r.from_ts) { older = true; break; }
        if (!inWindow(r, mt)) continue; // μετά τις 10 ώρες
        const part = (m.body.included || []).find(x => x.type === 'participant' && x.attributes.stats.playerId === d.id);
        if (!part) continue;
        r.matches++; r.kills += Number(part.attributes.stats.kills) || 0;
        if (Number(part.attributes.stats.winPlace) === 1) r.wins++;
      }
      // όσα είναι πριν το check-in δεν ξαναζητιούνται
      // (όχι όσα απέτυχαν: ένα φρέσκο ματς μπορεί να μην είναι ακόμα έτοιμο και πρέπει να ξαναζητηθεί)
      if (older || !stopped) for (const id of ids) if (r.seen.indexOf(id) < 0 && failed.indexOf(id) < 0) r.seen.push(id);
    }
  }
}
async function pollLol(env, H, rows) {
  const hd = { 'X-Riot-Token': apiKey(env, 'LOL') };
  for (const r of rows) {
    if (H.left() < 2) return;
    r.touched = true;
    const m = r.handle.match(/^(.+)#([^#]+)$/);
    if (!m) { r.err = 'Το Riot ID θέλει μορφή Όνομα#TAG'; continue; }
    const ck = 'puuid:' + lc(r.handle);
    let puuid = await cacheGet(env.DB, ck);
    if (!puuid) {
      const a = await H.get('https://europe.api.riotgames.com/riot/account/v1/accounts/by-riot-id/' + encodeURIComponent(m[1].trim()) + '/' + encodeURIComponent(m[2].trim()), hd);
      if (a.code !== 200) { r.err = httpErr('LOL', a.code); continue; }
      puuid = a.body.puuid; await cacheSet(env.DB, ck, puuid);
    }
    const ids = await H.get('https://europe.api.riotgames.com/lol/match/v5/matches/by-puuid/' + puuid + '/ids?startTime=' + Math.floor(r.from_ts / 1000) + '&count=20', hd);
    if (ids.code !== 200) { r.err = httpErr('LOL', ids.code); continue; }
    r.err = '';
    for (const id of ids.body || []) {
      if (r.seen.indexOf(id) >= 0) continue;
      if (H.left() < 1) break;
      const g = await H.get('https://europe.api.riotgames.com/lol/match/v5/matches/' + id, hd);
      if (g.code !== 200) continue;
      r.seen.push(id);
      const info = (g.body && g.body.info) || {};
      if ((info.gameDuration || 0) < 300 || !inWindow(r, info.gameStartTimestamp)) continue; // remake ή εκτός 10ώρου
      const me = (info.participants || []).find(x => x.puuid === puuid);
      if (!me) continue;
      r.matches++; r.kills += Number(me.kills) || 0; if (me.win) r.wins++;
    }
  }
}
// CS2: το Steam δίνει μόνο σύνολα όλων των εποχών, οπότε κρατάμε «σημείο εκκίνησης» (base) και μετράμε τη διαφορά.
// Το base παίρνεται στο check-in (steamBaseline) για να μη χάνεται ματς που τελείωσε πριν τον πρώτο έλεγχο.
const STEAM_PRIVATE = 'Κλειστό προφίλ Steam: Ρυθμίσεις απορρήτου → «Λεπτομέρειες παιχνιδιών» → Δημόσιο';
async function steamStats(env, H, handle) {
  const key = apiKey(env, 'CS2');
  let sid = (String(handle).match(/(7656\d{13})/) || [])[1] || '';
  if (!sid) {
    const v = String(handle).replace(/\/+$/, '').split('/').pop().trim(), ck = 'steamid:' + lc(v);
    sid = await cacheGet(env.DB, ck);
    if (!sid) {
      const res = await H.get('https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=' + encodeURIComponent(key) + '&vanityurl=' + encodeURIComponent(v));
      sid = res.code === 200 && res.body && res.body.response && res.body.response.success === 1 ? res.body.response.steamid : '';
      if (sid) await cacheSet(env.DB, ck, sid);
    }
  }
  if (!sid) return { err: 'Δεν βρέθηκε το Steam προφίλ (βάλε το link του προφίλ)' };
  const res = await H.get('https://api.steampowered.com/ISteamUserStats/GetUserStatsForGame/v2/?appid=730&key=' + encodeURIComponent(key) + '&steamid=' + sid);
  if (res.code === 403 || res.code === 400 || res.code === 500) return { err: STEAM_PRIVATE };
  if (res.code !== 200) return { err: httpErr('CS2', res.code) };
  const list = ((res.body || {}).playerstats || {}).stats || [];
  if (!list.length) return { err: STEAM_PRIVATE };
  const st = {}; for (const x of list) st[x.name] = Number(x.value) || 0;
  return { cur: { m: st.total_matches_played || 0, w: st.total_matches_won || 0, k: st.total_kills || 0 } };
}
async function pollSteam(env, H, rows) {
  for (const r of rows) {
    if (H.left() < 2) return;
    r.touched = true;
    const s = await steamStats(env, H, r.handle);
    if (s.err) { r.err = s.err; continue; }
    deltaUpdate(r, s.cur);
  }
}
// Στο πρώτο check-in της μέρας: σημείο εκκίνησης CS2 αμέσως (1-2 κλήσεις). Αν αποτύχει, το παίρνει ο έλεγχος των 15'.
async function steamBaseline(env, nick, steam, c) {
  if (!String(steam || '').trim() || !apiKey(env, 'CS2')) return;
  const db = env.DB;
  const old = await db.prepare("SELECT base FROM api_rows WHERE day = ? AND nick = ? AND g = 'CS2'").bind(c.day, nick).first();
  if (old && JSON.parse(old.base || '{}').m !== undefined) return;
  const s = await steamStats(env, makeHttp(), steam);
  const base = s.cur ? { m: s.cur.m, w: s.cur.w, k: s.cur.k, cur: s.cur } : {};
  await db.prepare("INSERT OR REPLACE INTO api_rows (day, nick, g, from_ts, matches, wins, kills, top4, base, seen, checked, err) VALUES (?,?,'CS2',?,0,0,0,0,?,'[]',?,?)")
    .bind(c.day, nick, c.now - BEFORE_MS, JSON.stringify(base), c.now, s.err || '').run();
}
async function riotPuuid(env, H, r, g, hd) {
  const m = r.handle.match(/^(.+)#([^#]+)$/);
  if (!m) { r.err = 'Το Riot ID θέλει μορφή Όνομα#TAG'; return ''; }
  const ck = 'puuid:' + lc(r.handle);
  let puuid = await cacheGet(env.DB, ck);
  if (!puuid) {
    const a = await H.get('https://europe.api.riotgames.com/riot/account/v1/accounts/by-riot-id/' + encodeURIComponent(m[1].trim()) + '/' + encodeURIComponent(m[2].trim()), hd);
    if (a.code !== 200) { r.err = httpErr(g, a.code); return ''; }
    puuid = a.body.puuid; await cacheSet(env.DB, ck, puuid);
  }
  return puuid;
}
// TFT: ίδιο Riot ID και κλειδί με το LoL. WIN = 1η θέση, TOP4 = θέσεις 1-4.
async function pollTft(env, H, rows) {
  const hd = { 'X-Riot-Token': apiKey(env, 'TFT') };
  for (const r of rows) {
    if (H.left() < 2) return;
    r.touched = true;
    const puuid = await riotPuuid(env, H, r, 'TFT', hd);
    if (!puuid) continue;
    const ids = await H.get('https://europe.api.riotgames.com/tft/match/v1/matches/by-puuid/' + puuid + '/ids?startTime=' + Math.floor(r.from_ts / 1000) + '&count=20', hd);
    if (ids.code !== 200) { r.err = httpErr('TFT', ids.code); continue; }
    r.err = '';
    for (const id of ids.body || []) {
      if (r.seen.indexOf(id) >= 0) continue;
      if (H.left() < 1) break;
      const g = await H.get('https://europe.api.riotgames.com/tft/match/v1/matches/' + id, hd);
      if (g.code !== 200) continue;
      r.seen.push(id);
      const info = (g.body && g.body.info) || {};
      if (!inWindow(r, info.game_datetime || 0)) continue; // εκτός 10ώρου
      const me = (info.participants || []).find(x => x.puuid === puuid);
      if (!me || !me.placement) continue;
      r.matches++;
      if (me.placement === 1) r.wins++;
      if (me.placement <= 4) r.top4++;
    }
  }
}
// Dota 2 μέσω OpenDota: μία κλήση ανά παίκτη. Θέλει «Expose Public Match Data» ανοιχτό στο Dota 2.
const STEAM64_BASE = 76561197960265728n;
async function dotaAccount(env, H, r) {
  const h = String(r.handle).trim();
  const id64 = (h.match(/(7656\d{13})/) || [])[1];
  if (id64) return String(BigInt(id64) - STEAM64_BASE);
  if (/^\d{3,10}$/.test(h)) return h; // Friend ID από το Dota 2
  // link προφίλ με όνομα (steamcommunity.com/id/...): χρειάζεται το STEAM_KEY
  const key = String(env.STEAM_KEY || '').trim(), v = h.replace(/\/+$/, '').split('/').pop().trim();
  if (!key || !v) return '';
  const ck = 'steamid:' + lc(v);
  let sid = await cacheGet(env.DB, ck);
  if (!sid) {
    const res = await H.get('https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=' + encodeURIComponent(key) + '&vanityurl=' + encodeURIComponent(v));
    sid = res.code === 200 && res.body && res.body.response && res.body.response.success === 1 ? res.body.response.steamid : '';
    if (sid) await cacheSet(env.DB, ck, sid);
  }
  return sid ? String(BigInt(sid) - STEAM64_BASE) : '';
}
async function pollDota(env, H, rows) {
  const k = String(env.OPENDOTA_KEY || '').trim(), qk = k ? '?api_key=' + encodeURIComponent(k) : '';
  for (const r of rows) {
    if (H.left() < 2) return;
    r.touched = true;
    const acc = await dotaAccount(env, H, r);
    if (!acc) { r.err = 'Δεν βρέθηκε ο λογαριασμός Dota 2 (βάλε το Friend ID ή το link του Steam προφίλ)'; continue; }
    const res = await H.get('https://api.opendota.com/api/players/' + acc + '/recentMatches' + qk);
    if (res.code !== 200 || !Array.isArray(res.body)) { r.err = httpErr('DOTA', res.code); continue; }
    r.err = res.body.length ? '' : 'Κανένα ματς: άνοιξε το «Expose Public Match Data» στο Dota 2';
    for (const x of res.body) {
      const id = String(x.match_id);
      if (r.seen.indexOf(id) >= 0) continue;
      if ((x.start_time || 0) * 1000 < r.from_ts) continue; // παλιό, ξανακοιτιέται φθηνά (ίδια κλήση)
      if (!inWindow(r, (x.start_time || 0) * 1000)) { r.seen.push(id); continue; } // μετά τις 10 ώρες
      if ((x.duration || 0) < 300) { r.seen.push(id); continue; } // remake / εγκατάλειψη στην αρχή
      r.seen.push(id);
      r.matches++; r.kills += Number(x.kills) || 0;
      if ((x.player_slot < 128) === !!x.radiant_win) r.wins++;
    }
  }
}
function deltaUpdate(r, cur) {
  r.err = '';
  if (r.base.m === undefined) { r.base = { m: cur.m, w: cur.w, k: cur.k, cur }; return; } // πρώτος έλεγχος = σημείο εκκίνησης
  r.base.cur = cur; // τα τωρινά σύνολα του Steam, για να φαίνεται στον πάγκο αν ενημερώθηκαν
  r.wins = Math.max(0, cur.w - r.base.w); r.kills = Math.max(0, cur.k - r.base.k);
  r.matches = Math.max(r.wins, cur.m - r.base.m); // ματς τουλάχιστον όσα οι νίκες
}

async function pollGames(env, c) {
  const db = env.DB;
  const sess = (await db.prepare("SELECT e.nick, e.day, MIN(e.ts) AS t, p.riot, p.steam, p.pubg, p.dota FROM events e JOIN players p ON p.nick = e.nick WHERE e.kind = 'visit' AND e.ts > ? AND p.status = 'approved' GROUP BY e.nick, e.day").bind(c.now - SESSION_MS).all()).results;
  if (!sess.length) return { checked: 0, awarded: 0, msg: 'Κανείς δεν έχει κάνει check-in τις τελευταίες 11 ώρες.' };
  const old = (await db.prepare('SELECT * FROM api_rows WHERE day >= ?').bind(ymd(c.now - 2 * 864e5)).all()).results;
  const byKey = {}; for (const r of old) byKey[r.day + '|' + r.nick + '|' + r.g] = r;
  const work = { PUBG: [], LOL: [], CS2: [], TFT: [], DOTA: [] };
  const HANDLE = { PUBG: 'pubg', LOL: 'riot', TFT: 'riot', CS2: 'steam', DOTA: 'dota' };
  for (const s of sess) for (const g of GAMES) {
    const h = String(s[HANDLE[g]] || '').trim();
    if (!h || !apiKey(env, g)) continue;
    const o = byKey[s.day + '|' + s.nick + '|' + g];
    const r = o ? Object.assign({}, o, { base: JSON.parse(o.base || '{}'), seen: JSON.parse(o.seen || '[]') }) : { day: s.day, nick: s.nick, g, matches: 0, wins: 0, kills: 0, top4: 0, base: {}, seen: [], err: '' };
    r.top4 = r.top4 || 0;
    r.from_ts = s.t - BEFORE_MS; r.handle = h;
    work[g].push(r);
  }
  // Πρώτα όσοι ελέγχθηκαν παλιότερα, για να μοιράζονται δίκαια οι κλήσεις
  for (const g of GAMES) work[g].sort((a, b) => (a.checked || 0) - (b.checked || 0));
  const H = makeHttp(), fns = { PUBG: pollPubg, LOL: pollLol, CS2: pollSteam, TFT: pollTft, DOTA: pollDota }, done = [];
  for (const g of GAMES) {
    if (!work[g].length || H.left() < 2) continue;
    try { await fns[g](env, H, work[g]); } catch (e) { if (String(e.message) !== 'BUDGET') work[g].forEach(r => { r.err = String(e.message || e).slice(0, 120); }); }
    for (const r of work[g]) if (r.touched) done.push(r);
  }
  if (done.length) {
    const st = [];
    for (const r of done) {
      st.push(db.prepare('INSERT OR REPLACE INTO api_rows (day, nick, g, from_ts, matches, wins, kills, top4, base, seen, checked, err) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .bind(r.day, r.nick, r.g, r.from_ts, r.matches, r.wins, r.kills, r.top4 || 0, JSON.stringify(r.base || {}), JSON.stringify((r.seen || []).slice(-60)), c.now, r.err || ''));
      // Σύνολα μήνα για την καρτέλα του παίκτη
      st.push(db.prepare("INSERT OR REPLACE INTO game_stats (nick, month, g, wins, kills, matches, top4) SELECT nick, ?1, g, SUM(wins), SUM(kills), SUM(matches), SUM(top4) FROM api_rows WHERE nick = ?2 AND g = ?3 AND day LIKE ?1 || '%' GROUP BY nick, g")
        .bind(r.day.slice(0, 7), r.nick, r.g));
    }
    await db.batch(st);
  }
  const awarded = await awardApi(env, c, [...new Set(sess.map(s => s.nick))]);
  if (done.length || awarded) await checkAchNicks(env, c, [...new Set(sess.map(s => s.nick))]).catch(e => console.error(e));
  if (awarded) bust();
  return { checked: done.length, awarded, calls: H.n };
}
async function awardApi(env, c, nicks) {
  const db = env.DB;
  const act = activeList(activeSet(env, await allChallenges(db), c)).map(x => Object.assign(x, { r: parseRule(x) })).filter(x => x.r && x.r.type === 'api');
  if (!act.length || !nicks.length) return 0;
  const q = nicks.map(() => '?').join(',');
  const [rowsR, evR] = await db.batch([
    db.prepare('SELECT nick, day, g, wins, kills, matches, top4 FROM api_rows WHERE day >= ? AND nick IN (' + q + ')').bind(c.month + '-01', ...nicks),
    db.prepare("SELECT nick, ref_id, day, week, month FROM events WHERE month = ? AND ref_id != '' AND nick IN (" + q + ')').bind(c.month, ...nicks)
  ]);
  const st = [];
  let n = 0;
  for (const nick of nicks) {
    const rows = rowsR.results.filter(r => r.nick === nick), evs = evR.results.filter(e => e.nick === nick);
    for (const x of act) {
      const per = String(x.per || '').toUpperCase(), f = METRIC_COL[x.r.metric] || 'matches';
      const total = rows.filter(r => x.r.games.indexOf(r.g) >= 0 && (per === 'ΗΜΕΡΑ' ? r.day === c.day : per === 'ΕΒΔΟΜΑΔΑ' ? r.day >= c.week : true)).reduce((a, r) => a + (r[f] || 0), 0);
      const times = Math.floor(total / x.r.n), cap = capOf(x), max = cap > 0 ? Math.min(times, cap) : times;
      for (let k = usedIn(evs, x, c); k < max; k++) {
        st.push(...awardStmts(db, c, nick, x.kind === 'bounty' ? 'bounty' : 'challenge', x.pts, { em: x.emoji, txt: 'ολοκλήρωσε «' + x.title + '»', ref_id: x.id, goal: goalOf(x, x.r) }));
        n++;
      }
    }
  }
  if (st.length) await db.batch(st);
  return n;
}

/* ---------------- αυτόματη αναβάθμιση βάσης (χωρίς Terminal) ---------------- */
// [id, Εβδ (0 πάντα, -1 bounty, 1..5), Κατηγορία, Emoji, Τίτλος, Περιγραφή, Πόντοι (×10 όπως στο Sheet), Όριο, Ανά, Goal, Μέρες check-in, Κανόνας]
const SEED_CH = [
  ['A_VISIT', 0, 'Πάντα', '🕹️', 'Επίσκεψη', 'Σκάναρε το QR στην οθόνη του PC σου. Μία φορά τη μέρα.', 100, 1, 'ΗΜΕΡΑ', 0, 0, ''],
  ['A_FRIEND', 0, 'Πάντα', '🤝', 'Έφερα φίλο', 'Ο φίλος σου γράφεται και σε διαλέγει στην εγγραφή. Μετράει αυτόματα.', 750, 3, 'ΕΒΔΟΜΑΔΑ', 1, 0, ''],
  ['A_GAMES', 0, 'Πάντα', '🎮', '5 ματς της εβδομάδας', '5 ματς στο μαγαζί μέσα στην εβδομάδα (LoL, TFT, PUBG, CS2, Dota 2). Μετράει μόνο του.', 200, 1, 'ΕΒΔΟΜΑΔΑ', 1, 0, 'ANY MATCH 5'],
  ['S_STR3', 0, 'Πάντα', '🔥', '3 μέρες σερί', 'Κάνε check-in 3 μέρες στη σειρά. Μετράει μόνο του.', 150, 1, 'ΣΕΖΟΝ', 0, 0, 'STREAK 3'],
  ['S_STR5', 0, 'Πάντα', '🔥', '7 μέρες σερί', 'Κάνε check-in 7 μέρες στη σειρά. Μετράει μόνο του.', 300, 1, 'ΣΕΖΟΝ', 0, 0, 'STREAK 7'],
  ['S_STR10', 0, 'Πάντα', '🔥', '14 μέρες σερί', 'Κάνε check-in 14 μέρες στη σειρά. Μετράει μόνο του.', 600, 1, 'ΣΕΖΟΝ', 0, 0, 'STREAK 14'],
  ['S_STR20', 0, 'Πάντα', '🔥', '30 μέρες σερί', 'Κάνε check-in 30 μέρες στη σειρά. Μετράει μόνο του.', 1000, 1, 'ΣΕΖΟΝ', 0, 0, 'STREAK 30'],
  ['A_TJOIN', 0, 'Τουρνουά', '🎯', 'Συμμετοχή σε τουρνουά', 'Πήρες μέρος σε τουρνουά του μαγαζιού.', 500, 1, 'ΗΜΕΡΑ', 1, 0, ''],
  ['A_T1', 0, 'Τουρνουά', '🥇', '1η θέση τουρνουά', 'Νικητής τουρνουά.', 1500, 1, 'ΗΜΕΡΑ', 0, 0, ''],
  ['A_T2', 0, 'Τουρνουά', '🥈', '2η θέση τουρνουά', 'Δεύτερη θέση σε τουρνουά.', 1000, 1, 'ΗΜΕΡΑ', 0, 0, ''],
  ['A_T3', 0, 'Τουρνουά', '🥉', '3η θέση τουρνουά', 'Τρίτη θέση σε τουρνουά.', 500, 1, 'ΗΜΕΡΑ', 0, 0, ''],
  ['B_EARLY', -1, 'Bounty', '🌅', 'Early bird', 'Κάνε check-in πριν τις 14:00.', 150, 1, 'ΗΜΕΡΑ', 0, 0, 'CHECKIN 6-14'],
  ['B_LATE', -1, 'Bounty', '🌙', 'Βραδινή βάρδια', 'Κάνε check-in μετά τις 21:00.', 150, 1, 'ΗΜΕΡΑ', 0, 0, 'CHECKIN 21-05'],
  ['B_GAMES', -1, 'Bounty', '🎮', '3 ματς σήμερα', 'Παίξε 3 ματς σε LoL, TFT, PUBG, CS2 ή Dota 2 σήμερα στο μαγαζί.', 150, 1, 'ΗΜΕΡΑ', 1, 0, 'ANY MATCH 3'],
  ['B_WIN2', -1, 'Bounty', '🏆', 'Διπλή νίκη', '2 νίκες σε LoL, TFT (1η θέση), PUBG, CS2 ή Dota 2 σήμερα στο μαγαζί.', 150, 1, 'ΗΜΕΡΑ', 1, 0, 'ANY WIN 2'],
  ['B_KILLS', -1, 'Bounty', '💥', '20 kills', '20 kills σε LoL, PUBG, CS2 ή Dota 2 σήμερα στο μαγαζί.', 150, 1, 'ΗΜΕΡΑ', 1, 0, 'ANY KILL 20'],
  ['B_CS2', -1, 'Bounty', '🎯', 'CS2 νίκη', 'Κέρδισε 1 ματς CS2 σήμερα στο μαγαζί.', 150, 1, 'ΗΜΕΡΑ', 1, 0, 'CS2 WIN 1'],
  ['B_PUBG', -1, 'Bounty', '🔫', 'PUBG hunter', '5 kills σε PUBG σήμερα στο μαγαζί.', 150, 1, 'ΗΜΕΡΑ', 1, 0, 'PUBG KILL 5'],
  ['B_LOL', -1, 'Bounty', '⚔️', 'Rift win', 'Κέρδισε 1 ματς LoL σήμερα στο μαγαζί.', 150, 1, 'ΗΜΕΡΑ', 1, 0, 'LOL WIN 1'],
  ['B_TFT4', -1, 'Bounty', '♟️', 'Top 4', 'Τερμάτισε στο Top 4 σε ένα ματς TFT σήμερα στο μαγαζί.', 150, 1, 'ΗΜΕΡΑ', 1, 0, 'TFT TOP4 1'],
  ['B_TFT1', -1, 'Bounty', '👑', 'TFT νίκη', 'Βγες 1ος σε ματς TFT σήμερα στο μαγαζί.', 200, 1, 'ΗΜΕΡΑ', 1, 0, 'TFT WIN 1'],
  ['B_DOTA', -1, 'Bounty', '🛡️', 'Dota νίκη', 'Κέρδισε 1 ματς Dota 2 σήμερα στο μαγαζί.', 150, 1, 'ΗΜΕΡΑ', 1, 0, 'DOTA WIN 1'],
  ['B_NOON', -1, 'Bounty', '☀️', 'Μεσημεριανό', 'Κάνε check-in από τις 12:00 έως τις 18:00.', 150, 1, 'ΗΜΕΡΑ', 0, 0, 'CHECKIN 12-18'],
  ['B_EVE', -1, 'Bounty', '🌆', 'Απογευματινό', 'Κάνε check-in από τις 16:00 έως τις 21:00.', 150, 1, 'ΗΜΕΡΑ', 0, 0, 'CHECKIN 16-21'],
  ['B_WKND', -1, 'Bounty', '🎉', 'Σαββατοκύριακο', 'Κάνε check-in Σάββατο ή Κυριακή.', 150, 1, 'ΗΜΕΡΑ', 0, 0, 'CHECKIN SAT,SUN 6-05'],
  ['W1_A', 1, 'Skill', '🏆', 'Πρώτες νίκες', '2 νίκες στο μαγαζί σε LoL, TFT (1η θέση), PUBG, CS2 ή Dota 2. Μετράει μόνο του.', 400, 1, 'ΕΒΔΟΜΑΔΑ', 1, 0, 'ANY WIN 2'],
  ['W1_B', 1, 'Μαγαζί', '📅', '3 μέρες παιχνιδιού', 'Κάνε check-in 3 διαφορετικές μέρες. Μετράει μόνο του.', 500, 1, 'ΕΒΔΟΜΑΔΑ', 0, 3, ''],
  ['W1_C', 1, 'Μαγαζί', '🌅', 'Πρωινός παίκτης', 'Κάνε check-in πριν τις 14:00. Μετράει μόνο του.', 250, 1, 'ΕΒΔΟΜΑΔΑ', 0, 0, 'CHECKIN 6-14'],
  ['W1_D', 1, 'Skill', '♟️', 'Top 4 x3', '3 φορές Top 4 σε TFT στο μαγαζί. Μετράει μόνο του.', 400, 1, 'ΕΒΔΟΜΑΔΑ', 1, 0, 'TFT TOP4 3'],
  ['W2_A', 2, 'Skill', '🍗', 'Winner winner', 'Νίκη σε PUBG στο μαγαζί. Μετράει μόνο του.', 600, 1, 'ΕΒΔΟΜΑΔΑ', 1, 0, 'PUBG WIN 1'],
  ['W2_B', 2, 'Μαγαζί', '🌙', 'Weekend warrior', 'Κάνε check-in Παρασκευή ή Σάββατο μετά τις 18:00. Μετράει μόνο του.', 300, 1, 'ΕΒΔΟΜΑΔΑ', 0, 0, 'CHECKIN FRI,SAT 18-05'],
  ['W2_C', 2, 'Skill', '💣', 'Bomb squad', '2 νίκες σε CS2 στο μαγαζί. Μετράει μόνο του.', 500, 1, 'ΕΒΔΟΜΑΔΑ', 1, 0, 'CS2 WIN 2'],
  ['W3_A', 3, 'Skill', '🔥', 'Hat-trick', '3 νίκες στο μαγαζί σε LoL, TFT (1η θέση), PUBG, CS2 ή Dota 2. Μετράει μόνο του.', 600, 1, 'ΕΒΔΟΜΑΔΑ', 1, 0, 'ANY WIN 3'],
  ['W3_B', 3, 'Μαγαζί', '🦉', 'Night owl', 'Κάνε check-in μετά τις 23:00. Αν είσαι ήδη μέσα από νωρίτερα, σκάναρε ξανά το QR. Μετράει μόνο του.', 300, 1, 'ΕΒΔΟΜΑΔΑ', 0, 0, 'CHECKIN 23-05'],
  ['W3_C', 3, 'Skill', '⚔️', 'Rift week', '2 νίκες σε LoL στο μαγαζί. Μετράει μόνο του.', 400, 1, 'ΕΒΔΟΜΑΔΑ', 1, 0, 'LOL WIN 2'],
  ['W4_A', 4, 'Skill', '💀', 'Kill spree', '30 kills στο μαγαζί σε LoL, PUBG, CS2 ή Dota 2. Μετράει μόνο του.', 600, 1, 'ΕΒΔΟΜΑΔΑ', 1, 0, 'ANY KILL 30'],
  ['W4_B', 4, 'Μαγαζί', '🏃', 'Marathon', '8 ματς στο μαγαζί μέσα στην εβδομάδα. Μετράει μόνο του.', 400, 1, 'ΕΒΔΟΜΑΔΑ', 1, 0, 'ANY MATCH 8'],
  ['W4_C', 4, 'Μαγαζί', '📅', '4 μέρες παιχνιδιού', 'Κάνε check-in 4 διαφορετικές μέρες. Μετράει μόνο του.', 600, 1, 'ΕΒΔΟΜΑΔΑ', 0, 4, ''],
  ['W4_D', 4, 'Skill', '🛡️', 'Dota διπλή νίκη', '2 νίκες σε Dota 2 στο μαγαζί. Μετράει μόνο του.', 500, 1, 'ΕΒΔΟΜΑΔΑ', 1, 0, 'DOTA WIN 2'],
  ['W5_A', 5, 'Skill', '🌟', 'Grand finale', '5 νίκες στο μαγαζί σε LoL, TFT (1η θέση), PUBG, CS2 ή Dota 2. Μετράει μόνο του.', 750, 1, 'ΕΒΔΟΜΑΔΑ', 1, 0, 'ANY WIN 5'],
  ['W5_B', 5, 'Μαγαζί', '📅', '3 μέρες παιχνιδιού', 'Κάνε check-in 3 διαφορετικές μέρες. Μετράει μόνο του.', 500, 1, 'ΕΒΔΟΜΑΔΑ', 0, 3, ''],
  ['W5_C', 5, 'Μαγαζί', '💼', 'Weekday hero', 'Κάνε check-in Δευτέρα έως Πέμπτη. Μετράει μόνο του.', 250, 1, 'ΕΒΔΟΜΑΔΑ', 0, 0, 'CHECKIN MON,TUE,WED,THU 6-05']
];
function chInsert(db, x, verb) {
  return db.prepare((verb || 'INSERT OR REPLACE') + ' INTO challenges (id, kind, title, descr, emoji, cat, pts, auto, api, week_from, week_to, goal, rule, slot, lim, per, visits) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(String(x.id), String(x.kind || 'weekly'), String(x.title || ''), String(x.desc || x.descr || ''), String(x.emoji || '🎯'), String(x.cat || 'Skill'), Number(x.pts || 0),
      x.auto ? 1 : 0, String(x.api || ''), String(x.week_from || ''), String(x.week_to || ''), x.goal === 0 || x.goal === false ? 0 : 1,
      typeof x.rule === 'string' ? x.rule : x.rule ? JSON.stringify(x.rule) : '', Number(x.slot) || 0, x.lim === undefined || x.lim === '' || x.lim === null ? 1 : Number(x.lim), String(x.per || 'ΕΒΔΟΜΑΔΑ'), Number(x.visits) || 0);
}
const seedRow = s => ({ id: s[0], kind: s[1] === 0 ? 'always' : s[1] < 0 ? 'bounty' : 'weekly', slot: s[1], cat: s[2], emoji: s[3], title: s[4], desc: s[5], pts: s[6], lim: s[7], per: s[8], goal: s[9], visits: s[10], rule: s[11], auto: s[11] || s[10] ? 1 : 0 });
let MIGRATED = false;
async function migrate(db) {
  if (MIGRATED) return;
  const v = await db.prepare("SELECT value FROM settings WHERE key = 'schema_v'").first().catch(() => null);
  const ver = v ? Number(v.value) : 0;
  if (ver >= 5) { MIGRATED = true; return; }
  if (ver < 2) await migrateV2(db);
  if (ver < 3) await migrateV3(db);
  if (ver < 4) await migrateV4(db);
  await migrateV5(db);
  MIGRATED = true;
}
async function migrateV2(db) {
  for (const col of ['slot INTEGER NOT NULL DEFAULT 0', 'lim INTEGER NOT NULL DEFAULT 1', "per TEXT NOT NULL DEFAULT 'ΕΒΔΟΜΑΔΑ'", 'visits INTEGER NOT NULL DEFAULT 0']) {
    try { await db.prepare('ALTER TABLE challenges ADD COLUMN ' + col).run(); } catch (e) { /* υπάρχει ήδη */ }
  }
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS api_rows (day TEXT NOT NULL, nick TEXT NOT NULL, g TEXT NOT NULL, from_ts INTEGER NOT NULL DEFAULT 0, matches INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, kills INTEGER NOT NULL DEFAULT 0, base TEXT DEFAULT \'{}\', seen TEXT DEFAULT \'[]\', checked INTEGER NOT NULL DEFAULT 0, err TEXT DEFAULT \'\', PRIMARY KEY (day, nick, g))'),
    db.prepare('CREATE TABLE IF NOT EXISTS idcache (k TEXT PRIMARY KEY, v TEXT)'),
    // Όλα τα challenges του Sheet (και των 5 εβδομάδων και όλο το bounty pool), με τους κανόνες τους
    db.prepare('DELETE FROM challenges'),
    ...SEED_CH.map(s => chInsert(db, seedRow(s))),
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_v', '2')")
  ]);
}
// v3: TFT + Dota 2. Δεν σβήνει τίποτα: προσθέτει στήλες, τα νέα challenges και ενημερώνει τις περιγραφές «LoL, PUBG ή CS2».
const V3_NEW = ['B_TFT4', 'B_TFT1', 'B_DOTA', 'W1_D', 'W4_D'];
async function migrateV3(db) {
  for (const [t, col] of [['players', "dota TEXT DEFAULT ''"], ['api_rows', 'top4 INTEGER NOT NULL DEFAULT 0'], ['game_stats', 'top4 INTEGER NOT NULL DEFAULT 0']]) {
    try { await db.prepare('ALTER TABLE ' + t + ' ADD COLUMN ' + col).run(); } catch (e) { /* υπάρχει ήδη */ }
  }
  const rep = (a, b) => db.prepare('UPDATE challenges SET descr = REPLACE(descr, ?, ?)').bind(a, b);
  await db.batch([
    rep('(LoL, PUBG, CS2)', '(LoL, TFT, PUBG, CS2, Dota 2)'),
    rep('kills σε LoL, PUBG ή CS2', 'kills σε LoL, PUBG, CS2 ή Dota 2'),
    rep('kills στο μαγαζί σε LoL, PUBG ή CS2', 'kills στο μαγαζί σε LoL, PUBG, CS2 ή Dota 2'),
    rep('νίκες σε LoL, PUBG ή CS2', 'νίκες σε LoL, TFT (1η θέση), PUBG, CS2 ή Dota 2'),
    rep('νίκες στο μαγαζί σε LoL, PUBG ή CS2', 'νίκες στο μαγαζί σε LoL, TFT (1η θέση), PUBG, CS2 ή Dota 2'),
    rep('ματς σε LoL, PUBG ή CS2', 'ματς σε LoL, TFT, PUBG, CS2 ή Dota 2'),
    ...SEED_CH.filter(x => V3_NEW.indexOf(x[0]) >= 0).map(x => chInsert(db, seedRow(x), 'INSERT OR IGNORE')),
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_v', '3')")
  ]);
}

// v4 (έλεγχος 11/12): νέα δώρα tiers, μετονομασίες ώστε να μη μοιάζουν με επιτεύγματα, 3 bounty με check-in,
// «4 μέρες παιχνιδιού» αντί για «Τουρνουά μήνα», πρωινό ως τις 14:00, Streak 20. Δεν αγγίζει XP/παίκτες.
const V4_CH = ['A_GAMES', 'W2_A', 'W4_D', 'W4_C', 'W1_C', 'S_STR20', 'B_NOON', 'B_EVE', 'B_WKND'];
const V4_TIERS = [
  [1, 500, '✨', 'Χρυσό όνομα στο leaderboard (αυτόματο)'],
  [2, 1200, '🏅', 'Season σήμα δίπλα στο όνομα (αυτόματο)'],
  [3, 2000, '🥤', 'Αναψυκτικό κερασμένο'],
  [4, 3000, '⏱️', 'Booster 1 ώρας'],
  [5, 4500, '⚡', 'Monster'],
  [6, 6000, '⏱️', 'Booster 1 ώρας'],
  [7, 8000, '⏳', 'Booster 2 ωρών'],
  [8, 10000, '👑', '3 ώρες LAN']
];
async function migrateV4(db) {
  await db.batch([
    // UPDATE για όσα υπάρχουν (κρατούν τη σειρά τους), INSERT OR IGNORE για τα νέα
    ...SEED_CH.filter(x => V4_CH.indexOf(x[0]) >= 0).map(x => { const r = seedRow(x); return db.prepare('UPDATE challenges SET title = ?, descr = ?, emoji = ?, cat = ?, pts = ?, goal = ?, rule = ?, lim = ?, per = ?, visits = ?, auto = ? WHERE id = ?').bind(r.title, r.desc, r.emoji, r.cat, r.pts, r.goal, r.rule, r.lim, r.per, r.visits, r.auto ? 1 : 0, r.id); }),
    ...SEED_CH.filter(x => V4_CH.indexOf(x[0]) >= 0).map(x => chInsert(db, seedRow(x), 'INSERT OR IGNORE')),
    db.prepare('DELETE FROM tiers'),
    ...V4_TIERS.map(t => db.prepare('INSERT INTO tiers (n, pts, emoji, reward) VALUES (?,?,?,?)').bind(...t)),
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_v', '4')")
  ]);
}

// v5 (11/12): streak σε ΜΕΡΕΣ αντί για εβδομάδες. Τα streak challenges ενημερώνονται (μία φορά τον μήνα το καθένα)
// και τα παλιά streak (σε εβδομάδες, μόνο δοκιμαστικά πριν την έναρξη) μηδενίζουν. XP και παίκτες δεν αλλάζουν.
const V5_CH = ['S_STR3', 'S_STR5', 'S_STR10', 'S_STR20'];
async function migrateV5(db) {
  await db.batch([
    ...SEED_CH.filter(x => V5_CH.indexOf(x[0]) >= 0).map(x => { const r = seedRow(x); return db.prepare('UPDATE challenges SET title = ?, descr = ?, pts = ?, rule = ?, lim = ?, per = ? WHERE id = ?').bind(r.title, r.desc, r.pts, r.rule, r.lim, r.per, r.id); }),
    db.prepare('UPDATE players SET streak = 0, streak_best = 0'),
    db.prepare("DELETE FROM achievements WHERE id IN ('S4', 'S8', 'S16')"),
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('schema_v', '5')")
  ]);
}

// Ονοματεπώνυμο (11/12): το γράφει ο πάγκος στην έγκριση (επιβεβαίωση ταυτότητας), ποτέ στο public API. Δική του στήλη, χωρίς schema_v.
let FN_OK = false;
async function ensureFullname(db) {
  if (FN_OK) return;
  try { await db.prepare("ALTER TABLE players ADD COLUMN fullname TEXT DEFAULT ''").run(); } catch (e) { /* υπάρχει ήδη */ }
  FN_OK = true;
}
const FN_RE = /^[\p{L}][\p{L}.'\- ]{3,59}$/u;
const fnOk = s => FN_RE.test(s) && s.indexOf(' ') > 0;

async function hRegister(env, b) {
  const db = env.DB;
  if (b.hp) return { ok: true, nick: clean(b.nick, 20) }; // honeypot: bot
  const nick = clean(b.nick, 20), pin = String(b.pin || '');
  if (!/^[\p{L}\p{N}._\- ]{3,20}$/u.test(nick)) return { ok: false, msg: 'Το nickname θέλει 3-20 γράμματα/αριθμούς.' };
  if (!/^\d{4}$/.test(pin)) return { ok: false, msg: 'Το PIN θέλει ακριβώς 4 ψηφία.' };
  if (await playerByNick(db, nick)) return { ok: false, msg: 'Αυτό το nickname υπάρχει ήδη. Διάλεξε άλλο.' };
  let ref = '';
  if (b.ref) { const r = await playerByNick(db, b.ref); if (!r || r.status !== 'approved') return { ok: false, msg: 'Δεν βρέθηκε ο φίλος σου στη λίστα.' }; ref = r.nick; }
  const badge = String(b.badge || '');
  if (BADGES.indexOf(badge) < 0) return { ok: false, msg: 'Διάλεξε σήμα.' };
  const salt = randHex(8);
  await db.prepare('INSERT INTO players (nick, nick_lc, pin_salt, pin_hash, status, riot, steam, pubg, dota, ref, badge, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(nick, nick.toLowerCase(), salt, await pinHash(salt, pin), 'pending', clean(b.riot, 30), clean(b.steam, 120), clean(b.pubg, 40), clean(b.dota, 120), ref, badge, Date.now()).run();
  return { ok: true, nick };
}

async function hSaveGames(env, b) {
  const db = env.DB, p = await playerByTok(db, b.tok);
  if (!p) return { ok: false, login: true, msg: 'Κάνε ξανά login.' };
  if (!p.games_open) return { ok: false, msg: 'Ζήτα από τον πάγκο να ξεκλειδώσει την αλλαγή.' };
  const linked = { riot: clean(b.riot, 30), steam: clean(b.steam, 120), pubg: clean(b.pubg, 40), dota: clean(b.dota, 120) };
  await db.prepare('UPDATE players SET riot = ?, steam = ?, pubg = ?, dota = ?, games_open = 0 WHERE nick = ?').bind(linked.riot, linked.steam, linked.pubg, linked.dota, p.nick).run();
  return { ok: true, msg: 'Αποθηκεύτηκε. Η αλλαγή κλείδωσε ξανά.', linked };
}

async function hBadge(env, b) {
  const db = env.DB, p = await playerByTok(db, b.tok);
  if (!p) return { ok: false, error: 'LOGIN' };
  const badge = String(b.badge || '');
  if (badge && BADGES.indexOf(badge) < 0) return { ok: false, msg: 'Άκυρο σήμα.' };
  await db.prepare('UPDATE players SET badge = ? WHERE nick = ?').bind(badge, p.nick).run();
  bust();
  return { ok: true, badge };
}

async function hTv(env, k) {
  if (!env.CODE_SECRET) return { error: 'no secret' };
  const pc = await env.DB.prepare('SELECT k FROM pcs WHERE k = ?').bind(String(k || '')).first();
  if (!pc) return { error: 'bad key' };
  const win = Math.floor(Date.now() / CODE_WINDOW);
  return { code: await pcCode(env.CODE_SECRET, pc.k, win), next: (win + 1) * CODE_WINDOW };
}

/* ---------------- ποιος είναι μέσα (presence) ---------------- */
// Δεν υπάρχει check-out: κρατάμε το τελευταίο σκανάρισμα κάθε παίκτη (ώρα + PC). «Μέσα» = σκανάρισε τις τελευταίες
// INSIDE_H ώρες. Ξανασκανάρισμα ανανεώνει την ώρα. Πίνακας presence, φτιάχνεται μόνος του (κλειδί pres_v, όχι schema_v).
const INSIDE_H = 4, RECENT_H = 14;
let PRES_READY = false;
async function ensurePresence(db) {
  if (PRES_READY) return;
  const v = await db.prepare("SELECT value FROM settings WHERE key = 'pres_v'").first().catch(() => null);
  if (!v || Number(v.value) < 1) {
    await db.batch([
      db.prepare('CREATE TABLE IF NOT EXISTS presence (nick TEXT PRIMARY KEY, first_ts INTEGER NOT NULL, ts INTEGER NOT NULL, pc TEXT DEFAULT \'\')'),
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('pres_v', '1')")
    ]);
  }
  PRES_READY = true;
}
async function notePresence(db, nick, now, pc) {
  await ensurePresence(db);
  const name = (pc && (pc.name || pc.k)) || '';
  // first_ts = ώρα που μπήκε (μένει ίδια όσο ξανασκανάρει μέσα στο παράθυρο), ts = τελευταίο σκανάρισμα
  await db.prepare('INSERT INTO presence (nick, first_ts, ts, pc) VALUES (?,?,?,?) ON CONFLICT(nick) DO UPDATE SET first_ts = CASE WHEN presence.ts < ? THEN excluded.first_ts ELSE presence.first_ts END, ts = excluded.ts, pc = excluded.pc')
    .bind(nick, now, now, name, now - INSIDE_H * 36e5).run();
}
async function insideList(db, now) {
  await ensurePresence(db);
  const rows = (await db.prepare('SELECT r.nick, r.first_ts, r.ts, r.pc, p.badge FROM presence r LEFT JOIN players p ON p.nick = r.nick WHERE r.ts >= ? ORDER BY r.ts DESC').bind(now - RECENT_H * 36e5).all()).results;
  return { hours: INSIDE_H, now, list: rows.map(r => Object.assign(r, { inside: r.ts >= now - INSIDE_H * 36e5 })) };
}

/* ---------------- στατιστικά (μόνο υπεύθυνος) ---------------- */
async function stats(db, c) {
  const DAYS = 14, since30 = c.now - 30 * 864e5, since14 = localMidnight(c.p.y, c.p.m, c.p.d - (DAYS - 1));
  const lmStart = localMidnight(c.p.y, c.p.m - 1, 1);
  const [vis, cntM, cntPM, cntAll, pl, act, chs, tops, cl, tiers, hh, topV, newM, wk] = await db.batch([
    db.prepare("SELECT nick, ts, day FROM events WHERE kind = 'visit' AND ts >= ?").bind(Math.min(since30, since14)),
    db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'visit' AND month = ?").bind(c.month),
    db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'visit' AND month = ? AND ts < ?").bind(c.prevMonth, lmStart + (c.now - c.monthStart)),
    db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'visit'"),
    db.prepare("SELECT status, COUNT(*) n FROM players GROUP BY status"),
    db.prepare("SELECT COUNT(DISTINCT nick) n, COUNT(*) v FROM events WHERE kind = 'visit' AND month = ?").bind(c.month),
    db.prepare("SELECT kind, COUNT(*) n FROM events WHERE month = ? AND kind IN ('challenge','bounty','tournament','friend') GROUP BY kind").bind(c.month),
    db.prepare("SELECT e.ref_id, MAX(COALESCE(ch.emoji, e.em)) em, MAX(e.txt) txt, MAX(ch.title) title, COUNT(*) n FROM events e LEFT JOIN challenges ch ON ch.id = e.ref_id WHERE e.month = ? AND e.kind IN ('challenge','bounty') GROUP BY e.ref_id ORDER BY n DESC LIMIT 5").bind(c.month),
    db.prepare("SELECT code, COUNT(*) n FROM claims WHERE month = ? GROUP BY code").bind(c.month),
    db.prepare('SELECT n, emoji, reward FROM tiers ORDER BY n'),
    db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'visit' AND month = ? AND em = '⚡'").bind(c.month),
    db.prepare("SELECT nick, COUNT(*) n FROM events WHERE kind = 'visit' AND month = ? GROUP BY nick ORDER BY n DESC, nick LIMIT 5").bind(c.month),
    db.prepare("SELECT COUNT(*) n FROM players WHERE created_at >= ?").bind(c.monthStart),
    db.prepare("SELECT COUNT(*) n FROM events WHERE kind = 'visit' AND week = ?").bind(c.week)
  ]);
  const V = vis.results, days = [], byDay = {};
  for (const v of V) byDay[v.day] = (byDay[v.day] || 0) + 1;
  for (let i = DAYS - 1; i >= 0; i--) { const t = localMidnight(c.p.y, c.p.m, c.p.d - i) + 12 * 36e5, d = ymd(t), q = parts(t); days.push({ day: d, wd: q.wd, n: byDay[d] || 0 }); }
  const hours = new Array(24).fill(0), wdays = new Array(7).fill(0);
  for (const v of V) if (v.ts >= since30) { const q = parts(v.ts); hours[q.h]++; wdays[q.wd]++; }
  const st = {}; for (const r of pl.results) st[r.status] = r.n;
  const kinds = {}; for (const r of chs.results) kinds[r.kind] = r.n;
  const T = {}; for (const t of tiers.results) T['TIER_' + t.n] = t;
  const claims = cl.results.map(r => Object.assign({ n: r.n, code: r.code }, T[r.code] ? { tier: T[r.code].n, emoji: T[r.code].emoji, reward: T[r.code].reward } : {})).sort((a, b) => (a.tier || 0) - (b.tier || 0));
  return {
    month: monthName(c.month), prevMonth: monthName(c.prevMonth),
    today: byDay[c.day] || 0, week: wk.results[0].n, monthVisits: cntM.results[0].n, prevMonthSoFar: cntPM.results[0].n, allVisits: cntAll.results[0].n,
    players: { approved: st.approved || 0, pending: st.pending || 0, banned: st.banned || 0, newMonth: newM.results[0].n, activeMonth: act.results[0].n },
    days, hours, wdays,
    done: { challenge: kinds.challenge || 0, bounty: kinds.bounty || 0, tournament: kinds.tournament || 0, friend: kinds.friend || 0 },
    topChallenges: tops.results.map(r => ({ title: r.title || r.txt || r.ref_id, em: r.em, n: r.n })),
    claims, happyVisits: hh.results[0].n, topVisitors: topV.results
  };
}

/* ---------------- admin (πάγκος) ---------------- */
// Δύο επίπεδα: ιδιοκτήτης (ADMIN_KEY, όλα) και προσωπικό (κωδικός από τις Ρυθμίσεις: μόνο εγκρίσεις και δώρα)
const STAFF_OPS = ['list', 'approve', 'reject', 'claim', 'unclaim', 'gclaim', 'gunclaim']; // το «ποιος είναι μέσα» έρχεται μέσα στο list (και για το προσωπικό)
async function adminRole(env, key) {
  if (!key || typeof key !== 'string') return null;
  if (env.ADMIN_KEY && key === env.ADMIN_KEY) return 'owner';
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key = 'staff_key_hash'").first();
  return r && r.value && r.value === await sha256('staff:' + key) ? 'staff' : null;
}
async function hAdmin(env, b) {
  const role = await adminRole(env, b.key);
  if (!role) return { ok: false, msg: 'Λάθος κωδικός.' };
  await ensureGoals(env.DB);
  if (b.op === 'setname') { // και το προσωπικό: διόρθωση ονοματεπώνυμου
    const db = env.DB; await ensureFullname(db);
    const p = await playerByNick(db, b.nick), fn = clean(b.fullname, 60).replace(/\s+/g, ' ');
    if (!p) return { ok: false, msg: 'Δεν βρέθηκε ο ' + b.nick };
    if (!fnOk(fn)) return { ok: false, msg: 'Γράψε όνομα και επώνυμο.' };
    await db.prepare('UPDATE players SET fullname = ? WHERE nick = ?').bind(fn, p.nick).run(); return { ok: true };
  }
  if (role !== 'owner' && STAFF_OPS.indexOf(b.op) < 0) return { ok: false, msg: 'Μόνο ο υπεύθυνος μπορεί να το κάνει αυτό.' };
  const db = env.DB, c = clock(Date.now()), op = b.op;
  const P = async () => { const p = await playerByNick(db, b.nick); if (!p) throw new Error('Δεν βρέθηκε ο ' + b.nick); return p; };
  const done = (o) => { bust(); return Object.assign({ ok: true }, o || {}); };

  if (op === 'list') {
    await ensureFullname(db);
    await snapWins(db, c.now);
    const [pl, xm, cl, tiers, chs, goals, pcs, S] = await db.batch([
      db.prepare('SELECT nick, fullname, status, riot, steam, pubg, dota, ref, badge, games_open, streak, last_day, created_at FROM players ORDER BY status DESC, nick_lc'),
      db.prepare('SELECT nick, xp FROM xp_month WHERE month = ?').bind(c.month),
      db.prepare('SELECT nick, code FROM claims WHERE month = ?').bind(c.month),
      db.prepare('SELECT * FROM tiers ORDER BY n'),
      db.prepare('SELECT * FROM challenges ORDER BY rowid'),
      db.prepare('SELECT * FROM goals ORDER BY from_ts'),
      db.prepare('SELECT * FROM pcs ORDER BY k'),
      db.prepare('SELECT * FROM settings')
    ]);
    const x = {}; for (const r of xm.results) x[r.nick] = r.xp;
    const cls = {}; for (const r of cl.results) (cls[r.nick] = cls[r.nick] || []).push(r.code);
    // Έπαθλα goal με ώρες για τον πάγκο (πιασμένα goals των τελευταίων ~3 μηνών)
    const [gw, gel, gcl] = await db.batch([
      db.prepare('SELECT gkey, title, hours, xbadge, xname, from_ts, to_ts FROM goal_wins WHERE hours > 0 AND to_ts >= ? ORDER BY from_ts').bind(c.now - 95 * 864e5),
      db.prepare('SELECT DISTINCT e.nick, w.gkey FROM goal_wins w JOIN events e ON e.kind IN ' + GOAL_KINDS + ' AND e.ts >= w.from_ts AND e.ts <= w.to_ts WHERE w.hours > 0 AND w.to_ts >= ?').bind(c.now - 95 * 864e5),
      db.prepare("SELECT nick, code FROM claims WHERE month = 'GOAL'")
    ]);
    const gc = {}; for (const r of gcl.results) gc[r.nick + '|' + r.code] = 1;
    const gp = {}; for (const r of gel.results) (gp[r.nick] = gp[r.nick] || []).push({ k: r.gkey, c: !!gc[r.nick + '|G' + r.gkey] });
    const gwins = gw.results.map(w => Object.assign(w, { n: gel.results.filter(r => r.gkey === w.gkey).length, done: gcl.results.filter(r => r.code === 'G' + w.gkey).length }));
    const players = pl.results.map(p => Object.assign(p, { xp: x[p.nick] || 0, tier: tierOf(tiers.results, x[p.nick] || 0), claimed: cls[p.nick] || [], gw: gp[p.nick] || [] }));
    const settings = {}; for (const r of S.results) if (r.key !== 'staff_key_hash') settings[r.key] = r.value;
    const hasStaff = S.results.some(r => r.key === 'staff_key_hash' && r.value);
    const inside = await insideList(db, c.now);
    if (role !== 'owner') return { ok: true, role, month: monthName(c.month), players, tiers: tiers.results, inside, gwins };
    const keys = {}; for (const g of GAMES) keys[g] = !!apiKey(env, g);
    const apiRecent = (await db.prepare('SELECT day, nick, g, from_ts, matches, wins, kills, top4, checked, err, base FROM api_rows ORDER BY checked DESC LIMIT 15').all()).results;
    for (const r of apiRecent) { let b = {}; try { b = JSON.parse(r.base || '{}'); } catch (e) {} r.steam = r.g === 'CS2' && b.cur ? { w0: b.w, w: b.cur.w, m0: b.m, m: b.cur.m } : null; r.pubg = r.g === 'PUBG' && b.n !== undefined ? { n: b.n, last: b.last || 0, mode: b.mode || '' } : null; delete r.base; }
    return { ok: true, role, month: monthName(c.month), players, tiers: tiers.results, challenges: chs.results, goals: goals.results, gwins, pcs: pcs.results, settings, hasStaff, inside, happy: happyNow(settings, c), games: { keys, recent: apiRecent } };
  }
  if (op === 'approve') {
    await ensureFullname(db);
    const p = await P(), fn = clean(b.fullname, 60).replace(/\s+/g, ' ');
    if (fn && !fnOk(fn)) return { ok: false, msg: 'Γράψε όνομα και επώνυμο.' };
    if (p.status === 'pending' && !fn && !p.fullname) return { ok: false, msg: 'Γράψε πρώτα το ονοματεπώνυμο.' };
    await db.prepare("UPDATE players SET status = 'approved', fullname = ? WHERE nick = ?").bind(fn || p.fullname || '', p.nick).run(); return done();
  }
  if (op === 'ban') { const p = await P(); await db.batch([db.prepare("UPDATE players SET status = 'banned' WHERE nick = ?").bind(p.nick), db.prepare('DELETE FROM sessions WHERE nick = ?').bind(p.nick)]); return done(); }
  if (op === 'delplayer') { // μόνο ο υπεύθυνος: σβήνει τον παίκτη και ό,τι έχει (XP, check-in, δώρα, επιτεύγματα). Το Hall of Fame μένει ως ιστορικό.
    const p = await P(); await ensureAch(db); await ensurePresence(db);
    if (String(b.confirm || '').trim().toLowerCase() !== p.nick_lc) return { ok: false, msg: 'Γράψε ακριβώς το nickname για επιβεβαίωση.' };
    await db.batch([
      // Τα challenges του που μετρούσαν στο Community Goal αφαιρούνται από την πρόοδο
      db.prepare("UPDATE goals SET progress = MAX(0, progress - (SELECT COUNT(*) FROM events e WHERE e.nick = ?1 AND e.goal = 1 AND e.kind IN ('challenge','bounty','tournament') AND e.ts >= goals.from_ts AND e.ts <= goals.to_ts))").bind(p.nick),
      ...['events', 'xp_month', 'xp_week', 'totals', 'claims', 'achievements', 'game_stats', 'api_rows', 'presence', 'sessions'].map(t => db.prepare('DELETE FROM ' + t + ' WHERE nick = ?').bind(p.nick)),
      db.prepare("UPDATE players SET ref = '' WHERE ref = ?").bind(p.nick),
      db.prepare('DELETE FROM players WHERE nick = ?').bind(p.nick)
    ]);
    return done();
  }
  if (op === 'reject') { const p = await P(); if (p.status !== 'pending') return { ok: false, msg: 'Μόνο εκκρεμείς εγγραφές σβήνονται.' }; await db.prepare('DELETE FROM players WHERE nick = ?').bind(p.nick).run(); return done(); }
  if (op === 'pin') {
    const p = await P(); if (!/^\d{4}$/.test(String(b.pin || ''))) return { ok: false, msg: 'PIN 4 ψηφία.' };
    const salt = randHex(8);
    await db.batch([db.prepare('UPDATE players SET pin_salt = ?, pin_hash = ?, fails = 0, locked_until = 0 WHERE nick = ?').bind(salt, await pinHash(salt, String(b.pin)), p.nick), db.prepare('DELETE FROM sessions WHERE nick = ?').bind(p.nick)]);
    return done();
  }
  if (op === 'unlock') { const p = await P(); await db.prepare('UPDATE players SET games_open = 1 WHERE nick = ?').bind(p.nick).run(); return done(); }
  if (op === 'award') {
    const p = await P(), pts = Math.round(Number(b.pts || 0));
    if (!pts) return { ok: false, msg: 'Βάλε πόντους.' };
    const kind = b.kind === 'tournament' ? 'tournament' : b.kind === 'challenge' ? 'challenge' : 'manual';
    await db.batch(awardStmts(db, c, p.nick, kind, pts, { em: kind === 'tournament' ? '🏆' : '⭐', txt: clean(b.txt, 80) || (kind === 'tournament' ? 'τουρνουά' : 'bonus από τον πάγκο'), ref_id: clean(b.ref_id, 40), goal: kind === 'tournament' || !!b.goal }));
    await checkAch(env, await P(), c).catch(e => console.error(e));
    return done();
  }
  if (op === 'claim') { const p = await P(); await db.prepare('INSERT OR IGNORE INTO claims (nick, month, code, ts) VALUES (?,?,?,?)').bind(p.nick, c.month, 'TIER_' + Number(b.n), c.now).run(); return done(); }
  if (op === 'unclaim') { const p = await P(); await db.prepare('DELETE FROM claims WHERE nick = ? AND month = ? AND code = ?').bind(p.nick, c.month, 'TIER_' + Number(b.n)).run(); return done(); }
  if (op === 'gclaim' || op === 'gunclaim') {
    const p = await P(); await ensureGoals(db);
    const w = (await winsOf(db, p.nick)).find(x => x.k === String(b.g || ''));
    if (!w || !w.hours) return { ok: false, msg: 'Ο ' + p.nick + ' δεν δικαιούται αυτό το δώρο.' };
    if (op === 'gclaim') await db.prepare("INSERT OR IGNORE INTO claims (nick, month, code, ts) VALUES (?, 'GOAL', ?, ?)").bind(p.nick, 'G' + w.k, c.now).run();
    else await db.prepare("DELETE FROM claims WHERE nick = ? AND month = 'GOAL' AND code = ?").bind(p.nick, 'G' + w.k).run();
    return done();
  }
  if (op === 'config') {
    const st = [];
    if (Array.isArray(b.goals)) await snapWins(db, c.now); // ό,τι πιάστηκε ήδη κρατιέται πριν αλλάξουν τα goals
    if (Array.isArray(b.tiers)) { st.push(db.prepare('DELETE FROM tiers')); for (const t of b.tiers) st.push(db.prepare('INSERT INTO tiers (n, pts, emoji, reward) VALUES (?,?,?,?)').bind(Number(t.n), Number(t.pts), String(t.emoji || '🎁'), String(t.reward || ''))); }
    if (Array.isArray(b.challenges)) {
      st.push(db.prepare('DELETE FROM challenges'));
      for (const x of b.challenges) st.push(chInsert(db, x));
    }
    if (Array.isArray(b.goals)) {
      st.push(db.prepare('DELETE FROM goals'));
      for (const g of b.goals) {
        const xb = XBADGES.indexOf(String(g.xbadge || '')) >= 0 ? String(g.xbadge) : '';
        st.push(db.prepare('INSERT INTO goals (title, target, reward, from_ts, to_ts, progress, hours, xbadge, xname) VALUES (?,?,?,?,?,?,?,?,?)').bind(String(g.title), Number(g.target), String(g.reward || ''), Number(g.from_ts), Number(g.to_ts), Number(g.progress || 0),
          Math.max(0, Math.min(24, Math.round(Number(g.hours) || 0))), xb, xb ? clean(g.xname, 30) : ''));
      }
    }
    if (Array.isArray(b.pcs)) { st.push(db.prepare('DELETE FROM pcs')); for (const x of b.pcs) st.push(db.prepare('INSERT INTO pcs (k, name) VALUES (?,?)').bind(String(x.k), String(x.name || ''))); }
    if (b.settings && typeof b.settings === 'object') for (const k of Object.keys(b.settings)) if (k !== 'staff_key_hash') st.push(db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(k, String(b.settings[k])));
    if (!st.length) return { ok: false, msg: 'Τίποτα για αποθήκευση.' };
    await db.batch(st);
    return done();
  }
  if (op === 'staffkey') {
    const k = String(b.staff_key || '').trim();
    if (k && k.length < 4) return { ok: false, msg: 'Τουλάχιστον 4 χαρακτήρες.' };
    if (k && k === env.ADMIN_KEY) return { ok: false, msg: 'Βάλε διαφορετικό κωδικό από τον δικό σου.' };
    await db.prepare("INSERT INTO settings (key, value) VALUES ('staff_key_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k ? await sha256('staff:' + k) : '').run();
    return done();
  }
  if (op === 'stats') return { ok: true, stats: await stats(db, c) };
  if (op === 'pollnow') { const r = await pollGames(env, c); bust(); return { ok: true, r }; }
  if (op === 'delpc') { await db.prepare('DELETE FROM pcs WHERE k = ?').bind(String(b.k || '')).run(); return done(); }
  if (op === 'newpc') {
    const k = randHex(6);
    await db.prepare('INSERT INTO pcs (k, name) VALUES (?,?)').bind(k, clean(b.name, 40)).run();
    return done({ k });
  }
  if (op === 'export') {
    const out = {};
    for (const t of ['players', 'events', 'claims', 'tiers', 'challenges', 'goals', 'pcs', 'hof', 'game_stats', 'api_rows', 'settings', 'achievements', 'presence', 'goal_wins']) out[t] = (await db.prepare('SELECT * FROM ' + t).all()).results;
    out.settings = out.settings.filter(r => r.key !== 'staff_key_hash');
    for (const p of out.players) { delete p.pin_hash; delete p.pin_salt; }
    return { ok: true, at: c.now, data: out };
  }
  return { ok: false, msg: 'Άγνωστη εντολή.' };
}

async function scheduled(env) {
  await migrate(env.DB);
  await ensureSeason(env.DB);
  const c = clock(Date.now());
  const S = await settingsMap(env.DB);
  await ensureHof(env.DB, c, S);
  await pollGames(env, c);
}

/* ---------------- router ---------------- */
async function handle(req, env) {
  const url = new URL(req.url);
  await migrate(env.DB);
  await ensureSeason(env.DB);
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method === 'GET' && url.pathname.replace(/\/$/, '') === '/admin') return new Response(ADMIN_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (req.method === 'GET') {
    const q = url.searchParams, a = String(q.get('api') || '').toLowerCase();
    if (a === 'public') return json(await publicOut(env));
    if (a === 'players') return json({ players: (await env.DB.prepare("SELECT nick FROM players WHERE status = 'approved' ORDER BY nick_lc").all()).results.map(r => r.nick) });
    if (a === 'tv') return json(await hTv(env, q.get('k')));
    if (a === 'checkin') return json({ ok: false, error: 'Το check-in γίνεται μόνο μέσα από το site με login (PIN).' });
    if (a === 'player') {
      const p = await playerByNick(env.DB, q.get('nick'));
      if (!p || p.status !== 'approved') return json({ notFound: true });
      const cd = await card(env.DB, p, clock(Date.now())); delete cd._completions; delete cd.claimed;
      await ensureAch(env.DB);
      cd.achievements = (await env.DB.prepare('SELECT id, ts FROM achievements WHERE nick = ? ORDER BY ts').bind(p.nick).all()).results.map(r => { const a = ACH.find(x => x[0] === r.id); return a ? { id: r.id, em: a[1], name: a[2], got: r.ts } : null; }).filter(Boolean);
      cd.emblems = (await winsOf(env.DB, p.nick)).filter(w => w.xbadge).map(w => ({ id: w.xbadge, name: w.xname || w.title }));
      return json(cd);
    }
    return json({ ok: true, service: 'theweb-season', time: Date.now() });
  }
  if (req.method === 'POST') {
    let b; try { b = JSON.parse(await req.text()); } catch (e) { return json({ ok: false, msg: 'Bad JSON' }, 400); }
    const a = String(b.api || '');
    const H = { login: hLogin, me: hMe, checkin: hCheckin, register: hRegister, savegames: hSaveGames, badge: hBadge, admin: hAdmin }[a];
    if (!H) return json({ ok: false, msg: 'Άγνωστο api' }, 400);
    return json(await H(env, b));
  }
  return json({ ok: false }, 405);
}

export default {
  async fetch(req, env) {
    try { return await handle(req, env); }
    catch (e) { console.error(e && e.stack || e); return json({ ok: false, error: String(e && e.message || e), msg: 'Σφάλμα server. Δοκίμασε ξανά.' }, 500); }
  },
  async scheduled(event, env, ctx) { ctx.waitUntil(scheduled(env)); }
};
