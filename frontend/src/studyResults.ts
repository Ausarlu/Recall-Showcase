/** Result filters follow the latest effective grading and never reveal drafts. */
export type StudyResultFilter = "all" | "pending" | "unknown";

type Question = { graded?: boolean; result?: string };

export function filterStudyResults<T extends Question>(
  questions: T[],
  filter: StudyResultFilter,
): T[] {
  return questions.filter(
    (question) =>
      question.graded && (filter === "all" || question.result === filter),
  );
}
