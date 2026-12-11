# Season Pass σε Cloudflare (δωρεάν): οδηγός

Το backend φεύγει από Google Apps Script + Sheet και πάει σε **Cloudflare Workers + D1** (βάση SQLite). Το site στο GitHub Pages μένει ίδιο: αλλάζει μόνο το URL στο `config.js`.

## Γιατί θα ανοίγει πιο γρήγορα

| | Apps Script + Sheet | Cloudflare Worker + D1 |
|---|---|---|
| Κάθε κλήση | εκκίνηση script (συχνά 1-3″), redirect σε googleusercontent, ανάγνωση Sheet | ο Worker είναι ήδη ζεστός στον κοντινό κόμβο, query σε κανονική βάση |
| Login | 2-5″ συνήθως | γύρω στα 0,1-0,3″ |
| Πολλοί μαζί (π.χ. τουρνουά) | κλειδώματα στο Sheet, όρια εκτελέσεων | χωρίς πρόβλημα στο μέγεθος του μαγαζιού |

Όρια δωρεάν πλάνου: 100.000 requests/μέρα στον Worker, και στη D1 5 εκ. γραμμές ανάγνωσης, 100.000 εγγραφές/μέρα, 5 GB. Το μαγαζί θα χρησιμοποιεί κάτω από 5% από αυτά. Τα δημόσια δεδομένα κρατιούνται 20″ στη μνήμη του Worker, ώστε η TV και τα κινητά να μη «τρώνε» αναγνώσεις.

## Τι είναι έτοιμο

- Όλα τα endpoints που καλεί το site: `public`, `players`, `player`, `tv` (GET) και `login`, `checkin`, `me`, `savegames`, `register`, `badge` (POST). Ίδιες απαντήσεις, άρα το `index.html` δουλεύει χωρίς αλλαγή.
- Check-in μόνο με token από login (το GET check-in απορρίπτεται). Κωδικοί PC που αλλάζουν κάθε 3 λεπτά.
- PIN αποθηκεύονται ως hash. 5 λάθος PIN = κλείδωμα 10 λεπτών.
- XP, tiers, streak ημερών (συνεχόμενες μέρες), ▲▼ θέσης, player of the week, live feed, community goal, κορώνες, Hall of Fame (κλείνει μόνο του την 1η του μήνα).
- Σήμα παίκτη: `POST {api:'badge'}`, `badge` σε κάθε γραμμή του `lb`, χάρτης `badges` στο public και `badge` στο `card`, όπως το περιγράφει το `backend/badge-backend.md` (το frontend είναι στο νήμα του leaderboard).
- **Σελίδα πάγκου** στο `<URL του Worker>/admin`: εγκρίσεις εγγραφών, παράδοση δώρων (TIER), +XP / τουρνουά, νέο PIN, ξεκλείδωμα λογαριασμών παιχνιδιών, αποκλεισμός, PC links, ρυθμίσεις (tiers, challenges, goal), backup.

## Challenges από τα παιχνίδια (μεταφέρθηκαν από το Apps Script)

