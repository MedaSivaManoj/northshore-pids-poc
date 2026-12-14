# Fence watch: Northshore Plant 2 perimeter alarm triage (proof of concept)

Reads the site's live stream (fence controllers, weather, guard tags), decides which alarms
are real, checks cameras, shows the night operator only what needs action, and posts every
decision to the incident sink.

Node.js 22, **no third-party packages**. Nothing is downloaded while it runs and it talks only
to the sandbox host.

## Run it

```sh
docker build -t fence-watch .
docker run --rm -p 8080:8080 \
  -e SANDBOX_URL="https://<sandbox host>/c/<your-id>" \
  -e INCIDENT_SINK_URL="https://<sandbox host>/c/<your-id>/sink/incidents" \
  -e PORT=8080 \
  fence-watch
```

Or `docker compose up --build` with the same three variables set. Then open
<http://localhost:8080>. Press **Turn sound on** once so intrusions beep.

Without Docker: `node src/index.js` with the same variables.

| Variable | Meaning |
| --- | --- |
| `SANDBOX_URL` | Base address of the sandbox (a path prefix is fine) |
| `INCIDENT_SINK_URL` | Where incidents are POSTed |
| `PORT` | Control-room view port (default 8080) |

## Test it

```sh
npm test                                            # scenarios + the seven recorded nights
npm run replay -- test/fixtures/history.jsonl.gz    # score report (--verbose lists every item)
node tools/demo.js                                  # the screen, replaying the night-6 break-in
```

To rehearse a whole run at 10x, with connections cut every 45 s and a working camera, start the
local stand-in and point the app at it:

```sh
node tools/fake-sandbox.js 2026-12-07T00:42:00+05:30 10 20
SANDBOX_URL=http://localhost:7000 INCIDENT_SINK_URL=http://localhost:7000/sink/incidents node src/index.js
# results and any format problems: http://localhost:7000/sink/incidents
```

## How it works

| File | Job |
| --- | --- |
| `src/gateway.js` | Live stream. Overlaps connections so nothing is lost when one closes |
| `src/normalize.js` | One clean format from both controllers, the weather station and the tags |
| `src/engine.js` | Groups alarms into incidents, tracks guards, weather and zone health |
| `src/rules.js` | The decision rules, one pure function with a plain reason for each verdict |
| `src/camera.js` | Points cameras and votes over several readings |
| `src/sink.js` | Posts and updates incidents, retrying on failure |
| `src/server.js`, `public/index.html` | Control-room view |

### The rules, in words

1. **Three or more strong alarms in one zone within 40 s: intrusion** (higher bar along the tree line).
2. Camera: a person confirms it (cause person). "Nothing" keeps it an intrusion, cause unknown.
   A person on camera with any alarm and no guard nearby is shown for checking.
3. Single alarms explained by wind, rain, a guard next to the zone, tree-line monkeys or
   background noise are recorded as `nuisance` and not shown.
4. **Zones 19-23: nothing is ever set aside** (insurer condition, from Anil). Those alarms are
   listed in a separate quiet log so they do not bury real ones.
5. A zone or a whole controller that stops reporting is a `sensor_fault`.
6. Anything else is `operator_review`. An open intrusion is never downgraded.

### How the rules were set

From the seven recorded nights and the guard register. Things the documents do not say:

- The east controller is a different product: different field names, `E-01` zone codes,
  a 0-1 intensity instead of a 0-100 level. The only protocol document covers the other one.
- The main controller's clock is about 190 s slow, so only gateway timestamps are used.
- Zone 9 has no camera.

**Limit:** the history contains only two real intrusions, so the thresholds are fitted to very
little evidence. See `NOTE_TO_CLIENT.md`.

### What has not been verified

The camera checks were never confirmed against the real sandbox cameras: `look` returned 202 but
`detection` never reported the requested zone (it showed the starting zone, or sometimes `BUSY`).
My guess is that running seven history replays at
once left stale state behind, but I could not prove it. The app only trusts a reading that shows
the zone it asked for and is stamped near the stream time, and a missing reading never lowers an
alert. The camera path was exercised against `tools/fake-sandbox.js`.

## Where AI helped, and where it was wrong

I used Claude (Claude Code) to read the sandbox documents, record and analyse the seven nights,
and write the code and tests.

**Where it was wrong:** the first rules called any three alarms averaging level 55 or more an
intrusion. Replaying all seven nights against the guard register showed a third "intrusion" at
zone 16 on a quiet night. It was monkeys: two pairs of alarms along the tree line that fell
inside the same 40-second window. The fix was a higher bar for tree-line zones
(`BURST_STRONG_MEAN_TREE`), and `test/history.test.js` now fails if it comes back.
