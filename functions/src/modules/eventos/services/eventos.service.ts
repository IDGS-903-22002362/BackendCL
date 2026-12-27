import { Timestamp } from "firebase-admin/firestore";
import { firestoreApp } from "../../../config/app.firebase";
import { EventoError, eventoNoEncontrado } from "../eventos.errors";
import {
  assertActivable,
  assertFechas,
  assertListaAutorizada,
  calcularFase,
  puedeAcceder,
} from "../eventos.logic";
import {
  Evento,
  EventoAudiencia,
  EventoDoc,
  EventoFase,
  GuardarEventoInput,
  ParticipanteDoc,
} from "../eventos.model";
import { obtenerJuego } from "../juegos/registro";
import {
  aEvento,
  auditar,
  auditoriaRef,
  contarParticipantes,
  eventoRef,
  eventosRef,
  leerEvento,
  leerIdentidades,
  leerPagina,
  nombreVisible,
  participantesRef,
} from "./eventos.repository";
import { borrarPortada, subirPortada } from "./portada.service";
import { calcularPosicion } from "./ranking.service";

const FASES_DISPONIBLES: EventoFase[] = ["programado", "en_curso", "en_cierre"];

class EventosService {
  // ------------------------------------------------------------------ Panel

  async listar(ahora = new Date()) {
    const snapshot = await eventosRef().orderBy("fechaInicio", "desc").get();
    return Promise.all(
      snapshot.docs.map(async (doc) => {
        const evento = aEvento(doc);
        return {
          ...this.paraPanel(evento, ahora),
          participantesCount: evento.tienePartidas ? await contarParticipantes(evento.id) : 0,
        };
      }),
    );
  }

  async detalle(id: string, ahora = new Date()) {
    const evento = await leerEvento(id);
    const uids = evento.audiencia.usuariosPermitidos;
    const identidades = await leerIdentidades(uids);
    return {
      ...this.paraPanel(evento, ahora),
      audiencia: {
        ...evento.audiencia,
        usuarios: uids.map((uid) => ({
          uid,
          nombre: nombreVisible(identidades.get(uid)),
          email: identidades.get(uid)?.email ?? "",
        })),
      },
    };
  }

  async crear(input: GuardarEventoInput, actorUid: string, ahora = new Date()) {
    const preparado = await this.preparar(input);
    if (preparado.fechaFin.toMillis() <= ahora.getTime()) {
      throw new EventoError("EVENT_INVALID_DATE", 400, "La fecha de fin ya pasó.");
    }
    if (preparado.estatus) this.assertActivable(preparado, ahora);

    const ref = eventosRef().doc();
    const ts = Timestamp.fromDate(ahora);
    const evento: EventoDoc = {
      ...preparado,
      imagenUrl: null,
      tienePartidas: false,
      creadoPor: actorUid,
      actualizadoPor: actorUid,
      createdAt: ts,
      updatedAt: ts,
    };
    await firestoreApp.runTransaction(async (tx) => {
      tx.create(ref, evento);
      auditar(tx, ref.id, { accion: "crear", actorUid, ahora });
    });
    return this.detalle(ref.id, ahora);
  }

  async editar(id: string, input: GuardarEventoInput, actorUid: string, ahora = new Date()) {
    const preparado = await this.preparar(input);
    await firestoreApp.runTransaction(async (tx) => {
      const actual = await leerEvento(id, tx);
      // Las reglas retiradas se conservan como registro, aunque ya no se apliquen.
      const nuevo = { ...preparado, reglas: { ...actual.reglas, ...preparado.reglas } };
      if (
        actual.tienePartidas &&
        (actual.juegoId !== nuevo.juegoId || !actual.fechaInicio.isEqual(nuevo.fechaInicio))
      ) {
        throw new EventoError(
          "EVENT_LOCKED_FIELD",
          409,
          "Con partidas registradas no se puede cambiar el videojuego ni la fecha de inicio.",
        );
      }
      // Un evento activo que ya terminó se puede seguir corrigiendo.
      if (nuevo.estatus && !actual.estatus) this.assertActivable(nuevo, ahora);
      else if (nuevo.estatus) this.assertTiempos(nuevo);

      tx.update(eventoRef(id), {
        ...nuevo,
        actualizadoPor: actorUid,
        updatedAt: Timestamp.fromDate(ahora),
      });
      auditar(tx, id, { accion: "editar", actorUid, ahora, detalle: cambios(actual, nuevo) });
    });
    return this.detalle(id, ahora);
  }

