import nodemailer from 'nodemailer';
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config.js';

export type SendCode = (email: string, code: string) => Promise<void>;

export function createSendCode(log: FastifyBaseLogger): SendCode {
  if (!config.SMTP_USER) {
    if (config.NODE_ENV === 'development') {
      return async (email, code) => {
        log.warn({ email, code }, 'SMTP не настроен: код входа выведен в лог');
      };
    }
    return async () => {
      throw new Error('SMTP не настроен');
    };
  }

  const transporter = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: 465,
    secure: true,
    auth: {
      user: config.SMTP_USER,
      pass: config.SMTP_PASSWORD!,
    },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });

  return async (email, code) => {
    await transporter.sendMail({
      from: `Dexity <${config.SMTP_USER}>`,
      to: email,
      subject: 'Код для входа в Dexity',
      text:
        `Код для входа в Dexity: ${code}\n\n` +
        `Код действует 10 минут. Если это не вы, ничего не делайте.`,
    });
  };
}
