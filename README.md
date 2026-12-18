# Kemps! 🃏

The secret-signal card game for teams of two, playable on everyone's phone while you sit around the same table.

Each phone holds that player's **private hand**. The **secret signals happen in real life**: you wink, scratch your ear or puff your cheeks across the table, and your partner taps **KEMPS!**

- No accounts, no server to run, no app store. It's a static website you host free on GitHub Pages.
- 4–12 players (even numbers), one or two decks.
- Real-time with no turns, exactly like the table game. Two people grabbing the same card at once is handled fairly: first tap wins.

---

## 1. Put it on GitHub Pages (one-time, about 5 minutes)

### Option A: in the browser (no git needed)
1. Unzip `kemps.zip`.
2. Go to **github.com → New repository**. Name it `kemps`, set it to **Public**, and click **Create repository**.
3. On the new repo page, click **"uploading an existing file"**. Drag **everything inside** the `kemps` folder (`index.html`, `css/`, `js/`, `vendor/`, `icon.svg`, `manifest.webmanifest`, `README.md`, …) into the box. Drag the *contents*, not the folder itself, so `index.html` ends up at the top level of the repo. Click **Commit changes**.
4. Open **Settings → Pages**. Under *Build and deployment*, set **Source: Deploy from a branch**, **Branch: `main`**, folder **`/ (root)`**, then click **Save**.
5. Wait 1–2 minutes and refresh the Pages settings page. It will show your link, e.g.
   **`https://<your-username>.github.io/kemps/`**

### Option B: with git
```bash
cd kemps
git init
git add .
git commit -m "Kemps card game"
git branch -M main
git remote add origin https://github.com/<your-username>/kemps.git
git push -u origin main
```
Then do step 4 above (Settings → Pages → `main` / root).

> Updating later: edit files, commit and push (or upload again). Pages redeploys automatically within a minute or two.

---

## 2. Set up your home "table" (every game night)

1. **Everyone joins the same Wi-Fi** (recommended; it also works on mobile data in most cases).
2. **One person hosts.** Their phone acts as the game server, so:
   - use a phone with good battery (plug it in if you can),
   - keep the Kemps page open and on screen. The app asks the phone to keep the screen awake, but don't switch apps or lock it.
3. Host: open the link, type your name, tap **Host a new game**. You'll get a **4-letter room code** and a **QR code**.
4. Everyone else: scan the QR with the phone camera (or open the link and type the code), enter a name, and tap **Join**.
5. When there's an even number of players (4+), the host taps **Pair up & pick seats**.
6. Each phone shows the **seating circle**. Physically sit in that order: **your partner is directly across from you.**
7. Partners secretly agree on a signal. Each team gets a private suggestion (tap to reveal, and cover your screen!). Use it, ask for another, or invent your own. Step away and whisper if you need to.
8. Everyone taps **"I'm seated & we have a signal"**. When all are ready: *Ready… Set… GO!*

**Tip:** On each phone, use *Add to Home Screen* (Safari share menu, or Chrome ⋮ menu) so Kemps opens like an app.

---

## 3. How to play (in the app)

| You want to… | Do this |
|---|---|
| Swap a card | Tap a card in **your hand**, then a card on the **table** (or table first, then hand). You always hold 4. |
| Get fresh table cards | The **dealer** (marked **D**) taps **Deal 4 new**. Or everyone taps **New cards?**; when all players have voted, 4 new cards appear. |
| Signal your partner | In real life! Use your secret signal once you hold four of a kind. |
| Call Kemps | Tap **KEMPS!** → choose your **partner** (big button) or an **opponent** you think is holding four of a kind. |
| Hide your hand from peekers | Tap **🙈 Hide**. |

**Scoring** (as in the official rules):
- Call Kemps on your partner and they have four of a kind → **+1**, round over.
- Call it on your partner and they don't → **−1**, play continues.
- Call it on an opponent who has four of a kind → **+1**, round over. If they don't → **−1**.
- First team to the target (default **4**, the host can change it) wins.

After each round, anyone taps **Deal next round**. The dealer rotates every round. At game over, the host can **play again** with the same or new partners, or go **back to the lobby** to add or remove players.

---

## 4. If something goes wrong

| Problem | Fix |
|---|---|
| A player's phone slept or they refreshed | Reopen the page. It offers **Rejoin room ABCD**, or it rejoins automatically from the invite link. Their hand and seat are kept. If they switched phones, joining with the **exact same name** gets their seat back. |
| The host's phone refreshed or closed the page | Host reopens the link and taps **Resume hosting room ABCD**. Everyone else reconnects automatically (an orange "Reconnecting…" bar shows meanwhile). The game state is saved on the host's phone. |
| "Room not found" | Check the code, and make sure the host's phone has the page open and awake. |
| Can't connect at all | Make sure everyone is on the same Wi-Fi. Some routers with "AP/client isolation" (common on guest networks) block phones from talking to each other. Use the main network, or the host's mobile hotspot. |
| Someone joined twice / a wrong name | The host can remove players in the lobby (✕ next to their name). |
| Want to add a player mid-game | Host: ☰ → **Back to lobby**, the new player joins, then pair up again. |

---

## 5. How it works (for the curious)

- Plain HTML/CSS/JavaScript with **no build step**. GitHub Pages just serves the files.
- **Networking:** [PeerJS](https://peerjs.com) (WebRTC). The free public PeerJS server only *introduces* the phones; after that, game messages go **directly phone-to-phone**. The host's phone runs the rules and sends each player **only their own hand**, so opponents' phones never receive your cards.
- `js/engine.js` holds all the game rules (pure functions, fully tested).
- `js/net.js` holds the connections (PeerJS, plus a local test transport).
- `js/app.js` holds the screens, the host logic and reconnection.
- `vendor/` contains bundled copies of PeerJS 1.5.4 and qrcode-generator 1.4.4 (both MIT), so the game doesn't depend on any CDN.

Honest caveat: because the host's phone holds the full game state, a determined host could peek at it with developer tools. That's fine among family, not for a tournament.

### Testing on one computer
Open `https://<you>.github.io/kemps/?local=1` (or click *Testing on one computer?* on the home screen). In this mode every **browser tab is a separate player**, connected through the browser itself instead of the internet. Host in one tab, copy the invite link into 3 more tabs, and play all four hands.

### Running the rule tests
```bash
node test/engine.test.js     # or: npm test   (Node 18+)
```

### Running it locally
Any static server works, e.g. `python3 -m http.server 8000`, then open `http://localhost:8000/?local=1`. (Opening `index.html` directly as a file won't work, because browsers block JavaScript modules from `file://`.)

### Customizing
- Default points to win: `targetScore: 4` in `createGame()` in `js/engine.js` (the host can also change it in the lobby).
- Signal suggestions: the `SIGNAL_IDEAS` list in `js/engine.js`.
- Team names and colours: `TEAM_NAMES` in `js/engine.js`, `TEAM_COLORS` in `js/app.js`.
- Look and feel: `css/style.css` (felt colour = `--felt`).
