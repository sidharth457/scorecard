export const GRADES = ["A1", "A2", "A3", "B1", "B2", "B3", "C1", "C2", "C3", "D1", "D2", "D3", "E"] as const;
export type Grade = (typeof GRADES)[number];

/** Lowest score that earns each grade. */
export const GRADE_FLOOR: Record<Grade, number> = {
  A1: 90, A2: 85, A3: 80, B1: 75, B2: 70, B3: 65, C1: 60, C2: 55, C3: 50, D1: 45, D2: 40, D3: 30, E: 0,
};

export const GRADE_MEANING: Record<Grade, string> = {
  A1: "Strongest financial condition on everything measured.",
  A2: "Very low risk, with no material weak signals.",
  A3: "Low risk, with at most an isolated weak signal.",
  B1: "Sound condition with a few soft spots.",
  B2: "Acceptable condition, with early warning signs.",
  B3: "Moderate risk, with several warning signs.",
  C1: "Elevated risk, with weak signals on more than one metric.",
  C2: "Elevated risk, with persistent weakness in the main metrics.",
  C3: "High risk, with broad weakness in the main metrics.",
  D1: "Distressed. The metrics closest to a missed payment are weak.",
  D2: "Distressed. The weakness is broad and persistent.",
  D3: "Deep distress. Most of the main metrics are failing.",
  E: "Severe distress across the main metrics.",
};

export const gradeFor = (score: number): Grade => GRADES.find((g) => score >= GRADE_FLOOR[g]) ?? "E";
