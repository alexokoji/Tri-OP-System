import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { INestApplication, Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { patchNestJsSwagger } from 'nestjs-zod';
import { AppModule } from './app.module';
import { cfg } from './config';
import { JobsService } from './platform/jobs/jobs.service';
import { seedDemo } from './seed/demo.seed';
import { seedDemoExtras } from './seed/extras.seed';

export async function createApp(opts: { logger?: boolean; seed?: boolean; startJobs?: boolean; lazyJobs?: boolean } = {}): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true, logger: opts.logger === false ? false : ['error', 'warn', 'log'] });
  app.enableCors({ origin: process.env.CORS_ORIGIN?.split(',') ?? true, credentials: true });
  app.set('trust proxy', 1);

  // The web interface (static files in frontend/) is served at /app.
  const web = [process.env.FRONTEND_DIR, resolve(__dirname, '../frontend'), resolve(__dirname, '../../frontend')].find((d) => d && existsSync(resolve(d, 'index.html')));
  if (web) app.useStaticAssets(web, { prefix: '/app' });

  patchNestJsSwagger();
  const doc = SwaggerModule.createDocument(app, new DocumentBuilder()
    .setTitle('Tri-OP Management System API')
    .setDescription('Backend for Triconna Real Estate. Money is in kobo (integer). Dates are ISO 8601.')
    .setVersion('0.1.0').addBearerAuth().build());
  // On serverless hosts the Swagger UI assets are loaded from a CDN (static files from node_modules are not bundled there).
  const cdn = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.17.14';
  SwaggerModule.setup('docs', app, doc, {
    jsonDocumentUrl: 'openapi.json',
    swaggerOptions: { persistAuthorization: true },
    ...(process.env.VERCEL ? { customCssUrl: `${cdn}/swagger-ui.css`, customJs: [`${cdn}/swagger-ui-bundle.js`, `${cdn}/swagger-ui-standalone-preset.js`] } : {}),
  });

  if (opts.seed && cfg.demoMode) {
    await app.init();
    const r = await seedDemo(app);
    if (r.seeded) new Logger('Seed').log('Demo data created');
    // Skipped under the test runner so the specs see the same base data they always have.
    if (process.env.JEST_WORKER_ID === undefined) await seedDemoExtras(app);
  }
  if (opts.lazyJobs) {
    const jobs = app.get(JobsService);
    app.use((_req: any, _res: any, next: any) => { jobs.tickIfDue().finally(next); });
  }
  if (opts.startJobs) app.get(JobsService).start();
  return app;
}
