const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/i;

export function normalizeUrl(input: unknown): string {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new Error("Поле url обязательно");
  }
  const value = input.trim();
  if (value.length > 2048) throw new Error("Слишком длинный адрес");

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Это не похоже на адрес страницы");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Разрешены только http и https");
  }
  if (PRIVATE_HOST.test(parsed.hostname) || parsed.hostname.endsWith(".local")) {
    throw new Error("Внутренние адреса скрапить нельзя");
  }
  return parsed.toString();
}