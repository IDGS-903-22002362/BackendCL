import { NextFunction, Request, Response } from "express";
import { EventoError } from "../eventos.errors";

type Resultado = { status?: number; message?: string; [clave: string]: unknown };

/** Envuelve un controlador: el resultado se envía y los EventoError se traducen. */
export const responder =
  (accion: (req: Request) => Promise<Resultado>) =>
  async (req: Request, res: Response, _next: NextFunction): Promise<void> => {
    try {
      const { status = 200, ...cuerpo } = await accion(req);
      res.status(status).json({ success: true, ...cuerpo });
    } catch (error) {
      responderError(req, res, error);
    }
  };

export function responderError(req: Request, res: Response, error: unknown): void {
  if (error instanceof EventoError) {
    res.status(error.status).json({ success: false, code: error.code, message: error.message });
    return;
  }
  console.error("eventos_error", {
    method: req.method,
    route: req.route?.path,
    reason: error instanceof Error ? error.message : "unknown",
  });
  res.status(500).json({ success: false, message: "Error al procesar el evento" });
}
