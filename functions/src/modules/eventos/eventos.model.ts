import { Timestamp } from "firebase-admin/firestore";
import { RolUsuario } from "../../models/usuario.model";

export const EVENTOS_COLLECTION = "eventos";
export const PARTIDAS_SUBCOLLECTION = "partidas";
export const PARTICIPANTES_SUBCOLLECTION = "participantes";
export const AUDITORIA_SUBCOLLECTION = "auditoria";

/**
 * Los mismos roles que administran hoy los minijuegos de Rewards
 * (MINIJUEGO_STAFF_ROLES y BENEFICIOS_STAFF_ROLES). Una prueba avisa si dejan
 * de coincidir.
 */
export const EVENTOS_STAFF_ROLES: RolUsuario[] = [
  RolUsuario.ADMIN,
  RolUsuario.EMPLEADO,
  RolUsuario.EMPLEADO_CLUB,
];

export const EVENTO_VISIBILIDADES = ["publico", "restringido"] as const;
export type EventoVisibilidad = (typeof EVENTO_VISIBILIDADES)[number];

/** Se calcula con la hora del servidor; nunca se guarda. */
export type EventoFase =
  | "inactivo"
  | "programado"
  | "en_curso"
  | "en_cierre"
  | "finalizado";

export interface EventoAudiencia {
  visibilidad: EventoVisibilidad;
  /** UIDs. Solo se devuelven al personal, nunca a la app. */
  usuariosPermitidos: string[];
}

/**
 * Las partidas no tienen límite de cantidad ni de duración. Los eventos creados
 * antes del 24 de diciembre de 2026 pueden conservar maxPartidasPorUsuario y
 * duracionMaximaPartidaSegundos en Firestore: ya no se leen.
 */
export interface EventoReglas {
  /**
   * Única extensión después de fechaFin: tiempo para terminar y entregar las
   * partidas ya iniciadas. Sin valor por defecto; obligatorio para activar.
   */
  graciaEntregaSegundos: number | null;
}

export interface EventoDoc {
  nombre: string;
  descripcion: string;
  imagenUrl: string | null;
  juegoId: string;
  fechaInicio: Timestamp;
  fechaFin: Timestamp;
  estatus: boolean;
  audiencia: EventoAudiencia;
  reglas: EventoReglas;
  /** Bloquea el cambio de juego y de fecha de inicio, y el borrado. */
  tienePartidas: boolean;
  creadoPor: string;
  actualizadoPor: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export type Evento = EventoDoc & { id: string };

export const PARTIDA_ESTADOS = [
  "iniciada",
  "finalizada",
  "abandonada",
  "expirada",
] as const;
export type PartidaEstado = (typeof PARTIDA_ESTADOS)[number];

export const VALIDACION_ESTADOS = ["valida", "sospechosa", "rechazada"] as const;
export type ValidacionEstado = (typeof VALIDACION_ESTADOS)[number];

export interface PartidaProgreso {
  /** Nivel completado. */
  nivel: number;
  puntuacion: number;
  registradoEn: Timestamp;
}

export interface PartidaRevision {
  decision: "aprobar" | "anular";
  motivo: string;
  por: string;
  en: Timestamp;
  estadoAnterior: ValidacionEstado;
}

export interface PartidaDoc {
  eventoId: string;
  uid: string;
  juegoId: string;
  versionJuego: string;
  estado: PartidaEstado;
  iniciadaEn: Timestamp;
  progreso: PartidaProgreso[];
  finalizadaEn: Timestamp | null;
  puntuacion: number | null;
  nivel: number | null;
  duracionServidorMs: number | null;
  /** Dato del teléfono, solo informativo. */
  duracionClienteMs: number | null;
  resumen: Record<string, unknown> | null;
  /** Huella del envío, para distinguir un reintento de un envío distinto. */
  huellaEnvio: string | null;
  validacion: { estado: ValidacionEstado; motivos: string[] } | null;
  revision: PartidaRevision | null;
}

export type Partida = PartidaDoc & { id: string };

/** Una fila por persona: es la fuente del ranking. No guarda nombre ni correo. */
export interface ParticipanteDoc {
  uid: string;
  partidasTotales: number;
  partidasValidas: number;
  mejorPuntuacion: number | null;
  mejorNivel: number | null;
  mejorPartidaId: string | null;
  recordEn: Timestamp | null;
  enRanking: boolean;
  excluido: boolean;
  motivoExclusion: string | null;
  partidaAbiertaId: string | null;
  primeraPartidaEn: Timestamp;
  ultimaPartidaEn: Timestamp;
}

export interface GuardarEventoInput {
  nombre: string;
  descripcion: string;
  juegoId: string;
  fechaInicio: string;
  fechaFin: string;
  estatus: boolean;
  audiencia: EventoAudiencia;
  reglas: EventoReglas;
}

export interface FinalizarPartidaInput {
  puntuacion: number;
  nivel: number;
  duracionMs?: number;
  resumen?: Record<string, unknown>;
}
