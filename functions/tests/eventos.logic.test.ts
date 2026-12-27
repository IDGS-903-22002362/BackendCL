import { describe, expect, it } from "@jest/globals";
import { Timestamp } from "firebase-admin/firestore";
import { readFileSync } from "fs";
import { resolve } from "path";
import {
  assertActivable,
  assertIdempotencyKey,
  assertSePuedeIniciar,
  calcularFase,
  coincidePersona,
  derivarPartidaId,
  esMejorMarca,
  estadoEfectivo,
  huellaEnvio,
  limiteEntrega,
  puedeAcceder,
  resumirPartidas,
} from "../src/modules/eventos/eventos.logic";
import { EVENTOS_STAFF_ROLES, EventoDoc, Partida } from "../src/modules/eventos/eventos.model";
import { guardarEventoSchema } from "../src/modules/eventos/eventos.validators";
import { generarCsv, nombreArchivo } from "../src/modules/eventos/exportacion.logic";
import { EvaluacionInput } from "../src/modules/eventos/juegos/adaptador";
import { garritasAdaptador, techoGarritas } from "../src/modules/eventos/juegos/garritas.adaptador";
import { obtenerJuego } from "../src/modules/eventos/juegos/registro";
import { MinijuegoAudiencia } from "../src/models/minijuego.model";
import { canAccessMinijuego } from "../src/services/minijuego.logic";

const T0 = Date.parse("2027-01-10T18:00:00.000Z");
const en = (segundos: number) => new Date(T0 + segundos * 1000);

const evento = (cambios: Partial<EventoDoc> = {}): EventoDoc => ({
  nombre: "Copa",
  descripcion: "x",
  imagenUrl: null,
  juegoId: "garritas",
  fechaInicio: Timestamp.fromDate(en(0)),
  fechaFin: Timestamp.fromDate(en(3600)),
  estatus: true,
  audiencia: { visibilidad: "publico", usuariosPermitidos: [] },
  reglas: { graciaEntregaSegundos: 120 },
  tienePartidas: false,
  creadoPor: "a",
  actualizadoPor: "a",
  createdAt: Timestamp.fromDate(en(0)),
  updatedAt: Timestamp.fromDate(en(0)),
  ...cambios,
});

const codigo = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

describe("eventos: equivalencia con Rewards", () => {
  it.each(["minijuegos", "beneficios"])("usa los mismos roles que %s", (archivo) => {
    const codigoFuente = readFileSync(
      resolve(__dirname, `../src/routes/${archivo}.routes.ts`),
      "utf8",
    );
    const lista = /STAFF_ROLES = \[([^\]]+)\]/.exec(codigoFuente)?.[1] ?? "";
    const roles = [...lista.matchAll(/RolUsuario\.(\w+)/g)].map((m) => m[1]);
    expect(roles.length).toBeGreaterThan(0);
    expect([...EVENTOS_STAFF_ROLES].sort()).toEqual(roles.sort());
  });

  it("decide el acceso igual que los minijuegos", () => {
    const audiencias = [
      { visibilidad: "publico", usuariosPermitidos: [] },
      { visibilidad: "restringido", usuariosPermitidos: ["u1", "u2"] },
      { visibilidad: "restringido", usuariosPermitidos: [] },
      { visibilidad: "otro", usuariosPermitidos: ["u1"] },
      null,
      undefined,
    ] as Array<MinijuegoAudiencia | null | undefined>;
    for (const audiencia of audiencias) {
      for (const uid of ["u1", "u3", "", undefined]) {
        const esperado = canAccessMinijuego(audiencia, uid);
        // Única diferencia, a propósito: Rewards trata la falta de audiencia
        // como pública (datos antiguos); Eventos no tiene datos antiguos.
        if (!audiencia) expect(puedeAcceder(audiencia, uid)).toBe(false);
        else expect(puedeAcceder(audiencia, uid)).toBe(esperado);
      }
    }
  });
});

