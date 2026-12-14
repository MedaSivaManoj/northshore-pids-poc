// The decision rules, as one pure function: features in, verdict out.
// Every verdict carries a plain-language reason so an operator, a client or a
// reviewer can see why an alarm was raised or set aside.
//
// Calibrated on the seven recorded nights (see README "How the rules were set"):
//   real intruder  = a burst of 3+ alarms in one zone within ~40 s, level 70-90
//                    (nothing else gave 2 alarms of 75+ in 60 s, or 3 of 70+ in 90 s)
//   wind           = single alarms, level ~60-65, sea side, gusts above ~45 km/h
//   rain           = many weak alarms (level <= ~35) everywhere
//   monkeys        = 1-2 alarms of level 40-80 along the tree line (zones 14-17)
//   guards         = alarms in a zone within one zone of a patrol tag
//   background     = single weak alarms at any time

import { SITE_RULES } from './site-rules.js';

export const RULES = {
  BURST_COUNT: 3,          // alarms in one zone within the window...
  BURST_WINDOW_S: 40,      // ...this many seconds
  BURST_STRONG_MEAN: 60,   // mean level for a strong burst (intruders averaged ~80)
  BURST_STRONG_MEAN_TREE: 70, // along the tree line monkeys come in pairs, so ask for more
  HARD_LEVEL: 70,          // a slow climber: this many hard hits...
  HARD_COUNT: 3,
  HARD_WINDOW_S: 90,       // ...over a longer window is an intrusion too
  PAIR_LEVEL: 75,          // two hits this hard are never set aside
  PAIR_WINDOW_S: 60,
  WIND_GUST_KMH: 40,       // gusts above this count as "windy"
  WIND_AVG_KMH: 25,
  WIND_MAX_LEVEL: 70,      // single wind alarms stay at or below this level
  RAIN_MM_H: 1,
  RAIN_MAX_LEVEL: 45,
  PATROL_MAX_LEVEL: 70,
  NOISE_MAX_LEVEL: 50,
  ANIMAL_MAX_LEVEL: 90,
  CAMERA_MIN_CONF: 0.55,   // a camera "person" verdict needs at least this
  CAMERA_INTRUDER_CONF: 0.6, // this sure of a person/vehicle, with no guard there: break-in
  PROTECTED_ZONES: SITE_RULES.PROTECTED_ZONES, // insurer: every alarm must be seen
};

const out = (classification, cause, why, extra = {}) => ({ classification, cause, why, ...extra });

/**
 * f = {
 *   zone, protectedZone, seaFacing, treeLine,
 *   n, mean, max,            // alarms in this zone within BURST_WINDOW_S, their mean/max level
 *   hardHits, pairHits,      // alarms >= HARD_LEVEL / PAIR_LEVEL within their longer windows
 *   windy, rainy, guardNear, night, hasCamera,
 *   cam: {verdict:'person'|'animal'|'vehicle'|'none'|'unknown', conf}
 * }
 */
export function decide(f) {
  const R = RULES;
  const burst = f.n >= R.BURST_COUNT;
  const strongBurst = burst && f.mean >= (f.treeLine ? R.BURST_STRONG_MEAN_TREE : R.BURST_STRONG_MEAN);
  // Also strong: hard hits spread out, or mixed with weak noise that drags the mean down.
  const strong = strongBurst || f.hardHits >= R.HARD_COUNT;
  const hits = strongBurst ? f.n : f.hardHits;
  const span = strongBurst ? R.BURST_WINDOW_S : R.HARD_WINDOW_S;
  const camPerson = f.cam.verdict === 'person' && f.cam.conf >= R.CAMERA_MIN_CONF;
  const camAnimal = f.cam.verdict === 'animal' && f.cam.conf >= R.CAMERA_MIN_CONF;
  const camVehicle = f.cam.verdict === 'vehicle' && f.cam.conf >= R.CAMERA_MIN_CONF;
  // Site rule: at night only guards and the supervisor may be at the fence.
  const intruderSeen = f.night && !f.guardNear && (f.cam.verdict === 'person' || f.cam.verdict === 'vehicle') && f.cam.conf >= R.CAMERA_INTRUDER_CONF;

  let v;

  if (strong) {
    // The alarms already say intrusion; even a faint sighting (dark, rain) names the cause.
    if (f.cam.verdict === 'person') v = out('intrusion', 'person', `${hits} strong alarms in one zone and the camera sees a person`);
    else if (camAnimal) v = out('operator_review', 'animal', `${hits} strong alarms, but the camera sees an animal. Please check`);
    else if (f.guardNear) v = out('operator_review', 'patrol', `${hits} strong alarms close to a guard's tag. Please check`);
    else if (f.cam.verdict === 'none') v = out('intrusion', 'unknown', `${hits} strong alarms in one zone. Nothing seen on camera, so possibly a cut or tampering`);
    else v = out('intrusion', 'unknown', `${hits} strong alarms in one zone within ${span} s, ${f.hasCamera ? 'no camera reading yet' : 'no camera here can be relied on'}`);
  } else if (intruderSeen) {
    v = out('intrusion', f.cam.verdict === 'person' ? 'person' : 'unknown', `Alarm, and the camera sees a ${f.cam.verdict} where nobody is allowed at night`);
  } else if (burst) {
    v = out('operator_review', f.rainy ? 'weather' : 'unknown', `${f.n} alarms in one zone within ${R.BURST_WINDOW_S} s, weaker than an intrusion`);
  } else if ((camPerson || camVehicle) && !f.guardNear) {
    v = out('operator_review', camPerson ? 'person' : 'unknown', `Alarm and the camera sees a ${f.cam.verdict}`);
  } else if (f.pairHits >= 2) {
    v = out('operator_review', f.guardNear ? 'patrol' : 'unknown', `${f.pairHits} very strong alarms in one zone within ${R.PAIR_WINDOW_S} s. Monkeys and wind have not done that here. Please check`);
  } else if (f.windy && f.max <= R.WIND_MAX_LEVEL) {
    v = out('nuisance', 'weather', 'Wind: single alarm at a level typical of gusts');
  } else if (f.rainy && f.max <= R.RAIN_MAX_LEVEL) {
    v = out('nuisance', 'weather', 'Rain: weak alarm');
  } else if (f.guardNear && f.max <= R.PATROL_MAX_LEVEL) {
    v = out('nuisance', 'patrol', 'A guard is next to this zone');
  } else if (f.treeLine && !f.windy && f.max <= R.ANIMAL_MAX_LEVEL) {
    v = out('nuisance', 'animal', 'Tree-line zone: monkeys, no person on camera');
  } else if (!f.windy && !f.rainy && f.max <= R.NOISE_MAX_LEVEL) {
    v = out('nuisance', 'unknown', 'Single weak alarm, calm weather: background noise');
  } else {
    v = out('operator_review', f.windy ? 'weather' : 'unknown', 'Alarm stronger than weather or patrol would explain. Please check');
  }

  // Insurer rule (Anil Rao, 12 Dec): every alarm in zones 19-23 must reach the operator.
  if (f.protectedZone && v.classification === 'nuisance') {
    v = out('operator_review', v.cause, `${v.why}. Shown because insurer requires every alarm in zones 19-23 to be seen`, { forced: true });
  }

  // Ask the camera when it could change the answer.
  v.wantsCamera =
    f.hasCamera &&
    (v.classification === 'intrusion' ||
      v.classification === 'operator_review' ||
      (v.classification === 'nuisance' && f.treeLine) ||
      (strong && f.cam.verdict === 'unknown'));
  return v;
}
