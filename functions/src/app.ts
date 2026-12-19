import "./config/env.bootstrap";
import express from "express";
import cors, { type CorsOptions } from "cors";
import helmet from "helmet";
import morgan from "morgan";
import swaggerUi from "swagger-ui-express";
import routes from "./routes";
import publicPaymentsRoutes from "./routes/payments-public.routes";
import { errorHandler, notFoundHandler } from "./utils/error-handler";
import { getSwaggerSpec } from "./config/swagger.config";
import { requestContextMiddleware } from "./middleware/request-context.middleware";
import { clientOriginMiddleware } from "./middlewares/client-origin.middleware";
import {
  blockDebugInProduction,
  optionalAppCheckMiddleware,
} from "./utils/middlewares";
import { getAllowedCorsOriginsWithStore } from "./config/cors.config";

/** Orígenes de desarrollo local (Swagger UI en /api-docs, front en otro puerto, etc.). */
const LOCAL_DEV_ORIGIN_PATTERN =
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

const buildCorsOptions = (): CorsOptions => {
  const allowedOrigins = getAllowedCorsOriginsWithStore();
  const isCloudRuntime = Boolean(
    process.env.K_SERVICE || process.env.FUNCTION_NAME,
  );
  const isLocalDevRuntime =
    !isCloudRuntime && process.env.NODE_ENV !== "production";

  if (allowedOrigins.length === 0) {
    if (isLocalDevRuntime) {
      return { origin: true, credentials: true };
    }

    return { origin: false, credentials: true };
  }

  return {
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }

      // En local, Swagger UI se sirve desde http://localhost:PORT y manda ese
      // Origin en los POST; se acepta cualquier localhost sin tocar la lista
      // de producción. En cloud/producción la lista sigue siendo estricta.
      if (isLocalDevRuntime && LOCAL_DEV_ORIGIN_PATTERN.test(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error(`Origen no permitido por CORS: ${origin}`));
    },
    credentials: true,
  };
};

let corsOptionsCache: CorsOptions | null = null;

const getCorsOptions = (): CorsOptions => {
  if (!corsOptionsCache) {
    corsOptionsCache = buildCorsOptions();
  }

  return corsOptionsCache;
};

const app = express();
const isProductionRuntime =
  process.env.NODE_ENV === "production" ||
  Boolean(process.env.K_SERVICE || process.env.FUNCTION_NAME);

app.use(
  helmet({
    hsts: isProductionRuntime
      ? { maxAge: 31536000, includeSubDomains: true, preload: true }
      : false,
  }),
);
app.use((req, res, next) => cors(getCorsOptions())(req, res, next));
app.use(requestContextMiddleware);
app.use(clientOriginMiddleware);
app.use(blockDebugInProduction);

/** Cloud Functions v2 named `api` strips the function segment; restore Express `/api` prefix. */
app.use((req, _res, next) => {
  const path = req.path || "";
  if (path && !path.startsWith("/api")) {
    const queryIndex = req.url.indexOf("?");
    const query = queryIndex >= 0 ? req.url.slice(queryIndex) : "";
    req.url = `/api${path}${query}`;
  }
  next();
});

app.use(optionalAppCheckMiddleware);
app.use("/api/stripe/webhook", express.raw({ type: "application/json" }));
app.use("/api/pagos/webhook", express.raw({ type: "application/json" }));
app.use("/api/webhooks/aplazo", express.raw({ type: "application/json" }));

const isMultipart = (req: express.Request) => {
  const contentType = req.headers["content-type"] || "";
  return contentType.includes("multipart/form-data");
};

const isNotMultipart = (req: express.Request) => {
  return !isMultipart(req);
};

app.use((req, _res, next) => {
  const rawBody = (req as express.Request & { rawBody?: Buffer }).rawBody;
  if (isMultipart(req) && Buffer.isBuffer(rawBody) && rawBody.length > 0) {
    req.body = rawBody;
  }
  next();
});

app.use(express.raw({
  type: (req) => isMultipart(req as express.Request),
  limit: "55mb",
}));

app.use((req, res, next) => {
  if (isNotMultipart(req)) {
    express.json({ limit: "32mb" })(req, res, next);
  } else {
    next();
  }
});

app.use((req, res, next) => {
  if (isNotMultipart(req)) {
    express.urlencoded({ limit: "32mb", extended: true })(req, res, next);
  } else {
    next();
  }
});

// Morgan: Logger de peticiones HTTP (solo en desarrollo)
if (process.env.NODE_ENV === "development") {
  app.use(morgan("dev"));
}

// Swagger UI - solo en desarrollo/local (no exponer en producción)
if (!isProductionRuntime) {
  app.use(
    "/api-docs",
    swaggerUi.serve,
    swaggerUi.setup(getSwaggerSpec(), {
      customCss: ".swagger-ui .topbar { display: none }",
      customSiteTitle: "Tienda Club León - API Docs",
      // Conserva el token pegado en "Authorize" al recargar /api-docs.
      swaggerOptions: { persistAuthorization: true },
    }),
  );
}

app.use(publicPaymentsRoutes);
app.use("/api", routes);

// Middleware para rutas no encontradas (404)
app.use(notFoundHandler);

// Middleware global de errores
app.use(errorHandler);

export default app;
