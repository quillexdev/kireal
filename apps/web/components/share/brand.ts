/**
 * Kireal's mark is a K made of one upright line, the face of a coin, and one streak that breaks at its end. It stands on
 * a field of 32, where every corner is on an even number, every gap is 2 wide and every slope is 45 degrees. That keeps it
 * sharp from 16 pixels on. Every picture of the mark comes from here (brand.test.ts names the files).
 */
export const MARK = {
  upright: "M2 2h4v28H2z",
  streak: "M22 2h8L16 16l4 4h-8l-4-4zM14 22h8l4 4h-8zM20 28h8l2 2h-8z",
} as const;

/** The name next to the mark, on a field of 108 by 32: the outlines of Instrument Sans 600, so it needs no font. */
export const NAME = {
  path: [
    "M62 720v-720h130v309l305-309h175l-355 346l375 374h-179l-321-334v334z",
    "M734 720v-510h126v510zM728 126v-139h137v139z",
    "M969 720v-510h123v94q18-44 51-70q43-34 103-34q21 0 30 4v119q-5-2-14-2.5q-9-0.5-22-0.5q-73 0-109 32q-36 32-36 102v266z",
    "M1552 730q-81 0-141.5-34q-60.5-34-94-94q-33.5-60-33.5-138q0-78 33.5-137.5q33.5-59.5 93.5-93q60-33.5 140-33.5q76 0 132 31.5q56 31.5 87 88.5q31 57 31 133q0 14-1 26q-1 12-3 24h-385q7 55 36 88q37 44 106 44q40 0 70-15q30-15 44-46h119q-25 72-84.5 114q-59.5 42-149.5 42zM1413 415h259q-5-54-32-84q-33-36-92-36q-64 0-101 44q-25 29-34 76z",
    "M2179 720q-5-20-7-44q-2-16-3-36q-20 39-55 61q-46 29-112 29q-77 0-122.5-38.5q-45.5-38.5-45.5-103.5q0-70 51-111q51-41 144-55l136-21v-25q0-40-22.5-60.5q-22.5-20.5-68.5-20.5q-45 0-71.5 16.5q-26.5 16.5-32.5 47.5h-121q8-71 68-115q60-44 161-44q105 0 159 47.5q54 47.5 54 139.5v231q0 24 3.5 49q3.5 25 10.5 53zM2165 481l-115 18q-45 7-67.5 25q-22.5 18-22.5 50q0 29 21 44.5q21 15.5 58 15.5q54 0 90-27q36-27 36-66z",
    "M2394 720v-720h126v720z",
  ].join(""),
  transform: "translate(43 7) scale(.025)",
} as const;