- Όλη η λίστα challenges του Sheet (Εβδ. 1–5, πάντα, bounty pool) γράφεται μόνη της στη βάση στην πρώτη εκκίνηση. Αλλαγές: Πάγκος → Ρυθμίσεις → JSON.
- Κανόνες στο πεδίο `rule`, ίδια σύνταξη με τη στήλη «API» του Sheet: `ANY WIN 3`, `PUBG KILL 5`, `CHECKIN FRI,SAT 18-05`, `STREAK 7` (7 μέρες σερί). Το `visits` = check-in Ν διαφορετικές μέρες την εβδομάδα.
- Κάθε 15 λεπτά ο Worker ελέγχει LoL / TFT / PUBG / CS2 / Dota 2 για όσους έκαναν check-in και δίνει μόνος του τα challenges. Μετράνε μόνο ματς που ξεκινούν μετά το check-in και μέσα σε 10 ώρες από αυτό.
- Τα κλειδιά μπαίνουν στο Cloudflare: Workers → theweb-season → Settings → Variables and Secrets → Add → τύπος **Secret**, ονόματα `RIOT_KEY`, `STEAM_KEY`, `PUBG_KEY`. Όποιο λείπει, εκείνο το παιχνίδι δεν ελέγχεται. Το TFT χρησιμοποιεί το ίδιο `RIOT_KEY` με το LoL. Το Dota 2 (OpenDota) δεν θέλει κλειδί, αλλά ο παίκτης πρέπει να έχει ανοιχτό το «Expose Public Match Data» στο Dota 2.
- Κανόνες για TFT/Dota στο JSON των challenges: `TFT TOP4 2` (θέσεις 1-4), `TFT WIN 1` (1η θέση), `DOTA WIN 1`, `DOTA KILL 15`.
- Το Fortnite δεν μεταφέρθηκε (δεν κρατάμε Epic ID).

Υποθέσεις που έκανα και θέλουν επιβεβαίωση: η επίσκεψη δίνει 100 XP μία φορά τη μέρα· το «Έφερα φίλο» πληρώνεται στο πρώτο check-in του φίλου· το community goal μετράει **πλήθος** ολοκληρωμένων challenges παιχνιδιών, bounty και τουρνουά (όπως το τωρινό «200 challenges»).

Μόλις τραβήξεις τον κώδικα με clasp (οδηγός `apps-script/odigos-clasp.md` στα αρχεία του project), τα μεταφέρω.

---

## Βήμα 1: Λογαριασμός Cloudflare (5′)

1. https://dash.cloudflare.com/sign-up → email + κωδικός → επιβεβαίωση email. Δεν χρειάζεται κάρτα.
2. Αριστερά **Workers & Pages**. Αν ζητήσει subdomain (π.χ. `theweb-evosmou`), διάλεξε ένα. Το URL θα είναι `https://theweb-season.<subdomain>.workers.dev`.

## Βήμα 2: Εργαλεία στο Mac (5′)

1. Node.js: https://nodejs.org → «macOS Installer (.pkg)» → εγκατάσταση. Κλείσε και ξανάνοιξε το Terminal.
2. Στο Terminal, μία μία (χωρίς σχόλια, το zsh δεν τα δέχεται):

```bash
cd ~/Desktop
git clone https://github.com/laspasdimitris/theweb.git
cd theweb
git checkout claude/project-thread-vtdq1g
cd cloudflare
npm install
npx wrangler login
```

## Βήμα 3: Βάση δεδομένων (3′)

```bash
npx wrangler d1 create theweb-season
```

Η βάση `theweb-season` έχει ήδη φτιαχτεί και το id της είναι ήδη στο `wrangler.toml`. Αν φτιάξεις καινούργια, βάλε το νέο `database_id` στο `wrangler.toml`. Μετά, μέσα στον φάκελο `cloudflare`:

```bash
npm run db:init
```

## Βήμα 4: Μυστικά (2′)

Δύο κωδικοί που δεν μπαίνουν στο repo. Φτιάξε τυχαίους:

```bash
openssl rand -hex 16 | npx wrangler secret put CODE_SECRET
npx wrangler secret put ADMIN_KEY
```

Στο δεύτερο γράψε έναν κωδικό για τη σελίδα του πάγκου και πάτα Enter.

Κράτα τον `ADMIN_KEY` κάπου ασφαλές (π.χ. Passwords στο Mac). Αυτόν θα γράφει το προσωπικό στο `/admin`.

## Βήμα 5: Deploy (1′)

```bash
npm run deploy
```

Τυπώνει το URL, π.χ. `https://theweb-season.theweb-evosmou.workers.dev`. Έλεγχος στον browser:
- `<URL>/?api=public` → JSON με `"status":"pre"`
- `<URL>/admin` → σελίδα πάγκου, μπαίνεις με τον `ADMIN_KEY`

