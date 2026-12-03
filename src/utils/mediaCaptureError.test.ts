import { describe, expect, it } from 'vitest';
import { mediaCaptureErrorMessage } from './mediaCaptureError';

describe('mediaCaptureErrorMessage', () => {
  it('explica por qué no se pudo compartir una pantalla', () => {
    expect(mediaCaptureErrorMessage('screen', new DOMException('', 'NotAllowedError')))
      .toMatch(/No se permitió acceder a la pantalla/);
    expect(mediaCaptureErrorMessage('screen', new DOMException('', 'NotReadableError')))
      .toMatch(/otra aplicación no lo esté usando/);
  });

  it('no muestra un error cuando la captura se cancela', () => {
    expect(mediaCaptureErrorMessage('screen', new DOMException('', 'AbortError'))).toBe('');
  });
});
