-- THE WEB Ευόσμου · Season Pass · D1 schema
-- Εφαρμογή: npx wrangler d1 execute theweb-season --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS players (
  nick        TEXT PRIMARY KEY,               -- όπως το έγραψε ο παίκτης
  nick_lc     TEXT NOT NULL UNIQUE,           -- πεζά, για αναζήτηση
  pin_salt    TEXT NOT NULL,
  pin_hash    TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending', -- pending | approved | banned
  riot        TEXT DEFAULT '',
  steam       TEXT DEFAULT '',
  pubg        TEXT DEFAULT '',
  dota        TEXT DEFAULT '',                -- Dota 2: Friend ID ή link Steam προφίλ
  ref         TEXT DEFAULT '',                -- ποιος τον έφερε
  ref_paid    INTEGER NOT NULL DEFAULT 0,     -- δόθηκε το A_FRIEND στον ref
  badge       TEXT DEFAULT '',
  fullname    TEXT DEFAULT '',                -- ονοματεπώνυμο, μόνο για τον πάγκο (όχι δημόσιο)                -- σήμα παίκτη (emoji ή px-...), κενό = αρχικά
  games_open  INTEGER NOT NULL DEFAULT 0,     -- ο πάγκος ξεκλείδωσε αλλαγή λογαριασμών
  streak      INTEGER NOT NULL DEFAULT 0,     -- εβδομάδες στη σειρά με επίσκεψη
  streak_best INTEGER NOT NULL DEFAULT 0,
  last_week   TEXT DEFAULT '',                -- Δευτέρα (YYYY-MM-DD) τελευταίας επίσκεψης
  last_day    TEXT DEFAULT '',                -- YYYY-MM-DD τελευταίου check-in
  fails       INTEGER NOT NULL DEFAULT 0,     -- λάθος PIN στη σειρά
  locked_until INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS players_status ON players(status);

CREATE TABLE IF NOT EXISTS sessions (
  tok        TEXT PRIMARY KEY,
  nick       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_nick ON sessions(nick);

-- Κάθε κίνηση XP (επίσκεψη, challenge, bounty, τουρνουά, χειροκίνητο)
CREATE TABLE IF NOT EXISTS events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  nick       TEXT NOT NULL,
  ts         INTEGER NOT NULL,
  month      TEXT NOT NULL,                   -- YYYY-MM (ώρα Αθήνας)
  week       TEXT NOT NULL,                   -- Δευτέρα YYYY-MM-DD
  day        TEXT NOT NULL,                   -- YYYY-MM-DD
  kind       TEXT NOT NULL,                   -- visit | challenge | bounty | friend | tournament | manual
  ref_id     TEXT DEFAULT '',                 -- id challenge
  pts        INTEGER NOT NULL DEFAULT 0,
  em         TEXT DEFAULT '',
  txt        TEXT DEFAULT '',
  goal       INTEGER NOT NULL DEFAULT 0       -- μετράει στο community goal
);
CREATE INDEX IF NOT EXISTS events_nick_week ON events(nick, week);
CREATE INDEX IF NOT EXISTS events_nick_month ON events(nick, month);

-- Συγκεντρωτικά (για να μένουμε άνετα στο δωρεάν όριο αναγνώσεων)
CREATE TABLE IF NOT EXISTS xp_month (
  nick TEXT NOT NULL, month TEXT NOT NULL,
  xp INTEGER NOT NULL DEFAULT 0, completions INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (nick, month)
);
CREATE INDEX IF NOT EXISTS xp_month_m ON xp_month(month, xp DESC);
CREATE TABLE IF NOT EXISTS xp_week (
  nick TEXT NOT NULL, week TEXT NOT NULL, xp INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (nick, week)
);
CREATE INDEX IF NOT EXISTS xp_week_w ON xp_week(week, xp DESC);
CREATE TABLE IF NOT EXISTS totals (
  nick TEXT PRIMARY KEY, completions INTEGER NOT NULL DEFAULT 0
);

-- Δώρα που παρέδωσε ο πάγκος (TIER_n ανά μήνα)
CREATE TABLE IF NOT EXISTS claims (
  nick TEXT NOT NULL, month TEXT NOT NULL, code TEXT NOT NULL, ts INTEGER NOT NULL,
  PRIMARY KEY (nick, month, code)
);

CREATE TABLE IF NOT EXISTS tiers (
  n INTEGER PRIMARY KEY, pts INTEGER NOT NULL, emoji TEXT NOT NULL, reward TEXT NOT NULL
);

-- kind: weekly (ισχύει από week_from έως week_to), always, bounty (pool ημέρας)
CREATE TABLE IF NOT EXISTS challenges (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, descr TEXT DEFAULT '',
  emoji TEXT DEFAULT '🎯', cat TEXT DEFAULT 'Skill', pts INTEGER NOT NULL DEFAULT 0,
  auto INTEGER NOT NULL DEFAULT 0, api TEXT DEFAULT '',
  week_from TEXT DEFAULT '', week_to TEXT DEFAULT '',  -- YYYY-MM-DD (Δευτέρες), κενό = πάντα
  goal INTEGER NOT NULL DEFAULT 1,                     -- μετράει στο community goal
  rule TEXT DEFAULT '',                                -- κανόνας: "ANY WIN 3", "CHECKIN 6-15", "STREAK 5" (βλ. worker.js)
  slot INTEGER NOT NULL DEFAULT 0,                     -- weekly: Εβδ. 1..5 του μήνα (κυκλικά)
  lim INTEGER NOT NULL DEFAULT 1,                      -- όριο (0 = χωρίς όριο)
  per TEXT NOT NULL DEFAULT 'ΕΒΔΟΜΑΔΑ',                -- ΗΜΕΡΑ / ΕΒΔΟΜΑΔΑ / ΣΕΖΟΝ (μήνας)
  visits INTEGER NOT NULL DEFAULT 0                    -- check-in Ν διαφορετικές μέρες την εβδομάδα
);
-- Τα challenges του Sheet τα γράφει μόνος του ο Worker στην πρώτη εκκίνηση (SEED_CH στο worker.js)

CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, target INTEGER NOT NULL,
  reward TEXT NOT NULL, from_ts INTEGER NOT NULL, to_ts INTEGER NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0,
  hours INTEGER NOT NULL DEFAULT 0, xbadge TEXT NOT NULL DEFAULT '', xname TEXT NOT NULL DEFAULT ''
);
-- Πιασμένα goals με έπαθλο (αντίγραφο, για να μη χαθούν όταν μπει το επόμενο goal)
CREATE TABLE IF NOT EXISTS goal_wins (
  gkey TEXT PRIMARY KEY, title TEXT NOT NULL, hours INTEGER NOT NULL DEFAULT 0, xbadge TEXT NOT NULL DEFAULT '', xname TEXT NOT NULL DEFAULT '',
  from_ts INTEGER NOT NULL, to_ts INTEGER NOT NULL, ts INTEGER NOT NULL
);

