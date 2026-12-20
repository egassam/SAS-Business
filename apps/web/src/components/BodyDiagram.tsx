/** The body figure's areas, drawn by the body map (`BodyMap.tsx`). */

export type Shape = { x: number; y: number; w: number; h: number; r?: number };

// A simple figure on a 100 x 220 grid; each view is drawn at its own offset.
export const FRONT: Record<string, Shape> = {
  head: { x: 38, y: 2, w: 24, h: 26, r: 12 },
  neck_front: { x: 44, y: 28, w: 12, h: 8 },
  shoulder_l: { x: 60, y: 36, w: 16, h: 12, r: 6 },
  shoulder_r: { x: 24, y: 36, w: 16, h: 12, r: 6 },
  chest: { x: 34, y: 36, w: 32, h: 26 },
  abdomen: { x: 36, y: 62, w: 28, h: 26 },
  arm_l: { x: 68, y: 48, w: 10, h: 44, r: 5 },
  arm_r: { x: 22, y: 48, w: 10, h: 44, r: 5 },
  hand_l: { x: 68, y: 92, w: 10, h: 14, r: 4 },
  hand_r: { x: 22, y: 92, w: 10, h: 14, r: 4 },
  hip_l: { x: 50, y: 88, w: 16, h: 14 },
  hip_r: { x: 34, y: 88, w: 16, h: 14 },
  thigh_front_l: { x: 51, y: 102, w: 14, h: 40, r: 6 },
  thigh_front_r: { x: 35, y: 102, w: 14, h: 40, r: 6 },
  knee_l: { x: 51, y: 142, w: 14, h: 12, r: 6 },
  knee_r: { x: 35, y: 142, w: 14, h: 12, r: 6 },
  shin_l: { x: 52, y: 154, w: 12, h: 42, r: 5 },
  shin_r: { x: 36, y: 154, w: 12, h: 42, r: 5 },
  foot_l: { x: 52, y: 196, w: 14, h: 12, r: 4 },
  foot_r: { x: 34, y: 196, w: 14, h: 12, r: 4 },
};
export const BACK: Record<string, Shape> = {
  neck_back: { x: 44, y: 28, w: 12, h: 8 },
  upper_back: { x: 32, y: 36, w: 36, h: 22 },
  mid_back: { x: 34, y: 58, w: 32, h: 18 },
  lower_back: { x: 36, y: 76, w: 28, h: 14 },
  glute_r: { x: 50, y: 90, w: 16, h: 18, r: 6 },
  glute_l: { x: 34, y: 90, w: 16, h: 18, r: 6 },
  hamstring_r: { x: 51, y: 108, w: 14, h: 40, r: 6 },
  hamstring_l: { x: 35, y: 108, w: 14, h: 40, r: 6 },
  calf_r: { x: 52, y: 152, w: 12, h: 42, r: 5 },
  calf_l: { x: 36, y: 152, w: 12, h: 42, r: 5 },
};
