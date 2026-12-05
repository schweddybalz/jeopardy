# Jeopardy! at home

The board plays on the TV, and everyone's phone is a buzzer with a keyboard. Clues come straight from [J! Archive](https://j-archive.com): pick a random game, a random game from a season, or paste a specific game link.

## How a game plays

- **Join:** phones scan the QR code on the TV (or open the address under it) and type a name. A phone that drops or refreshes gets its seat and score back.
- **Picking:** whoever has control gets the board on their phone and taps a clue. The host can also tap clues on the TV.
- **Buzzing:** the TV reads the clue aloud, and buzzers unlock when it finishes. Buzzing early locks you out for a quarter second, like the show. First buzz gets the answer box, and whatever is typed when the timer ends is submitted.
- **Judging:** answers are auto-judged forgivingly ("what is", articles, typos, plurals, last names, and J! Archive's optional parts all count). On the reveal screen the host can tap **Accept** or **Mark wrong** and scores are fixed. A wrong answer reopens the buzzers for everyone else.
- **Daily Doubles:** only the player in control wagers and answers ($5 up to their score or the round's top value).
- **Double Jeopardy:** control goes to the lowest score.
- **Final Jeopardy:** anyone above $0 wagers, sees the clue, and has 30 seconds. Reveals go lowest score first, with host overrides.

Host tools (TV with the key): tap a podium to set a score, give control or remove a player. **Skip clue**, **End this round**, **Hold** (pause the auto-advance) and **New game** are on the bar at the bottom.

## Install on the Synology

1. Copy this folder to `/volume1/docker/jeopardy`.
2. Copy `.env.example` to `.env` and set `HOST_KEY`.
3. In **Container Manager → Project → Create**, name it `jeopardy`, point it at that folder, and use the included `docker-compose.yml`. It builds and starts on port **8095**.
4. On the TV/iPad open `http://<nas-ip>:8095/tv?key=<HOST_KEY>` and tap once to turn on sound and the clue reader. The key is remembered on that device.

Outside the house: Tailscale Funnel only serves ports 443, 8443 and 10000. With Bingo on 443 and Pin Panic on 8443, this one fits on 10000:

```
tailscale funnel --bg --https=10000 http://localhost:8095
```

Then set `PUBLIC_URL=https://<nas-name>.<tailnet>.ts.net:10000` in `.env` so the QR code points there.

## Notes

- Games are cached in `data/games`, so each one is only downloaded once.
- The clue reader uses the device's built-in voice. On an iPad, Settings → Accessibility → Spoken Content → Voices has nicer "Enhanced" voices to download. Turn reading off in the lobby to use a silent read-time instead.
- Image clues (Clue Crew photos) are shown when J! Archive has the picture. Video clues are not.
- Old seasons used $100–$500 values; every game is played at today's values.

## Develop

```
npm install
HOST_KEY=test npm start   # http://localhost:8095/tv?key=test
npm test                  # parser, judging, and a full simulated game
```
