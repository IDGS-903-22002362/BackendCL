/** Reglas de Eventos sin acceso a Firestore. */
import { createHash } from "crypto";
import { EventoError } from "./eventos.errors";
import {
  EventoAudiencia,
  EventoDoc,
  EventoFase,
  EventoReglas,
  Partida,
  PartidaDoc,
  PartidaEstado,
} from "./eventos.model";

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{8,80}$/;

export function assertIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !IDEMPOTENCY_KEY_RE.test(value.trim())) {
    throw new EventoError(
      "EVENT_IDEMPOTENCY_REQUIRED",
      400,
      "Falta la clave de idempotencia.",
    );
  }
  return value.trim();
}

const normalizar = (texto: string) =>
  texto.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

/** Busca en nombre, correo y UID, sin distinguir acentos ni mayúsculas. */
export function coincidePersona(
  persona: { nombre: string; email: string; uid: string },
  busqueda: string,
): boolean {
  return normalizar(`${persona.nombre} ${persona.email} ${persona.uid}`).includes(
    normalizar(busqueda),
  );
}

/** Misma regla que los minijuegos de Rewards. */
export function puedeAcceder(
  audiencia: EventoAudiencia | null | undefined,
  uid?: string,
): boolean {
  if (audiencia?.visibilidad === "publico") return true;
  if (audiencia?.visibilidad !== "restringido") return false;
  const actor = uid?.trim() ?? "";
  return actor !== "" && audiencia.usuariosPermitidos.includes(actor);
}

export function calcularFase(
  evento: Pick<EventoDoc, "estatus" | "fechaInicio" | "fechaFin" | "reglas">,
  ahora: Date,
): EventoFase {
  if (!evento.estatus) return "inactivo";
  const t = ahora.getTime();
  const fin = evento.fechaFin.toMillis();
  if (t < evento.fechaInicio.toMillis()) return "programado";
  if (t < fin) return "en_curso";
  if (t < limiteEntrega(evento).getTime()) return "en_cierre";
  return "finalizado";
}

/**
 * Desde esta hora ya no se aceptan resultados. Depende solo del evento: si se
 * cambia su cierre o su gracia, también cambia para las partidas abiertas.
 */
export function limiteEntrega(evento: Pick<EventoDoc, "fechaFin" | "reglas">): Date {
  return new Date(
    evento.fechaFin.toMillis() + (evento.reglas.graciaEntregaSegundos ?? 0) * 1000,
  );
}

export function assertFechas(inicio: Date, fin: Date): void {
  if (fin.getTime() <= inicio.getTime()) {
    throw new EventoError(
      "EVENT_INVALID_DATE",
      400,
      "La fecha de fin debe ser posterior al inicio.",
    );
  }
}

/** La gracia debe decidirse de forma explícita antes de abrir un evento. */
export function assertActivable(
  evento: { fechaFin: Date; audiencia: EventoAudiencia; reglas: EventoReglas },
  ahora: Date,
): void {
  if (evento.reglas.graciaEntregaSegundos === null) {
    throw new EventoError(
      "EVENT_RULES_INCOMPLETE",
      400,
      "Define el periodo de gracia antes de activar el evento.",
    );
  }
  assertListaAutorizada(evento.audiencia);
  if (evento.fechaFin.getTime() <= ahora.getTime()) {
    throw new EventoError(
      "EVENT_INVALID_DATE",
      400,
      "No se puede activar un evento que ya terminó.",
    );
  }
}

export function assertListaAutorizada(audiencia: EventoAudiencia): void {
  if (audiencia.visibilidad === "restringido" && audiencia.usuariosPermitidos.length === 0) {
    throw new EventoError(
      "EVENT_ALLOWLIST_REQUIRED",
      400,
      "Selecciona al menos un usuario autorizado.",
    );
  }
}

export function assertSePuedeIniciar(evento: EventoDoc, ahora: Date): void {
  const fase = calcularFase(evento, ahora);
  if (fase === "en_curso") return;
  if (fase === "programado") {
    throw new EventoError("EVENT_NOT_STARTED", 403, "Este evento todavía no comienza.");
  }
  if (fase === "inactivo") {
    throw new EventoError("EVENT_INACTIVE", 403, "Este evento no está disponible.");
  }
  throw new EventoError("EVENT_ENDED", 403, "Este evento ha terminado.");
}

/** Lo genera el servidor: la misma clave de la misma persona da la misma partida. */
export function derivarPartidaId(eventoId: string, uid: string, clave: string): string {
  return createHash("sha256")
    .update(JSON.stringify([eventoId, uid, clave]))
    .digest("hex")
    .slice(0, 40);
}

/** Independiente del orden de las propiedades. */
export function huellaEnvio(value: unknown): string {
  const ordenar = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(ordenar);
    if (v && typeof v === "object") {
      return Object.entries(v as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, item]) => [k, ordenar(item)]);
    }
    return v;
  };
  return createHash("sha256").update(JSON.stringify(ordenar(value))).digest("hex");
}

/** Una partida sin entregar caduca con el evento; no hace falta una tarea programada. */
export function estadoEfectivo(
  partida: Pick<PartidaDoc, "estado">,
  limite: Date,
  ahora: Date,
): PartidaEstado {
  return partida.estado === "iniciada" && ahora.getTime() >= limite.getTime()
    ? "expirada"
    : partida.estado;
}

type Marca = { puntuacion: number; en: number };

/** Más puntos gana; con los mismos puntos, quien los logró antes. */
export function esMejorMarca(nueva: Marca, actual: Marca | null): boolean {
  if (!actual) return true;
  if (nueva.puntuacion !== actual.puntuacion) return nueva.puntuacion > actual.puntuacion;
  return nueva.en < actual.en;
}

/** Recalcula la marca de una persona a partir de su historial. */
export function resumirPartidas(partidas: Partida[]) {
  let mejor: Partida | null = null;
  let validas = 0;
  for (const partida of partidas) {
    if (partida.estado !== "finalizada" || partida.validacion?.estado !== "valida") continue;
    validas += 1;
    const marca = (p: Partida) => ({
      puntuacion: p.puntuacion ?? 0,
      en: p.finalizadaEn?.toMillis() ?? 0,
    });
    if (esMejorMarca(marca(partida), mejor ? marca(mejor) : null)) mejor = partida;
  }
  return {
    partidasValidas: validas,
    mejorPuntuacion: mejor?.puntuacion ?? null,
    mejorNivel: mejor?.nivel ?? null,
    mejorPartidaId: mejor?.id ?? null,
    recordEn: mejor?.finalizadaEn ?? null,
  };
}
