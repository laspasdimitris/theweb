// THE WEB Ευόσμου · Season Pass · Cloudflare Worker + D1
// Ίδιο API με το Apps Script: GET ?api=public|players|player|tv και POST {api: login|checkin|me|savegames|register|badge|admin}
// Το frontend δεν αλλάζει: αρκεί στο config.js το SEASON_API να δείχνει στο URL του Worker.

import ADMIN_HTML from './admin.html';

const TZ = 'Europe/Athens';
const CODE_WINDOW = 3 * 60 * 1000;        // κάθε πόσο αλλάζει ο κωδικός του PC
const SESSION_DAYS = 180;
const PUB_TTL = 20 * 1000;                 // cache δημόσιων δεδομένων ανά isolate
const LB_LIMIT = 50;
const GAME_NAMES = { LOL: 'League of Legends', CS2: 'Counter-Strike 2', PUBG: 'PUBG' };
const M_NOM = ['Ιανουάριος', 'Φεβρουάριος', 'Μάρτιος', 'Απρίλιος', 'Μάιος', 'Ιούνιος', 'Ιούλιος', 'Αύγουστος', 'Σεπτέμβριος', 'Οκτώβριος', 'Νοέμβριος', 'Δεκέμβριος'];
const M_ACC = ['Ιανουάριο', 'Φεβρουάριο', 'Μάρτιο', 'Απρίλιο', 'Μάιο', 'Ιούνιο', 'Ιούλιο', 'Αύγουστο', 'Σεπτέμβριο', 'Οκτώβριο', 'Νοέμβριο', 'Δεκέμβριο'];

// Σήματα που μπορεί να διαλέξει ο παίκτης: ίδια whitelist με το site (backend/badge-backend.md)
export const BADGES = ['🎮', '🕹️', '👾', '🤖', '👽', '👻', '💀', '🧟', '🥷', '🧙', '🐉', '🦊', '🐺', '🦁', '🐼', '🦈',
  '⚔️', '🛡️', '🎯', '💣', '🍗', '🪂', '🔫', '🏹', '🔥', '⚡', '💎', '👑', '🚀', '🏆', '😎', '🤡',
  'px-sword', 'px-heart', 'px-skull', 'px-potion', 'px-slime', 'px-chest', 'px-shield', 'px-aim',
  'px-crown', 'px-pad', 'px-helm', 'px-bolt'];

