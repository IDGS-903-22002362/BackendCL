import { Timestamp } from "firebase-admin/firestore";
import { firestoreApp } from "../../../config/app.firebase";
import { EventoError, eventoNoEncontrado, partidaNoEncontrada } from "../eventos.errors";
import {
  assertIdempotencyKey,
  assertSePuedeIniciar,
  derivarPartidaId,
  esMejorMarca,
  estadoEfectivo,
  huellaEnvio,
  limiteEntrega,
  puedeAcceder,
} from "../eventos.logic";
import {
  EventoDoc,
  FinalizarPartidaInput,
  ParticipanteDoc,
  Partida,
  PartidaDoc,
  PartidaEstado,
} from "../eventos.model";
import { obtenerJuego } from "../juegos/registro";
import {
  aPartida,
  eventoRef,
  leerEvento,
  leerPagina,
  participantesRef,
  partidasRef,
} from "./eventos.repository";
import { calcularPosicion } from "./ranking.service";

/** Uno por nivel; coincide con el nivel máximo que admite la API. */
const MAX_PROGRESO = 1000;

export interface Jugador {
  uid: string;
  activo?: boolean;
}

const partidaVencida = () =>
  new EventoError("EVENT_GAME_EXPIRED", 409, "Se agotó el tiempo para entregar esta partida.");

const partidaCerrada = () =>
  new EventoError("EVENT_GAME_CLOSED", 409, "Esta partida ya no está abierta.");

function assertCuentaActiva(jugador: Jugador): void {
  // authMiddleware no lo comprueba.
  if (jugador.activo === false) {
    throw new EventoError("ACCOUNT_INACTIVE", 403, "Tu cuenta no está activa.");
  }
}

class PartidasService {
  async iniciar(
    eventoId: string,
    jugador: Jugador,
    claveIdempotencia: unknown,
    versionJuego: string,
    ahora = new Date(),
  ) {
    assertCuentaActiva(jugador);
    const { uid } = jugador;
    const partidaId = derivarPartidaId(eventoId, uid, assertIdempotencyKey(claveIdempotencia));
    const partidaRef = partidasRef(eventoId).doc(partidaId);
    const participanteRef = participantesRef(eventoId).doc(uid);

    return firestoreApp.runTransaction(async (tx) => {
      const evento = await leerEvento(eventoId, tx);
      if (!puedeAcceder(evento.audiencia, uid)) throw eventoNoEncontrado();

      const existente = await tx.get(partidaRef);
      if (existente.exists) return this.sesion(aPartida(existente), evento, ahora, true);

      assertSePuedeIniciar(evento, ahora);
      const juego = obtenerJuego(evento.juegoId);
      if (juego.versionesAdmitidas && !juego.versionesAdmitidas.includes(versionJuego)) {
        throw new EventoError(
          "EVENT_GAME_VERSION",
          409,
          "Actualiza la app para participar en este evento.",
        );
      }

      const participanteSnap = await tx.get(participanteRef);
      const participante = participanteSnap.data() as ParticipanteDoc | undefined;
      if (participante?.excluido) {
        throw new EventoError(
          "EVENT_PARTICIPANT_EXCLUDED",
          403,
          "Tu cuenta no puede participar en este evento.",
        );
      }

      // Una sola partida abierta por persona.
      const abiertaRef = participante?.partidaAbiertaId
        ? partidasRef(eventoId).doc(participante.partidaAbiertaId)
        : null;
      const abierta = abiertaRef ? await tx.get(abiertaRef) : null;

      const ts = Timestamp.fromDate(ahora);
      const partida: PartidaDoc = {
        eventoId,
        uid,
        juegoId: evento.juegoId,
        versionJuego,
        estado: "iniciada",
        iniciadaEn: ts,
        progreso: [],
        finalizadaEn: null,
        puntuacion: null,
        nivel: null,
        duracionServidorMs: null,
        duracionClienteMs: null,
        resumen: null,
        huellaEnvio: null,
        validacion: null,
        revision: null,
      };

      if (abiertaRef && abierta?.exists && abierta.get("estado") === "iniciada") {
        // Este inicio ocurre antes del cierre: la anterior no pudo caducar.
        tx.update(abiertaRef, { estado: "abandonada" });
      }
      tx.create(partidaRef, partida);
      if (participante) {
        tx.update(participanteRef, {
          partidasTotales: participante.partidasTotales + 1,
          partidaAbiertaId: partidaId,
          ultimaPartidaEn: ts,
        });
      } else {
        const nuevo: ParticipanteDoc = {
          uid,
          partidasTotales: 1,
          partidasValidas: 0,
          mejorPuntuacion: null,
          mejorNivel: null,
          mejorPartidaId: null,
          recordEn: null,
          enRanking: false,
          excluido: false,
          motivoExclusion: null,
          partidaAbiertaId: partidaId,
          primeraPartidaEn: ts,
          ultimaPartidaEn: ts,
        };
        tx.create(participanteRef, nuevo);
      }
      if (!evento.tienePartidas) tx.update(eventoRef(eventoId), { tienePartidas: true });

      return this.sesion({ ...partida, id: partidaId }, evento, ahora, false);
    });
  }

