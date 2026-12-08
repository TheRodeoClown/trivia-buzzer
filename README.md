# Trivia Buzzer

A phone-friendly buzzer for trivia night. No server, no accounts: it runs on GitHub Pages.

## How to play

1. The host opens the site and taps **Host a game**. A 4-letter code and a QR code appear. In a game, tap **Code · Show QR** at the top to show it again for late arrivals.
2. The host picks how many teams (2 to 10) and can rename them.
3. Players scan the QR code (or open the site, tap **Join a game** and enter the code), type their name, then pick a team.
4. The host taps **Start game**, then **Unlock buzzer** for each question.
5. The first team to buzz shows up big on the host's screen, with the order of any later buzzes below it.
6. Tap **+50**, **+100** or **+200** to award the team that buzzed first (this locks the buzzer for the next question), or **Wrong, next team** to lock that team out and let the others buzz.
7. The **Scores** card has −50, +50, +100 and +200 buttons for every team, for bonus points or fixing mistakes. Players see a live leaderboard under their buzzer.
8. **Reset & unlock again** clears the buzzes for the next question.

## On phones

- The screen stays awake during a game (where the browser supports it), so phones don't lock and drop out.
- If a phone sleeps or loses signal, it reconnects to the host by itself and keeps its name and team.
- The host can tap **Share join link** to send the link through the phone's share sheet.
- Add it to the home screen for a full-screen, app-like buzzer.

Tip: you can share a link that pre-fills the code, e.g. `https://<you>.github.io/trivia-buzzer/?code=ABCD`.

## How it works

The host and players send small messages through free public MQTT brokers over secure
WebSockets ([shiftr.io](https://www.shiftr.io), [HiveMQ](https://www.hivemq.com/public-mqtt-broker/) and
[EMQX](https://www.emqx.com/en/mqtt/public-mqtt5-broker)). Every message goes through all of them at once,
so the game keeps working if one is down or blocked, and it works on any Wi-Fi or cellular network.
No accounts or server of your own are needed. The host decides who was first by the order the buzzes arrive.

If the host refreshes their page during a game, the same code, teams and scores come back and players
reconnect on their own.

## Files

- `index.html` – screens
- `style.css` – styles
- `app.js` – host and player logic
- `vendor/` – [MQTT.js](https://github.com/mqttjs/MQTT.js) client and [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) (both MIT)
- `manifest.webmanifest`, `icon-*.png` – home screen install
