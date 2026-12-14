// What Anil Rao (Head of Security) told us about his own site. These are facts
// about Plant 2, not tuning: when the site changes, change them here.

export const SITE_RULES = {
  // "Our insurer requires that every alarm on the tank-farm stretch, zones 19 to
  // 23, is seen by the operator. No filtering there at all." (12 Dec)
  PROTECTED_ZONES: ['Z19', 'Z20', 'Z21', 'Z22', 'Z23'],

  // "Nobody is allowed on the fence at night except our guards and the
  // supervisor. Tankers come in by day only." (14 Dec)
  // "Nobody should be working on the fence at night, so I wouldn't expect a zone
  // to be disabled then." (14 Dec)
  NIGHT_FROM_HOUR: 22,
  NIGHT_TO_HOUR: 6,

  // "Camera 4 got knocked in Tuesday's storm... it still reports... but the
  // picture looks like it's pointing at the sky." (14 Dec)
  // Remove it from this list once someone has been up the pole.
  UNTRUSTED_CAMERAS: ['C4'],
};

/** Is this stream time inside the night shift (site time, IST)? */
export function isNight(t) {
  const hour = new Date(t + 5.5 * 3600e3).getUTCHours();
  return hour >= SITE_RULES.NIGHT_FROM_HOUR || hour < SITE_RULES.NIGHT_TO_HOUR;
}
