# Trivia Night

The full trivia game version of Trivia Buzzer. The host prepares questions ahead of time, and
during the game each question is shown on the host's phone, every player's phone and (optionally)
a TV or laptop the whole room can see.

**Not launched.** This folder is separate from the live buzzer and nothing here is on GitHub Pages yet.

## Before the game: set up questions

Tap **Set up questions** on the home screen (or **Edit questions** in the host lobby).

- Each question has the question text, the answer (only the host sees it) and a points value (50 to 1000). A right answer adds those points to the team's score; a wrong answer takes them away. Teams get 30 seconds to buzz in unless you change it (or pick None). You can also add a category and a picture link.
- **Paste a list** to add many at once, **Save to a file** to back them up, and **Open a file** to load them on another phone. Questions are saved on the host's device.
- **Add sample questions** loads 8 ready-made ones to try it out.

Paste format (blank line between questions; only the `Q:` line is needed):

```
Q: What is the capital of Australia?
A: Canberra
Points: 200
Category: Geography

Q: Which planet is closest to the sun?
A: Mercury
Time: 20
Image: https://example.com/sun.jpg
```

## During the game

1. **Host a game**: the join code and QR appear, as before. Pick the number of teams and names.
2. Optional: on a TV or laptop, open the site, tap **Show on a TV**, enter the code. It shows the QR to join, then each question, the timer, who buzzed, the answer, and live scores.
3. **Start game**. The questions are shuffled into a new random order every game. For each question the host first sees a private preview with the answer, then taps **Show question & open buzzer**. The question appears on every phone and the TV.
4. The first team to buzz answers out loud. The host taps **Correct** (the team gets the question's points) or **Wrong** (the team loses them and the other teams can buzz). If nobody knows, **Reveal answer**.
5. The answer is shown on every screen, then **Next question**. After the last one, **See final scores** shows the winner everywhere.

The host can skip or go back a question, and the score buttons still work for bonus points or fixes.
Players never receive the answer before the host reveals it. If the host's page refreshes, tapping **Host a game** returns to the same question with the same code and scores.

## Look and sound

- Christmas theme to match the buzzer: pine and gold colours, falling snow, candy-cane stripe, ornament buzzer.
- The only sound effect is the buzz (on the host's phone and the TV) when a team buzzes in.
- Music: when the host taps **Start game**, a YouTube song plays on the host's phone (the player shows at the bottom of the host's game screen, with Play/Pause). Change the song by editing `MUSIC_VIDEO` in `app.js`.

## Notes

- Uses its own channel (`trivia-night-v1/`) and its own saved data, so it never mixes with the live buzzer.
- Scripts and styles are version-pinned (`?v=g7`). Bump the number on every change so phones don't keep a stale copy.
- Same free MQTT brokers as the buzzer. For local testing only, `?broker=ws://localhost:9001` points it at a local broker (ignored on any other host).
