/**
 * Programa los 4 avisos de la promo Fierabono (19 y 20 de diciembre de 2026).
 *
 *   npx ts-node-dev --transpile-only --exit-child src/scripts/schedule-fierabono-broadcasts.ts          (solo muestra)
 *   npx ts-node-dev --transpile-only --exit-child src/scripts/schedule-fierabono-broadcasts.ts --apply  (escribe)
 *
 * Los ids son fijos, asi que correrlo dos veces no duplica envios.
 */
import * as dotenv from "dotenv";
dotenv.config();

const BODY = [
  "15% De Descuento en la compra de tu Fierabono 🦁, este 19 y 20 de Diciembre.",
  "Entra a REWARDS ⭐️",
  "Promo exclusiva en línea para usuarios de nuestra app.",
].join("\n\n");

// Hora de Mexico (UTC-6, sin horario de verano).
const SENDS = [
  { id: "fierabono-2026-12-19-0001", at: "2026-12-19T00:01:00-06:00", hours: 48 },
  { id: "fierabono-2026-12-19-1201", at: "2026-12-19T12:01:00-06:00", hours: 36 },
  { id: "fierabono-2026-12-20-0001", at: "2026-12-20T00:01:00-06:00", hours: 24 },
  { id: "fierabono-2026-12-20-1200", at: "2026-12-20T12:00:00-06:00", hours: 12 },
];

async function main() {
  const apply = process.argv.includes("--apply");

  if (BODY.length > 180) {
    throw new Error(`El cuerpo mide ${BODY.length} y el maximo es 180`);
  }

  const { default: scheduleService } = await import(
    "../services/notifications/notification-broadcast-schedule.service"
  );

  for (const send of SENDS) {
    const title = `🚨TIENES ${send.hours} HORAS🚨`;
    const scheduledAt = new Date(send.at);
    const local = scheduledAt.toLocaleString("es-MX", {
      timeZone: "America/Mexico_City",
    });

    if (!apply) {
      console.log(`[simulacion] ${send.id} -> ${local} | ${title}`);
      continue;
    }

    const result = await scheduleService.schedule({
      id: send.id,
      scheduledAt,
      title,
      body: BODY,
      priority: "high",
      createdBy: "script:schedule-fierabono-broadcasts",
    });

    console.log(
      `${result.created ? "programado" : "ya existia"} ${send.id} -> ${local} | ${title}`,
    );
  }

  if (!apply) {
    console.log(`\nCuerpo (${BODY.length} caracteres):\n${BODY}`);
    console.log("\nNada se escribio. Agrega --apply para programarlos.");
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Fallo:", error);
    process.exit(1);
  });
