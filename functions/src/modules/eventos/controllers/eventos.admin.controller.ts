import { Request, Response } from "express";
import { EventoError } from "../eventos.errors";
import { listarJuegos } from "../juegos/registro";
import eventosService from "../services/eventos.service";
import rankingService from "../services/ranking.service";
import revisionService from "../services/revision.service";
import { responder, responderError } from "./responder";

/** validateQuery ya convirtió y acotó estos valores. */
const pagina = (req: Request) =>
  req.query as unknown as { limite: number; cursor?: string; q?: string };

export const juegos = responder(async () => ({ data: listarJuegos() }));

export const listar = responder(async () => {
  const data = await eventosService.listar();
  return { count: data.length, data };
});

export const detalle = responder(async (req) => ({
  data: await eventosService.detalle(req.params.id),
}));

export const crear = responder(async (req) => ({
  status: 201,
  message: "Evento creado",
  data: await eventosService.crear(req.body, req.user!.uid),
}));

export const editar = responder(async (req) => ({
  message: "Evento actualizado",
  data: await eventosService.editar(req.params.id, req.body, req.user!.uid),
}));

export const cambiarEstatus = responder(async (req) => ({
  message: req.body.estatus ? "Evento activado" : "Evento desactivado",
  data: await eventosService.cambiarEstatus(req.params.id, req.body.estatus, req.user!.uid),
}));

export const eliminar = responder(async (req) => {
  await eventosService.eliminar(req.params.id, req.user!.uid);
  return { message: "Evento eliminado" };
});

export const subirPortada = responder(async (req) => {
  const [archivo] = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!archivo) {
    throw new EventoError("EVENT_INVALID_IMAGE", 400, "Envía una imagen JPG, PNG o WebP.");
  }
  return {
    message: "Portada actualizada",
    data: await eventosService.cambiarPortada(req.params.id, archivo.buffer, req.user!.uid),
  };
});

export const quitarPortada = responder(async (req) => ({
  message: "Portada eliminada",
  data: await eventosService.cambiarPortada(req.params.id, null, req.user!.uid),
}));

export const ranking = responder(async (req) => {
  const { limite, cursor, q } = pagina(req);
  return rankingService.ranking(req.params.id, limite, cursor, q);
});

export const participantes = responder(async (req) => {
  const { limite, cursor, q } = pagina(req);
  return rankingService.participantes(req.params.id, limite, cursor, q);
});

export const historialParticipante = responder(async (req) => {
  const { limite, cursor } = pagina(req);
  return revisionService.historialParticipante(req.params.id, req.params.uid, limite, cursor);
});

export const partidas = responder(async (req) =>
  revisionService.listarPartidas(
    req.params.id,
    req.query as unknown as Parameters<typeof revisionService.listarPartidas>[1],
  ),
);

export const revisarPartida = responder(async (req) => ({
  message: req.body.decision === "aprobar" ? "Partida aprobada" : "Partida anulada",
  data: await revisionService.revisar(
    req.params.id,
    req.params.partidaId,
    req.body,
    req.user!.uid,
  ),
}));

export const excluirParticipante = responder(async (req) => ({
  message: req.body.excluido ? "Participante excluido" : "Participante readmitido",
  data: await revisionService.excluir(req.params.id, req.params.uid, req.body, req.user!.uid),
}));

export const auditoria = responder(async (req) => {
  const { limite, cursor } = pagina(req);
  return eventosService.auditoria(req.params.id, limite, cursor);
});

export const exportar = async (req: Request, res: Response): Promise<void> => {
  try {
    const { nombre, contenido } = await rankingService.exportar(req.params.id, req.user!.uid);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${nombre}"`);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(contenido);
  } catch (error) {
    responderError(req, res, error);
  }
};
