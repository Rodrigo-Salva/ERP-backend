import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Environment } from '../../../config/environment';

export interface WhatsappServiceStatus {
  state: 'stopped' | 'connecting' | 'qr' | 'connected';
  phone: string | null;
  /** Imagen del QR (data URL) mientras falta vincular el teléfono. */
  qr: string | null;
  usage: { sentToday: number; dailyLimit: number };
}

/** Habla con el servicio independiente de WhatsApp (carpeta whatssap) por HTTP. */
@Injectable()
export class WhatsappClient {
  private readonly logger = new Logger(WhatsappClient.name);

  constructor(private readonly config: ConfigService<Environment, true>) {}

  get configured(): boolean {
    return Boolean(
      this.config.get('WHATSAPP_URL', { infer: true }) &&
      this.config.get('WHATSAPP_API_KEY', { infer: true }),
    );
  }

  private async call<T>(
    path: string,
    init: { method?: string; body?: unknown } = {},
  ): Promise<T> {
    const response = await fetch(
      `${this.config.get('WHATSAPP_URL', { infer: true })}/api${path}`,
      {
        method: init.method ?? 'GET',
        headers: {
          'X-API-Key': this.config.get('WHATSAPP_API_KEY', { infer: true }),
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: init.body ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.timeout(5000),
        redirect: 'manual',
      },
    );
    if (!response.ok) {
      const detail = (await response.json().catch(() => null)) as {
        message?: unknown;
      } | null;
      throw new Error(
        typeof detail?.message === 'string'
          ? detail.message
          : `El servicio de WhatsApp respondió ${response.status}`,
      );
    }
    return (await response.json()) as T;
  }

  /** Estado del servicio; null si no está configurado o no responde. */
  async status(): Promise<WhatsappServiceStatus | null> {
    if (!this.configured) return null;
    try {
      return await this.call<WhatsappServiceStatus>('/status');
    } catch (error) {
      this.logger.warn(`WhatsApp no responde: ${String(error)}`);
      return null;
    }
  }

  /** Abre la conexión: si no hay teléfono vinculado, el estado trae el QR. */
  async connect(): Promise<WhatsappServiceStatus> {
    if (!this.configured) throw new Error('WhatsApp no está configurado');
    return this.call<WhatsappServiceStatus>('/connect', { method: 'POST' });
  }

  /** Desvincula el teléfono y borra la sesión. */
  async logout(): Promise<WhatsappServiceStatus> {
    if (!this.configured) throw new Error('WhatsApp no está configurado');
    return this.call<WhatsappServiceStatus>('/logout', { method: 'POST' });
  }

  /** Pide el envío (el servicio lo manda en segundo plano). Falla con un mensaje legible. */
  async send(message: {
    to: string;
    text: string;
    reference: string;
  }): Promise<void> {
    if (!this.configured) throw new Error('WhatsApp no está configurado');
    await this.call('/messages', { method: 'POST', body: message });
  }
}