/* ---------------- χρόνος (ώρα Αθήνας) ---------------- */
const FMT = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short' });
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const pad = n => String(n).padStart(2, '0');
function parts(ts) {
  const o = {};
  for (const p of FMT.formatToParts(new Date(ts))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second, wd: WD.indexOf(o.weekday) };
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
function effStreak(p, c) { return p.last_week === c.week || p.last_week === c.prevWeek ? p.streak : 0; }

async function settingsMap(db) {
  const r = await db.prepare('SELECT key, value FROM settings').all();
  const o = {}; for (const x of r.results) o[x.key] = x.value; return o;
}
async function getTiers(db) { return (await db.prepare('SELECT n, pts, emoji, reward FROM tiers ORDER BY n').all()).results; }

/* ---------------- κωδικοί PC ---------------- */
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
async function pcCode(secret, k, win) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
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

/* ---------------- δημόσια δεδομένα ---------------- */
let PUB = { t: 0, d: null };
const bust = () => { PUB = { t: 0, d: null }; };

function chOut(x) { return { id: x.id, title: x.title, desc: x.descr, emoji: x.emoji, cat: x.cat, pts: x.pts, auto: !!x.auto, api: x.api || '' }; }

async function ensureHof(db, c, S) {
  // Κλείνει τον προηγούμενο μήνα στο Hall of Fame, αν δεν έχει κλείσει ήδη
  if (c.now < Number(S.season_start || 0)) return;
  if (c.monthStart <= Number(S.season_start || 0)) return; // πρώτος μήνας σεζόν: δεν υπάρχει προηγούμενος
  const have = await db.prepare('SELECT month FROM hof WHERE month = ?').bind(c.prevMonth).first();
  if (have) return;
  const top = (await db.prepare("SELECT x.nick, x.xp FROM xp_month x JOIN players p ON p.nick = x.nick WHERE x.month = ? AND x.xp > 0 AND p.status = 'approved' ORDER BY x.xp DESC, x.nick LIMIT 3").bind(c.prevMonth).all()).results;
  const g = i => top[i] ? [top[i].nick, top[i].xp] : [null, null];
  await db.prepare('INSERT OR IGNORE INTO hof (month, season, p1, x1, p2, x2, p3, x3) VALUES (?,?,?,?,?,?,?,?)')
    .bind(c.prevMonth, monthName(c.prevMonth), ...g(0), ...g(1), ...g(2)).run();
}

async function buildPublic(env) {
  const db = env.DB, c = clock(Date.now());
  const S = await settingsMap(db);
  await ensureHof(db, c, S);
  const start = Number(S.season_start || 0), pre = c.now < start;
  const [tiersR, monthR, weekR, powR, chR, goalR, feedR, hofR, avR, totR] = await db.batch([
    db.prepare('SELECT n, pts, emoji, reward FROM tiers ORDER BY n'),
    db.prepare("SELECT x.nick, x.xp, x.completions, p.streak, p.last_week FROM xp_month x JOIN players p ON p.nick = x.nick WHERE x.month = ? AND x.xp > 0 AND p.status = 'approved' ORDER BY x.xp DESC, x.nick").bind(c.month),
    db.prepare('SELECT nick, xp FROM xp_week WHERE week = ?').bind(c.week),
    db.prepare("SELECT w.nick, w.xp FROM xp_week w JOIN players p ON p.nick = w.nick WHERE w.week = ? AND w.xp > 0 AND p.status = 'approved' ORDER BY w.xp DESC LIMIT 1").bind(c.prevWeek),
    db.prepare("SELECT * FROM challenges WHERE kind = 'always' OR kind = 'bounty' OR (kind = 'weekly' AND (week_from = '' OR week_from <= ?) AND (week_to = '' OR week_to >= ?)) ORDER BY kind, id").bind(c.week, c.week),
    db.prepare('SELECT * FROM goals ORDER BY (CASE WHEN from_ts <= ?1 AND to_ts >= ?1 THEN 0 WHEN from_ts > ?1 THEN 1 ELSE 2 END), ABS(from_ts - ?1) LIMIT 1').bind(c.now),
    db.prepare('SELECT nick, em, txt, pts, ts, kind FROM events ORDER BY id DESC LIMIT 10'),
    db.prepare('SELECT * FROM hof ORDER BY month DESC LIMIT 24'),
    db.prepare("SELECT nick, badge FROM players WHERE badge != '' AND status = 'approved'"),
    db.prepare("SELECT COUNT(*) AS n FROM players WHERE status = 'approved'")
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

  const chs = chR.results;
  const pool = chs.filter(x => x.kind === 'bounty');
  const bounty = pool.length ? chOut(pool[hashStr(c.day) % pool.length]) : null;
  const g = goalR.results[0];
  const goal = g ? { title: g.title, target: g.target, progress: g.progress, reward: g.reward, from: g.from_ts, to: g.to_ts, pct: Math.min(100, Math.round(g.progress / Math.max(1, g.target) * 100)), status: c.now < g.from_ts ? 'pre' : c.now > g.to_ts ? 'ended' : 'active' } : null;

  const hof = hofR.results.filter(h => h.p1);
  const last = hofR.results.find(h => h.month === c.prevMonth);
  const crowns = {};
  if (last) { if (last.p1) crowns[last.p1] = 1; if (last.p2) crowns[last.p2] = 2; if (last.p3) crowns[last.p3] = 3; }
  const badges = {}; for (const r of avR.results) badges[r.nick] = r.badge;
  const pw = powR.results[0];
  for (const r of lb) r.badge = badges[r.nick] || '';

  return {
    season: { name: monthName(pre ? ymd(start + 12 * 36e5).slice(0, 7) : c.month), status: pre ? 'pre' : 'live', start, end: pre ? start : c.monthEnd, weekEnd: c.nextWeekTs },
    tiers, lb, total: totR.results[0].n, completions,
    goal, pow: pw ? { nick: pw.nick, xp: pw.xp } : null,
    bounty,
    weekly: chs.filter(x => x.kind === 'weekly').map(chOut),
    always: chs.filter(x => x.kind === 'always').map(chOut),
    feed: feedR.results.map(e => ({ nick: e.nick, em: e.em || '🎮', txt: e.txt, pts: e.pts, t: e.ts })),
    hof: hof.map(h => ({ season: h.season, p1: h.p1, x1: h.x1, p2: h.p2, x2: h.x2, p3: h.p3, x3: h.x3 })),
    crowns, crownsFrom: last && last.p1 ? M_ACC[+last.month.slice(5, 7) - 1] : '',
    discord: S.discord || '',
    badges
  };
}
async function publicData(env) {
  if (PUB.d && Date.now() - PUB.t < PUB_TTL) return PUB.d;
  const d = await buildPublic(env);
  PUB = { t: Date.now(), d };
  return d;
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
    db.prepare('SELECT g, month, wins, kills, matches FROM game_stats WHERE nick = ?').bind(p.nick)
  ]);
  const linked = { riot: p.riot || '', steam: p.steam || '', pubg: p.pubg || '' };
  const want = [linked.riot && 'LOL', linked.steam && 'CS2', linked.pubg && 'PUBG'].filter(Boolean);
  const games = want.map(g => {
    const rows = gsR.results.filter(r => r.g === g), z = () => ({ wins: 0, kills: 0, matches: 0 });
    const m = z(), a = z();
    for (const r of rows) { for (const k of ['wins', 'kills', 'matches']) { a[k] += r[k]; if (r.month === c.month) m[k] += r[k]; } }
    return { g, name: GAME_NAMES[g], m, a };
  });
  const comp = cd._completions; delete cd._completions;
  return { card: cd, challenges: { m: comp, a: (totR.results[0] || { completions: 0 }).completions }, streak: { now: cd.streak, best: p.streak_best }, games, linked, gamesOpen: !!p.games_open };
}

async function hCheckin(env, b) {
  const db = env.DB;
  if (!b.tok || typeof b.tok !== 'string') return { ok: false, login: true, msg: 'Κάνε login με το PIN σου.' };
  const p = await playerByTok(db, b.tok);
  if (!p) return { ok: false, login: true, msg: 'Κάνε ξανά login με το PIN σου.' };
  if (!env.CODE_SECRET) return { ok: false, msg: 'Λείπει το CODE_SECRET στον server.' };
  const code = String(b.code || '').trim().toUpperCase();
  const win = Math.floor(Date.now() / CODE_WINDOW);
  const pcs = (await db.prepare('SELECT k FROM pcs').all()).results;
  let pc = null;
  for (const x of pcs) {
    if (code === await pcCode(env.CODE_SECRET, x.k, win) || code === await pcCode(env.CODE_SECRET, x.k, win - 1)) { pc = x; break; }
  }
  if (!pc) return { ok: false, msg: 'Ο κωδικός έληξε ή είναι λάθος. Σκάναρε ξανά το QR στο PC.' };
  const c = clock(Date.now());
  if (p.last_day === c.day) {
    const xm = await db.prepare('SELECT xp FROM xp_month WHERE nick = ? AND month = ?').bind(p.nick, c.month).first();
    return { ok: true, already: true, msg: 'Έχεις ήδη κάνει check-in σήμερα. Καλό παιχνίδι!', xp: xm ? xm.xp : 0 };
  }
  const S = await settingsMap(db);
  const vp = Number(S.visit_pts || 100), fp = Number(S.friend_pts || 0);
  const streak = p.last_week === c.week ? p.streak : p.last_week === c.prevWeek ? p.streak + 1 : 1;
  const st = awardStmts(db, c, p.nick, 'visit', vp, { em: '🎮', txt: 'έκανε check-in', ref_id: '' });
  st.push(db.prepare('UPDATE players SET last_day = ?, last_week = ?, streak = ?, streak_best = MAX(streak_best, ?) WHERE nick = ?').bind(c.day, c.week, streak, streak, p.nick));
  // A_FRIEND: ο φίλος που τον έφερε παίρνει πόντους στο πρώτο check-in (υπόθεση, βλ. ODIGOS.md)
  if (p.ref && !p.ref_paid && fp > 0) {
    const r = await playerByNick(db, p.ref);
    if (r && r.status === 'approved') {
      st.push(...awardStmts(db, c, r.nick, 'friend', fp, { em: '🤝', txt: 'έφερε τον ' + p.nick, ref_id: 'A_FRIEND' }));
      st.push(db.prepare('UPDATE players SET ref_paid = 1 WHERE nick = ?').bind(p.nick));
    }
  }
  const extra = await checkinChallenges(db, c, p, streak, st);
  await db.batch(st);
  bust();
  const xm = await db.prepare('SELECT xp FROM xp_month WHERE nick = ? AND month = ?').bind(p.nick, c.month).first();
  return { ok: true, msg: '+' + vp + ' XP για την επίσκεψη.' + extra.map(x => ' ' + x.emoji + ' ' + x.title + ' +' + x.pts + '!').join('') + ' Καλό παιχνίδι!', xp: xm ? xm.xp : vp };
}

/* ---------------- challenges που κρίνονται από το check-in ---------------- */
// Κανόνας από τη στήλη rule (JSON) ή, αν λείπει, από την περιγραφή του challenge:
//   {"type":"checkin_before","hour":15}  «Κάνε check-in πριν τις 15:00»
//   {"type":"checkin_days","n":3}        «Κάνε check-in 3 διαφορετικές μέρες» (μία φορά την εβδομάδα)
//   {"type":"streak","n":5}              «5 εβδομάδες στη σειρά» (μία φορά τον μήνα)
function ruleOf(x) {
  if (x.rule) { try { return JSON.parse(x.rule); } catch (e) { return null; } }
  const d = String(x.descr || '') + ' ' + String(x.title || ''), api = String(x.api || '').toLowerCase();
  let m;
  if (api === 'streak' && (m = d.match(/(\d+)\s*εβδομάδ/))) return { type: 'streak', n: +m[1] };
  if ((m = d.match(/πριν\s+τις\s+(\d{1,2})[:.]00/i))) return { type: 'checkin_before', hour: +m[1] };
  if ((m = d.match(/check-in\s+(\d+)\s+διαφορετικ/i))) return { type: 'checkin_days', n: +m[1] };
  return null;
}
async function checkinChallenges(db, c, p, streak, st) {
  const [chR, evR, dayR] = await db.batch([
    db.prepare("SELECT * FROM challenges WHERE kind = 'always' OR (kind = 'weekly' AND (week_from = '' OR week_from <= ?) AND (week_to = '' OR week_to >= ?))").bind(c.week, c.week),
    db.prepare("SELECT ref_id, week, month FROM events WHERE nick = ? AND (week = ? OR month = ?) AND ref_id != ''").bind(p.nick, c.week, c.month),
    db.prepare("SELECT COUNT(DISTINCT day) AS n FROM events WHERE nick = ? AND week = ? AND kind = 'visit' AND day != ?").bind(p.nick, c.week, c.day)
  ]);
  const days = dayR.results[0].n + 1, out = [];
  for (const x of chR.results) {
    const r = ruleOf(x); if (!r) continue;
    const perMonth = r.type === 'streak';
    if (evR.results.some(e => e.ref_id === x.id && (perMonth ? e.month === c.month : e.week === c.week))) continue;
    const hit = r.type === 'checkin_before' ? c.p.h < r.hour : r.type === 'checkin_days' ? days >= r.n : r.type === 'streak' ? streak >= r.n : false;
    if (!hit) continue;
    // Τα challenges μαγαζιού/streak δεν μετράνε στο community goal
    st.push(...awardStmts(db, c, p.nick, 'challenge', x.pts, { em: x.emoji, txt: 'ολοκλήρωσε «' + x.title + '»', ref_id: x.id, goal: false }));
    out.push(x);
  }
  return out;
}

async function hRegister(env, b) {
  const db = env.DB;
  if (b.hp) return { ok: true, nick: clean(b.nick, 20) }; // honeypot: bot
  const nick = clean(b.nick, 20), pin = String(b.pin || '');
  if (!/^[\p{L}\p{N}._\- ]{3,20}$/u.test(nick)) return { ok: false, msg: 'Το nickname θέλει 3-20 γράμματα/αριθμούς.' };
  if (!/^\d{4}$/.test(pin)) return { ok: false, msg: 'Το PIN θέλει ακριβώς 4 ψηφία.' };
  if (await playerByNick(db, nick)) return { ok: false, msg: 'Αυτό το nickname υπάρχει ήδη. Διάλεξε άλλο.' };
  let ref = '';
  if (b.ref) { const r = await playerByNick(db, b.ref); if (!r || r.status !== 'approved') return { ok: false, msg: 'Δεν βρέθηκε ο φίλος σου στη λίστα.' }; ref = r.nick; }
  const salt = randHex(8);
  await db.prepare('INSERT INTO players (nick, nick_lc, pin_salt, pin_hash, status, riot, steam, pubg, ref, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(nick, nick.toLowerCase(), salt, await pinHash(salt, pin), 'pending', clean(b.riot, 30), clean(b.steam, 120), clean(b.pubg, 40), ref, Date.now()).run();
  return { ok: true, nick };
}

async function hSaveGames(env, b) {
  const db = env.DB, p = await playerByTok(db, b.tok);
  if (!p) return { ok: false, login: true, msg: 'Κάνε ξανά login.' };
  if (!p.games_open) return { ok: false, msg: 'Ζήτα από τον πάγκο να ξεκλειδώσει την αλλαγή.' };
  const linked = { riot: clean(b.riot, 30), steam: clean(b.steam, 120), pubg: clean(b.pubg, 40) };
  await db.prepare('UPDATE players SET riot = ?, steam = ?, pubg = ?, games_open = 0 WHERE nick = ?').bind(linked.riot, linked.steam, linked.pubg, p.nick).run();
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

/* ---------------- admin (πάγκος) ---------------- */
// Δύο επίπεδα: ιδιοκτήτης (ADMIN_KEY, όλα) και προσωπικό (κωδικός από τις Ρυθμίσεις: μόνο εγκρίσεις και δώρα)
const STAFF_OPS = ['list', 'approve', 'reject', 'claim', 'unclaim'];
async function adminRole(env, key) {
  if (!key || typeof key !== 'string') return null;
  if (env.ADMIN_KEY && key === env.ADMIN_KEY) return 'owner';
  const r = await env.DB.prepare("SELECT value FROM settings WHERE key = 'staff_key_hash'").first();
  return r && r.value && r.value === await sha256('staff:' + key) ? 'staff' : null;
}
async function hAdmin(env, b) {
  const role = await adminRole(env, b.key);
  if (!role) return { ok: false, msg: 'Λάθος κωδικός.' };
  if (role !== 'owner' && STAFF_OPS.indexOf(b.op) < 0) return { ok: false, msg: 'Μόνο ο υπεύθυνος μπορεί να το κάνει αυτό.' };
  const db = env.DB, c = clock(Date.now()), op = b.op;
  const P = async () => { const p = await playerByNick(db, b.nick); if (!p) throw new Error('Δεν βρέθηκε ο ' + b.nick); return p; };
  const done = (o) => { bust(); return Object.assign({ ok: true }, o || {}); };

  if (op === 'list') {
    const [pl, xm, cl, tiers, chs, goals, pcs, S] = await db.batch([
      db.prepare('SELECT nick, status, riot, steam, pubg, ref, badge, games_open, streak, last_day, created_at FROM players ORDER BY status DESC, nick_lc'),
      db.prepare('SELECT nick, xp FROM xp_month WHERE month = ?').bind(c.month),
      db.prepare('SELECT nick, code FROM claims WHERE month = ?').bind(c.month),
      db.prepare('SELECT * FROM tiers ORDER BY n'),
      db.prepare('SELECT * FROM challenges ORDER BY kind, id'),
      db.prepare('SELECT * FROM goals ORDER BY from_ts'),
      db.prepare('SELECT * FROM pcs ORDER BY k'),
      db.prepare('SELECT * FROM settings')
    ]);
    const x = {}; for (const r of xm.results) x[r.nick] = r.xp;
    const cls = {}; for (const r of cl.results) (cls[r.nick] = cls[r.nick] || []).push(r.code);
    const players = pl.results.map(p => Object.assign(p, { xp: x[p.nick] || 0, tier: tierOf(tiers.results, x[p.nick] || 0), claimed: cls[p.nick] || [] }));
    const settings = {}; for (const r of S.results) if (r.key !== 'staff_key_hash') settings[r.key] = r.value;
    const hasStaff = S.results.some(r => r.key === 'staff_key_hash' && r.value);
    if (role !== 'owner') return { ok: true, role, month: monthName(c.month), players, tiers: tiers.results };
    return { ok: true, role, month: monthName(c.month), players, tiers: tiers.results, challenges: chs.results, goals: goals.results, pcs: pcs.results, settings, hasStaff };
  }
  if (op === 'approve') { const p = await P(); await db.prepare("UPDATE players SET status = 'approved' WHERE nick = ?").bind(p.nick).run(); return done(); }
  if (op === 'ban') { const p = await P(); await db.batch([db.prepare("UPDATE players SET status = 'banned' WHERE nick = ?").bind(p.nick), db.prepare('DELETE FROM sessions WHERE nick = ?').bind(p.nick)]); return done(); }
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
    return done();
  }
  if (op === 'claim') { const p = await P(); await db.prepare('INSERT OR IGNORE INTO claims (nick, month, code, ts) VALUES (?,?,?,?)').bind(p.nick, c.month, 'TIER_' + Number(b.n), c.now).run(); return done(); }
  if (op === 'unclaim') { const p = await P(); await db.prepare('DELETE FROM claims WHERE nick = ? AND month = ? AND code = ?').bind(p.nick, c.month, 'TIER_' + Number(b.n)).run(); return done(); }
  if (op === 'config') {
    const st = [];
    if (Array.isArray(b.tiers)) { st.push(db.prepare('DELETE FROM tiers')); for (const t of b.tiers) st.push(db.prepare('INSERT INTO tiers (n, pts, emoji, reward) VALUES (?,?,?,?)').bind(Number(t.n), Number(t.pts), String(t.emoji || '🎁'), String(t.reward || ''))); }
    if (Array.isArray(b.challenges)) {
      st.push(db.prepare('DELETE FROM challenges'));
      for (const x of b.challenges) st.push(db.prepare('INSERT INTO challenges (id, kind, title, descr, emoji, cat, pts, auto, api, week_from, week_to, goal, rule) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .bind(String(x.id), String(x.kind || 'weekly'), String(x.title || ''), String(x.desc || x.descr || ''), String(x.emoji || '🎯'), String(x.cat || 'Skill'), Number(x.pts || 0), x.auto ? 1 : 0, String(x.api || ''), String(x.week_from || ''), String(x.week_to || ''), x.goal === 0 || x.goal === false ? 0 : 1, typeof x.rule === 'string' ? x.rule : x.rule ? JSON.stringify(x.rule) : ''));
    }
    if (Array.isArray(b.goals)) { st.push(db.prepare('DELETE FROM goals')); for (const g of b.goals) st.push(db.prepare('INSERT INTO goals (title, target, reward, from_ts, to_ts, progress) VALUES (?,?,?,?,?,?)').bind(String(g.title), Number(g.target), String(g.reward || ''), Number(g.from_ts), Number(g.to_ts), Number(g.progress || 0))); }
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
  if (op === 'delpc') { await db.prepare('DELETE FROM pcs WHERE k = ?').bind(String(b.k || '')).run(); return done(); }
  if (op === 'newpc') {
    const k = randHex(6);
    await db.prepare('INSERT INTO pcs (k, name) VALUES (?,?)').bind(k, clean(b.name, 40)).run();
    return done({ k });
  }
  if (op === 'export') {
    const out = {};
    for (const t of ['players', 'events', 'claims', 'tiers', 'challenges', 'goals', 'pcs', 'hof', 'game_stats', 'settings']) out[t] = (await db.prepare('SELECT * FROM ' + t).all()).results;
    out.settings = out.settings.filter(r => r.key !== 'staff_key_hash');
    for (const p of out.players) { delete p.pin_hash; delete p.pin_salt; }
    return { ok: true, at: c.now, data: out };
  }
  return { ok: false, msg: 'Άγνωστη εντολή.' };
}

/* ---------------- αυτόματα challenges (cron) ---------------- */
// TODO: μεταφορά από το Apps Script. Οι κανόνες (ποιο ματς μετράει, πόσα kills, ποιο API key)
// βρίσκονται στον κώδικα του Apps Script που δεν είναι στο repo. Μέχρι τότε ο cron κλείνει μόνο το Hall of Fame.
async function autoChallenges(env, c) { /* βλ. ODIGOS.md, ενότητα «Τι λείπει» */ }

async function scheduled(env) {
  const c = clock(Date.now());
  const S = await settingsMap(env.DB);
  await ensureHof(env.DB, c, S);
  await autoChallenges(env, c);
}

/* ---------------- router ---------------- */
async function handle(req, env) {
  const url = new URL(req.url);
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method === 'GET' && url.pathname.replace(/\/$/, '') === '/admin') return new Response(ADMIN_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (req.method === 'GET') {
    const q = url.searchParams, a = String(q.get('api') || '').toLowerCase();
    if (a === 'public') return json(await publicData(env));
    if (a === 'players') return json({ players: (await env.DB.prepare("SELECT nick FROM players WHERE status = 'approved' ORDER BY nick_lc").all()).results.map(r => r.nick) });
    if (a === 'tv') return json(await hTv(env, q.get('k')));
    if (a === 'checkin') return json({ ok: false, error: 'Το check-in γίνεται μόνο μέσα από το site με login (PIN).' });
    if (a === 'player') {
      const p = await playerByNick(env.DB, q.get('nick'));
      if (!p || p.status !== 'approved') return json({ notFound: true });
      const cd = await card(env.DB, p, clock(Date.now())); delete cd._completions; delete cd.claimed;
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
