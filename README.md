# ShadowTV Live Proof + Screening Room

Two practical uses of [Presage SmartSpectra](https://presagetech.com) for live video, built for [ShadowTV](https://shadowtv.diamondz.one):

- **Live Proof** checks that a livestream shows a real person, live, right now. It does this on the broadcast itself, the same picture viewers get, so a replay, a pre-recorded loop or a generated face has a hard time passing. Channels that pass carry a **Verified live** badge. The pass/fail rules are ours, built on SmartSpectra's physiological signals; Live Proof confirms a responsive person, not who they are.
- **Screening Room** lets a creator test a cut with a few invited viewers before it premieres. Their reactions are read on their own computers, and only anonymous, second-by-second changes are shared. The creator gets a minute-by-minute curve of where the room leaned in and where it drifted.

How each one gets consent and handles data is in [docs/CONSENT.md](docs/CONSENT.md).

---

## Live Proof

Creator platforms pay for "live": live rewards, coin events, tips. That invites people to loop a recording or run an AI face and call it live. Live Proof makes faking it expensive.

```
streamer's studio ──WHIP──▶ Cloudflare Stream ──WHEP──▶ viewers
                                     │
                                     └──WHEP──▶ Live Proof server
                                                 │ ffmpeg → 640×360 RGB, 15 fps
                                                 ▼
                                           SmartSpectra SDK
                                     (face, pulse confidence, chest
                                      movement, smile, per frame)
                                                 │
     private prompt in the studio ◀──────────────┤ at a random second
     "Take one slow, deep breath now."           │
                                                 ▼
                                        pass / fail / couldn't tell
                                                 │
                                  "Verified live" badge on the channel
```

1. The streamer turns Live Proof on in their ShadowTV studio. It is off by default.
2. While they're live, Live Proof runs a ~45-second check at random times: the first 2–5 minutes in, then every 8–20 minutes.
3. Each check opens the channel's **public** WHEP playback, decodes it with ffmpeg and feeds the frames to SmartSpectra with `useCustomInput()` / `sendFrame()`.
4. Between second 14 and 24, chosen at random, the streamer's studio shows a private prompt: take one deep breath, or smile. They have 10 seconds.
5. The check passes only with **one face steadily in view**, **a pulse SmartSpectra reads with real confidence**, and **the prompt answered inside its window**, measured against the streamer's own baseline from just before the prompt.
6. A pass keeps the channel **Verified live** for 25 minutes. A fail removes the badge at once. "Couldn't tell" (low light, heavy compression, a stalled stream) never counts as a pass and never removes a badge on its own.

**Why it's hard to fool.** A recording can't answer a prompt it never saw. A patched client can't help, because the check reads the broadcast, not anything the streamer's computer reports. A generated face also has to carry a believable pulse that SmartSpectra can read through video compression.

**Honest limits.** A live deepfake driven by a real person in real time could, in principle, answer prompts. Live Proof raises the cost of faking "live"; it is not proof against every attack. Results depend on light and on stream quality. That is why "couldn't tell" exists, and it is never treated as a pass.

Decision logic: [`src/evaluate.ts`](src/evaluate.ts) (pure, fully tested). Timing: [`src/challenge.ts`](src/challenge.ts).

## Screening Room

1. In the ShadowTV studio, the creator adds a screening (title, a link to the video file, its length) and gets a join link to send test viewers. The secret part sits after `#`, so it never reaches a server log.
2. Each viewer opens the link in the **Screening Room desktop app** ([`apps/screening-room`](apps/screening-room)), reads exactly what will be shared, and chooses *Turn on camera and watch* or *Watch without sharing*.
3. SmartSpectra runs on the viewer's computer. For each second of the film, the app sends: pulse **change** and breathing **change** against the viewer's own first minute (never the rates), whether they held their breath, eyes on screen (0/1), how much they moved, a rounded smile score, and their **Like** / **I'd share this** taps. A viewer can also connect their own watch or chest strap over Bluetooth (the standard heart-rate service); its beats per minute then drive the pulse change.
4. The server keeps only per-second running totals, never a row per viewer. Results stay locked, showing no numbers, until 3 people have each given a full minute of readings. After that, every published value has 3 or more people behind it, and values are rounded.
5. The creator's results page shows a minute-by-minute **engagement score** (0–100: eyes on screen 35, pulse rising 15, breathing changing 15, held breath 10, smiles 10, likes 10, shares 5), the pulse, breathing and movement under it, and the moments that **landed** (pulse rose), where the room **held its breath**, what it **liked** most, and where it **drifted** (eyes left the screen). Movement is shown, not scored: still can mean gripped, moving can mean dancing.

**Honest limits.** Anyone holding a screening's link can send readings to it, so a determined person could skew one screening's results. Share links only with the people you invite. One link per invitee is the next step.

Aggregation: [`src/screening.ts`](src/screening.ts). What the app measures and sends: [`apps/screening-room/src/reaction.ts`](apps/screening-room/src/reaction.ts).

## How SmartSpectra is used

| | Live Proof (server, Linux x64) | Screening Room (viewer's Mac/Windows/Linux) |
|---|---|---|
| Entry point | `@smartspectra/node-sdk`, `useCustomInput()` + `sendFrame()` with decoded broadcast frames | `@smartspectra/node-sdk/main` + `/preload` + `/renderer` in Electron (camera via MediaStream) |
| Metrics requested | `CHEST_BREATHING`, `PULSE_RATE`, `EXPRESSIONS`, plus `validationStatus` events | `PULSE_RATE`, `BREATHING_RATE`, `CHEST_BREATHING`, `EXPRESSIONS`, `FACE_LANDMARKS`, plus `validationStatus` events |
| Used for | one face, pulse confidence, the deep-breath swing, the smile | pulse and breathing change vs own baseline, held breath (chest trace going still), movement (face position), eyes on screen, smile |
| Telemetry | off | off |

## Run it

Requirements: Node 20+, ffmpeg (Live Proof server), a SmartSpectra API key from [physiology.presagetech.com](https://physiology.presagetech.com).

```bash
npm install
npm test                      # tests: decisions, scheduling, API signing, aggregation, the app's measuring
```

**One Live Proof check on a video file.** Record yourself facing the camera for 45 seconds and take one deep breath (or smile) at second 15:

```bash
SMARTSPECTRA_API_KEY=… npm run check -- --file me.mp4 --kind deep_breath --prompt-at 15
```

**…or on a live WHEP playback URL:**

```bash
SMARTSPECTRA_API_KEY=… npm run check -- --whep https://customer-….cloudflarestream.com/<input>/webRTC/play
```

**The service** (binds to 127.0.0.1; put a TLS proxy in front):

```bash
SMARTSPECTRA_API_KEY=… LIVE_PROOF_SECRET=<32+ random chars> npm start
```

| Env | Default | |
|---|---|---|
| `SMARTSPECTRA_API_KEY` | (required) | Presage key |
| `LIVE_PROOF_SECRET` | (required) | shared with ShadowTV for signed calls |
| `LIVE_PROOF_PORT` | `8787` | |
| `LIVE_PROOF_DATA` / `SCREENING_DATA` | `data/*.json` | |
| `WHEP_HOSTS` | `cloudflarestream.com` | playback hosts Live Proof may watch |
| `LIVE_PROOF_PROMPTS` | `deep_breath,smile` | set `deep_breath` if your key has no facial expressions |
| `SCREENING_SDK_KEY` | (unset) | the key handed to Screening Room viewers' apps; best as a separate key revocable on its own (during testing it is the main key, links go only to invited testers); unset = viewers can watch but not share |

**The Screening Room app for viewers:** download it from [Releases](https://github.com/DiamondzShadow/shadowtv-live-proof/releases/latest) (Mac with Apple Silicon, or Windows), open it, paste the link the creator sent, and watch. The app gets its SmartSpectra key from the screening (`SCREENING_SDK_KEY`; see [docs/CONSENT.md](docs/CONSENT.md#security) for how it is handled), so viewers set nothing up. The installers are built by GitHub Actions ([`.github/workflows/screening-room.yml`](.github/workflows/screening-room.yml)) when a `screening-room-v*` tag is pushed. Until the app is signed with an Apple Developer ID, macOS asks once: System Settings → Privacy & Security → Open Anyway.

**Running the app from source** (developers; macOS Apple Silicon, Windows x64 or Linux):

```bash
cd apps/screening-room
npm install
SMARTSPECTRA_API_KEY=… npm start -- "https://<live-proof-host>/screening/<id>#<code>"
```

The app also reads the key from `~/.smartspectra.env` (`SMARTSPECTRA_API_KEY=…`).

To make an installable app: `npm run dist:mac` (Apple Silicon), `dist:win` or `dist:linux`. The packaging follows Presage's
[Electron quickstart](https://github.com/Presage-Security/SmartSpectra/tree/main/nodejs/samples/electron-quickstart): the SmartSpectra
runtime ships as an extra resource, and on macOS the app is hardened with camera access and library validation off for that runtime.

## API (for ShadowTV)

Public: `GET /v1/status/:channel` returns `{ enabled, live, verified, lastCheckAt, lastResult, checksToday, passedToday }`.

Signed: each request carries `x-lp-ts` (epoch ms) and `x-lp-sig` = hex HMAC-SHA256(secret, `ts\nMETHOD\npath+query\nsha256hex(body)`), valid for 5 minutes.

| | |
|---|---|
| `POST /v1/enable` `{channel, on}` | the streamer turned Live Proof on/off |
| `POST /v1/live` `{channel, whepUrl \| null}` | a show started (its public playback URL) or ended |
| `GET /v1/studio/:channel` | status + the open private prompt, for the studio panel |
| `GET /v1/history/:channel` | recent checks |
| `POST /v1/screenings` `{channel, title, videoUrl, runtimeSec}` | new screening → `{id, code}` |
| `GET /v1/screenings?channel=` | the channel's screenings |
| `GET /v1/screenings/:id/results?channel=` | results (locked under 3 viewers) |
| `POST /v1/screenings/:id/delete` `{channel}` | delete a screening and everything collected for it |

Viewer app (join code in the request body, never in a URL): `POST /v1/join/:id` and `POST /v1/join/:id/reactions`.

The ShadowTV side (studio panel, badge, Screening Room pages) lives in the ShadowTV app: `src/lib/liveproof.server.ts`, `src/components/LiveProof.tsx`, `src/components/ScreeningRoom.tsx`.

## Layout

```
src/
  whep.ts            receive-only WHEP session (werift), video RTP to a local UDP port
  frames.ts          ffmpeg: RTP or a file → 640×360 RGB frames at 15 fps
  sensor.ts          SmartSpectra on those frames, recording one check's signals
  evaluate.ts        pass / fail / couldn't tell
  challenge.ts       prompts and timing
  check.ts           one check, end to end
  scheduler.ts       random checks per live channel, one at a time
  store.ts, api.ts   status, signed API
  screening.ts       Screening Room aggregation and moments
  screeningStore.ts  screenings: per-second totals only
  cli-check.ts       one check from the command line
apps/screening-room/ Electron viewer app
docs/CONSENT.md      consent and data handling
```

## License

Our code: MIT, © 2026 Shadow Diamondz Global Entertainment Group, Inc. See [LICENSE](LICENSE).

The SmartSpectra SDK is proprietary to Presage Technologies, is not included in this repository, and is installed from npm under [Presage's Terms of Service](https://physiology.presagetech.com/tos).
