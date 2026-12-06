import { Inject, Injectable } from '@nestjs/common';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import { DatabaseService } from './database.js';
import { oidcFlows } from './schema.js';
import { hashToken } from './security.js';

@Injectable()
export class OidcFlowRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async create(flow: { tenantId: string; state: string; browserToken: string; codeVerifier: string; nonce: string; issuer: string; clientId: string; returnPath: string }): Promise<void> {
    await this.database.tenant(flow.tenantId, async db => {
      await db.delete(oidcFlows).where(lt(oidcFlows.expiresAt, sql`now()`));
      await db.insert(oidcFlows).values({
        tenantId: flow.tenantId,
        stateHash: hashToken(flow.state),
        browserHash: hashToken(flow.browserToken),
        codeVerifier: flow.codeVerifier,
        nonce: flow.nonce,
        issuer: flow.issuer,
        clientId: flow.clientId,
        returnPath: flow.returnPath,
        expiresAt: sql`now() + interval '10 minutes'`,
      });
    });
  }

  async consume(tenantId: string, state: string, browserToken: string): Promise<typeof oidcFlows.$inferSelect | undefined> {
    return this.database.tenant(tenantId, async db => {
      const records = await db.delete(oidcFlows).where(and(
        eq(oidcFlows.tenantId, tenantId),
        eq(oidcFlows.stateHash, hashToken(state)),
        eq(oidcFlows.browserHash, hashToken(browserToken)),
        gt(oidcFlows.expiresAt, sql`now()`),
      )).returning();
      return records[0];
    });
  }
}
