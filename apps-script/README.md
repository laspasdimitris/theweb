# Apps Script backend (Season Pass)

Εδώ μένει ο κώδικας του Google Apps Script, το **παλιό** backend του site
(πάνω στο Google Sheet). Το νέο backend είναι στο `cloudflare/`. Κρατάμε εδώ
τον παλιό κώδικα ως backup και για αναφορά, γιατί μέχρι τώρα ζούσε μόνο μέσα στο Sheet.
Με το **clasp** (το επίσημο CLI της Google) τον τραβάμε τοπικά, τον κρατάμε
στο git και, όταν θέλουμε, τον ξανανεβάζουμε.

Δομή μετά το πρώτο clone:

```
apps-script/
  .clasp.json      ← δημιουργείται από το clasp clone (scriptId + rootDir)
  .claspignore     ← τι επιτρέπεται να ανέβει με clasp push
  src/
    appsscript.json
    Code.js  (+ ό,τι άλλα αρχεία έχει το project)
```

> Το clasp 3 κατεβάζει τα `.gs` ως `.js`. Είναι ο ίδιος κώδικας, και στο push
> ξαναγίνονται `.gs` στο Apps Script.

---

## Οδηγός: πρώτη φορά (macOS, ~10 λεπτά)

### 1. Node.js
Άνοιξε Terminal και έλεγξε:
```bash
node -v
```
Αν δεν βγάλει έκδοση (θέλουμε 20 ή νεότερη), κατέβασε το **LTS** από
https://nodejs.org και κάνε την εγκατάσταση. Ή με Homebrew: `brew install node`.

### 2. clasp
```bash
npm install -g @google/clasp
clasp --version
```
Αν βγει `EACCES`, τρέξε `sudo npm install -g @google/clasp`.

### 3. Άνοιξε το Apps Script API (μία φορά ανά λογαριασμό)
Πήγαινε στο https://script.google.com/home/usersettings και γύρνα το
**Google Apps Script API** σε **On**. Χωρίς αυτό το clasp βγάζει
`User has not enabled the Apps Script API`.

### 4. Σύνδεση με τον λογαριασμό Google που έχει το Sheet
```bash
clasp login
```
Ανοίγει browser, διαλέγεις τον λογαριασμό του καταστήματος, πατάς Allow.
Τα credentials σώζονται στο `~/.clasprc.json` (στο Mac σου, όχι στο repo).

### 5. Βρες το Script ID
1. Άνοιξε το Google Sheet του Season Pass.
2. **Επεκτάσεις → Apps Script**.
3. Στον editor, αριστερά το γρανάζι **Ρυθμίσεις έργου (Project Settings)**.
4. Αντέγραψε το **Αναγνωριστικό σεναρίου (Script ID)**: μια μακριά σειρά
   γραμμάτων/αριθμών. ΔΕΝ είναι το ίδιο με το deployment ID του `/exec` URL.

### 6. Κατέβασε το repo και τράβα τον κώδικα
```bash
cd ~/Documents
git clone https://github.com/laspasdimitris/theweb.git
cd theweb
git checkout claude/project-thread-6y7hlb   # μέχρι να γίνει merge στο main
cd apps-script
clasp clone ΤΟ_SCRIPT_ID_ΣΟΥ --rootDir src
```
Αντικατέστησε το `ΤΟ_SCRIPT_ID_ΣΟΥ` με αυτό που αντέγραψες στο βήμα 5.
Θα δεις λίστα με τα αρχεία που κατέβηκαν στο `src/`.

### 7. ⚠️ Έλεγχος για μυστικά ΠΡΙΝ το commit
Το repo είναι **δημόσιο**. Αν ο κώδικας έχει μέσα API keys (π.χ. Riot ή Steam
για τα challenges), PIN, κωδικούς ή tokens, θα φαίνονται σε όλους.
```bash
grep -rniE "key|token|secret|password|RGAPI|api_key" src/
```
Αν βρεις κάτι:
1. Στον Apps Script editor: **Ρυθμίσεις έργου → Ιδιότητες σεναρίου → Προσθήκη**,
   π.χ. `RIOT_KEY` = το key.
