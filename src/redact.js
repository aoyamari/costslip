// Never log or persist secrets.
const SECRET_KEY = /^(authorization|x-api-key|x-fireworks-api-key|x-anthropic-api-key|x-openai-api-key|cookie|proxy-authorization)$/i;
const SECRET_VAL = /(fw_|fpk_|sk-ant-|sk-)[A-Za-z0-9_-]{6,}/g;
export const redactText = (s) => String(s).replace(SECRET_VAL, "[REDACTED]");
export const redactHeaders = (h) =>
  Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k, SECRET_KEY.test(k) ? "[REDACTED]" : v]));
export const isSecretHeader = (k) => SECRET_KEY.test(k);