  async cambiarEstatus(id: string, estatus: boolean, actorUid: string, ahora = new Date()) {
    await firestoreApp.runTransaction(async (tx) => {
      const evento = await leerEvento(id, tx);
      if (evento.estatus === estatus) return;
      if (estatus) this.assertActivable(evento, ahora);
      tx.update(eventoRef(id), {
        estatus,
        actualizadoPor: actorUid,
        updatedAt: Timestamp.fromDate(ahora),
      });
      auditar(tx, id, { accion: estatus ? "activar" : "desactivar", actorUid, ahora });
    });
    return this.detalle(id, ahora);
  }

  /** `original` null quita la portada. */
  async cambiarPortada(id: string, original: Buffer | null, actorUid: string, ahora = new Date()) {
    await leerEvento(id);
    const url = original ? await subirPortada(original) : null;
    let anterior: string | null = null;
    try {
      await firestoreApp.runTransaction(async (tx) => {
        anterior = (await leerEvento(id, tx)).imagenUrl;
        tx.update(eventoRef(id), {
          imagenUrl: url,
          actualizadoPor: actorUid,
          updatedAt: Timestamp.fromDate(ahora),
        });
        auditar(tx, id, { accion: url ? "cambiar_portada" : "quitar_portada", actorUid, ahora });
      });
    } catch (error) {
      await borrarPortada(url);
      throw error;
    }
    await borrarPortada(anterior);
    return this.detalle(id, ahora);
  }

  /** La auditoría se conserva aunque se borre el evento. */
  async eliminar(id: string, actorUid: string, ahora = new Date()) {
    let imagenUrl: string | null = null;
    await firestoreApp.runTransaction(async (tx) => {
      const evento = await leerEvento(id, tx);
      if (evento.tienePartidas) {
        throw new EventoError(
          "EVENT_HAS_GAMES",
          409,
          "No se puede eliminar un evento con partidas registradas. Desactívalo.",
        );
      }
      imagenUrl = evento.imagenUrl;
      tx.delete(eventoRef(id));
      auditar(tx, id, { accion: "eliminar", actorUid, ahora, detalle: { nombre: evento.nombre } });
    });
    await borrarPortada(imagenUrl);
  }

  async auditoria(id: string, limite: number, cursor?: string) {
    await leerEvento(id);
    const ref = auditoriaRef(id);
    const pagina = await leerPagina(ref, ref.orderBy("en", "desc"), limite, cursor);
    const actores = await leerIdentidades(pagina.docs.map((doc) => doc.data().actorUid));
    return {
      cursor: pagina.cursor,
      data: pagina.docs.map((doc) => {
        const data = doc.data();
        return {
          id: doc.id,
          accion: data.accion,
          actorUid: data.actorUid,
          actorNombre: nombreVisible(actores.get(data.actorUid)),
          en: data.en.toDate().toISOString(),
          detalle: data.detalle,
        };
      }),
    };
  }

  // -------------------------------------------------------------- Aficionado

  async disponibles(uid: string, ahora = new Date()) {
    const activos = eventosRef().where("estatus", "==", true);
    const [publicos, autorizados] = await Promise.all([
      activos.where("audiencia.visibilidad", "==", "publico").get(),
      activos.where("audiencia.usuariosPermitidos", "array-contains", uid).get(),
    ]);
    const eventos = new Map(
      [...publicos.docs, ...autorizados.docs].map((doc) => [doc.id, aEvento(doc)]),
    );
    return [...eventos.values()]
      .filter(
        (evento) =>
          puedeAcceder(evento.audiencia, uid) &&
          FASES_DISPONIBLES.includes(calcularFase(evento, ahora)),
      )
      .sort((a, b) => a.fechaInicio.toMillis() - b.fechaInicio.toMillis())
      .map((evento) => this.paraAficionado(evento, ahora));
  }

  async detalleAficionado(id: string, uid: string, ahora = new Date()) {
    const evento = await this.leerAccesible(id, uid);
    const snap = await participantesRef(id).doc(uid).get();
    const yo = snap.data() as ParticipanteDoc | undefined;
    const base = this.paraAficionado(evento, ahora);
    return {
      ...base,
      puedeJugar: base.puedeJugar && !yo?.excluido,
      miParticipacion: {
        partidasTotales: yo?.partidasTotales ?? 0,
        mejorPuntuacion: yo?.mejorPuntuacion ?? null,
        mejorNivel: yo?.mejorNivel ?? null,
        recordEn: yo?.recordEn?.toDate().toISOString() ?? null,
        posicion: snap.exists ? await calcularPosicion(id, snap) : null,
      },
    };
  }

  /** Sin autorización, o con el evento desactivado, responde como si no existiera. */
  async leerAccesible(id: string, uid: string): Promise<Evento> {
    const evento = await leerEvento(id);
    if (!evento.estatus || !puedeAcceder(evento.audiencia, uid)) throw eventoNoEncontrado();
    return evento;
  }