-- Κλειδιά των PC (το k στο ?pc&k=...)
CREATE TABLE IF NOT EXISTS pcs (
  k TEXT PRIMARY KEY, name TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS hof (
  month TEXT PRIMARY KEY, season TEXT NOT NULL,
  p1 TEXT, x1 INTEGER, p2 TEXT, x2 INTEGER, p3 TEXT, x3 INTEGER
);

-- Στατιστικά παιχνιδιών (γεμίζουν από τον αυτόματο έλεγχο)
CREATE TABLE IF NOT EXISTS game_stats (
  nick TEXT NOT NULL, month TEXT NOT NULL, g TEXT NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0, kills INTEGER NOT NULL DEFAULT 0, matches INTEGER NOT NULL DEFAULT 0,
  top4 INTEGER NOT NULL DEFAULT 0,               -- μόνο TFT
  PRIMARY KEY (nick, month, g)
);

-- Μετρήσεις από τα API των παιχνιδιών, μία γραμμή ανά μέρα/παίκτη/παιχνίδι
CREATE TABLE IF NOT EXISTS api_rows (
  day TEXT NOT NULL, nick TEXT NOT NULL, g TEXT NOT NULL, from_ts INTEGER NOT NULL DEFAULT 0,
  matches INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, kills INTEGER NOT NULL DEFAULT 0, top4 INTEGER NOT NULL DEFAULT 0,
  base TEXT DEFAULT '{}', seen TEXT DEFAULT '[]', checked INTEGER NOT NULL DEFAULT 0, err TEXT DEFAULT '',
  PRIMARY KEY (day, nick, g)
);
CREATE TABLE IF NOT EXISTS idcache (k TEXT PRIMARY KEY, v TEXT);

-- Επιτεύγματα (μόνιμα). Τον φτιάχνει και μόνος του ο Worker (ensureAch, κλειδί ach_v)
CREATE TABLE IF NOT EXISTS achievements (
  nick TEXT NOT NULL, id TEXT NOT NULL, ts INTEGER NOT NULL,
  PRIMARY KEY (nick, id)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY, value TEXT
);
-- season_start: ms timestamp έναρξης (1/1/2027 00:00 Αθήνα = 1798754400000)
INSERT OR IGNORE INTO settings(key, value) VALUES ('season_start', '1798754400000');
INSERT OR IGNORE INTO settings(key, value) VALUES ('visit_pts', '100');
INSERT OR IGNORE INTO settings(key, value) VALUES ('friend_pts', '200');
INSERT OR IGNORE INTO settings(key, value) VALUES ('discord', '');
