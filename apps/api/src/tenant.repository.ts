import { Inject, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Principal } from '@peer-pulse/contracts';
import { DatabaseService } from './database.js';
import { identities, memberships, tenants } from './schema.js';

@Injectable()
export class TenantRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async findBySlug(slug: string): Promise<typeof tenants.$inferSelect | undefined> {
    return this.database.control(async db => {
      const records = await db.select().from(tenants).where(and(eq(tenants.slug, slug), eq(tenants.enabled, true)));
      return records[0];
    });
  }

  async principal(tenantId: string, issuer: string, subject: string): Promise<Principal | undefined> {
    return this.database.tenant(tenantId, async db => {
      const records = await db.select({
        tenantId: memberships.tenantId,
        userId: identities.id,
        role: memberships.role,
        displayName: identities.displayName,
      }).from(memberships)
        .innerJoin(identities, eq(identities.id, memberships.userId))
        .innerJoin(tenants, eq(tenants.id, memberships.tenantId))
        .where(and(
          eq(memberships.tenantId, tenantId),
          eq(memberships.active, true),
          eq(tenants.enabled, true),
          eq(identities.issuer, issuer),
          eq(identities.subject, subject),
        ));
      return records[0];
    });
  }
}