describe("eventos: fechas y tiempos configurables", () => {
  it("calcula la fase con la hora recibida", () => {
    expect(calcularFase(evento(), en(-1))).toBe("programado");
    expect(calcularFase(evento(), en(0))).toBe("en_curso");
    expect(calcularFase(evento(), en(3599))).toBe("en_curso");
    expect(calcularFase(evento(), en(3600))).toBe("en_cierre");
    expect(calcularFase(evento(), en(3719))).toBe("en_cierre");
    expect(calcularFase(evento(), en(3720))).toBe("finalizado");
    const sinGracia = evento({ reglas: { graciaEntregaSegundos: 0 } });
    expect(calcularFase(sinGracia, en(3600))).toBe("finalizado");
    expect(calcularFase(evento({ estatus: false }), en(10))).toBe("inactivo");
  });

  it("solo deja iniciar durante el evento", () => {
    expect(codigo(() => assertSePuedeIniciar(evento(), en(-1)))).toBe("EVENT_NOT_STARTED");
    expect(codigo(() => assertSePuedeIniciar(evento(), en(3599)))).toBeUndefined();
    expect(codigo(() => assertSePuedeIniciar(evento(), en(3600)))).toBe("EVENT_ENDED");
    expect(codigo(() => assertSePuedeIniciar(evento({ estatus: false }), en(1)))).toBe(
      "EVENT_INACTIVE",
    );
  });

  it("la entrega depende solo del cierre y de la gracia, también con reglas antiguas", () => {
    expect(limiteEntrega(evento())).toEqual(en(3600 + 120));
    expect(limiteEntrega(evento({ reglas: { graciaEntregaSegundos: 0 } }))).toEqual(en(3600));
    const antiguas = {
      graciaEntregaSegundos: 30,
      duracionMaximaPartidaSegundos: 60,
      maxPartidasPorUsuario: 1,
    };
    expect(limiteEntrega(evento({ reglas: antiguas }))).toEqual(en(3630));
  });

  it("la gracia no tiene valor por defecto y es obligatoria para activar", () => {
    const leido = guardarEventoSchema.parse({
      nombre: "Copa",
      descripcion: "x",
      juegoId: "garritas",
      fechaInicio: "2027-01-10T12:00:00-06:00",
      fechaFin: "2027-01-11T12:00:00-06:00",
      audiencia: { visibilidad: "publico" },
    });
    expect(leido.estatus).toBe(false);
    expect(leido.reglas).toEqual({ graciaEntregaSegundos: null });
    const base = { fechaFin: en(3600), audiencia: evento().audiencia };
    const reglas = { graciaEntregaSegundos: null };
    expect(codigo(() => assertActivable({ ...base, reglas }, en(0)))).toBe("EVENT_RULES_INCOMPLETE");
    expect(codigo(() => assertActivable({ ...base, reglas: evento().reglas }, en(0)))).toBeUndefined();
  });

  it("rechaza fechas sin zona horaria y campos desconocidos", () => {
    const base = {
      nombre: "Copa",
      descripcion: "x",
      juegoId: "garritas",
      fechaInicio: "2027-01-10T12:00:00Z",
      fechaFin: "2027-01-11T12:00:00Z",
      audiencia: { visibilidad: "publico" },
    };
    expect(guardarEventoSchema.safeParse(base).success).toBe(true);
    expect(guardarEventoSchema.safeParse({ ...base, fechaInicio: "2027-01-10T12:00" }).success).toBe(false);
    expect(guardarEventoSchema.safeParse({ ...base, premio: "boleto" }).success).toBe(false);
    // Los límites retirados ya no forman parte del contrato.
    for (const retirada of ["duracionMaximaPartidaSegundos", "maxPartidasPorUsuario"]) {
      const reglas = { graciaEntregaSegundos: 60, [retirada]: 60 };
      expect(guardarEventoSchema.safeParse({ ...base, reglas }).success).toBe(false);
    }
  });

  it("una partida abierta caduca al llegar al límite del evento", () => {
    const partida = { estado: "iniciada" as const };
    expect(estadoEfectivo(partida, en(10), en(9))).toBe("iniciada");
    expect(estadoEfectivo(partida, en(10), en(10))).toBe("expirada");
    expect(estadoEfectivo({ estado: "finalizada" }, en(10), en(11))).toBe("finalizada");
  });
});

describe("eventos: identificadores e idempotencia", () => {
  it("deriva la partida de evento, persona y clave", () => {
    const id = derivarPartidaId("e", "u", "clave-1234");
    expect(id).toMatch(/^[0-9a-f]{40}$/);
    expect(derivarPartidaId("e", "u", "clave-1234")).toBe(id);
    expect(derivarPartidaId("e", "otro", "clave-1234")).not.toBe(id);
    expect(derivarPartidaId("e2", "u", "clave-1234")).not.toBe(id);
  });

  it("valida la clave y compara envíos sin importar el orden", () => {
    expect(codigo(() => assertIdempotencyKey(undefined))).toBe("EVENT_IDEMPOTENCY_REQUIRED");
    expect(codigo(() => assertIdempotencyKey("corta"))).toBe("EVENT_IDEMPOTENCY_REQUIRED");
    expect(huellaEnvio({ a: 1, b: { c: 2, d: 3 } })).toBe(huellaEnvio({ b: { d: 3, c: 2 }, a: 1 }));
    expect(huellaEnvio({ a: 1 })).not.toBe(huellaEnvio({ a: 2 }));
  });
});

