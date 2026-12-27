import { Timestamp } from "firebase-admin/firestore";
import { firestoreApp } from "../../../config/app.firebase";
import { calcularFase } from "../eventos.logic";
import { ParticipanteDoc } from "../eventos.model";
import { FilaExportacion, generarCsv, nombreArchivo } from "../exportacion.logic";
import {
  auditar,
  leerEvento,
  leerIdentidades,
  leerPersonas,
  nombreVisible,
  participantesRef,
} from "./eventos.repository";

const LOTE_EXPORTACION = 500;

/** Requiere el índice participantes: enRanking, mejorPuntuacion desc, recordEn asc. */
const consultaRanking = (eventoId: string) =>
  participantesRef(eventoId)
    .where("enRanking", "==", true)
    .orderBy("mejorPuntuacion", "desc")
    .orderBy("recordEn", "asc");

/** Cuenta en Firestore a quienes van delante, sin leer sus documentos. */
export async function calcularPosicion(
  eventoId: string,
  participante: FirebaseFirestore.DocumentSnapshot,
): Promise<number | null> {
  if (participante.get("enRanking") !== true) return null;
  const delante = await consultaRanking(eventoId).endBefore(participante).count().get();
  return delante.data().count + 1;
}

class RankingService {
  async ranking(
    eventoId: string,
    limite: number,
    cursor?: string,
    busqueda?: string,
    ahora = new Date(),
  ) {
    const evento = await leerEvento(eventoId);
    const pagina = await leerPersonas(
      participantesRef(eventoId),
      consultaRanking(eventoId),
      limite,
      cursor,
      busqueda,
    );
    const puntos = (doc: FirebaseFirestore.DocumentSnapshot | null) =>
      doc?.get("mejorPuntuacion") as number | undefined;

    return {
      fase: calcularFase(evento, ahora),
      cursor: pagina.cursor,
      data: pagina.data.map(({ doc, identidad, posicion, anterior, siguiente }) => {
        const fila = doc.data() as ParticipanteDoc;
        const vecinos = [puntos(anterior), puntos(siguiente)];
        return {
          posicion,
          empate: vecinos.includes(fila.mejorPuntuacion as number),
          uid: doc.id,
          nombre: nombreVisible(identidad),
          email: identidad?.email ?? "",
          mejorPuntuacion: fila.mejorPuntuacion,
          mejorNivel: fila.mejorNivel,
          mejorPartidaId: fila.mejorPartidaId,
          partidasTotales: fila.partidasTotales,
          partidasValidas: fila.partidasValidas,
          recordEn: fila.recordEn?.toDate().toISOString() ?? null,
        };
      }),
    };
  }

  /** Todos los que jugaron, también excluidos y sin marca válida. */
  async participantes(eventoId: string, limite: number, cursor?: string, busqueda?: string) {
    await leerEvento(eventoId);
    const ref = participantesRef(eventoId);
    const pagina = await leerPersonas(
      ref,
      ref.orderBy("ultimaPartidaEn", "desc"),
      limite,
      cursor,
      busqueda,
    );
    return {
      cursor: pagina.cursor,
      data: pagina.data.map(({ doc, identidad }) =>
        participanteParaPanel(doc.data() as ParticipanteDoc, identidad),
      ),
    };
  }

  /** Contiene datos personales: cada descarga queda en la auditoría. */
  async exportar(eventoId: string, actorUid: string, ahora = new Date()) {
    const evento = await leerEvento(eventoId);
    const filas: FilaExportacion[] = [];
    let ultimo: FirebaseFirestore.QueryDocumentSnapshot | undefined;
    for (;;) {
      const base = consultaRanking(eventoId).limit(LOTE_EXPORTACION);
      const { docs } = await (ultimo ? base.startAfter(ultimo) : base).get();
      const identidades = await leerIdentidades(docs.map((doc) => doc.id));
      for (const doc of docs) {
        const fila = doc.data() as ParticipanteDoc;
        filas.push({
          posicion: filas.length + 1,
          nombre: nombreVisible(identidades.get(doc.id)),
          email: identidades.get(doc.id)?.email ?? "",
          uid: doc.id,
          puntuacion: fila.mejorPuntuacion ?? 0,
          nivel: fila.mejorNivel ?? 0,
          partidas: fila.partidasTotales,
          recordEn: (fila.recordEn as Timestamp).toDate(),
        });
      }
      if (docs.length < LOTE_EXPORTACION) break;
      ultimo = docs[docs.length - 1];
    }
    await firestoreApp.runTransaction(async (tx) => {
      auditar(tx, eventoId, {
        accion: "exportar",
        actorUid,
        ahora,
        detalle: { filas: filas.length },
      });
    });
    return {
      nombre: nombreArchivo(evento.nombre, calcularFase(evento, ahora) === "finalizado", ahora),
      contenido: generarCsv(filas),
    };
  }
}

export function participanteParaPanel(
  p: ParticipanteDoc,
  identidad?: { nombre: string; email: string; existe: boolean },
) {
  return {
    uid: p.uid,
    nombre: nombreVisible(identidad),
    email: identidad?.email ?? "",
    partidasTotales: p.partidasTotales,
    partidasValidas: p.partidasValidas,
    mejorPuntuacion: p.mejorPuntuacion,
    mejorNivel: p.mejorNivel,
    recordEn: p.recordEn?.toDate().toISOString() ?? null,
    enRanking: p.enRanking,
    excluido: p.excluido,
    motivoExclusion: p.motivoExclusion,
    primeraPartidaEn: p.primeraPartidaEn.toDate().toISOString(),
    ultimaPartidaEn: p.ultimaPartidaEn.toDate().toISOString(),
  };
}

export default new RankingService();
