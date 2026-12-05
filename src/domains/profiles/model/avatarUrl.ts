export function isAvatarUrl(value: string): boolean {
  try { return value.length <= 2048 && new URL(value).protocol === 'https:'; } catch { return false; }
}

export const avatarUrlError = 'Escribe una URL HTTPS válida de hasta 2048 caracteres.';
