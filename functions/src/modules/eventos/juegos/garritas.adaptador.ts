import { z } from "zod";
import { AdaptadorJuego, EvaluacionInput } from "./adaptador";

/**
 * Máximo teórico de puntos por nivel: todos los bloques con combo ×10, el jefe
 * completo y una cápsula de riesgo (500) por bloque. Sale de generateLevel() en
 * clgame/src/levels.ts; hay que recalcularlo si cambian los niveles o los puntos.
 * Descarta cifras imposibles, no demuestra que una posible sea real.
 */
const TECHO_POR_NIVEL = [
  43400, 37700, 50400, 53700, 66500, 77200, 66700, 77300, 71300, 85700,
  96000, 69000, 84300, 67800, 103700, 86000, 73000, 79300, 72300, 121700,
  94000, 63000, 86300, 66800, 139700, 88000, 67000, 77300, 71300, 157700,
  96000, 69000, 84300, 67800, 175700, 86000, 73000, 79300, 72300, 193700,
];

/** Desde el nivel 41 los niveles se repiten cada 20; solo crece la vida de los jefes. */
const NIVELES_POR_CICLO = 20;
const AUMENTO_JEFE_POR_CICLO = 72_000;

function techoDelNivel(nivel: number): number {
  const ciclos = Math.max(0, Math.ceil((nivel - TECHO_POR_NIVEL.length) / NIVELES_POR_CICLO));
  const base = TECHO_POR_NIVEL[nivel - ciclos * NIVELES_POR_CICLO - 1];
  return base + (nivel % 5 === 0 ? ciclos * AUMENTO_JEFE_POR_CICLO : 0);
}

/**
 * El jefe del nivel 10 invoca 4 bloques de 70 puntos, como mucho cada 6,2 s. Solo
 * puntúan las primeras oleadas: SCORING_REINFORCEMENTS en clgame/src/config.ts.
 */
const NIVEL_CON_REFUERZOS = 10;
const REFUERZO_CADA_MS = 6200;
const REFUERZOS_CON_PUNTOS = 6;
const PUNTOS_POR_REFUERZO = 4 * (70 * 10 + 500);

/** Provisional y prudente: solo manda a revisión. Se ajustará con partidas reales. */
const MINIMO_MS_POR_NIVEL_COMPLETADO = 5000;
const TOLERANCIA_RELOJ_MS = 5000;

export function techoGarritas(nivel: number, duracionMs: number): number {
  let techo = 0;
  for (let n = 1; n <= nivel; n += 1) techo += techoDelNivel(n);
  if (nivel >= NIVEL_CON_REFUERZOS) {
    const oleadas = Math.ceil(Math.max(0, duracionMs) / REFUERZO_CADA_MS);
    techo += Math.min(oleadas, REFUERZOS_CON_PUNTOS) * PUNTOS_POR_REFUERZO;
  }
  return techo;
}

const esquemaResumen = z
  .object({
    /** Mejoras elegidas y cuántas veces. */
    mejoras: z
      .record(z.string().min(1).max(40), z.number().int().min(0).max(1000))
      .refine((v) => Object.keys(v).length <= 30, "Demasiadas mejoras.")
      .optional(),
    comboMaximo: z.number().int().min(1).max(10).optional(),
  })
  .strict();

function evaluar(partida: EvaluacionInput) {
  const imposibles: string[] = [];
  const dudas: string[] = [];
  const { puntuacion, nivel, progreso } = partida;
  const ultimo = progreso[progreso.length - 1];

  if (puntuacion > techoGarritas(nivel, partida.duracionServidorMs)) {
    imposibles.push("PUNTUACION_IMPOSIBLE");
  }
  if (progreso.some((p) => p.puntuacion > techoGarritas(p.nivel, p.transcurridoMs))) {
    imposibles.push("PROGRESO_IMPOSIBLE");
  }
  if (ultimo && (puntuacion < ultimo.puntuacion || nivel < ultimo.nivel)) {
    imposibles.push("RESULTADO_CONTRADICE_PROGRESO");
  }

  if (puntuacion % 10 !== 0) dudas.push("PUNTUACION_NO_MULTIPLO_DE_10");
  if (partida.duracionServidorMs < (nivel - 1) * MINIMO_MS_POR_NIVEL_COMPLETADO) {
    dudas.push("DEMASIADO_RAPIDA");
  }
  if (
    partida.duracionClienteMs !== null &&
    partida.duracionClienteMs > partida.duracionServidorMs + TOLERANCIA_RELOJ_MS
  ) {
    dudas.push("RELOJ_INCOHERENTE");
  }
  // Se toleran avisos sueltos perdidos por la red, no que falten todos.
  if (nivel > 1 && !ultimo) dudas.push("SIN_PROGRESO");

  // Cada nivel superado da exactamente una mejora.
  const mejoras = partida.resumen?.mejoras as Record<string, number> | undefined;
  if (mejoras) {
    const total = Object.values(mejoras).reduce((suma, n) => suma + n, 0);
    if (total !== nivel - 1) dudas.push("MEJORAS_INCOHERENTES");
  }

  if (imposibles.length > 0) {
    return { estado: "rechazada" as const, motivos: [...imposibles, ...dudas] };
  }
  return dudas.length > 0
    ? { estado: "sospechosa" as const, motivos: dudas }
    : { estado: "valida" as const, motivos: [] };
}

export const garritasAdaptador: AdaptadorJuego = {
  id: "garritas",
  nombre: "Garritas",
  esquemaResumen,
  evaluar,
};
