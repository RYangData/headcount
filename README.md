# Headcount

A party game: guess how many people live in a city, closest guess takes the round. Up to five players, either passing one phone around or each on their own device in an online room (a room code plus an invite link, no accounts). There is also a "daily five" where everyone who plays on the same day gets the same cities.

The interesting part is the data. "How many people live in Barcelona?" has three right answers depending on whether you mean the city proper, the urban agglomeration or the metro area, and most trivia games mix them up. Here the area definition is part of every question ("Barcelona (metro area)") and the figure revealed is for exactly that definition, with its year and source.

Live: https://population-guess.vercel.app

I built it with a coding agent (Claude Code), from the brief in [`docs/agent-brief.md`](docs/agent-brief.md).

## Run it

```bash
npm install
npm run dev        # http://127.0.0.1:8765, rooms held in memory, loopback only
npm test           # rules and room API, node --test
```

There is no build step: `index.html`, `app.js`, `game.js` and `cities.js` are served as they are, and `api/room.js` is a Vercel serverless function. To deploy your own copy, attach a **private** Vercel Blob store to the project (this sets `BLOB_READ_WRITE_TOKEN`; see `.env.example`).

## How it works

- **The dataset is built by a script, not typed in.** `scripts/build_data.py` reads the UN World Urbanization Prospects 2018 tables (cities over 300,000 people). It keeps the UN's own "statistical concept" for each city (city proper, urban agglomeration or metro area) as the label, and cross-checks city-proper figures against the UN Demographic Yearbook 2024. It drops any city whose label is contradicted there, and any whose latest census or estimate is older than 2005. The output, `cities.js`, holds 1,784 cities. The input spreadsheets are not committed; the script's docstring says where to download them.
- **Rooms are append-only.** A room is a set of empty marker files in a private Blob store, and the file names carry the facts (who joined, who guessed what, which round is done). Markers are only ever added, so two players writing at the same moment cannot overwrite each other. The room is rebuilt by listing them. Rooms older than two days are cleared out.
- **No spoilers over the wire.** Each seat gets a secret, sent back in an `X-Seat` header, and nobody receives the answer or other players' guesses until the round is revealed.
- **Rules live in `game.js`**, with no DOM, so they can be unit-tested. The smallest miss wins a round, and equal misses share it. The game goes to whoever won the most rounds, then the lowest average miss, then it is shared.

## Known limits

- Populations are 2018 UN estimates, not today's figures.
- Tailwind is loaded from its CDN build (`cdn.tailwindcss.com`), which Tailwind recommends for prototypes rather than production. Fonts come from Google Fonts and icons from unpkg.
- Room polling goes through Blob listing, which is fine for five players but would not suit a large, fast game. (Sixty, the follow-up game, takes a different approach.)

## Credits

See [CREDITS.md](CREDITS.md). Code: MIT, see [LICENSE](LICENSE).
