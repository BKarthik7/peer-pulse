import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parseInput, uuidSchema } from './validation.js';
import type { RubricDefinition } from './rubric-definition.js';
import { ApiError } from './errors.js';

export const evaluationInput = z.object({
  id: uuidSchema,
  answers: z.array(z.object({ criterionId: uuidSchema, value: z.union([z.number().finite(), z.string().max(4000)]) }).strict()).max(30),
}).strict();
export type EvaluationInput = z.infer<typeof evaluationInput>;
export type EvaluationAnswer = EvaluationInput['answers'][number];

/** Validates against the frozen definition and orders answers by rubric criterion. */
export class EvaluationAnswers {
  readonly answers: EvaluationAnswer[];
  readonly hash: string;

  constructor(definition: RubricDefinition, input: unknown) {
    const { answers } = parseInput(evaluationInput, input);
    const submitted = new Map(answers.map(answer => [answer.criterionId, answer.value]));
    if (submitted.size !== answers.length || answers.some(answer => !definition.criteria.some(criterion => criterion.id === answer.criterionId))) this.invalid();
    this.answers = [];
    for (const criterion of definition.criteria) {
      const value = submitted.get(criterion.id);
      if (value === undefined || value === '') {
        if (criterion.required) this.invalid();
        continue;
      }
      if (criterion.type === 'rating') {
        if (typeof value !== 'number' || !Number.isInteger(value) || value < criterion.min || value > criterion.max) this.invalid();
      } else if (typeof value !== 'string' || value.length > criterion.maxLength || (criterion.required && !value.trim())) this.invalid();
      this.answers.push(Object.freeze({ criterionId: criterion.id, value }));
    }
    Object.freeze(this.answers);
    this.hash = createHash('sha256').update(JSON.stringify(this.answers)).digest('hex');
    Object.freeze(this);
  }

  private invalid(): never { throw new ApiError('INVALID_EVALUATION', 400, 'Check the required rubric fields, rating bounds and text limits.'); }
}
