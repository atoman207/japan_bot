import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { ValidationPipe, Logger } from '@nestjs/common';
import { AppModule } from './app.module';

async function bootstrap() {
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ logger: false }),
  );

  const origins = (process.env.CORS_ORIGIN ?? 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.enableCors({ origin: origins, credentials: true });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  // Lifecycle hooks so OnModuleDestroy callbacks (e.g. closing the shared
  // Playwright browser) actually run when nest --watch restarts us.
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port, '0.0.0.0');
  logger.log(`Backend listening on http://localhost:${port}/api`);

  // Belt-and-braces: on Windows, nest --watch sometimes forwards SIGTERM
  // unevenly. Explicitly close the Nest app on common termination signals
  // so the TCP listener is released and the next start doesn't trip
  // EADDRINUSE on port 4000.
  let shuttingDown = false;
  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.log(`received ${signal} — shutting down`);
    try { await app.close(); } catch (err) {
      logger.error(`shutdown error: ${(err as Error).message}`);
    } finally {
      process.exit(0);
    }
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGUSR2'] as const) {
    process.once(sig, () => void shutdown(sig));
  }
  process.on('uncaughtException', (err) => {
    logger.error(`uncaughtException (non-fatal): ${err.stack ?? err.message}`);
  });
  process.on('unhandledRejection', (reason) => {
    logger.error(`unhandledRejection (non-fatal): ${String(reason)}`);
  });
}

bootstrap();
