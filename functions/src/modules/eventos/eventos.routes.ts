import { Router } from "express";
import { handleMultipart } from "../../middleware/multipart-handler";
import { createSimpleRateLimiter } from "../../middleware/rate-limit.middleware";
import {
  validateBody,
  validateParams,
  validateQuery,
  verifyRole,
} from "../../middleware/validation.middleware";
import { authMiddleware } from "../../utils/middlewares";
import * as admin from "./controllers/eventos.admin.controller";
import * as aficionado from "./controllers/eventos.aficionado.controller";
import { EVENTOS_STAFF_ROLES } from "./eventos.model";
import {
  estatusEventoSchema,
  eventoParamsSchema,
  exclusionSchema,
  finalizarPartidaSchema,
  guardarEventoSchema,
  iniciarPartidaSchema,
  paginaQuerySchema,
  participanteParamsSchema,
  partidaParamsSchema,
  partidasQuerySchema,
  personasQuerySchema,
  progresoPartidaSchema,
  revisionPartidaSchema,
} from "./eventos.validators";
import { PORTADA_MAX_BYTES, PORTADA_MIME_TYPES } from "./services/portada.service";

/**
 * Límite por persona. No usa la clave por defecto porque incluye la cabecera
 * de App Check sin verificar, y cambiarla bastaría para esquivarlo.
 */
const limitar = (nombre: string, maxRequests: number) =>
  createSimpleRateLimiter({
    keyPrefix: `eventos-${nombre}`,
    windowMs: 60_000,
    maxRequests,
    resolveKey: (req) => req.user!.uid,
  });

const personal = [authMiddleware, verifyRole(EVENTOS_STAFF_ROLES)];
const conId = validateParams(eventoParamsSchema);
const conPartida = validateParams(partidaParamsSchema);
const conParticipante = validateParams(participanteParamsSchema);
const conPagina = validateQuery(paginaQuerySchema);
const conBusqueda = validateQuery(personasQuerySchema);

const router = Router();

// --------------------------------------------------------------- Aficionado
router.get("/me/disponibles", authMiddleware, aficionado.disponibles);
router.get("/me/:id", authMiddleware, conId, aficionado.miDetalle);
router.get("/me/:id/partidas", authMiddleware, conId, conPagina, aficionado.misPartidas);
router.post(
  "/:id/partidas",
  authMiddleware,
  limitar("iniciar", 10),
  conId,
  validateBody(iniciarPartidaSchema),
  aficionado.iniciarPartida,
);
router.post(
  "/:id/partidas/:partidaId/progreso",
  authMiddleware,
  limitar("progreso", 60),
  conPartida,
  validateBody(progresoPartidaSchema),
  aficionado.registrarProgreso,
);
router.post(
  "/:id/partidas/:partidaId/finalizar",
  authMiddleware,
  limitar("finalizar", 20),
  conPartida,
  validateBody(finalizarPartidaSchema),
  aficionado.finalizarPartida,
);

// ------------------------------------------------------------ Administración
router.get("/juegos", personal, admin.juegos);
router.get("/", personal, admin.listar);
router.post("/", personal, validateBody(guardarEventoSchema), admin.crear);
router.get("/:id", personal, conId, admin.detalle);
router.put("/:id", personal, conId, validateBody(guardarEventoSchema), admin.editar);
router.delete("/:id", personal, conId, admin.eliminar);
router.put(
  "/:id/estatus",
  personal,
  conId,
  validateBody(estatusEventoSchema),
  admin.cambiarEstatus,
);
router.post(
  "/:id/imagen",
  personal,
  conId,
  handleMultipart({
    maxFiles: 1,
    maxFileSize: PORTADA_MAX_BYTES,
    allowedMimeTypes: PORTADA_MIME_TYPES,
  }),
  admin.subirPortada,
);
router.delete("/:id/imagen", personal, conId, admin.quitarPortada);
router.get("/:id/ranking", personal, conId, conBusqueda, admin.ranking);
router.get("/:id/participantes", personal, conId, conBusqueda, admin.participantes);
router.get(
  "/:id/participantes/:uid/partidas",
  personal,
  conParticipante,
  conPagina,
  admin.historialParticipante,
);
router.put(
  "/:id/participantes/:uid/exclusion",
  personal,
  conParticipante,
  validateBody(exclusionSchema),
  admin.excluirParticipante,
);
router.get(
  "/:id/partidas",
  personal,
  conId,
  validateQuery(partidasQuerySchema),
  admin.partidas,
);
router.put(
  "/:id/partidas/:partidaId/revision",
  personal,
  conPartida,
  validateBody(revisionPartidaSchema),
  admin.revisarPartida,
);
router.get("/:id/auditoria", personal, conId, conPagina, admin.auditoria);
router.get("/:id/exportar", personal, limitar("exportar", 10), conId, admin.exportar);

export default router;
