export class EventoError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "EventoError";
  }
}

/** También se usa cuando el evento existe pero la persona no está autorizada. */
export const eventoNoEncontrado = () =>
  new EventoError("EVENT_NOT_FOUND", 404, "Evento no encontrado.");

export const partidaNoEncontrada = () =>
  new EventoError("EVENT_GAME_NOT_FOUND", 404, "Partida no encontrada.");

export const participanteNoEncontrado = () =>
  new EventoError("EVENT_PARTICIPANT_NOT_FOUND", 404, "Participante no encontrado.");
