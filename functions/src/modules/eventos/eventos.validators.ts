import { z } from "zod";
import { EVENTO_VISIBILIDADES, VALIDACION_ESTADOS } from "./eventos.model";

export const MAX_USUARIOS_PERMITIDOS = 500;
const UN_DIA_SEGUNDOS = 86_400;

const idSchema = z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/, "Identificador inválido.");
const uidSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[^/]+$/, "Usuario inválido.")
  .refine((uid) => uid !== "." && uid !== "..", "Usuario inválido.");
/** Con zona horaria explícita, para que el servidor no tenga que suponerla. */
const fechaSchema = z.string().trim().max(40).datetime({ offset: true, message: "Fecha inválida." });

export const eventoParamsSchema = z.object({ id: idSchema });
export const partidaParamsSchema = z.object({ id: idSchema, partidaId: idSchema });
export const participanteParamsSchema = z.object({ id: idSchema, uid: uidSchema });

export const guardarEventoSchema = z
  .object({
    nombre: z.string().trim().min(1).max(100),
    descripcion: z.string().trim().min(1).max(1000),
    juegoId: z.string().trim().min(1).max(40),
    fechaInicio: fechaSchema,
    fechaFin: fechaSchema,
    estatus: z.boolean().default(false),
    audiencia: z
      .object({
        visibilidad: z.enum(EVENTO_VISIBILIDADES),
        usuariosPermitidos: z
          .array(uidSchema)
          .max(MAX_USUARIOS_PERMITIDOS)
          .default([])
          .transform((uids) => [...new Set(uids)]),
      })
      .strict(),
    reglas: z
      .object({
        graciaEntregaSegundos: z.number().int().min(0).max(UN_DIA_SEGUNDOS).nullable().default(null),
      })
      .strict()
      .default({}),
  })
  .strict();

export const estatusEventoSchema = z.object({ estatus: z.boolean() }).strict();

export const iniciarPartidaSchema = z
  .object({ versionJuego: z.string().trim().min(1).max(40) })
  .strict();

const puntuacionSchema = z.number().int().min(0).max(1_000_000_000);
const nivelSchema = z.number().int().min(1).max(1000);

export const progresoPartidaSchema = z
  .object({ nivel: nivelSchema, puntuacion: puntuacionSchema })
  .strict();

export const finalizarPartidaSchema = z
  .object({
    puntuacion: puntuacionSchema,
    nivel: nivelSchema,
    duracionMs: z.number().int().min(0).max(7 * UN_DIA_SEGUNDOS * 1000).optional(),
    /** Lo valida el adaptador del juego. */
    resumen: z.record(z.unknown()).optional(),
  })
  .strict();

const motivoSchema = z.string().trim().min(3).max(300);

export const revisionPartidaSchema = z
  .object({ decision: z.enum(["aprobar", "anular"]), motivo: motivoSchema })
  .strict();

export const exclusionSchema = z
  .object({ excluido: z.boolean(), motivo: motivoSchema })
  .strict();

const limiteSchema = z.coerce.number().int().min(1).max(100).default(50);

export const paginaQuerySchema = z.object({
  limite: limiteSchema,
  cursor: z.string().min(1).max(400).optional(),
});

/** Ranking y participantes admiten buscar por nombre, correo o UID. */
export const personasQuerySchema = paginaQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
});

export const partidasQuerySchema = paginaQuerySchema.extend({
  validacion: z.enum(VALIDACION_ESTADOS).optional(),
});