  // ---------------------------------------------------------------- Privados

  private async preparar(input: GuardarEventoInput) {
    obtenerJuego(input.juegoId);
    const inicio = new Date(input.fechaInicio);
    const fin = new Date(input.fechaFin);
    assertFechas(inicio, fin);
    assertListaAutorizada(input.audiencia);
    await this.assertUsuariosExisten(input.audiencia);
    return {
      nombre: input.nombre,
      descripcion: input.descripcion,
      juegoId: input.juegoId,
      fechaInicio: Timestamp.fromDate(inicio),
      fechaFin: Timestamp.fromDate(fin),
      estatus: input.estatus,
      audiencia: input.audiencia,
      reglas: input.reglas,
    };
  }

  private async assertUsuariosExisten({ usuariosPermitidos }: EventoAudiencia) {
    const identidades = await leerIdentidades(usuariosPermitidos);
    if (usuariosPermitidos.some((uid) => !identidades.get(uid)?.existe)) {
      throw new EventoError(
        "EVENT_INVALID_USER",
        400,
        "Hay un usuario autorizado que no existe.",
      );
    }
  }

  private assertActivable(
    evento: Pick<EventoDoc, "fechaFin" | "audiencia" | "reglas">,
    ahora: Date,
  ) {
    assertActivable({ ...evento, fechaFin: evento.fechaFin.toDate() }, ahora);
  }

  private assertTiempos(evento: Pick<EventoDoc, "fechaFin" | "audiencia" | "reglas">) {
    assertActivable({ ...evento, fechaFin: evento.fechaFin.toDate() }, new Date(0));
  }

  private base(evento: Evento, ahora: Date) {
    return {
      id: evento.id,
      nombre: evento.nombre,
      descripcion: evento.descripcion,
      imagenUrl: evento.imagenUrl,
      juego: { id: evento.juegoId, nombre: obtenerJuego(evento.juegoId).nombre },
      fechaInicio: evento.fechaInicio.toDate().toISOString(),
      fechaFin: evento.fechaFin.toDate().toISOString(),
      fase: calcularFase(evento, ahora),
      reglas: { graciaEntregaSegundos: evento.reglas.graciaEntregaSegundos },
    };
  }

  private paraPanel(evento: Evento, ahora: Date) {
    return {
      ...this.base(evento, ahora),
      estatus: evento.estatus,
      tienePartidas: evento.tienePartidas,
      audiencia: {
        visibilidad: evento.audiencia.visibilidad,
        usuariosPermitidosCount: evento.audiencia.usuariosPermitidos.length,
      },
      createdAt: evento.createdAt.toDate().toISOString(),
      updatedAt: evento.updatedAt.toDate().toISOString(),
    };
  }

  /** No incluye la visibilidad ni a los demás autorizados. */
  private paraAficionado(evento: Evento, ahora: Date) {
    const base = this.base(evento, ahora);
    return { ...base, puedeJugar: base.fase === "en_curso" };
  }
}

const comparable = (v: unknown) => (v instanceof Timestamp ? v.toDate().toISOString() : v);

/** Solo lo que cambió. De la lista de personas se guardan altas y bajas. */
function cambios(actual: Evento, nuevo: Partial<EventoDoc>): Record<string, unknown> {
  const detalle: Record<string, unknown> = {};
  for (const [campo, valor] of Object.entries(nuevo)) {
    if (campo === "audiencia") continue;
    const antes = comparable(actual[campo as keyof EventoDoc]);
    const despues = comparable(valor);
    // Las claves de un mapa de Firestore pueden volver en otro orden.
    if (canonico(antes) !== canonico(despues)) detalle[campo] = { antes, despues };
  }
  const antes = actual.audiencia;
  const despues = nuevo.audiencia ?? antes;
  if (antes.visibilidad !== despues.visibilidad) {
    detalle.visibilidad = { antes: antes.visibilidad, despues: despues.visibilidad };
  }
  const agregados = despues.usuariosPermitidos.filter((u) => !antes.usuariosPermitidos.includes(u));
  const quitados = antes.usuariosPermitidos.filter((u) => !despues.usuariosPermitidos.includes(u));
  if (agregados.length || quitados.length) detalle.usuariosPermitidos = { agregados, quitados };
  return detalle;
}

function canonico(valor: unknown): string {
  return valor && typeof valor === "object"
    ? JSON.stringify(Object.entries(valor).sort(([a], [b]) => (a < b ? -1 : 1)))
    : JSON.stringify(valor);
}

export default new EventosService();
