import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parseInput, uuidSchema } from './validation.js';

const common = { id: uuidSchema, label: z.string().trim().min(1).max(240), required: z.boolean() };
const rating = z.object({ ...common, type: z.literal('rating'), min: z.number().int().min(0).max(9), max: z.number().int().min(1).max(10), weight: z.number().int().min(1).max(100) }).strict().refine(value => value.max > value.min);
const text = z.object({ ...common, type: z.literal('text'), maxLength: z.number().int().min(1).max(4000) }).strict();
export const rubricDefinitionSchema = z.object({
  title: z.string().trim().min(1).max(200),
  criteria: z.array(z.union([rating, text])).min(1).max(30),
}).strict().refine(value => new Set(value.criteria.map(item => item.id)).size === value.criteria.length)
  .refine(value => value.criteria.some(item => item.type === 'rating' && item.required));

export type RubricDefinition = z.infer<typeof rubricDefinitionSchema>;

/** Canonical validated value; JSON field order from clients cannot change its digest. */
export class Rubric {
  readonly definition: RubricDefinition;
  readonly hash: string;

  constructor(input: unknown) {
    this.definition = parseInput(rubricDefinitionSchema, input);
    for (const criterion of this.definition.criteria) Object.freeze(criterion);
    Object.freeze(this.definition.criteria);
    Object.freeze(this.definition);
    this.hash = createHash('sha256').update(JSON.stringify(this.definition)).digest('hex');
    Object.freeze(this);
  }
}
