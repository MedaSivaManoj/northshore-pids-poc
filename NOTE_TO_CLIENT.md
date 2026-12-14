# Fence alarms at Plant 2: proof of concept

To: Anil Rao, Head of Security, Northshore Chemicals

Anil,

**What it does.** It reads your alarms, weather and guard tags as they arrive and sorts them for the night operator. **Act on these** shows break-ins, faults and alarms to check, with the zone and who to radio. A separate **tank farm log** lists every alarm in zones 19 to 23, as your insurer requires. Everything else is recorded but kept off the screen. Following what you told me, it also raises any zone switched off at night, and treats a person on camera, with no guard there, as a break-in.

**How it did on 1 to 7 December** (1,150 alarms):

- It raised both break-ins in that record: zone 24 on 3 December and zone 12 on 7 December, in a gale. Each was marked as a break-in within 16 seconds of its first alarm.
- It raised the zone 3 fault. There were no false break-in alerts.
- About 9 in 10 alarms stayed off the screen. In seven nights, "Act on these" had 5 items. The tank farm log averaged about 12 a night.

**Read those figures with care.** I built the rules on those same seven nights, and they held only two break-ins. They will not be this good on new nights.

**What is real and what is not.** All the feeds and cameras so far are simulated. Nothing is connected to your site. "Dealt with" only clears the screen: it does not call anyone or record who pressed it. The app keeps nothing on disk. After a restart the screen, including the tank farm log, starts empty, and alarms sent while it was off are not recovered.

**Risks**

- **It can miss a careful intruder.** A break-in is recognised by three or more strong alarms in one zone. One who sets off only one or two alarms may show only as "check", or not at all, especially in wind or rain, beside a guard, or where the monkeys are (zones 14 to 17).
- **The camera check is unproven.** In my testing your cameras never arrived at the zone asked for. The check works only against my own stand-in, built from the camera guide.
- **Zones 9 to 13 have no usable camera.** Zone 9 has none, and the app ignores camera 4 while it points at the sky. The 7 December intruder was at zone 12.
- **The east fence is undocumented.** I worked out its messages from what it sent. A change by that contractor could stop it being read.
- **Keep your alarm panel and monitors running** alongside this until it has earned trust.

**Three things to do now, whatever you decide**

- Get someone up the pole to fix camera 4. Then tell us, so the app can use it again.
- The clock on your main alarm controller is about 3 minutes slow. That will confuse any investigation.
- Ask your insurer about zones 24 to 26. The 3 December cut was at zone 24, just outside the stretch they named.

**What a first phase needs from you**

- The east controller's documents, or time with its contractor.
- Supervised test break-ins on each side of the fence, in calm and in bad weather.
- The operator marking each alert real or false.
- A connection to your alarm and camera systems inside your isolated network, and a PC in the control room.

**How long.** My estimate is about 8 weeks: 2 to connect and check the cameras and east fence, 2 for test break-ins and tuning, and 4 running beside your current panel. Then you decide whether the operator relies on it.
