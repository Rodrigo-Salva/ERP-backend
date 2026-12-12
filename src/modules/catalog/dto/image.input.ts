import { z } from 'zod';

/** Foto ya reducida por el navegador; el servidor solo la guarda. */
export const imageSchema = z
  .object({
    contentType: z.enum(['image/jpeg', 'image/webp', 'image/png']),
    /** Base64 sin prefijo; el tope deja la foto bajo ~75 KB. */
    data: z
      .string()
      .min(100)
      .max(100_000)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();
export type ImageInput = z.infer<typeof imageSchema>;
