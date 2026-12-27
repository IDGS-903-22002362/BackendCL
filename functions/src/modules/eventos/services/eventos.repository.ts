import { Query, Timestamp, Transaction } from "firebase-admin/firestore";
import { firestoreApp } from "../../../config/app.firebase";
import { EventoError, eventoNoEncontrado } from "../eventos.errors";
import { coincidePersona } from "../eventos.logic";
import {
  AUDITORIA_SUBCOLLECTION,
  Evento,
  EventoDoc,
  EVENTOS_COLLECTION,
  PARTICIPANTES_SUBCOLLECTION,
  Partida,
  PartidaDoc,
  PARTIDAS_SUBCOLLECTION,
} from "../eventos.model";

export const eventosRef = () => firestoreApp.collection(EVENTOS_COLLECTION);
export const eventoRef = (id: string) => eventosRef().doc(id);
export const partidasRef = (eventoId: string) =>
  eventoRef(eventoId).collection(PARTIDAS_SUBCOLLECTION);
export const participantesRef = (eventoId: string) =>
  eventoRef(eventoId).collection(PARTICIPANTES_SUBCOLLECTION);
export const auditoriaRef = (eventoId: string) =>
  eventoRef(eventoId).collection(AUDITORIA_SUBCOLLECTION);

type Snapshot = FirebaseFirestore.DocumentSnapshot;

/** Lo cuenta Firestore, sin leer a cada persona ni guardar un contador en el evento. */
export const contarParticipantes = async (eventoId: string): Promise<number> =>
  (await participantesRef(eventoId).count().get()).data().count;

export const aEvento = (snap: Snapshot): Evento => ({
  ...(snap.data() as EventoDoc),
  id: snap.id,
});

export const aPartida = (snap: Snapshot): Partida => ({
  ...(snap.data() as PartidaDoc),
  id: snap.id,
});

export async function leerEvento(id: string, tx?: Transaction): Promise<Evento> {
  const snap = tx ? await tx.get(eventoRef(id)) : await eventoRef(id).get();
  if (!snap.exists) throw eventoNoEncontrado();
  return aEvento(snap);
}

/** Queda en el mismo commit que el cambio que describe. */
export function auditar(
  tx: Transaction,
  eventoId: string,
  entrada: { accion: string; actorUid: string; ahora: Date; detalle?: Record<string, unknown> },
): void {
  tx.create(auditoriaRef(eventoId).doc(), {
    accion: entrada.accion,
    actorUid: entrada.actorUid,
    en: Timestamp.fromDate(entrada.ahora),
    detalle: entrada.detalle ?? {},
  });
}

export type Identidad = { nombre: string; email: string; existe: boolean };

/** Nombre y correo actuales del perfil; no se duplican en Eventos. */
export async function leerIdentidades(uids: string[]): Promise<Map<string, Identidad>> {
  const unicos = [...new Set(uids)];
  const resultado = new Map<string, Identidad>();
  const lotes: string[][] = [];
  for (let i = 0; i < unicos.length; i += 100) lotes.push(unicos.slice(i, i + 100));
  const respuestas = await Promise.all(
    lotes.map((lote) =>
      firestoreApp.getAll(
        ...lote.map((uid) => firestoreApp.collection("usuariosApp").doc(uid)),
        { fieldMask: ["nombre", "email"] },
      ),
    ),
  );
  for (const snaps of respuestas) {
    for (const snap of snaps) {
      const data = snap.data();
      resultado.set(snap.id, {
        existe: snap.exists,
        nombre: typeof data?.nombre === "string" ? data.nombre : "",
        email: typeof data?.email === "string" ? data.email : "",
      });
    }
  }
  return resultado;
}

export const nombreVisible = (identidad?: Identidad): string =>
  !identidad?.existe ? "Cuenta eliminada" : identidad.nombre || "Sin nombre";

/**
 * Página de una consulta ordenada. El cursor es el id del último documento y,
 * en el ranking, su posición.
 */
export async function leerPagina(
  coleccion: FirebaseFirestore.CollectionReference,
  consulta: Query,
  limite: number,
  cursor?: string,
) {
  let anterior: Snapshot | null = null;
  let posicion = 0;
  let query = consulta;
  if (cursor) {
    const datos = leerCursor(cursor);
    anterior = await coleccion.doc(datos.id).get();
    if (!anterior.exists) throw cursorInvalido();
    posicion = datos.posicion;
    query = query.startAfter(anterior);
  }
  const { docs } = await query.limit(limite + 1).get();
  const pagina = docs.slice(0, limite);
  const ultimo = pagina[pagina.length - 1];
  const hayMas = docs.length > limite;
  return {
    docs: pagina,
    /** Vecinos de la página, para saber si hay empate en los bordes. */
    anterior,
    siguiente: hayMas ? docs[limite] : null,
    posicionInicial: posicion + 1,
    cursor:
      hayMas && ultimo
        ? crearCursor(ultimo.id, posicion + pagina.length)
        : null,
  };
}

const LOTE_BUSQUEDA = 500;

/**
 * Página de participantes con su identidad. Al buscar recorre la consulta en su
 * orden, porque el nombre y el correo no están en Eventos; así cada persona
 * conserva su posición real.
 */
export async function leerPersonas(
  coleccion: FirebaseFirestore.CollectionReference,
  consulta: Query,
  limite: number,
  cursor?: string,
  busqueda?: string,
) {
  const personas: Array<{
    doc: Snapshot;
    identidad?: Identidad;
    posicion: number;
    /** Vecinos en la consulta, no en el resultado de la búsqueda. */
    anterior: Snapshot | null;
    siguiente: Snapshot | null;
  }> = [];
  let siguienteLote = cursor ?? null;
  do {
    const lote = await leerPagina(
      coleccion,
      consulta,
      busqueda ? LOTE_BUSQUEDA : limite,
      siguienteLote ?? undefined,
    );
    const identidades = await leerIdentidades(lote.docs.map((doc) => doc.id));
    lote.docs.forEach((doc, i) => {
      const identidad = identidades.get(doc.id);
      const persona = {
        nombre: nombreVisible(identidad),
        email: identidad?.email ?? "",
        uid: doc.id,
      };
      if (busqueda && !coincidePersona(persona, busqueda)) return;
      personas.push({
        doc,
        identidad,
        posicion: lote.posicionInicial + i,
        anterior: lote.docs[i - 1] ?? lote.anterior,
        siguiente: lote.docs[i + 1] ?? lote.siguiente,
      });
    });
    siguienteLote = lote.cursor;
  } while (busqueda && siguienteLote && personas.length <= limite);

  const data = personas.slice(0, limite);
  const ultima = data[data.length - 1];
  return {
    data,
    cursor:
      personas.length > limite ? crearCursor(ultima.doc.id, ultima.posicion) : siguienteLote,
  };
}

const crearCursor = (id: string, posicion: number): string =>
  Buffer.from(JSON.stringify([id, posicion])).toString("base64url");

const cursorInvalido = () => new EventoError("EVENT_INVALID_CURSOR", 400, "Página inválida.");

function leerCursor(cursor: string): { id: string; posicion: number } {
  try {
    const [id, posicion] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (typeof id === "string" && id && !id.includes("/") && Number.isInteger(posicion) && posicion >= 0) {
      return { id, posicion };
    }
  } catch {
    // Se responde abajo.
  }
  throw cursorInvalido();
}

