# Consent and Data Handling

ShadowTV Live Proof and Screening Room read people through a camera. This page says who is measured, how they agree to it, what is kept, where, for how long, and what is never collected. It describes the code in this repository as it is.

Neither tool makes a medical claim or a health decision. SmartSpectra's readings are used only to answer two questions: *is a real person live on this stream?* and *which moments of this film moved the room?*

SmartSpectra measures physiological signals from video. Live Proof is our own presence check built on those signals and a random live prompt. Presage has not validated SmartSpectra for liveness or identity verification; Live Proof's pass/fail rules are ours. It confirms that a responsive person is on the broadcast. It does not identify who they are.

## Live Proof

**Who is measured.** Only the streamer, and only on their own channel. Viewers are never measured. Live Proof never touches a viewer's camera, and it looks at nothing but the broadcast the streamer chose to publish.

**How they agree.** Live Proof is off until the streamer turns it on in their ShadowTV studio. Before they turn it on, the panel says what it checks, what it keeps and what viewers see. They can turn it off at any time, and the badge disappears at once. While it is off, no check runs.

**What is measured, and where.** At random moments during a show, the Live Proof server watches about 45 seconds of the channel's public broadcast, the same stream any viewer can open. It decodes those frames in memory and passes them to the SmartSpectra SDK running on that server, which reports:

- whether one face is in view (validation status)
- how confident its pulse reading is
- the chest-movement trace
- the "happy" expression score

At a random moment in each check, the streamer's studio shows a private prompt (take one deep breath, or smile), and the check looks for the answer in the broadcast.

