/**
 * Tutoring and music lessons (owner, 2026-12-24): attendance (came, late, missed), a short note with what to practice,
 * and make-up lessons. For a missed lesson the teacher picks each time: charge it, don't charge, or owe a make-up.
 */
export const LESSON_ATTENDANCE = [
  { id: "came", label: "Came" },
  { id: "late", label: "Came late" },
  { id: "missed", label: "Missed" },
] as const;
export type LessonAttendance = (typeof LESSON_ATTENDANCE)[number]["id"];

export const MISSED_CHOICES = [
  { id: "charge", label: "Charge for it", hint: "The lesson's price is added to what they owe." },
  { id: "free", label: "Don't charge", hint: "Nothing is owed." },
  { id: "makeup", label: "Make-up lesson", hint: "Counts as a lesson you owe them. Not charged now." },
] as const;
export type MissedChoice = (typeof MISSED_CHOICES)[number]["id"];

export interface LessonNote {
  /** What was covered. */
  covered: string;
  /** Homework or practice. */
  practice: string;
  /** Only the student's teachers and the owner see it, never the family. */
  privateNote: string;
}
export const EMPTY_LESSON_NOTE: LessonNote = { covered: "", practice: "", privateNote: "" };
export const LESSON_NOTE_MAX = 4000;
export const lessonNoteEmpty = (n: LessonNote): boolean => !n.covered.trim() && !n.practice.trim() && !n.privateNote.trim();

export const attendanceLabel = (a: LessonAttendance): string => LESSON_ATTENDANCE.find((x) => x.id === a)!.label;
/** "Missed, make-up owed" and the like, for lists. */
export function attendanceText(a: LessonAttendance | null, choice: MissedChoice | null, madeUp: boolean): string {
  if (!a) return "Not marked";
  if (a !== "missed") return attendanceLabel(a);
  return choice === "charge" ? "Missed, charged" : choice === "makeup" ? (madeUp ? "Missed, made up" : "Missed, make-up owed") : "Missed, not charged";
}

/** Whether a service is most likely a lesson: the box on the Services screen starts ticked. */
export const looksLikeLesson = (name: string, specialty: string | null | undefined): boolean =>
  specialty === "tutor" || specialty === "music_teacher" || /\b(lessons?|tutor(ing)?)\b/i.test(name);
