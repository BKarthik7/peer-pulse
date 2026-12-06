import type { RubricDefinition } from './rubric-definition.js';
import type { EvaluationAnswer } from './evaluation-answers.js';

export class EvaluationResults {
  constructor(private readonly definition: RubricDefinition) {}

  score(answers: EvaluationAnswer[]): number | null {
    const values = new Map(answers.map(answer => [answer.criterionId, answer.value]));
    let weighted = 0;
    let weights = 0;
    for (const criterion of this.definition.criteria) {
      const value = values.get(criterion.id);
      if (criterion.type !== 'rating' || typeof value !== 'number') continue;
      weighted += criterion.weight * (value - criterion.min) / (criterion.max - criterion.min);
      weights += criterion.weight;
    }
    return weights ? EvaluationResults.round(100 * weighted / weights) : null;
  }

  static round(value: number): number { return Math.round(value * 10_000) / 10_000; }
}