2. Στον κώδικα αντικατέστησε το key με
   `PropertiesService.getScriptProperties().getProperty('RIOT_KEY')`.
3. Αποθήκευσε, ξανακάνε Deploy (βλ. παρακάτω) και ξανατράβα: `clasp pull`.
4. Ξανατρέξε το grep μέχρι να είναι καθαρό.

Αν κάποιο key έχει ήδη ανέβει σε δημόσιο repo, θεώρησέ το καμένο: κάνε
regenerate από το developer portal (Riot / Steam).

### 8. Commit & push
```bash
cd ..            # πίσω στο theweb/
git add apps-script
git status       # δες ότι ΔΕΝ υπάρχει .clasprc.json στη λίστα
git commit -m "Apps Script: πρώτο import του backend"
git push
```

---

## Καθημερινή χρήση

**Άλλαξες κάτι στον online editor του Apps Script;** Τράβα το στο git:
```bash
cd ~/Documents/theweb/apps-script
clasp pull
git add . && git commit -m "Apps Script: <τι άλλαξε>" && git push
```

**Άλλαξες κάτι τοπικά και θες να ανέβει;**
```bash
clasp push
```
Το `clasp push` αντικαθιστά τον κώδικα στο Apps Script με τον τοπικό. Κάνε
πρώτα `clasp pull` αν δεν είσαι σίγουρος ότι έχεις την τελευταία έκδοση.

**Για να το δει το site** χρειάζεται νέα έκδοση στο ίδιο deployment, ώστε να
μην αλλάξει το URL `/exec` (αν το χρησιμοποιείς ακόμα κάπου):
Apps Script editor → **Ανάπτυξη → Διαχείριση αναπτύξεων** → μολύβι στο
υπάρχον Web app → Έκδοση: **Νέα έκδοση** → **Ανάπτυξη**.
(Μην πατάς «Νέα ανάπτυξη»: βγάζει καινούριο URL και το site σταματά να μιλάει
με το παλιό URL.)

---

## Τι περιμένει το site από το backend

Από το `index.html` (συνάρτηση `api()`):

| Κλήση | Μέθοδος | Παράμετροι |
|---|---|---|
| `?api=public` | GET | δημόσια δεδομένα (leaderboard, feed κλπ.) |
| `?api=players` | GET | λίστα παικτών |
| `?api=player&nick=` | GET | κάρτα παίκτη |
| `?api=checkin&nick=&code=&d=` | GET | check-in |
| `?api=tv&k=` | GET | κωδικός για TV mode |
| `{api:'register', ...}` | POST | εγγραφή |
| `{api:'login', nick, pin}` | POST | login με PIN |
| `{api:'checkin', tok, code}` | POST | check-in με token |
| `{api:'savegames', tok, ...}` | POST | nicks Riot/Steam |
| `{api:'me', tok}` | POST | στατιστικά παίκτη |

Τα POST στέλνονται ως `text/plain` (JSON στο body) για να αποφεύγεται το CORS
preflight, οπότε το `doPost(e)` διαβάζει `JSON.parse(e.postData.contents)`.

## Προβλήματα

| Μήνυμα | Λύση |
|---|---|
| `User has not enabled the Apps Script API` | Βήμα 3, και περίμενε 1-2 λεπτά |
| `Project file (.clasp.json) already exists` | Έχεις ήδη κάνει clone, χρησιμοποίησε `clasp pull` |
| `Could not read API credentials` / `invalid_grant` | `clasp logout && clasp login` |
| `command not found: clasp` | Ξανά βήμα 2, κλείσε κι άνοιξε το Terminal |
| Κατέβηκαν 0 αρχεία | Λάθος Script ID ή λάθος λογαριασμός στο `clasp login` |