  async registrarProgreso(
    eventoId: string,
    partidaId: string,
    jugador: Jugador,
    input: { nivel: number; puntuacion: number },
    ahora = new Date(),
  ) {
    assertCuentaActiva(jugador);
    const ref = partidasRef(eventoId).doc(partidaId);
    return firestoreApp.runTransaction(async (tx) => {
      const partida = this.propia(await tx.get(ref), jugador.uid);
      const repetido = partida.progreso.find((p) => p.nivel === input.nivel);
      if (repetido && repetido.puntuacion === input.puntuacion) {
        return { partidaId, nivel: input.nivel, repetido: true };
      }
      const evento = await leerEvento(eventoId, tx);
      const estado = estadoEfectivo(partida, limiteEntrega(evento), ahora);
      if (estado === "expirada") throw partidaVencida();
      if (estado !== "iniciada") throw partidaCerrada();

      const ultimo = partida.progreso[partida.progreso.length - 1];
      if (
        (ultimo && (input.nivel <= ultimo.nivel || input.puntuacion < ultimo.puntuacion)) ||
        partida.progreso.length >= MAX_PROGRESO
      ) {
        throw new EventoError("EVENT_INVALID_PROGRESS", 409, "El avance no es coherente.");
      }
      tx.update(ref, {
        progreso: [...partida.progreso, { ...input, registradoEn: Timestamp.fromDate(ahora) }],
      });
      return { partidaId, nivel: input.nivel, repetido: false };
    });
  }

  async finalizar(
    eventoId: string,
    partidaId: string,
    jugador: Jugador,
    input: FinalizarPartidaInput,
    ahora = new Date(),
  ) {
    assertCuentaActiva(jugador);
    const { uid } = jugador;
    const partidaRef = partidasRef(eventoId).doc(partidaId);
    const participanteRef = participantesRef(eventoId).doc(uid);
    const huella = huellaEnvio(input);

    const resultado = await firestoreApp.runTransaction(async (tx) => {
      const partida = this.propia(await tx.get(partidaRef), uid);
      if (partida.estado === "finalizada") {
        if (partida.huellaEnvio !== huella) {
          throw new EventoError(
            "EVENT_GAME_ALREADY_FINISHED",
            409,
            "Esta partida ya tiene un resultado registrado.",
          );
        }
        return { partida, esRecord: false, repetida: true };
      }
      if (partida.estado === "abandonada") throw partidaCerrada();
      if (partida.estado === "expirada") throw partidaVencida();

      const evento = await leerEvento(eventoId, tx);
      const participante = (await tx.get(participanteRef)).data() as ParticipanteDoc;
      const ts = Timestamp.fromDate(ahora);
      const liberar =
        participante.partidaAbiertaId === partidaId ? { partidaAbiertaId: null } : {};

      if (ahora.getTime() >= limiteEntrega(evento).getTime()) {
        // Se conserva lo declarado para poder atender una reclamación.
        tx.update(partidaRef, {
          estado: "expirada",
          finalizadaEn: ts,
          puntuacion: input.puntuacion,
          nivel: input.nivel,
        });
        if ("partidaAbiertaId" in liberar) tx.update(participanteRef, liberar);
        return null;
      }

      const cierre = this.evaluar(evento, partida, input, uid, ahora);
      const finalizada: Partida = {
        ...partida,
        ...cierre,
        estado: "finalizada",
        finalizadaEn: ts,
        puntuacion: input.puntuacion,
        nivel: input.nivel,
        duracionClienteMs: input.duracionMs ?? null,
        huellaEnvio: huella,
      };
      const { id: _id, ...documento } = finalizada;
      tx.set(partidaRef, documento);

      const valida = finalizada.validacion?.estado === "valida";
      const esRecord =
        valida &&
        esMejorMarca(
          { puntuacion: input.puntuacion, en: ahora.getTime() },
          participante.mejorPuntuacion === null
            ? null
            : {
                puntuacion: participante.mejorPuntuacion,
                en: participante.recordEn?.toMillis() ?? 0,
              },
        );
      tx.update(participanteRef, {
        ...liberar,
        ...(valida ? { partidasValidas: participante.partidasValidas + 1 } : {}),
        ...(esRecord
          ? {
              mejorPuntuacion: input.puntuacion,
              mejorNivel: input.nivel,
              mejorPartidaId: partidaId,
              recordEn: ts,
              enRanking: !participante.excluido,
            }
          : {}),
      });
      return { partida: finalizada, esRecord, repetida: false };
    });

    if (!resultado) throw partidaVencida();
    const participante = await participanteRef.get();
    return {
      ...this.paraAficionado(resultado.partida, resultado.partida.estado),
      repetida: resultado.repetida,
      esRecord: resultado.esRecord,
      mejorPuntuacion: (participante.get("mejorPuntuacion") as number | null) ?? null,
      posicion: await calcularPosicion(eventoId, participante),
    };
  }

