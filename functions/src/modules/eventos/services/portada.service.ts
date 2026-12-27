import sharp from "sharp";
import storageAppService from "../../../services/storageApp.service";
import { EventoError } from "../eventos.errors";

export const PORTADA_MAX_BYTES = 10 * 1024 * 1024;
export const PORTADA_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];
const PORTADA_ANCHO_MAX = 1600;
const PORTADA_PIXELES_MAX = 50_000_000;

/** Reduce la imagen y quita metadatos, para que la app no cargue originales enormes. */
export async function subirPortada(original: Buffer): Promise<string> {
  let webp: Buffer;
  try {
    webp = await sharp(original, { limitInputPixels: PORTADA_PIXELES_MAX })
      .rotate()
      .resize({ width: PORTADA_ANCHO_MAX, height: PORTADA_ANCHO_MAX, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 84 })
      .toBuffer();
  } catch {
    throw new EventoError("EVENT_INVALID_IMAGE", 400, "La imagen no es válida o es demasiado grande.");
  }
  return storageAppService.uploadFile(webp, "portada.webp", "eventos", "image/webp");
}

/** Un archivo huérfano no debe hacer fallar una operación que ya se guardó. */
export async function borrarPortada(url: string | null): Promise<void> {
  if (!url) return;
  await storageAppService.deleteFile(url).catch((error) => {
    console.warn("eventos_portada_no_borrada", {
      reason: error instanceof Error ? error.message : "unknown",
    });
  });
}
