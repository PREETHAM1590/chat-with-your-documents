import pino from 'pino';

export const loggerOptions: pino.LoggerOptions = {
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
  redact: {
    paths: ['req.headers.cookie', 'req.headers.authorization', '*.password', '*.password_hash', 'res.headers["set-cookie"]'],
    censor: '[redacted]',
  },
};

export const logger = pino(loggerOptions);