  async misPartidas(eventoId: string, uid: string, limite: number, cursor?: string, ahora = new Date()) {
    const [evento, pagina] = await Promise.all([
      leerEvento(eventoId),
      this.historial(eventoId, uid, limite, cursor),
    ]);
    const vence = limiteEntrega(evento);
    return {
      cursor: pagina.cursor,
      data: pagina.docs.map((doc) => {
        const partida = aPartida(doc);
        return this.paraAficionado(partida, estadoEfectivo(partida, vence, ahora));
      }),
    };
  }

  historial(eventoId: string, uid: string, limite: number, cursor?: string) {
    const ref = partidasRef(eventoId);
    return leerPagina(
      ref,
      ref.where("uid", "==", uid).orderBy("iniciadaEn", "desc"),
      limite,
      cursor,
    );
  }

  private evaluar(
    evento: EventoDoc,
    partida: Partida,
    input: FinalizarPartidaInput,
    uid: string,
    ahora: Date,
  ): Pick<PartidaDoc, "validacion" | "resumen" | "duracionServidorMs"> {
    const juego = obtenerJuego(partida.juegoId);
    const inicio = partida.iniciadaEn.toMillis();
    let resumen: Record<string, unknown> | null = null;
    if (input.resumen) {
      const leido = juego.esquemaResumen.safeParse(input.resumen);
      if (!leido.success) {
        throw new EventoError("EVENT_INVALID_SUMMARY", 400, "El resumen de la partida no es válido.");
      }
      resumen = leido.data as Record<string, unknown>;
    }
    const duracionServidorMs = Math.max(0, ahora.getTime() - inicio);
    const evaluacion = juego.evaluar({
      puntuacion: input.puntuacion,
      nivel: input.nivel,
      duracionServidorMs,
      duracionClienteMs: input.duracionMs ?? null,
      progreso: partida.progreso.map((p) => ({
        nivel: p.nivel,
        puntuacion: p.puntuacion,
        transcurridoMs: p.registradoEn.toMillis() - inicio,
      })),
      resumen,
    });
    // Le quitaron el acceso mientras jugaba.
    const validacion = puedeAcceder(evento.audiencia, uid)
      ? evaluacion
      : { estado: "rechazada" as const, motivos: ["ACCESO_RETIRADO", ...evaluacion.motivos] };
    return { validacion, resumen, duracionServidorMs };
  }

  /** Una partida ajena responde igual que una inexistente. */
  private propia(snap: FirebaseFirestore.DocumentSnapshot, uid: string): Partida {
    if (!snap.exists || snap.get("uid") !== uid) throw partidaNoEncontrada();
    return aPartida(snap);
  }

  private sesion(partida: Partida, evento: EventoDoc, ahora: Date, repetida: boolean) {
    const limite = limiteEntrega(evento);
    return {
      partidaId: partida.id,
      eventoId: partida.eventoId,
      juegoId: partida.juegoId,
      estado: estadoEfectivo(partida, limite, ahora),
      iniciadaEn: partida.iniciadaEn.toDate().toISOString(),
      /** Con la hora del servidor, para no depender del reloj del teléfono. */
      ahora: ahora.toISOString(),
      entregaLimite: limite.toISOString(),
      repetida,
    };
  }

  /** Sin motivos: revelarían cómo esquivar las comprobaciones. */
  private paraAficionado(partida: Partida, estado: PartidaEstado) {
    return {
      partidaId: partida.id,
      estado,
      resultado:
        partida.validacion === null
          ? null
          : partida.validacion.estado === "sospechosa"
          ? "en_revision"
          : partida.validacion.estado,
      puntuacion: partida.puntuacion,
      nivel: partida.nivel,
      iniciadaEn: partida.iniciadaEn.toDate().toISOString(),
      finalizadaEn: partida.finalizadaEn?.toDate().toISOString() ?? null,
    };
  }
}

export default new PartidasService();
