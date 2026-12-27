import { Timestamp } from "firebase-admin/firestore";
import { firestoreApp } from "../../../config/app.firebase";
import { EventoError, participanteNoEncontrado, partidaNoEncontrada } from "../eventos.errors";
import { estadoEfectivo, limiteEntrega, resumirPartidas } from "../eventos.logic";
import { ParticipanteDoc, Partida, ValidacionEstado } from "../eventos.model";
import {
  aPartida,
  auditar,
  Identidad,
  leerEvento,
  leerIdentidades,
  leerPagina,
  nombreVisible,
  participantesRef,
  partidasRef,
} from "./eventos.repository";
import partidasService from "./partidas.service";
import { participanteParaPanel } from "./ranking.service";

class RevisionService {
  async listarPartidas(
    eventoId: string,
    filtro: { validacion?: ValidacionEstado; limite: number; cursor?: string },
    ahora = new Date(),
  ) {
    const limite = limiteEntrega(await leerEvento(eventoId));
    const ref = partidasRef(eventoId);
    // Con filtro requiere el índice partidas: validacion.estado, finalizadaEn desc.
    const consulta = filtro.validacion
      ? ref.where("validacion.estado", "==", filtro.validacion).orderBy("finalizadaEn", "desc")
      : ref.orderBy("iniciadaEn", "desc");
    const pagina = await leerPagina(ref, consulta, filtro.limite, filtro.cursor);
    const partidas = pagina.docs.map(aPartida);
    const identidades = await leerIdentidades(partidas.map((p) => p.uid));
    return {
      cursor: pagina.cursor,
      data: partidas.map((p) => partidaParaPanel(p, limite, ahora, identidades.get(p.uid))),
    };
  }

  async historialParticipante(
    eventoId: string,
    uid: string,
    limite: number,
    cursor?: string,
    ahora = new Date(),
  ) {
    const snap = await participantesRef(eventoId).doc(uid).get();
    if (!snap.exists) throw participanteNoEncontrado();
    const [evento, pagina, identidades] = await Promise.all([
      leerEvento(eventoId),
      partidasService.historial(eventoId, uid, limite, cursor),
      leerIdentidades([uid]),
    ]);
    const identidad = identidades.get(uid);
    const vence = limiteEntrega(evento);
    return {
      participante: participanteParaPanel(snap.data() as ParticipanteDoc, identidad),
      cursor: pagina.cursor,
      data: pagina.docs.map((doc) => partidaParaPanel(aPartida(doc), vence, ahora, identidad)),
    };
  }

  /** Aprueba o anula una partida y recalcula la marca de esa persona. */
  async revisar(
    eventoId: string,
    partidaId: string,
    input: { decision: "aprobar" | "anular"; motivo: string },
    actorUid: string,
    ahora = new Date(),
  ) {
    const partidaRef = partidasRef(eventoId).doc(partidaId);
    const revisada = await firestoreApp.runTransaction(async (tx) => {
      const snap = await tx.get(partidaRef);
      if (!snap.exists) throw partidaNoEncontrada();
      const partida = aPartida(snap);
      if (partida.estado !== "finalizada" || !partida.validacion) {
        throw new EventoError(
          "EVENT_GAME_NOT_REVIEWABLE",
          409,
          "Solo se pueden revisar partidas con un resultado entregado a tiempo.",
        );
      }

      const participanteRef = participantesRef(eventoId).doc(partida.uid);
      const participante = (await tx.get(participanteRef)).data() as ParticipanteDoc;
      const historial = await tx.get(partidasRef(eventoId).where("uid", "==", partida.uid));

      const estado: ValidacionEstado = input.decision === "aprobar" ? "valida" : "rechazada";
      const nueva: Partida = {
        ...partida,
        // Los motivos automáticos se conservan como antecedente.
        validacion: { ...partida.validacion, estado },
        revision: {
          ...input,
          por: actorUid,
          en: Timestamp.fromDate(ahora),
          estadoAnterior: partida.validacion.estado,
        },
      };
      const marca = resumirPartidas(
        historial.docs.map((doc) => (doc.id === partidaId ? nueva : aPartida(doc))),
      );

      tx.update(partidaRef, { validacion: nueva.validacion, revision: nueva.revision });
      tx.update(participanteRef, {
        ...marca,
        enRanking: marca.mejorPartidaId !== null && !participante.excluido,
      });
      auditar(tx, eventoId, {
        accion: input.decision === "aprobar" ? "aprobar_partida" : "anular_partida",
        actorUid,
        ahora,
        detalle: {
          partidaId,
          uid: partida.uid,
          motivo: input.motivo,
          antes: partida.validacion.estado,
          despues: estado,
        },
      });
      return nueva;
    });
    const [evento, identidades] = await Promise.all([
      leerEvento(eventoId),
      leerIdentidades([revisada.uid]),
    ]);
    return partidaParaPanel(revisada, limiteEntrega(evento), ahora, identidades.get(revisada.uid));
  }

  /** Quita o devuelve a una persona al ranking sin tocar sus partidas. */
  async excluir(
    eventoId: string,
    uid: string,
    input: { excluido: boolean; motivo: string },
    actorUid: string,
    ahora = new Date(),
  ) {
    const ref = participantesRef(eventoId).doc(uid);
    await firestoreApp.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw participanteNoEncontrado();
      const participante = snap.data() as ParticipanteDoc;
      tx.update(ref, {
        excluido: input.excluido,
        motivoExclusion: input.excluido ? input.motivo : null,
        enRanking: !input.excluido && participante.mejorPartidaId !== null,
      });
      auditar(tx, eventoId, {
        accion: input.excluido ? "excluir_participante" : "readmitir_participante",
        actorUid,
        ahora,
        detalle: { uid, motivo: input.motivo },
      });
    });
    const [snap, identidades] = await Promise.all([ref.get(), leerIdentidades([uid])]);
    return participanteParaPanel(snap.data() as ParticipanteDoc, identidades.get(uid));
  }
}

function partidaParaPanel(partida: Partida, limite: Date, ahora: Date, identidad?: Identidad) {
  const iso = (ts: Timestamp | null) => ts?.toDate().toISOString() ?? null;
  return {
    id: partida.id,
    uid: partida.uid,
    nombre: nombreVisible(identidad),
    email: identidad?.email ?? "",
    juegoId: partida.juegoId,
    versionJuego: partida.versionJuego,
    estado: estadoEfectivo(partida, limite, ahora),
    puntuacion: partida.puntuacion,
    nivel: partida.nivel,
    iniciadaEn: iso(partida.iniciadaEn),
    entregaLimite: limite.toISOString(),
    finalizadaEn: iso(partida.finalizadaEn),
    duracionServidorMs: partida.duracionServidorMs,
    duracionClienteMs: partida.duracionClienteMs,
    progreso: partida.progreso.map((p) => ({
      nivel: p.nivel,
      puntuacion: p.puntuacion,
      registradoEn: iso(p.registradoEn),
    })),
    resumen: partida.resumen,
    validacion: partida.validacion,
    revision: partida.revision && { ...partida.revision, en: iso(partida.revision.en) },
  };
}

export default new RevisionService();
