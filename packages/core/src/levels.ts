/** Levels or belts (owner, 2026-12-24): a studio names its own, in order, and sets each student's with the date. */
export const MAX_LEVELS = 40;

export function levelNameProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return "Enter a name, like Yellow belt or Beginner.";
  if (n.length > 40) return "Keep the name to 40 letters or fewer.";
  return null;
}

/** Ready lists to start from; the studio changes them however it likes. */
export const LEVEL_STARTERS: ReadonlyArray<{ id: string; name: string; levels: readonly string[]; kinds: readonly string[] }> = [
  { id: "belts", name: "Belts", levels: ["White belt", "Yellow belt", "Orange belt", "Green belt", "Blue belt", "Purple belt", "Brown belt", "Black belt"], kinds: ["martial_arts"] },
  { id: "levels", name: "Beginner to advanced", levels: ["Beginner", "Intermediate", "Advanced"], kinds: ["yoga", "pilates", "dance"] },
  { id: "numbers", name: "Level 1 to 6", levels: ["Level 1", "Level 2", "Level 3", "Level 4", "Level 5", "Level 6"], kinds: ["gymnastics"] },
];

/** The ready lists, the one that fits the kind of studio first. */
export const levelStartersFor = (kindId: string | null | undefined) => [...LEVEL_STARTERS].sort((a, b) => Number(b.kinds.includes(kindId ?? "")) - Number(a.kinds.includes(kindId ?? "")));
