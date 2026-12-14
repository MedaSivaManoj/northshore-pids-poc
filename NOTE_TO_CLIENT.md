# Fence alarms at Plant 2: proof of concept

To: Anil Rao, Head of Security, Northshore Chemicals

Anil,

**What it does.** It reads your alarms, weather and guard tags live. **Act on these** shows the operator break-ins, faults and alarms to check, with the zone and who to radio. A **tank farm log** lists every alarm in zones 19 to 23, as your insurer requires. A zone switched off at night is raised, and a person on camera with no guard there counts as a break-in. Everything else is recorded but kept off the screen.

**How it did on 1 to 7 December** (1,150 alarms):

- It raised both break-ins in that record, zone 24 on 3 December and zone 12 on 7 December, each within 16 seconds of the first alarm.
- It raised the zone 3 fault, with no false break-in alerts.
- About 9 in 10 alarms stayed off the screen. "Act on these" had 5 items in seven nights, and the tank farm log about 12 a night.

I built the rules on those same seven nights, which held only two break-ins, so expect worse on new nights.

**What is real and what is not.** Every feed and camera so far is simulated, and nothing is connected to your site. "Dealt with" only clears the screen: it calls nobody and records nothing. After a restart the screen, including the tank farm log, starts empty, and alarms sent while it was off are lost.

**Risks**

- **It can miss a careful intruder.** It recognises a break-in from three strong alarms in one zone within about 90 seconds. Two very strong ones show as "check". A single alarm, or faint ones far apart, may be set aside, especially in wind or rain, beside a guard, or among the monkeys (zones 14 to 17).
- **The camera check is unproven.** In my testing your cameras never arrived at the zone asked for. It works only against my own stand-in.
- **Zones 9 to 13 have no usable camera.** Zone 9 has none, and camera 4 is pointing at the sky, so the app ignores it. The 7 December intruder was at zone 12.
- **The east fence is undocumented.** I worked out its messages from what it sent. A change by that contractor could stop it being read.
- **Keep your alarm panel and monitors running** until this has earned trust.

**Do these now, whatever you decide**

- Get someone up the pole to fix camera 4.
- Set the clock on your main alarm controller. It is about 3 minutes slow.
- Ask your insurer about zones 24 to 26. The 3 December cut was at zone 24, just outside the stretch they named.

**What a first phase needs from you**

- The east controller's documents, or time with its contractor.
- Supervised test break-ins on each side, in calm and bad weather.
- The operator marking each alert real or false.
- Access to your alarm and camera systems inside your network, and a PC in the control room.

**How long.** About 8 weeks by my estimate: 2 to connect and check the cameras and east fence, 2 for test break-ins and tuning, and 4 running beside your current panel.
