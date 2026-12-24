import readline from 'node:readline';
import { formatPairingCode, normalizePhoneNumber } from './utils.js';
import { logger } from './logger.js';

export function printConnectionHeader() {
  console.log('');
  console.log('\x1b[35m========================================\x1b[0m');
  console.log('\x1b[1m\x1b[37m              KIRA_BOT\x1b[0m');
  console.log('\x1b[35m     WhatsApp Connection System\x1b[0m');
  console.log('\x1b[35m========================================\x1b[0m');
  console.log('');
}

export async function promptPhoneNumber(existingNumber = '') {
  const prefilled = normalizePhoneNumber(existingNumber || process.env.WHATSAPP_NUMBER || '');
  if (prefilled) return prefilled;

  if (!process.stdin.isTTY) {
    throw new Error('No WHATSAPP_NUMBER set and terminal is non-interactive. Set WHATSAPP_NUMBER in .env or pair via Dashboard.');
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      const answer = await new Promise((resolve) => {
        rl.question('Introduce tu número (con código de país, ej. 5215512345678): ', resolve);
      });
      const clean = normalizePhoneNumber(answer);
      if (clean) return clean;
      console.log('\x1b[33mNúmero inválido. Usa solo dígitos con código de país (8 a 15 dígitos).\x1b[0m');
    }
  } finally {
    rl.close();
  }
}

export async function requestWhatsAppPairingCode(sock, rawPhoneNumber, { onStatus } = {}) {
  const phone = normalizePhoneNumber(rawPhoneNumber);
  if (!phone) {
    throw new Error('Invalid phone number. Include country code (digits only, 8-15 chars).');
  }

  console.log('Generando código de vinculación...');
  onStatus?.({ state: 'generating_code', phone });

  const rawCode = await sock.requestPairingCode(phone);
  const formatted = formatPairingCode(rawCode);

  console.log('');
  console.log('\x1b[35m┌──────────────────────────────────────┐\x1b[0m');
  console.log(`\x1b[35m│\x1b[0m  Código de vinculación: \x1b[1m\x1b[37m${formatted.padEnd(11)}\x1b[0m \x1b[35m│\x1b[0m`);
  console.log('\x1b[35m└──────────────────────────────────────┘\x1b[0m');
  console.log('WhatsApp > Dispositivos vinculados > Vincular con número de teléfono');
  console.log('Esperando autorización...');
  console.log('');

  logger.info('pairing', `Pairing code generated for +${phone.slice(0, 3)}****${phone.slice(-2)}`);
  onStatus?.({ state: 'awaiting_authorization', code: formatted, phone });

  return formatted;
}
