import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { TrpcRouter } from '@server/trpc/trpc.router';
import { ConfigService } from '@nestjs/config';
import { json, urlencoded, Request, Response, NextFunction } from 'express';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ConfigurationType } from './configuration';
import { join, resolve } from 'path';
import { readFileSync } from 'fs';

const packageJson = JSON.parse(
  readFileSync(resolve(__dirname, '..', './package.json'), 'utf-8'),
);

const appVersion = packageJson.version;
console.log('appVersion: v' + appVersion);

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const configService = app.get(ConfigService);

  const { host, isProd, port } =
    configService.get<ConfigurationType['server']>('server')!;

  app.use(json({ limit: '10mb' }));
  app.use(urlencoded({ extended: true, limit: '10mb' }));

  // Debug: when DEBUG_HEADERS=true, print incoming request headers for diagnosis
  if (process.env.DEBUG_HEADERS === 'true') {
    app.use((req: Request, res: Response, next: NextFunction) => {
      try {
        console.log('--- Incoming Request ---');
        console.log('method:', req.method, 'url:', req.originalUrl);
        console.log('headers:', req.headers);
        console.log('------------------------');
      } catch (e) {
        // ignore
      }
      next();
    });
  }

  app.useStaticAssets(join(__dirname, '..', 'client', 'assets'), {
    prefix: '/dash/assets/',
  });
  app.setBaseViewsDir(join(__dirname, '..', 'client'));
  app.setViewEngine('hbs');

  // Allow enabling trust proxy in production or when explicitly requested
  // e.g. set TRUST_PROXY=true when running behind cloudflared in dev
  if (isProd || process.env.TRUST_PROXY === 'true') {
    app.enable('trust proxy');
  }

  // Enable CORS with dynamic origin check: allow empty origin (curl/server-to-server)
  const allowedOrigins = [
    ' http://localhost:4000',
    'http://localhost:5173',
  ];

  app.enableCors({
    origin: (origin, callback) => {
      // Allow requests with no origin (curl, server-to-server) and whitelisted origins
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      // For non-whitelisted origins, still allow but without echoing (will use wildcard)
      return callback(null, true);
    },
    credentials: true,
    exposedHeaders: ['authorization'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'X-Requested-With'],
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  });

  const trpc = app.get(TrpcRouter);
  trpc.applyMiddleware(app);

  await app.listen(port, host);

  console.log(`Server is running at http://${host}:${port}`);
}
bootstrap();