## Βήμα 6: Μεταφορά δεδομένων από το Sheet

Επειδή η σεζόν ξεκινά 1/1, μεταφέρονται μόνο **παίκτες, tiers, challenges, goal και PC**. Ιστορικό XP δεν υπάρχει ακόμα.

1. Στο Sheet, φύλλο παικτών → **File → Download → CSV** → αποθήκευσε ως `players.csv` μέσα στον φάκελο `cloudflare`. Χρειάζονται στήλες nickname και PIN· διαβάζονται και Riot, Steam, PUBG, Φίλος, Εγκρίθηκε (ελληνικές ή αγγλικές επικεφαλίδες).
2. Δημόσια δεδομένα από το τωρινό backend:
   ```bash
   curl -sL "$(grep -o "https://script[^']*" ../config.js)?api=public" > public.json
   ```
3. Τα κλειδιά των PC: φτιάξε `pcs.csv` με γραμμές `k,name` (το `k` είναι ό,τι ακολουθεί το `?pc&k=` στο link κάθε PC). Έτσι τα PC δεν θέλουν νέο link.
4. Μετατροπή και φόρτωση:
   ```bash
   node migrate/import.mjs --players players.csv --public public.json --pcs pcs.csv > migrate.sql
   npx wrangler d1 execute theweb-season --remote --file=migrate.sql
   ```
   Το script γράφει ποιες στήλες βρήκε και ποιοι παίκτες δεν έχουν σωστό PIN (σε αυτούς ο πάγκος κάνει «Νέο PIN»). PIN που το Sheet έκοψε σε 3 ψηφία (π.χ. 0123 → 123) διορθώνονται αυτόματα.
5. Στο `/admin` → **Ρυθμίσεις**: πρόσθεσε τα υπόλοιπα bounty (`"kind": "bounty"`) και έλεγξε tiers/goal.
6. Μην κρατήσεις τα `players.csv` / `migrate.sql` μετά: έχουν PIN. Σβήσ' τα.

## Βήμα 7: Δοκιμή χωρίς να αγγίξεις το live site

```bash
cd ..
cp config.js /tmp/config.backup.js
echo "window.SEASON_API = '<URL του Worker>/';" > config.js
python3 -m http.server 8000
```

Άνοιξε `http://localhost:8000`, `http://localhost:8000/?tv` και `http://localhost:8000/?pc&k=<κλειδί PC>`. Δοκίμασε εγγραφή → έγκριση στο `/admin` → login → check-in (σκάναρε το QR του PC από το κινητό, στο ίδιο Wi-Fi με `http://<IP του Mac>:8000`). Μετά: `cp /tmp/config.backup.js config.js`.

## Βήμα 8: Η αλλαγή (π.χ. 30/12 βράδυ, μαζί με το dry run)

1. Σταμάτα τις εγγραφές στο Sheet για 10′ και ξανατρέξε το Βήμα 6 για να πάρεις τους τελευταίους παίκτες.
2. Στο `config.js` του repo βάλε `window.SEASON_API = '<URL του Worker>/';` → commit → push στο `main`. Σε 1-2′ το GitHub Pages ανεβάζει τη νέα έκδοση.
3. Όλοι θα χρειαστεί να ξαναμπούν **μία φορά** με nickname + PIN (τα παλιά tokens δεν ισχύουν).
4. Στα PC: ανανέωση σελίδας (F5).

**Επιστροφή πίσω**: βάζεις ξανά το παλιό URL στο `config.js`. Το Sheet μένει ως είχε.

## Καθημερινά

- Εγκρίσεις, δώρα, τουρνουά: `<URL>/admin`.
- Backup: `/admin` → Backup, μία φορά την εβδομάδα.
- Logs/σφάλματα: Cloudflare dashboard → Workers & Pages → theweb-season → Logs.