describe("eventos: ranking", () => {
  it("con los mismos puntos gana quien los logró antes", () => {
    expect(esMejorMarca({ puntuacion: 10, en: 5 }, null)).toBe(true);
    expect(esMejorMarca({ puntuacion: 11, en: 9 }, { puntuacion: 10, en: 1 })).toBe(true);
    expect(esMejorMarca({ puntuacion: 10, en: 9 }, { puntuacion: 10, en: 1 })).toBe(false);
    expect(esMejorMarca({ puntuacion: 10, en: 1 }, { puntuacion: 10, en: 9 })).toBe(true);
  });

  it("solo resume partidas finalizadas y válidas", () => {
    const p = (id: string, puntuacion: number, estado: string, validacion: string, s: number) =>
      ({
        id,
        puntuacion,
        nivel: 1,
        estado,
        validacion: { estado: validacion, motivos: [] },
        finalizadaEn: Timestamp.fromDate(en(s)),
      }) as unknown as Partida;
    const marca = resumirPartidas([
      p("a", 100, "finalizada", "valida", 1),
      p("b", 900, "finalizada", "sospechosa", 2),
      p("c", 800, "finalizada", "rechazada", 3),
      p("d", 700, "expirada", "valida", 4),
      p("e", 200, "finalizada", "valida", 6),
      p("f", 200, "finalizada", "valida", 5),
    ]);
    expect(marca).toMatchObject({ mejorPartidaId: "f", mejorPuntuacion: 200, partidasValidas: 3 });
    expect(resumirPartidas([])).toMatchObject({ mejorPartidaId: null, partidasValidas: 0 });
  });

  it("declara los índices que Firestore exige en producción", () => {
    const { indexes } = JSON.parse(
      readFileSync(resolve(__dirname, "../../firestore.indexes.loyalty-app-oficial.json"), "utf8"),
    ) as { indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string; order: string }> }> };
    const declarados = indexes.map(
      (i) => `${i.collectionGroup}: ${i.fields.map((f) => `${f.fieldPath} ${f.order}`).join(", ")}`,
    );
    expect(declarados).toEqual(
      expect.arrayContaining([
        "participantes: enRanking ASCENDING, mejorPuntuacion DESCENDING, recordEn ASCENDING",
        "partidas: uid ASCENDING, iniciadaEn DESCENDING",
        "partidas: validacion.estado ASCENDING, finalizadaEn DESCENDING",
      ]),
    );
  });
});

