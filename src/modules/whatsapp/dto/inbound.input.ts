import { z } from 'zod';

/** Mensaje que el servicio de WhatsApp reenvía cuando un cliente escribe. */
export const inboundSchema = z
  .object({
    phone: z.string().regex(/^\d{8,15}$/),
    text: z.string().trim().min(1).max(500),
  })
  .strict();
export type InboundInput = z.infer<typeof inboundSchema>;
