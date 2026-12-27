import { ZodTypeAny } from "zod";
import { ValidacionEstado } from "../eventos.model";

export interface EvaluacionInput {
  puntuacion: number;
  nivel: number;
  duracionServidorMs: number;
  duracionClienteMs: number | null;
  /** Niveles completados, con el tiempo transcurrido según el servidor. */
  progreso: Array<{ nivel: number; puntuacion: number; transcurridoMs: number }>;
  resumen: Record<string, unknown> | null;
}

export interface EvaluacionResultado {
  estado: ValidacionEstado;
  motivos: string[];
}

/**
 * Lo único que Eventos conoce de un videojuego. Para agregar otro se crea su
 * adaptador y se añade a registro.ts; el resto del módulo no cambia.
 */
export interface AdaptadorJuego {
  id: string;
  nombre: string;
  /** Sin definir = cualquier versión. */
  versionesAdmitidas?: readonly string[];
  /** Datos propios del juego que acompañan al resultado. */
  esquemaResumen: ZodTypeAny;
  evaluar(partida: EvaluacionInput): EvaluacionResultado;
}
