import type { TenantRole } from './index.js';

export interface InstitutionView {
  id: string;
  name: string;
  slug: string;
}
export interface AcademicClassView {
  id: string;
  name: string;
  term: string;
}
export interface ProjectView {
  id: string;
  classId: string;
  title: string;
  description: string;
  maxTeamSize: number;
}
export interface RosterMemberView {
  userId: string;
  displayName: string;
  studentReference: string | null;
}
export interface MemberView {
  userId: string;
  displayName: string;
  subject: string;
  role: TenantRole;
  active: boolean;
}
export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}
export interface TeamView {
  id: string;
  projectId: string;
  name: string;
  members: Array<{ userId: string; displayName: string; active: boolean }>;
}

interface Criterion {
  id: string;
  label: string;
  required: boolean;
}
export interface RatingCriterion extends Criterion {
  type: 'rating';
  min: number;
  max: number;
  weight: number;
}
export interface TextCriterion extends Criterion {
  type: 'text';
  maxLength: number;
}
export type RubricCriterion = RatingCriterion | TextCriterion;
export interface RubricDefinition {
  title: string;
  criteria: RubricCriterion[];
}
export interface RubricVersionView {
  id: string;
  projectId: string;
  version: number;
  definition: RubricDefinition;
  definitionHash: string;
  createdBy: string;
  createdAt: string;
}
export interface RubricHistoryView {
  currentVersionId: string | null;
  versions: RubricVersionView[];
}
export interface EvaluationAnswerView {
  criterionId: string;
  value: string | number;
}
export interface EvaluationReceiptView {
  id: string;
  roundId: string;
  rubricVersionId: string;
  submittedAt: string;
  answers: EvaluationAnswerView[];
}
export interface ResultsView {
  roundId: string;
  rubric: RubricVersionView;
  counts: { eligible: number; submitted: number; pending: number };
  averageScorePercent: number | null;
  criteria: Array<RubricCriterion & { answered: number; average: number | null }>;
  responses: Array<{
    id: string;
    userId: string;
    displayName: string;
    submittedAt: string;
    answers: EvaluationAnswerView[];
    scorePercent: number | null;
  }>;
  nextCursor: string | null;
}
