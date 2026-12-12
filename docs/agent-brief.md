> The brief a coding agent (Claude Code) was given to build this app, kept as written apart from local paths. See the README for what was built.

# Brief: "Guess the population" party game

You are a fresh agent. Another Claude Code session (working on a different app) wrote this brief
on the user's behalf. The user is Richard; he can see this tab and answer questions here.

## What the user asked for (verbatim)

> build another new game app - guess the population of any city in the world. let people.. up to
> 5 players - guess the population of a city. closest wins - allow people to define how many
> rounds - default to 5. also specify city proper, metro, distinction of the area in the question
> please eg - barcelona (metro area). create this new app please

## Requirements that follow from that

- 1 to 5 players per game, each with a name.
- Each round shows one city and everyone guesses its population. Closest guess wins the round.
- Number of rounds is chosen at setup; default 5.
- Every question states which area the figure refers to, in the question itself, e.g.
  "Barcelona (metro area)" vs "Barcelona (city proper)". The figure revealed must actually be
  for that definition. Mixing definitions is the main way this game goes wrong, so treat the
  label as part of the data, not decoration.
- "Any city in the world": a broad, real dataset, not a dozen hard-coded capitals. Populations
  must be real. Show the year and source of the figure at the reveal.

## Decisions the user did not make (pick sensibly, say what you picked, or ask him)

- Same-device pass-and-play vs online rooms. He only said "up to 5 players"; pass-and-play is
  the simplest reading. If you go that way, guesses must stay hidden from the other players
  until the reveal.
- Scoring across rounds and how a tied round or tied game is settled.
- Where the population data comes from and how it ships (baked file vs fetched).

## House style

Richard's design brief for the previous app in this series, which he liked. Treat it as the
default unless he says otherwise:

- HTML + Tailwind CSS + Lucide icons; a single file or a few clearly separated files; no build step.
- Deep off-black background (around #0A0A0C), one warm subtle accent, high-contrast readable
  type. No pure white, no neon gradients.
- Softly rounded corners, ultra-thin borders, clean sans-serif (Inter-like), tight tracking on
  headings, generous body line-height.
- Fully responsive from phone to ultra-wide, semantic HTML5, smooth transitions on every
  interactive state. It should look hand-designed, not like a template.

The previous app is at `vsl-stock-league` (live at
https://vsl-stock-league.vercel.app). Read `index.html` there for the look he approved, but give
this game its own identity rather than cloning it.

## Constraints

- Build in this directory: `population-guess`.
- Do not edit `vsl-stock-league` or `turkey-app`;
  the other session is actively changing VSL.
- He did not ask for this one to be deployed. Do not publish it anywhere without his go-ahead;
  offer it when you are done. If he says yes: `npx vercel deploy --prod --yes` from this
  directory (the CLI is already logged in), and check the live URL anonymously afterwards.
- The Mac is short on disk (about 27 GB free). No large downloads or heavy dependency trees.
- Any local preview server binds to 127.0.0.1 only.

## Done means

You have played a full default game (5 rounds) with several players in a real browser, at
desktop and phone widths, the winner logic is right including a tie, and every question and
reveal carries the correct area label. Report what you built, what you decided on the open
points above, and anything you could not verify.
