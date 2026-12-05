import type { ZodType } from 'zod';
import { ApiError } from './errors.js';

export function parseInput<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError('INVALID_INPUT', 400, 'The request fields are invalid. Check the required values and try again.');
  return result.data;
}