**What is kept.** For each check: its result (pass, fail, or couldn't tell), the time, the kind of prompt, short plain-language reasons, and three scores between 0 and 1 (face, pulse confidence, prompt response). Kept in one file on the Live Proof server, for **30 days at most** (and no more than the latest 200 checks per channel). The public badge shows only "verified live", when the last check ran, and today's count of checks and passes.

**What goes to Presage.** Live Proof measures breathing and pulse together, and in that mode the SmartSpectra SDK (Node 3.5.0) sends Presage the buffered pulse, breathing and heart-rate-variability numbers from the check, with request metadata, for Presage's AI Insights feature, which Presage runs with Anthropic. Live Proof does not read or keep those insights. Presage's privacy policy covers what it stores and for how long: <https://presagetech.com/legal/privacy-policy>. No video frame or face landmark goes to Presage.

**What is never kept.** No video frame is stored or forwarded. No pulse rate, breathing rate, face image or face landmark is stored on the Live Proof server. The signals recorded during a check are held in memory for those 45 seconds and dropped as soon as the result is decided. The private prompt exists in memory for its 10-second window only.

## Screening Room

**Who is measured.** Test viewers a creator invited to watch a cut, in the Screening Room desktop app, and only after they choose to share.

**How they agree.** The app opens on a consent screen that says what leaves the computer, what stays and what the creator sees, with two choices: *Turn on camera and watch* or *Watch without sharing*. While sharing, the window shows "Camera on · stays on this computer" and a **Stop sharing** button. Stopping turns the camera off and drops any second not yet sent. The camera also turns off when the film ends.

**What is measured, and where.** On the viewer's own computer, SmartSpectra reads their pulse, breathing, facial expression and face position while they watch. If the viewer connects their own watch or chest strap (optional, standard Bluetooth heart-rate service), the app reads its beats per minute too, on the same computer. For each second of the film, the app turns that into these values and one camera tip:

- `dp`: how much their pulse changed, in percent, compared with their **own** first minute (rounded, kept between −50 and +50). The pulse rate itself is never sent. The first-minute readings used for that comparison are discarded once the comparison point is set.
- `a`: 1 if one face was steadily in view, else 0 (eyes on screen).
- `h`: the smile score, rounded to one decimal.
- `db`: how much their breathing rate changed, in percent, compared with their **own** first minute (rounded, kept between −60 and +60). The breathing rate itself is never sent to the Screening Room server.
- `bh`: 1 if their breathing went nearly still for a few seconds (holding their breath), compared with their own usual breathing, else 0. Worked out on the computer from the chest-movement trace, which is never sent.
- `mv`: how much their face moved in the picture that second, from 0 to 1, rounded to one decimal. Only the face's center and width are used; the landmarks themselves are never sent.
- `lk` / `sh`: 1 if they pressed *Like* or *I'd share this* that second (the app sends at most one like per 5 seconds and one of each per second; the server counts each second once per viewer while it runs).
- `w`: 1 when the pulse change that second came from their own watch rather than the camera. With a watch connected, its beats per minute become the same kind of change against their own first minute; the rate itself is never sent.
- `q`: which camera tip was showing under the viewer's picture, as one of a few groups (`ok`, `no_face`, `many_faces`, `framing`, `light`, `motion`, `camera`, `other`).

Every 10 seconds the app sends the new seconds to the Screening Room server, with a random token the app made up for this one screening. The token is not tied to any account, name or device ID. The join code travels in the request body, never in a URL, and the server's web proxy keeps no access log for these requests, so no IP address is recorded next to a screening. The server does look at which network a viewer is on (the first three parts of an IPv4 address, or the first three groups of an IPv6 one). It keeps only a keyed hash of it, unique to that screening, made with a key that is not stored with the screenings. Each network can hold one viewer per screening, and a viewer stays on the network it joined from. This stops the easy way to fake viewers (making up several from one connection), but it is a speed bump, not a guarantee. Someone who wants to pose as extra viewers can still do it with a VPN, a phone switched between networks, or a home connection's separate IPv4 and IPv6 addresses. **That includes the creator who invited you.** A creator who fakes the other viewers in a small screening could work out roughly how your pulse changed and when you looked away. Only join screenings from creators you trust. The same rule means two people watching from the same home, office or mobile network may not both be able to share reactions in one screening.

**What is kept.** The server keeps **only running totals per second of the film** (sums and counts). For the camera tips it keeps one count per group for the whole screening (how many seconds the room saw each tip), with no split by second or by viewer. It does not keep any viewer's own row of values. Viewer tokens are stored only as salted hashes, each with a single count: how many seconds of readings that viewer gave. That count decides whether they really watched. Next to it sit the hashed network tags described above (at most one IPv4 and one IPv6), deleted with the screening.

**What the creator sees.** Nothing at all, not even a partial number, until **3 viewers, each on their own network, have each given at least a full minute of readings**. After that, the creator sees only the room's averages, and only for seconds where 3 or more people contributed. A minute with fewer than 3 people behind it shows as empty. Published averages are rounded (pulse and breathing change to whole percent; eyes on screen, smile, held breath and movement to 5 points; the engagement score to 5 points), and like and share counts are shown only for seconds where 3 or more people were watching (tap counts are exact: they are taps a viewer chose to make, not body readings), so comparing the results before and after one more person watches reveals little about that person. The creator's channel dashboard also shows, for each minute of a video, the share of its starting viewers still watching, rounded to 10% and shown only while 3 or more are; it shows roughly when people stopped watching, not who. With the results come an engagement score per minute (0 to 100, from eyes on screen, a rising pulse, a changing breath, held breath, smiles, likes and shares), the moments the room held its breath or liked most, the share of pulse readings that came from watches (rounded to 10%), and the room's camera problems: each tip's share of all the room's seconds (for example "too dark: 20%"), rounded to 10%, without the "ok" share.

**Deleting.** The join code is stored only as a salted hash. The creator can delete a screening at any time, which erases its totals, its viewer counts and its link.

**What goes to Presage.** The Screening Room measures breathing and pulse together, so, as with Live Proof, the SmartSpectra SDK (Node 3.5.0) on the viewer's computer sends Presage the buffered pulse and breathing readings from the session, with request details, for Presage's own AI Insights (Presage told us its AI Insights use Anthropic). This is on Presage's side: the Screening Room server never sees those numbers. The consent screen says this before the camera turns on. A viewer who does not want it can choose *Watch without sharing*. Watch readings are never sent to Presage.

**What is never kept.** No video, face, name, email, IP-linked profile, heart rate or breathing rate. The viewer's camera picture never leaves their computer.

## Third parties

- **Presage SmartSpectra SDK** does the measuring, on the machine where it runs (the Live Proof server, or the viewer's computer). Presage confirmed in writing (December 2026) that the SDK processes frames there and uploads no raw video or facial landmarks. Both tools turn SDK telemetry off (`enableTelemetry: false`); the SDK still contacts Presage to check the API key, deliver its model and report usage. With breathing and cardio both measured, it also sends buffered vitals for AI Insights (see *What goes to Presage* above): that applies to both Live Proof and the Screening Room, which both measure breathing and pulse. Presage's privacy policy: <https://presagetech.com/legal/privacy-policy>.
- **Cloudflare Stream** delivers the broadcast that Live Proof watches, exactly as it delivers it to any viewer.
- No analytics, ad or tracking service is used by either tool.

## Security

- Every call from ShadowTV to Live Proof is signed (HMAC-SHA256 over the method, path, query and body, valid for 5 minutes).
- Live Proof only watches playback URLs on Cloudflare Stream hosts, so it cannot be pointed at another server.
- The Screening Room app receives the SmartSpectra key it measures with from the server, only after presenting a valid join code. Anyone holding a screening's link can therefore use that key. The server hands out only a key set as `SCREENING_SDK_KEY`, so it can be a separate key revocable on its own; during testing it is the same key Live Proof uses, so links go only to invited testers, and the key is rotated if it is ever misused.
- Viewer uploads need the screening's join code, are rate-limited per viewer, and are validated and clamped. Anyone holding a screening's link can send readings to it, so a creator should share the link only with the people they invite.
- Live Proof decodes the broadcast from a local network port; the server's firewall admits no inbound traffic except web and SSH.
- The desktop app runs in a sandboxed window that may use the camera and nothing else.

## Contact

Questions or deletion requests: privacy@diamondz.one.
