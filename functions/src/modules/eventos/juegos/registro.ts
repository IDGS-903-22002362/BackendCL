import { EventoError } from "../eventos.errors";
import { AdaptadorJuego } from "./adaptador";
import { garritasAdaptador } from "./garritas.adaptador";

const JUEGOS = new Map<string, AdaptadorJuego>(
  [garritasAdaptador].map((juego) => [juego.id, juego]),
);

export function listarJuegos(): Array<{ id: string; nombre: string }> {
  return [...JUEGOS.values()].map(({ id, nombre }) => ({ id, nombre }));
}

export function obtenerJuego(id: string): AdaptadorJuego {
  const juego = JUEGOS.get(id);
  if (!juego) {
    throw new EventoError("EVENT_INVALID_GAME", 400, "El videojuego no existe.");
  }
  return juego;
}
