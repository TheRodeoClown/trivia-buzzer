# Trivia Buzzer

A phone-friendly buzzer for trivia night. No server, no accounts: it runs on GitHub Pages.

## How to play

1. The host opens the site and taps **Host a game**. A 4-letter code appears.
2. The host picks how many teams (2 to 10) and can rename them.
3. Players open the same site on their phones, tap **Join a game**, enter the code and their name, then pick a team.
4. The host taps **Start game**, then **Unlock buzzer** for each question.
5. The first team to buzz shows up big on the host's screen, with the order of any later buzzes below it.
6. Tap **+1 point** to award the team that buzzed first (this locks the buzzer for the next question), or **Wrong, next team** to lock that team out and let the others buzz.
7. The **Scores** card has + and − buttons for every team. Players see a live leaderboard under their buzzer.
8. **Reset & unlock again** clears the buzzes for the next question.

## On phones

- The screen stays awake during a game (where the browser supports it), so phones don't lock and drop out.
- If a phone sleeps or loses signal, it reconnects to the host by itself and keeps its name and team.
- The host can tap **Share join link** to send the link through the phone's share sheet.
- Add it to the home screen for a full-screen, app-like buzzer.

Tip: you can share a link that pre-fills the code, e.g. `https://<you>.github.io/trivia-buzzer/?code=ABCD`.

## How it works

Phones connect straight to the host's browser over WebRTC using [PeerJS](https://peerjs.com).
PeerJS's free public server is only used to introduce the devices to each other; the buzzes
travel directly between phones and the host. The host decides who was first by the order the
buzzes arrive.

Keep the host's tab open for the whole game. Refreshing it gives a new code, and players will need to rejoin.

## Files

- `index.html` – screens
- `style.css` – styles
- `app.js` – host and player logic
- `manifest.webmanifest`, `icon-*.png` – home screen install
