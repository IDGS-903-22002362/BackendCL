export interface FilaExportacion {
  posicion: number;
  nombre: string;
  email: string;
  uid: string;
  puntuacion: number;
  nivel: number;
  partidas: number;
  recordEn: Date;
}

const ZONA = "America/Mexico_City";
const COLUMNAS = [
  "Posición",
  "Nombre",
  "Correo",
  "UID",
  "Puntuación",
  "Nivel",
  "Partidas",
  "Fecha del récord (hora del centro de México)",
];

/** AAAA-MM-DD HH:mm:ss */
const fechaLocal = (fecha: Date) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: ZONA,
    dateStyle: "short",
    timeStyle: "medium",
  }).format(fecha);

/** El nombre lo escribe el usuario: Excel no debe ejecutarlo como fórmula. */
function celda(valor: string | number): string {
  if (typeof valor === "number") return String(valor);
  const texto = /^\s*[=+\-@]|^[\t\r\n]/.test(valor) ? `'${valor}` : valor;
  return `"${texto.replace(/"/g, '""')}"`;
}

/** UTF-8 con BOM, para que Excel muestre bien los acentos. */
export function generarCsv(filas: FilaExportacion[]): string {
  const lineas = filas.map((f) =>
    [
      f.posicion,
      f.nombre,
      f.email,
      f.uid,
      f.puntuacion,
      f.nivel,
      f.partidas,
      fechaLocal(f.recordEn),
    ]
      .map(celda)
      .join(","),
  );
  return `\uFEFF${[COLUMNAS.map(celda).join(","), ...lineas].join("\r\n")}\r\n`;
}

/** Mientras el evento no termine, el archivo se marca como provisional. */
export function nombreArchivo(evento: string, definitivo: boolean, ahora: Date): string {
  const slug =
    evento
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50) || "evento";
  const fecha = fechaLocal(ahora).slice(0, 10);
  return `ranking-${slug}-${fecha}${definitivo ? "" : "-provisional"}.csv`;
}
