import { Request } from "express";
import eventosService from "../services/eventos.service";
import partidasService, { Jugador } from "../services/partidas.service";
import { responder } from "./responder";

/** La identidad sale siempre de la sesión; nunca del cuerpo de la petición. */
const jugador = (req: Request): Jugador => ({ uid: req.user!.uid, activo: req.user!.activo });

export const disponibles = responder(async (req) => {
  const data = await eventosService.disponibles(req.user!.uid);
  return { count: data.length, data };
});

export const miDetalle = responder(async (req) => ({
  data: await eventosService.detalleAficionado(req.params.id, req.user!.uid),
}));

export const misPartidas = responder(async (req) => {
  await eventosService.leerAccesible(req.params.id, req.user!.uid);
  const { limite, cursor } = req.query as unknown as { limite: number; cursor?: string };
  return partidasService.misPartidas(req.params.id, req.user!.uid, limite, cursor);
});

export const iniciarPartida = responder(async (req) => {
  const data = await partidasService.iniciar(
    req.params.id,
    jugador(req),
    req.header("Idempotency-Key"),
    req.body.versionJuego,
  );
  return { status: data.repetida ? 200 : 201, data };
});

export const registrarProgreso = responder(async (req) => ({
  data: await partidasService.registrarProgreso(
    req.params.id,
    req.params.partidaId,
    jugador(req),
    req.body,
  ),
}));

export const finalizarPartida = responder(async (req) => ({
  data: await partidasService.finalizar(
    req.params.id,
    req.params.partidaId,
    jugador(req),
    req.body,
  ),
}));
