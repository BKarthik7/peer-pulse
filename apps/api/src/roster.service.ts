import { Inject, Injectable } from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import type { Principal } from '@peer-pulse/contracts';
import { AuthorizationPolicy } from './authorization.js';
import { RosterRepository, type ParsedRoster } from './roster.repository.js';
import { oidcSubjectSchema } from './validation.js';
import { hashToken } from './security.js';
import { ApiError } from './errors.js';

const rowSchema = z.object({ subject: oidcSubjectSchema, display_name: z.string().trim().min(1).max(200), student_reference: z.string().trim().max(50).optional() }).strict();

@Injectable()
export class RosterService {
  constructor(@Inject(RosterRepository) private readonly repository: RosterRepository, @Inject(AuthorizationPolicy) private readonly policy: AuthorizationPolicy) {}

  preview(principal: Principal, classId: string, csv: string) {
    this.policy.require(principal, 'classes.manage');
    return this.repository.preview(principal, classId, this.parse(csv));
  }

  save(principal: Principal, classId: string, csv: string, digest: string) {
    this.policy.require(principal, 'classes.manage');
    const parsed = this.parse(csv);
    if (parsed.digest !== digest) throw new ApiError('ROSTER_CHANGED', 409, 'The CSV changed after its preview. Preview the updated file before importing.');
    return this.repository.save(principal, classId, parsed);
  }

  list(principal: Principal, classId: string) {
    this.policy.require(principal, 'sessions.join');
    return this.repository.list(principal, classId);
  }

  private parse(csv: string): ParsedRoster {
    let records: Record<string, string>[];
    try {
      records = parse(csv, {
        bom: true,
        trim: true,
        skip_empty_lines: true,
        max_record_size: 4096,
        columns: (headers: string[]) => {
          if (new Set(headers).size !== headers.length || !headers.includes('subject') || !headers.includes('display_name') || headers.some(header => !['subject', 'display_name', 'student_reference'].includes(header))) throw new Error('Invalid headers');
          return headers;
        },
      });
    } catch {
      throw new ApiError('CSV_INVALID', 400, 'Use valid CSV with subject, display_name, and optional student_reference columns.');
    }
    if (!records.length || records.length > 500) throw new ApiError('ROSTER_SIZE_INVALID', 400, 'Import between one and five hundred students per batch.');
    const result: ParsedRoster = { digest: hashToken(csv), rowCount: records.length, rows: [], errors: [] };
    for (const [index, record] of records.entries()) {
      const row = rowSchema.safeParse(record);
      if (!row.success) {
        const fields = [...new Set(row.error.issues.map(issue => String(issue.path[0] ?? 'row')))];
        result.errors.push({ row: index + 2, message: `Invalid values in ${fields.join(', ')}.` });
        continue;
      }
      result.rows.push({ row: index + 2, subject: row.data.subject, displayName: row.data.display_name, studentReference: row.data.student_reference || undefined });
    }
    return result;
  }
}
