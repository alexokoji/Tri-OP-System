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

  // The web interface (static files in frontend/) is the site itself: the address with nothing after it opens the sign-in screen, or the
  // dashboard when the person is already signed in. It used to live at /app, so that address (and every link or QR code made with it) is sent on to /.
  const web = [process.env.FRONTEND_DIR, resolve(__dirname, '../frontend'), resolve(__dirname, '../../frontend')].find((d) => d && existsSync(resolve(d, 'index.html')));
  if (web) {
    // The old offline copy that browsers hold for /app/ removes itself the next time it checks for an update.
    app.use('/app/sw.js', (_req: any, res: any) => res.type('application/javascript').set('Cache-Control', 'no-store').send(
      `self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith('triop-')).map(x=>caches.delete(x)))).then(()=>self.registration.unregister())));`));
    // The leading slashes are collapsed so a link like /app//example.com cannot send people to another site.
    app.use('/app', (req: any, res: any) => res.redirect(302, '/' + String(req.url).replace(/^\/+/, '')));
    // Notes for developers live in the same folder; they are not part of the site.
    app.use((req: any, res: any, next: any) => (/\.md$/i.test(req.path) ? res.status(404).end() : next()));
    app.useStaticAssets(web);
  }

  // The interactive API reference lists every internal endpoint, so it is off unless someone turns it on (ENABLE_API_DOCS=true). It is never shown on the live site.
  if (process.env.ENABLE_API_DOCS === 'true') {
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
  }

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
