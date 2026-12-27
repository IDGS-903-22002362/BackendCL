/**
 * Pruebas de Eventos por HTTP contra un emulador temporal y vacío.
 * Se omiten salvo que se pida con EVENTOS_EMULADOR=1, y se niegan a usar un
 * proyecto que no sea "demo-*" o una base con datos.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import express from "express";
import { Timestamp } from "firebase-admin/firestore";
import jwt from "jsonwebtoken";
import sharp from "sharp";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const request = require("supertest");

const activo = process.env.EVENTOS_EMULADOR === "1";
const suite = activo ? describe : describe.skip;

// El emulador resuelve despacio los choques entre transacciones simultáneas.
jest.setTimeout(30_000);

suite("Eventos con emulador temporal", () => {
  const PROYECTO = process.env.APP_OFICIAL_PROJECT_ID ?? "";
  const SECRETO = "solo-para-pruebas-de-eventos";
  const NACHO = "empleado-club";
  let app: express.Express;
  let db: FirebaseFirestore.Firestore;
  let partidas: typeof import("../src/modules/eventos/services/partidas.service").default;
  let eventos: typeof import("../src/modules/eventos/services/eventos.service").default;
  let bucket: ReturnType<
    typeof import("../src/config/app.firebase").storageAppOficial.bucket
  >;

  const token = (uid: string) =>
    `Bearer ${jwt.sign({ uid, email: "falso@ejemplo.test", rol: "ADMIN", nombre: "x" }, SECRETO)}`;
  const como = (uid: string) => ({
    get: (ruta: string) => request(app).get(`/api/eventos${ruta}`).set("Authorization", token(uid)),
    post: (ruta: string, cuerpo: object = {}, clave?: string) => {
      const r = request(app).post(`/api/eventos${ruta}`).set("Authorization", token(uid));
      return (clave ? r.set("Idempotency-Key", clave) : r).send(cuerpo);
    },
    put: (ruta: string, cuerpo: object) =>
      request(app).put(`/api/eventos${ruta}`).set("Authorization", token(uid)).send(cuerpo),
    delete: (ruta: string) =>
      request(app).delete(`/api/eventos${ruta}`).set("Authorization", token(uid)),
  });

  const minutos = (n: number) => new Date(Date.now() + n * 60_000);
  const datosEvento = (cambios: Record<string, unknown> = {}) => ({
    nombre: "Copa Garritas",
    descripcion: "Evento de prueba",
    juegoId: "garritas",
    fechaInicio: minutos(-60).toISOString(),
    fechaFin: minutos(60).toISOString(),
    estatus: true,
    audiencia: { visibilidad: "publico", usuariosPermitidos: [] as string[] },
    reglas: { graciaEntregaSegundos: 60 },
    ...cambios,
  });
  const restringido = (...uids: string[]) => ({
    audiencia: { visibilidad: "restringido", usuariosPermitidos: uids },
  });
  const crear = async (cambios: Record<string, unknown> = {}): Promise<string> => {
    const r = await como(NACHO).post("/", datosEvento(cambios));
    expect(r.body).toMatchObject({ success: true });
    return r.body.data.id;
  };

  let serie = 0;
  const clave = () => `clave-${process.pid}-${(serie += 1)}`;
  const iniciar = async (evento: string, uid: string, ahora?: Date) =>
    (await partidas.iniciar(evento, { uid }, clave(), "1.0.0", ahora)).partidaId;
  /** Partida de nivel 1 válida, con horas controladas. */
  const jugar = async (evento: string, uid: string, puntuacion: number, fin = new Date()) => {
    const id = await iniciar(evento, uid, new Date(fin.getTime() - 60_000));
    return partidas.finalizar(evento, id, { uid }, { puntuacion, nivel: 1 }, fin);
  };

  const limpiar = async () => {
    for (const coleccion of ["eventos", "usuariosApp", "_rateLimits"]) {
      await db.recursiveDelete(db.collection(coleccion));
    }
  };

  beforeAll(async () => {
    if (!PROYECTO.startsWith("demo-") || !process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error("Estas pruebas solo corren con un emulador y un proyecto demo-*.");
    }
    process.env.JWT_SECRET = SECRETO;
    const firebase = await import("../src/config/app.firebase");
    db = firebase.firestoreApp as unknown as FirebaseFirestore.Firestore;
    bucket = firebase.storageAppOficial.bucket();
    if ((await db.listCollections()).length > 0) {
      throw new Error("El emulador tiene datos. Usa uno temporal y vacío.");
    }
    partidas = (await import("../src/modules/eventos/services/partidas.service")).default;
    eventos = (await import("../src/modules/eventos/services/eventos.service")).default;
    const rutas = (await import("../src/modules/eventos/eventos.routes")).default;
    app = express().use(express.json()).use("/api/eventos", rutas);
  });

  beforeEach(async () => {
    await limpiar();
    const personas: Record<string, object> = {
      [NACHO]: { rol: "EMPLEADO_CLUB" },
      admin: { rol: "ADMIN" },
      empleado: { rol: "EMPLEADO" },
      super: { rol: "SUPER_ADMIN" },
      trabajador: { rol: "TRABAJADOR_CLUBLEON" },
      ana: { rol: "CLIENTE" },
      beto: { rol: "CLIENTE" },
      carla: { rol: "CLIENTE" },
      baja: { rol: "CLIENTE", activo: false },
    };
    await Promise.all(
      Object.entries(personas).map(([uid, datos]) =>
        db.doc(`usuariosApp/${uid}`).set({
          uid,
          nombre: `Persona ${uid}`,
          email: `${uid}@ejemplo.test`,
          activo: true,
          ...datos,
        }),
      ),
    );
  });

  afterAll(async () => {
    if (db) await limpiar();
  });

  describe("permisos", () => {
    it("administran los mismos roles que en Rewards, según el rol guardado y no el del token", async () => {
      const id = await crear();
      const rutas = [
        "/", "/juegos", `/${id}`, `/${id}/ranking`, `/${id}/participantes`,
        `/${id}/partidas`, `/${id}/auditoria`, `/${id}/exportar`,
      ];
      for (const uid of [NACHO, "admin", "empleado"]) {
        for (const ruta of rutas) expect((await como(uid).get(ruta)).status).toBe(200);
      }
      for (const uid of ["super", "trabajador", "ana"]) {
        for (const ruta of rutas) expect((await como(uid).get(ruta)).status).toBe(403);
        expect((await como(uid).post("/", datosEvento())).status).toBe(403);
        expect((await como(uid).put(`/${id}`, datosEvento())).status).toBe(403);
        expect((await como(uid).put(`/${id}/estatus`, { estatus: false })).status).toBe(403);
        expect((await como(uid).delete(`/${id}`)).status).toBe(403);
      }
    });

    it("exige sesión en todas las rutas", async () => {
      expect((await request(app).get("/api/eventos/me/disponibles")).status).toBe(401);
      expect((await request(app).get("/api/eventos")).status).toBe(401);
      expect((await request(app).post("/api/eventos/x/partidas")).status).toBe(401);
    });
  });

  describe("administración", () => {
    it("crea, edita, desactiva y registra quién lo hizo", async () => {
      const id = await crear({ estatus: false, reglas: undefined });
      const sinTiempos = await como(NACHO).put(`/${id}/estatus`, { estatus: true });
      expect(sinTiempos.body.code).toBe("EVENT_RULES_INCOMPLETE");

      const editado = await como("admin").put(`/${id}`, datosEvento({ nombre: "Copa nueva", ...restringido("ana") }));
      expect(editado.body.data).toMatchObject({
        nombre: "Copa nueva",
        fase: "en_curso",
        audiencia: { usuarios: [{ uid: "ana", nombre: "Persona ana", email: "ana@ejemplo.test" }] },
      });
      const apagado = await como(NACHO).put(`/${id}/estatus`, { estatus: false });
      expect(apagado.body.data.fase).toBe("inactivo");

      const { data } = (await como(NACHO).get(`/${id}/auditoria`)).body;
      expect(data.map((a: { accion: string }) => a.accion)).toEqual(["desactivar", "editar", "crear"]);
      expect(data[1]).toMatchObject({
        actorUid: "admin",
        detalle: { nombre: { despues: "Copa nueva" }, usuariosPermitidos: { agregados: ["ana"] } },
      });
      expect(data[1].detalle).not.toHaveProperty("descripcion");
    });

    it("rechaza datos incoherentes", async () => {
      const casos: Array<[Record<string, unknown>, string | undefined]> = [
        [{ fechaFin: minutos(-90).toISOString() }, "EVENT_INVALID_DATE"],
        [{ fechaInicio: minutos(-90).toISOString(), fechaFin: minutos(-30).toISOString() }, "EVENT_INVALID_DATE"],
        [restringido(), "EVENT_ALLOWLIST_REQUIRED"],
        [restringido("ana", "no-existe"), "EVENT_INVALID_USER"],
        [{ juegoId: "otro" }, "EVENT_INVALID_GAME"],
        [{ premios: [] }, undefined],
      ];
      for (const [cambios, codigo] of casos) {
        const r = await como(NACHO).post("/", datosEvento(cambios));
        expect(r.status).toBe(400);
        expect(r.body.code).toBe(codigo);
      }
      expect((await db.collection("eventos").get()).size).toBe(0);
    });

    it("con partidas bloquea juego, inicio y borrado, pero permite ampliar el cierre", async () => {
      const datos = datosEvento();
      const id = (await como(NACHO).post("/", datos)).body.data.id;
      await jugar(id, "ana", 1000);
      const otroInicio = await como(NACHO).put(`/${id}`, { ...datos, fechaInicio: minutos(-120).toISOString() });
      expect(otroInicio.body.code).toBe("EVENT_LOCKED_FIELD");
      expect((await como(NACHO).put(`/${id}`, { ...datos, fechaFin: minutos(300).toISOString() })).status).toBe(200);
      expect((await como(NACHO).delete(`/${id}`)).body.code).toBe("EVENT_HAS_GAMES");

      const vacio = await crear();
      expect((await como(NACHO).delete(`/${vacio}`)).status).toBe(200);
      expect((await como(NACHO).get(`/${vacio}`)).status).toBe(404);
    });

    it("guarda una portada reducida y la reemplaza", async () => {
      const id = await crear();
      const subir = (imagen: Buffer, tipo = "image/png") =>
        request(app)
          .post(`/api/eventos/${id}/imagen`)
          .set("Authorization", token(NACHO))
          .attach("imagen", imagen, { filename: "p.png", contentType: tipo });
      const grande = await sharp({
        create: { width: 4000, height: 2000, channels: 3, background: "#006847" },
      }).png().toBuffer();

      const r = await subir(grande);
      expect(r.body.success).toBe(true);
      const ruta = (url: string) => decodeURIComponent(url.split(`${bucket.name}/`)[1]);
      const [guardada] = await bucket.file(ruta(r.body.data.imagenUrl)).download();
      expect(await sharp(guardada).metadata()).toMatchObject({ format: "webp", width: 1600, height: 800 });

      expect((await subir(Buffer.from("no soy una imagen"))).body.code).toBe("EVENT_INVALID_IMAGE");
      expect((await subir(grande, "text/plain")).body.code).toBe("EVENT_INVALID_IMAGE");
      const quitada = await request(app).delete(`/api/eventos/${id}/imagen`).set("Authorization", token(NACHO));
      expect(quitada.body.data.imagenUrl).toBeNull();
    });
  });

  describe("visibilidad", () => {
    it("un evento restringido no existe para quien no está autorizado", async () => {
      const id = await crear(restringido("ana"));
      const deAna = await como("ana").get("/me/disponibles");
      expect(deAna.body.data).toHaveLength(1);
      expect(deAna.body.data[0]).toMatchObject({ id, puedeJugar: true });
      expect(JSON.stringify(deAna.body)).not.toMatch(/usuariosPermitidos|restringido|ejemplo\.test/);

      expect((await como("beto").get("/me/disponibles")).body.data).toEqual([]);
      const respuestas = await Promise.all([
        como("beto").get(`/me/${id}`),
        como("beto").get(`/me/${id}/partidas`),
        como("beto").post(`/${id}/partidas`, { versionJuego: "1" }, clave()),
      ]);
      const inexistente = await como("beto").get("/me/no-existe");
      for (const r of respuestas) {
        expect(r.status).toBe(404);
        expect(r.body).toEqual(inexistente.body);
      }
      expect((await db.collection(`eventos/${id}/partidas`).get()).size).toBe(0);
    });

    it("solo lista eventos vigentes y no repite", async () => {
      const futuro = await crear({ fechaInicio: minutos(10).toISOString() });
      const mixto = await crear({ audiencia: { visibilidad: "publico", usuariosPermitidos: ["ana"] } });
      await crear({ estatus: false });
      const terminado = await crear();
      await db.doc(`eventos/${terminado}`).update({ fechaFin: Timestamp.fromDate(minutos(-5)) });

      const { data } = (await como("ana").get("/me/disponibles")).body;
      expect(data.map((e: { id: string }) => e.id)).toEqual([mixto, futuro]);
      expect(data[1]).toMatchObject({ fase: "programado", puedeJugar: false });
      expect((await como("ana").post(`/${futuro}/partidas`, { versionJuego: "1" }, clave())).body.code).toBe("EVENT_NOT_STARTED");
      expect((await como("ana").post(`/${terminado}/partidas`, { versionJuego: "1" }, clave())).body.code).toBe("EVENT_ENDED");
    });

    it("quitar el acceso durante una partida impide que cuente", async () => {
      const datos = datosEvento(restringido("ana", "beto"));
      const id = (await como(NACHO).post("/", datos)).body.data.id;
      const partidaId = await iniciar(id, "ana");
      expect((await como(NACHO).put(`/${id}`, { ...datos, ...restringido("beto") })).status).toBe(200);
      const r = await como("ana").post(`/${id}/partidas/${partidaId}/finalizar`, { puntuacion: 1000, nivel: 1 });
      expect(r.body.data).toMatchObject({ resultado: "rechazada", posicion: null });
    });
  });

  describe("partidas", () => {
    it("recorre el ciclo completo por HTTP e ignora identidades del cuerpo", async () => {
      const id = await crear();
      const k = clave();
      const inicio = await como("ana").post(`/${id}/partidas`, { versionJuego: "1.0.0" }, k);
      expect(inicio.status).toBe(201);
      const { partidaId } = inicio.body.data;
      const repetido = await como("ana").post(`/${id}/partidas`, { versionJuego: "1.0.0" }, k);
      expect(repetido.status).toBe(200);
      expect(repetido.body.data).toMatchObject({ partidaId, repetida: true });

      const base = `/${id}/partidas/${partidaId}`;
      expect((await como("ana").post(`${base}/finalizar`, { puntuacion: 1000, nivel: 1, uid: "beto" })).status).toBe(400);
      expect((await como("ana").post(`${base}/finalizar`, { puntuacion: 1000, nivel: 1, fecha: "2020" })).status).toBe(400);
      expect((await como("ana").post(`${base}/finalizar`, { puntuacion: 1.5, nivel: 1 })).status).toBe(400);

      const fin = await como("ana").post(`${base}/finalizar`, { puntuacion: 1000, nivel: 1, duracionMs: 10 });
      expect(fin.body.data).toMatchObject({
        estado: "finalizada", resultado: "valida", esRecord: true, mejorPuntuacion: 1000, posicion: 1,
      });
      expect((await como("ana").get(`/me/${id}`)).body.data.miParticipacion).toMatchObject({
        partidasTotales: 1, mejorPuntuacion: 1000, posicion: 1,
      });
      expect((await como("ana").get(`/me/${id}/partidas`)).body.data).toHaveLength(1);
    });

    it("no acepta partidas ajenas, inventadas ni reutilizadas", async () => {
      const id = await crear();
      const otro = await crear();
      const partidaId = await iniciar(id, "ana");
      const fin = { puntuacion: 1000, nivel: 1 };
      for (const [uid, ruta] of [
        ["beto", `/${id}/partidas/${partidaId}`],
        ["ana", `/${otro}/partidas/${partidaId}`],
        ["ana", `/${id}/partidas/inventada`],
      ]) {
        expect((await como(uid).post(`${ruta}/finalizar`, fin)).status).toBe(404);
        expect((await como(uid).post(`${ruta}/progreso`, { nivel: 1, puntuacion: 10 })).status).toBe(404);
      }
      const ruta = `/${id}/partidas/${partidaId}/finalizar`;
      expect((await como("ana").post(ruta, fin)).status).toBe(200);
      expect((await como("ana").post(ruta, fin)).body.data).toMatchObject({ repetida: true, mejorPuntuacion: 1000 });
      const distinto = await como("ana").post(ruta, { puntuacion: 9000, nivel: 1 });
      expect(distinto.status).toBe(409);
      expect(distinto.body.code).toBe("EVENT_GAME_ALREADY_FINISHED");
      expect((await db.doc(`eventos/${id}/participantes/ana`).get()).data()).toMatchObject({
        partidasTotales: 1, partidasValidas: 1, mejorPuntuacion: 1000,
      });
    });

    it("envíos simultáneos cuentan una sola vez", async () => {
      const id = await crear();
      const k = clave();
      const inicios = await Promise.all(
        Array.from({ length: 5 }, () => partidas.iniciar(id, { uid: "ana" }, k, "1")),
      );
      expect(new Set(inicios.map((i) => i.partidaId)).size).toBe(1);
      expect(inicios.filter((i) => !i.repetida)).toHaveLength(1);

      const fines = await Promise.all(
        Array.from({ length: 5 }, () =>
          partidas.finalizar(id, inicios[0].partidaId, { uid: "ana" }, { puntuacion: 500, nivel: 1 }),
        ),
      );
      expect(fines.filter((f) => !f.repetida)).toHaveLength(1);
      expect((await db.doc(`eventos/${id}/participantes/ana`).get()).data()).toMatchObject({
        partidasTotales: 1, partidasValidas: 1,
      });
    });

    it("mantiene una sola partida abierta por persona, también en paralelo", async () => {
      const id = await crear();
      const primera = await iniciar(id, "ana");
      await Promise.all([iniciar(id, "ana"), iniciar(id, "ana"), iniciar(id, "ana")]);
      const { docs } = await db.collection(`eventos/${id}/partidas`).get();
      expect(docs).toHaveLength(4);
      expect(docs.filter((d) => d.get("estado") === "iniciada")).toHaveLength(1);
      await expect(
        partidas.finalizar(id, primera, { uid: "ana" }, { puntuacion: 10, nivel: 1 }),
      ).rejects.toMatchObject({ code: "EVENT_GAME_CLOSED" });
    });

    it("un evento anterior sigue funcionando sin aplicar sus límites de intentos y duración", async () => {
      const id = await crear();
      const antiguas = { graciaEntregaSegundos: 60, duracionMaximaPartidaSegundos: 60, maxPartidasPorUsuario: 2 };
      await db.doc(`eventos/${id}`).update({ reglas: antiguas });

      for (const puntos of [100, 300, 200, 50]) await jugar(id, "ana", puntos);
      const historial = await db.collection(`eventos/${id}/partidas`).get();
      const antes = historial.docs.map((d) => d.data());
      expect((await como("ana").get(`/me/${id}`)).body.data).toMatchObject({
        puedeJugar: true, reglas: { graciaEntregaSegundos: 60 },
        miParticipacion: { partidasTotales: 4, mejorPuntuacion: 300 },
      });
      expect((await como("ana").get(`/me/${id}/partidas`)).body.data).toHaveLength(4);
      const { data } = (await como(NACHO).get(`/${id}/ranking`)).body;
      expect(data).toHaveLength(1);
      expect(data[0]).toMatchObject({ uid: "ana", mejorPuntuacion: 300, partidasTotales: 4 });

      // Media hora de partida, con el límite antiguo en un minuto y su entrega ya vencida.
      const ahora = Date.now();
      const larga = await iniciar(id, "beto", new Date(ahora - 1_800_000));
      await db.doc(`eventos/${id}/partidas/${larga}`).update({ entregaLimite: Timestamp.fromMillis(ahora - 1_600_000) });
      expect((await como("beto").post(`/${id}/partidas/${larga}/progreso`, { nivel: 1, puntuacion: 100 })).status).toBe(200);
      const fin = await como("beto").post(`/${id}/partidas/${larga}/finalizar`, {
        puntuacion: 900, nivel: 2, duracionMs: 1_790_000, resumen: { mejoras: { fireball: 1 } },
      });
      expect(fin.body.data).toMatchObject({ resultado: "valida", posicion: 1 });

      // Editarlo no borra las reglas antiguas ni toca lo jugado.
      const r = await como(NACHO).put(`/${id}`, datosEvento({
        fechaInicio: (await db.doc(`eventos/${id}`).get()).get("fechaInicio").toDate().toISOString(),
        reglas: { graciaEntregaSegundos: 90 },
      }));
      expect(r.body.data.reglas).toEqual({ graciaEntregaSegundos: 90 });
      expect((await db.doc(`eventos/${id}`).get()).get("reglas")).toEqual({ ...antiguas, graciaEntregaSegundos: 90 });
      const { docs } = await db.collection(`eventos/${id}/partidas`).where("uid", "==", "ana").get();
      expect(docs.map((d) => d.data())).toEqual(antes);
    });

    it("una partida puede durar horas y pasar de 300 niveles", async () => {
      const inicio = new Date(Date.now() + 3_600_000);
      const t = (s: number) => new Date(inicio.getTime() + s * 1000);
      const id = await crear({ fechaInicio: inicio.toISOString(), fechaFin: t(86_400).toISOString() });
      const p = await iniciar(id, "ana", t(0));
      const progreso = Array.from({ length: 300 }, (_, i) => ({
        nivel: i + 1, puntuacion: (i + 1) * 100, registradoEn: Timestamp.fromDate(t((i + 1) * 60)),
      }));
      await db.doc(`eventos/${id}/partidas/${p}`).update({ progreso });
      await partidas.registrarProgreso(id, p, { uid: "ana" }, { nivel: 301, puntuacion: 30_100 }, t(20_000));
      const fin = await partidas.finalizar(id, p, { uid: "ana" }, {
        puntuacion: 30_200, nivel: 302, duracionMs: 21_000_000, resumen: { mejoras: { fireball: 301 } },
      }, t(21_600));
      expect(fin).toMatchObject({ resultado: "valida", posicion: 1 });
      expect((await db.doc(`eventos/${id}/partidas/${p}`).get()).get("duracionServidorMs")).toBe(21_600_000);
    });

    it("si se mueve el cierre, manda el nuevo también para las partidas abiertas", async () => {
      const id = await crear({ reglas: { graciaEntregaSegundos: 0 } });
      const p = await iniciar(id, "ana");
      await db.doc(`eventos/${id}`).update({ fechaFin: Timestamp.fromMillis(Date.now() - 1000) });
      expect((await como("ana").get(`/me/${id}/partidas`)).body.data[0].estado).toBe("expirada");
      expect((await como(NACHO).get(`/${id}/partidas`)).body.data[0].estado).toBe("expirada");
      await db.doc(`eventos/${id}`).update({ fechaFin: Timestamp.fromMillis(Date.now() + 60_000) });
      expect(await partidas.finalizar(id, p, { uid: "ana" }, { puntuacion: 10, nivel: 1 })).toMatchObject({ resultado: "valida" });
    });

    it("aplica cierre y gracia con la hora del servidor", async () => {
      const inicio = new Date(Date.now() + 3_600_000);
      const t = (s: number) => new Date(inicio.getTime() + s * 1000);
      const id = await crear({
        fechaInicio: inicio.toISOString(),
        fechaFin: t(1000).toISOString(),
        reglas: { graciaEntregaSegundos: 30 },
      });
      const fin = { puntuacion: 100, nivel: 1 };

      await expect(iniciar(id, "ana", t(-1))).rejects.toMatchObject({ code: "EVENT_NOT_STARTED" });
      await expect(iniciar(id, "ana", t(1000))).rejects.toMatchObject({ code: "EVENT_ENDED" });

      const alFilo = await iniciar(id, "ana", t(999));
      expect(await partidas.finalizar(id, alFilo, { uid: "ana" }, fin, t(1029))).toMatchObject({ resultado: "valida" });

      const tarde = await iniciar(id, "beto", t(999));
      await expect(partidas.finalizar(id, tarde, { uid: "beto" }, fin, t(1030))).rejects.toMatchObject({ code: "EVENT_GAME_EXPIRED" });
      await expect(partidas.finalizar(id, tarde, { uid: "beto" }, fin, t(1032))).rejects.toMatchObject({ code: "EVENT_GAME_EXPIRED" });
      expect((await db.doc(`eventos/${id}/partidas/${tarde}`).get()).data()).toMatchObject({
        estado: "expirada", puntuacion: 100, validacion: null,
      });

      const desdeElInicio = await iniciar(id, "carla", t(0));
      expect(await partidas.finalizar(id, desdeElInicio, { uid: "carla" }, fin, t(990))).toMatchObject({ resultado: "valida" });
      expect((await como(NACHO).get(`/${id}/ranking`)).body.data.map((f: { uid: string }) => f.uid)).toEqual(["carla", "ana"]);
    });

    it("desactivar el evento impide empezar, no entregar", async () => {
      const id = await crear();
      const partidaId = await iniciar(id, "ana");
      await como(NACHO).put(`/${id}/estatus`, { estatus: false });
      await expect(iniciar(id, "beto")).rejects.toMatchObject({ code: "EVENT_INACTIVE" });
      expect(await partidas.finalizar(id, partidaId, { uid: "ana" }, { puntuacion: 10, nivel: 1 })).toMatchObject({ resultado: "valida" });
    });

    it("rechaza cuentas desactivadas", async () => {
      const id = await crear();
      const r = await como("baja").post(`/${id}/partidas`, { versionJuego: "1" }, clave());
      expect(r.status).toBe(403);
      expect(r.body.code).toBe("ACCOUNT_INACTIVE");
    });

    it("guarda el avance por nivel y rechaza retrocesos", async () => {
      const id = await crear();
      const inicio = new Date(Date.now() - 600_000);
      const t = (s: number) => new Date(inicio.getTime() + s * 1000);
      const yo = { uid: "ana" };
      const p = await iniciar(id, "ana", inicio);
      const avance = (nivel: number, puntuacion: number, s: number) =>
        partidas.registrarProgreso(id, p, yo, { nivel, puntuacion }, t(s));
      await avance(1, 3000, 60);
      expect(await avance(1, 3000, 61)).toMatchObject({ repetido: true });
      await expect(avance(1, 4000, 62)).rejects.toMatchObject({ code: "EVENT_INVALID_PROGRESS" });
      await expect(avance(2, 2000, 63)).rejects.toMatchObject({ code: "EVENT_INVALID_PROGRESS" });
      await avance(2, 6000, 120);
      await expect(
        partidas.finalizar(id, p, yo, { puntuacion: 7000, nivel: 3, resumen: { trampa: 1 } }, t(150)),
      ).rejects.toMatchObject({ code: "EVENT_INVALID_SUMMARY" });
      expect(
        await partidas.finalizar(id, p, yo, { puntuacion: 7000, nivel: 3, resumen: { mejoras: { fireball: 2 } } }, t(150)),
      ).toMatchObject({ resultado: "valida" });
    });

    it("limita las peticiones por persona aunque cambie la cabecera de App Check", async () => {
      const id = await crear();
      const estados: number[] = [];
      for (let i = 0; i < 12; i += 1) {
        const r = await como("carla")
          .post(`/${id}/partidas`, { versionJuego: "1" }, clave())
          .set("X-Firebase-AppCheck", `falso-${i}`);
        estados.push(r.status);
      }
      expect(estados.filter((s) => s === 201)).toHaveLength(10);
      expect(estados.slice(-2)).toEqual([429, 429]);
    });
  });

  describe("ranking, revisión y exportación", () => {
    it("ordena por puntos y antigüedad, pagina y señala empates", async () => {
      const id = await crear();
      const t = (min: number) => new Date(Date.now() - 1_800_000 + min * 60_000);
      await jugar(id, "ana", 5000, t(5));
      await jugar(id, "beto", 5000, t(3));
      await jugar(id, "carla", 9000, t(4));
      await jugar(id, "carla", 100, t(6));
      await jugar(id, "admin", 20, t(7));

      const vistos: unknown[][] = [];
      let cursor: string | null = null;
      do {
        const r: { status: number; body: any } = await como(NACHO).get(`/${id}/ranking?limite=2${cursor ? `&cursor=${cursor}` : ""}`);
        expect(r.status).toBe(200);
        for (const f of r.body.data) vistos.push([f.posicion, f.uid, f.mejorPuntuacion, f.empate, f.partidasTotales]);
        cursor = r.body.cursor;
      } while (cursor);
      expect(vistos).toEqual([
        [1, "carla", 9000, false, 2],
        [2, "beto", 5000, true, 1],
        [3, "ana", 5000, true, 1],
        [4, "admin", 20, false, 1],
      ]);
      expect((await eventos.detalleAficionado(id, "ana")).miParticipacion.posicion).toBe(3);
      expect((await como(NACHO).get(`/${id}/ranking?cursor=basura`)).body.code).toBe("EVENT_INVALID_CURSOR");
      expect((await como(NACHO).get(`/${id}/ranking?limite=5000`)).status).toBe(400);
    });

    it("busca por nombre, correo y UID sin perder la posición ni el empate", async () => {
      const id = await crear();
      const t = (min: number) => new Date(Date.now() - 1_800_000 + min * 60_000);
      await db.doc("usuariosApp/beto").update({ nombre: "Beto Núñez" });
      await jugar(id, "carla", 9000, t(1));
      await jugar(id, "beto", 5000, t(2));
      await jugar(id, "ana", 5000, t(3));
      await jugar(id, "admin", 20, t(4));
      await iniciar(id, "empleado", t(5));

      const buscar = async (lista: string, q: string, extra = "") => {
        const r = await como(NACHO).get(`/${id}/${lista}?q=${encodeURIComponent(q)}${extra}`);
        expect(r.status).toBe(200);
        return r.body as { cursor: string | null; data: Record<string, unknown>[] };
      };
      const fila = { posicion: 2, uid: "beto", empate: true };
      for (const q of ["nunez", "BETO@ejemplo.test", "beto", " Núñez "]) {
        const { data, cursor } = await buscar("ranking", q);
        expect(data).toEqual([expect.objectContaining(fila)]);
        expect(cursor).toBeNull();
      }

      // Por páginas: la posición es la del ranking, no la del resultado.
      const vistos: unknown[] = [];
      let cursor: string | null = null;
      do {
        const r: Awaited<ReturnType<typeof buscar>> = await buscar("ranking", "persona", `&limite=1${cursor ? `&cursor=${cursor}` : ""}`);
        expect(r.data).toHaveLength(1);
        vistos.push([r.data[0].posicion, r.data[0].uid, r.data[0].empate]);
        cursor = r.cursor;
      } while (cursor);
      expect(vistos).toEqual([
        [1, "carla", false],
        [3, "ana", true],
        [4, "admin", false],
      ]);

      // Quien no tiene marca válida está en participantes, no en el ranking.
      expect((await buscar("ranking", "empleado")).data).toEqual([]);
      expect((await buscar("participantes", "empleado@")).data).toMatchObject([
        { uid: "empleado", enRanking: false },
      ]);
      expect((await buscar("participantes", "nadie")).data).toEqual([]);
      expect((await buscar("participantes", "  ")).data).toHaveLength(5);
      expect((await como(NACHO).get(`/${id}/ranking?q=${"x".repeat(121)}`)).status).toBe(400);
      expect((await como("ana").get(`/${id}/ranking?q=beto`)).status).toBe(403);
    });

    it("busca más allá del primer lote y cuenta a todos en la lista", async () => {
      const id = await crear();
      await crear({ nombre: "Sin partidas" });
      await jugar(id, "ana", 20);
      const ana = (await db.doc(`eventos/${id}/participantes/ana`).get()).data()!;
      const lote = db.batch();
      for (let i = 0; i < 499; i += 1) {
        const uid = `relleno-${i}`;
        lote.set(db.doc(`eventos/${id}/participantes/${uid}`), { ...ana, uid, mejorPuntuacion: 30 + i });
      }
      await lote.commit();
      await jugar(id, "beto", 10);

      const r = await como(NACHO).get(`/${id}/ranking?q=beto`);
      expect(r.body).toMatchObject({ cursor: null, data: [{ posicion: 501, uid: "beto" }] });
      const { data } = (await como(NACHO).get("/")).body;
      const conteos = data.map((e: { nombre: string; participantesCount: number }) => [e.nombre, e.participantesCount]);
      expect(conteos.sort()).toEqual([["Copa Garritas", 501], ["Sin partidas", 0]]);
    });

    it("una partida sospechosa no cuenta hasta aprobarla, y anularla recupera la anterior", async () => {
      const id = await crear();
      await jugar(id, "ana", 1000);
      const dudosa = await jugar(id, "ana", 3001);
      expect(dudosa).toMatchObject({ resultado: "en_revision", esRecord: false, mejorPuntuacion: 1000 });
      expect(JSON.stringify(dudosa)).not.toContain("MULTIPLO");
      const imposible = await jugar(id, "ana", 999_990);
      expect(imposible).toMatchObject({ resultado: "rechazada", mejorPuntuacion: 1000 });

      const pendientes = (await como(NACHO).get(`/${id}/partidas?validacion=sospechosa`)).body.data;
      expect(pendientes).toHaveLength(1);
      expect(pendientes[0]).toMatchObject({
        id: dudosa.partidaId, nombre: "Persona ana", validacion: { motivos: ["PUNTUACION_NO_MULTIPLO_DE_10"] },
      });

      const ruta = `/${id}/partidas/${dudosa.partidaId}/revision`;
      expect((await como(NACHO).put(ruta, { decision: "aprobar" })).status).toBe(400);
      const mejor = async () => (await como(NACHO).get(`/${id}/ranking`)).body.data[0];
      await como(NACHO).put(ruta, { decision: "aprobar", motivo: "Revisada en video" });
      expect(await mejor()).toMatchObject({ mejorPuntuacion: 3001, partidasValidas: 2 });
      await como(NACHO).put(ruta, { decision: "anular", motivo: "Se detectó trampa" });
      expect(await mejor()).toMatchObject({ mejorPuntuacion: 1000, partidasValidas: 1 });

      const historial = (await como(NACHO).get(`/${id}/participantes/ana/partidas`)).body;
      expect(historial.data).toHaveLength(3);
      expect(historial.participante).toMatchObject({ uid: "ana", mejorPuntuacion: 1000 });
      const { data } = (await como(NACHO).get(`/${id}/auditoria`)).body;
      expect(data[0]).toMatchObject({
        accion: "anular_partida", actorUid: NACHO, detalle: { antes: "valida", despues: "rechazada", motivo: "Se detectó trampa" },
      });
    });

    it("no se puede revisar una partida sin resultado", async () => {
      const id = await crear();
      const p = await iniciar(id, "ana");
      const r = await como(NACHO).put(`/${id}/partidas/${p}/revision`, { decision: "aprobar", motivo: "porque sí" });
      expect(r.body.code).toBe("EVENT_GAME_NOT_REVIEWABLE");
    });

    it("excluye y readmite sin perder el historial", async () => {
      const id = await crear();
      await jugar(id, "ana", 1000);
      const abierta = await iniciar(id, "ana");
      const ruta = `/${id}/participantes/ana/exclusion`;
      await como(NACHO).put(ruta, { excluido: true, motivo: "Cuenta duplicada" });
      expect((await como(NACHO).get(`/${id}/ranking`)).body.data).toEqual([]);
      expect((await como(NACHO).get(`/${id}/participantes`)).body.data[0]).toMatchObject({ excluido: true, motivoExclusion: "Cuenta duplicada" });
      await expect(iniciar(id, "ana")).rejects.toMatchObject({ code: "EVENT_PARTICIPANT_EXCLUDED" });
      await partidas.finalizar(id, abierta, { uid: "ana" }, { puntuacion: 2000, nivel: 1 });
      expect((await como(NACHO).get(`/${id}/ranking`)).body.data).toEqual([]);
      await como(NACHO).put(ruta, { excluido: false, motivo: "Aclarado" });
      expect((await como(NACHO).get(`/${id}/ranking`)).body.data[0]).toMatchObject({ uid: "ana", mejorPuntuacion: 2000 });
    });

    it("exporta el ranking y deja constancia", async () => {
      const id = await crear();
      await jugar(id, "ana", 1000);
      await jugar(id, "beto", 2000);
      await db.doc("usuariosApp/ana").delete();
      const r = await como(NACHO).get(`/${id}/exportar`);
      expect(r.headers["content-type"]).toContain("text/csv");
      expect(r.headers["content-disposition"]).toMatch(/ranking-copa-garritas-.*-provisional\.csv/);
      expect(r.headers["cache-control"]).toBe("no-store");
      const lineas = r.text.trim().split("\r\n");
      expect(lineas).toHaveLength(3);
      expect(lineas[1]).toMatch(/^1,"Persona beto","beto@ejemplo\.test","beto",2000,1,1,/);
      expect(lineas[2]).toMatch(/^2,"Cuenta eliminada","","ana",1000,1,1,/);
      expect((await como(NACHO).get(`/${id}/auditoria`)).body.data[0]).toMatchObject({ accion: "exportar", detalle: { filas: 2 } });
    });
  });

  it("no toca colecciones de Rewards, premios ni puntos", async () => {
    const id = await crear();
    await jugar(id, "ana", 1000);
    const colecciones = (await db.listCollections()).map((c) => c.id).sort();
    expect(colecciones.filter((c) => c !== "_rateLimits")).toEqual(["eventos", "usuariosApp"]);
    expect(await db.doc("usuariosApp/ana").listCollections()).toEqual([]);
    expect((await db.doc("usuariosApp/ana").get()).data()).toEqual({
      uid: "ana", nombre: "Persona ana", email: "ana@ejemplo.test", activo: true, rol: "CLIENTE",
    });
  });
});