describe("eventos: adaptador de Garritas", () => {
  const partida = (cambios: Partial<EvaluacionInput> = {}): EvaluacionInput => ({
    puntuacion: 5000,
    nivel: 2,
    duracionServidorMs: 90_000,
    duracionClienteMs: 88_000,
    progreso: [{ nivel: 1, puntuacion: 3000, transcurridoMs: 50_000 }],
    resumen: { mejoras: { fireball: 1 } },
    ...cambios,
  });
  const evaluar = (cambios: Partial<EvaluacionInput>) => garritasAdaptador.evaluar(partida(cambios));

  it("acepta una partida coherente", () => {
    expect(evaluar({})).toEqual({ estado: "valida", motivos: [] });
  });

  it.each<[string, Partial<EvaluacionInput>]>([
    ["PUNTUACION_IMPOSIBLE", { puntuacion: 81_110 }],
    ["PROGRESO_IMPOSIBLE", { progreso: [{ nivel: 1, puntuacion: 43_410, transcurridoMs: 1 }], puntuacion: 50_000 }],
    ["RESULTADO_CONTRADICE_PROGRESO", { puntuacion: 2990 }],
  ])("rechaza %s", (motivo, cambios) => {
    const resultado = evaluar(cambios);
    expect(resultado.estado).toBe("rechazada");
    expect(resultado.motivos).toContain(motivo);
  });

  it.each<[string, Partial<EvaluacionInput>]>([
    ["PUNTUACION_NO_MULTIPLO_DE_10", { puntuacion: 5001 }],
    ["DEMASIADO_RAPIDA", { duracionServidorMs: 4000, duracionClienteMs: 4000 }],
    ["RELOJ_INCOHERENTE", { duracionClienteMs: 200_000 }],
    ["SIN_PROGRESO", { progreso: [] }],
    ["MEJORAS_INCOHERENTES", { resumen: { mejoras: { fireball: 4 } } }],
  ])("manda a revisión %s", (motivo, cambios) => {
    expect(evaluar(cambios)).toEqual({ estado: "sospechosa", motivos: [motivo] });
  });

  it("el nivel 10 admite los puntos de seis oleadas de refuerzos, dure lo que dure", () => {
    expect(techoGarritas(9, 600_000)).toBe(techoGarritas(9, 0));
    expect(techoGarritas(10, 0)).toBe(629_900);
    expect(techoGarritas(10, 6200)).toBe(629_900 + 4800);
    const seis = 629_900 + 6 * 4800;
    expect(techoGarritas(10, 6 * 6200)).toBe(seis);
    expect(techoGarritas(10, 7 * 6200)).toBe(seis);
    expect(techoGarritas(10, 24 * 3_600_000)).toBe(seis);
  });

  it("alargar el nivel 10 no permite inflar la puntuación", () => {
    const larga = {
      nivel: 10,
      puntuacion: 629_900 + 6 * 4800,
      duracionServidorMs: 12 * 3_600_000,
      duracionClienteMs: 12 * 3_600_000,
      progreso: [{ nivel: 9, puntuacion: 500_000, transcurridoMs: 1_200_000 }],
      resumen: { mejoras: { fireball: 9 } },
    };
    expect(evaluar(larga)).toEqual({ estado: "valida", motivos: [] });
    expect(evaluar({ ...larga, puntuacion: larga.puntuacion + 10 }).motivos).toEqual(["PUNTUACION_IMPOSIBLE"]);
  });

  it("jugar durante horas no manda la partida a revisión", () => {
    const niveles = 180;
    const progreso = Array.from({ length: niveles }, (_, i) => ({
      nivel: i + 1,
      puntuacion: (i + 1) * 9000,
      transcurridoMs: (i + 1) * 120_000,
    }));
    const horas = {
      nivel: niveles + 1,
      puntuacion: niveles * 9000 + 500,
      duracionServidorMs: 6 * 3_600_000 + 60_000,
      duracionClienteMs: 6 * 3_600_000,
      progreso,
      resumen: { mejoras: { fireball: niveles } },
    };
    expect(evaluar(horas)).toEqual({ estado: "valida", motivos: [] });
    expect(evaluar({ ...horas, puntuacion: 900_000_000 }).motivos).toContain("PUNTUACION_IMPOSIBLE");
  });

  it("conoce el máximo de todos los niveles", () => {
    // Comprobado contra generateLevel() del juego en los niveles 1 a 1000.
    const delNivel = (n: number) => techoGarritas(n, 0) - techoGarritas(n - 1, 0);
    expect([40, 41, 45, 59, 60, 100].map(delNivel)).toEqual([
      193_700, 94_000, 211_700, 72_300, 265_700, 409_700,
    ]);
    expect(techoGarritas(1000, 0)).toBe(433_672_800);
  });

  it("no existe un juego fuera del registro", () => {
    expect(codigo(() => obtenerJuego("otro"))).toBe("EVENT_INVALID_GAME");
    expect(codigo(() => obtenerJuego("__proto__"))).toBe("EVENT_INVALID_GAME");
  });
});

describe("eventos: exportación", () => {
  const fila = (nombre: string) => ({
    posicion: 1,
    nombre,
    email: "a@ejemplo.test",
    uid: "u1",
    puntuacion: 5000,
    nivel: 3,
    partidas: 2,
    recordEn: new Date("2027-01-10T18:05:09.000Z"),
  });

  it("incluye las columnas aprobadas, con hora del centro de México", () => {
    const csv = generarCsv([fila('José "Pepe" López')]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    const [cabecera, linea] = csv.slice(1).split("\r\n");
    expect(cabecera.split(",")).toHaveLength(8);
    expect(linea).toBe('1,"José ""Pepe"" López","a@ejemplo.test","u1",5000,3,2,"2027-01-10 12:05:09"');
  });

  it.each(["=1+1", "+1", "-1", "@x", " =1", "\t=1"])("neutraliza la fórmula %j", (nombre) => {
    expect(generarCsv([fila(nombre)])).toContain(`"'${nombre}"`);
  });

  it("marca como provisional un evento sin terminar", () => {
    const fecha = new Date("2027-01-11T03:00:00Z");
    expect(nombreArchivo("Copa León ¡2027!", false, fecha)).toBe(
      "ranking-copa-leon-2027-2027-01-10-provisional.csv",
    );
    expect(nombreArchivo("¡¿?!", true, fecha)).toBe("ranking-evento-2027-01-10.csv");
  });
});

describe("búsqueda de personas", () => {
  const persona = { nombre: "José Núñez", email: "jose@ejemplo.test", uid: "AbC123" };

  it.each(["jose", "NUÑEZ", "nunez", "  José ", "@ejemplo", "abc12"])("encuentra %j", (texto) => {
    expect(coincidePersona(persona, texto)).toBe(true);
  });

  it("no inventa coincidencias", () => {
    expect(coincidePersona(persona, "pepe")).toBe(false);
  });
});
