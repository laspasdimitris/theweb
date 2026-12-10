// Μεταφορά από το Google Sheet / Apps Script στο D1.
// Χρήση (στο Mac, μέσα στον φάκελο cloudflare):
//   node migrate/import.mjs --players players.csv [--public public.json] [--pcs pcs.csv] > migrate.sql
//   npx wrangler d1 execute theweb-season --remote --file=migrate.sql
//
// players.csv: export του φύλλου με τους παίκτες (File → Download → CSV). Η πρώτη γραμμή = επικεφαλίδες.
//   Αναγνωρίζονται (πεζά/κεφαλαία, ελληνικά ή αγγλικά): nick/nickname/όνομα, pin, riot, steam, pubg,
//   ref/φίλος/referral, status/κατάσταση/approved/εγκρίθηκε, badge.
// public.json: η απάντηση του <SEASON_API>?api=public (tiers, challenges, goal, discord).
// pcs.csv: στήλες k,name (τα κλειδιά από τα ?pc&k=... links των PC), για να μη χρειαστεί νέο link σε κάθε PC.
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (x.startsWith('--') ? a.concat([[x.slice(2), arr[i + 1]]]) : a), []));
const out = [];
const q = v => v == null || v === '' ? "''" : "'" + String(v).replace(/'/g, "''") + "'";
const log = m => process.stderr.write(m + '\n');

function csv(text) {
  const rows = []; let row = [], f = '', inq = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inq) { if (c === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (c === '"') inq = false; else f += c; }
    else if (c === '"') inq = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
const ALIAS = {
  nick: ['nick', 'nickname', 'όνομα', 'ονομα', 'παίκτης', 'παικτης', 'player'],
  pin: ['pin', 'κωδικός', 'κωδικος'],
  riot: ['riot', 'riot id', 'riotid', 'lol'],
  steam: ['steam', 'steam link', 'cs2'],
  pubg: ['pubg', 'pubg name'],
  ref: ['ref', 'referral', 'φίλος', 'φιλος', 'με έφερε', 'friend'],
  status: ['status', 'κατάσταση', 'κατασταση', 'approved', 'εγκρίθηκε', 'εγκριθηκε', 'έγκριση', 'εγκριση'],
  badge: ['badge', 'avatar', 'σήμα', 'σημα']
};
function mapHeader(h) {
  const m = {};
  h.forEach((x, i) => { const k = x.trim().toLowerCase(); for (const [key, al] of Object.entries(ALIAS)) if (m[key] == null && al.includes(k)) m[key] = i; });
  return m;
}
function approved(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (s === '') return null;
  return ['true', 'yes', 'ναι', '1', 'ok', '✓', '✅', 'approved', 'εγκρίθηκε', 'ενεργός', 'active'].includes(s);
}

if (args.players) {
  const rows = csv(readFileSync(args.players, 'utf8'));
  const m = mapHeader(rows[0]);
  log('Στήλες που βρέθηκαν: ' + JSON.stringify(Object.fromEntries(Object.entries(m).map(([k, i]) => [k, rows[0][i]]))));
  if (m.nick == null || m.pin == null) { log('ΣΦΑΛΜΑ: χρειάζονται τουλάχιστον στήλες nickname και pin.'); process.exit(1); }
  let n = 0, skipped = 0; const seen = new Set();
  for (const r of rows.slice(1)) {
    const nick = (r[m.nick] || '').trim(), pin = String(r[m.pin] || '').trim().padStart(4, '0');
    if (!nick) continue;
    if (seen.has(nick.toLowerCase())) { log('Διπλό nickname, παραλείπεται: ' + nick); skipped++; continue; }
    if (!/^\d{4}$/.test(pin)) { log('Χωρίς έγκυρο PIN (θα χρειαστεί «Νέο PIN» από τον πάγκο): ' + nick); }
    seen.add(nick.toLowerCase());
    const salt = randomBytes(8).toString('hex');
    const hash = createHash('sha256').update(salt + ':' + (/^\d{4}$/.test(pin) ? pin : randomBytes(8).toString('hex'))).digest('hex');
    const ap = m.status != null ? approved(r[m.status]) : true;
    const g = k => m[k] != null ? (r[m[k]] || '').trim() : '';
    out.push(`INSERT OR REPLACE INTO players (nick, nick_lc, pin_salt, pin_hash, status, riot, steam, pubg, ref, ref_paid, badge, created_at) VALUES (${q(nick)}, ${q(nick.toLowerCase())}, ${q(salt)}, ${q(hash)}, ${q(ap === false ? 'pending' : 'approved')}, ${q(g('riot'))}, ${q(g('steam'))}, ${q(g('pubg'))}, ${q(g('ref'))}, 0, ${q(g('badge'))}, ${Date.now()});`);
    n++;
  }
  log('Παίκτες: ' + n + (skipped ? ' (παραλείφθηκαν ' + skipped + ')' : ''));
}

if (args.public) {
  const d = JSON.parse(readFileSync(args.public, 'utf8'));
  if (Array.isArray(d.tiers) && d.tiers.length) {
    out.push('DELETE FROM tiers;');
    for (const t of d.tiers) out.push(`INSERT INTO tiers (n, pts, emoji, reward) VALUES (${Number(t.n)}, ${Number(t.pts)}, ${q(t.emoji)}, ${q(t.reward)});`);
    log('Tiers: ' + d.tiers.length);
  }
  const ch = [];
  for (const c of d.weekly || []) ch.push([c, 'weekly']);
  for (const c of d.always || []) ch.push([c, 'always']);
  if (d.bounty) ch.push([d.bounty, 'bounty']);
  if (ch.length) {
    out.push('DELETE FROM challenges;');
    for (const [c, kind] of ch) out.push(`INSERT OR REPLACE INTO challenges (id, kind, title, descr, emoji, cat, pts, auto, api, goal) VALUES (${q(c.id)}, ${q(kind)}, ${q(c.title)}, ${q(c.desc)}, ${q(c.emoji)}, ${q(c.cat)}, ${Number(c.pts || 0)}, ${c.auto || c.api ? 1 : 0}, ${q(c.api || '')}, ${kind === 'always' && /VISIT|HOUR|TIME/i.test(c.id) ? 0 : 1});`);
    log('Challenges: ' + ch.length + ' (το public δείχνει μόνο το σημερινό bounty: πρόσθεσε τα υπόλοιπα από τη σελίδα του πάγκου)');
    const fr = (d.always || []).find(c => c.id === 'A_FRIEND'), vi = (d.always || []).find(c => c.id === 'A_VISIT');
    if (fr) out.push(`INSERT OR REPLACE INTO settings (key, value) VALUES ('friend_pts', ${q(fr.pts)});`);
    if (vi) out.push(`INSERT OR REPLACE INTO settings (key, value) VALUES ('visit_pts', ${q(vi.pts)});`);
  }
  if (d.goal) {
    out.push('DELETE FROM goals;');
    out.push(`INSERT INTO goals (title, target, reward, from_ts, to_ts, progress) VALUES (${q(d.goal.title)}, ${Number(d.goal.target)}, ${q(d.goal.reward)}, ${Number(d.goal.from)}, ${Number(d.goal.to)}, ${Number(d.goal.progress || 0)});`);
    log('Community goal: ' + d.goal.title);
  }
  if (d.season && d.season.start) out.push(`INSERT OR REPLACE INTO settings (key, value) VALUES ('season_start', ${q(d.season.start)});`);
  if (d.discord) out.push(`INSERT OR REPLACE INTO settings (key, value) VALUES ('discord', ${q(d.discord)});`);
}

if (args.pcs) {
  const rows = csv(readFileSync(args.pcs, 'utf8'));
  const h = rows[0].map(x => x.trim().toLowerCase()), ki = h.indexOf('k'), ni = h.indexOf('name');
  for (const r of rows.slice(1)) if (r[ki]) out.push(`INSERT OR REPLACE INTO pcs (k, name) VALUES (${q(r[ki].trim())}, ${q(ni >= 0 ? r[ni] : '')});`);
  log('PC: ' + (rows.length - 1));
}

if (!out.length) { log('Τίποτα για εξαγωγή. Δες τα σχόλια στην αρχή του αρχείου.'); process.exit(1); }
console.log(out.join('\n'));
