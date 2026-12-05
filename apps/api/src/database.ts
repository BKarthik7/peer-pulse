import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { StructuredLogger, createLogContext, currentLogContext, withLogContext } from '@peer-pulse/logging';
import { AppConfiguration } from './configuration.js';
import { ApiError } from './errors.js';

export type TenantDatabase = NodePgDatabase;

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly pool: Pool;

  constructor(
    @Inject(AppConfiguration) config: AppConfiguration,
    @Inject(StructuredLogger) logger: StructuredLogger,
  ) {
    this.pool = new Pool({ connectionString: config.databaseUrl, max: 10, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 });
    this.pool.on('error', error => logger.failure(error, { dependency: 'postgresql' }));
  }

  tenant<T>(tenantId: string, operation: (database: TenantDatabase) => Promise<T>): Promise<T> {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(tenantId)) {
      throw new ApiError('INVALID_TENANT', 400, 'A valid tenant identifier is required.');
    }
    return withLogContext({ ...(currentLogContext() ?? createLogContext()), tenantId }, () => this.transaction(tenantId, operation));
  }

  control<T>(operation: (database: TenantDatabase) => Promise<T>): Promise<T> {
    return this.transaction('', operation);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }

  private async transaction<T>(tenantId: string, operation: (database: TenantDatabase) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let failed = false;
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE peerpulse_app');
      await client.query("SELECT set_config('pulse.tenant_id', $1, true)", [tenantId]);
      const result = await operation(drizzle(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        failed = true;
      }
      throw error;
    } finally {
      client.release(failed);
    }
  }
}

@Global()
@Module({ providers: [DatabaseService], exports: [DatabaseService] })
export class DatabaseModule {}
