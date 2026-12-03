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
    expect(mediaCaptureErrorMessage('camera', new DOMException('', 'AbortError'))).toMatch(/Inténtalo de nuevo/);
    expect(mediaCaptureErrorMessage('microphone', new DOMException('', 'AbortError'))).toMatch(/Inténtalo de nuevo/);
    expect(mediaCaptureErrorMessage('camera', new DOMException('', 'NotReadableError'))).toMatch(/Otra aplicación o navegador/);
  });

  it('explica cuando no hay dispositivo de captura disponible', () => {
    expect(mediaCaptureErrorMessage('camera', new DOMException('', 'NotFoundError')))
      .toMatch(/No encontramos un dispositivo para la cámara/);
    expect(mediaCaptureErrorMessage('screen', new DOMException('', 'NotFoundError')))
      .toMatch(/pantalla o ventana disponible/);
  });

  it('explica cuando el navegador no admite el tipo de captura', () => {
    expect(mediaCaptureErrorMessage('camera', new DOMException('', 'NotSupportedError')))
      .toMatch(/no permite acceder a la cámara/);
    expect(mediaCaptureErrorMessage('screen', new DOMException('', 'NotSupportedError')))
      .toMatch(/no permite compartir la pantalla/);
  });

  it('da una instrucción general si falla el micrófono por otra causa', () => {
    expect(mediaCaptureErrorMessage('microphone', {}))
      .toMatch(/No pudimos acceder al micrófono/);
    expect(mediaCaptureErrorMessage('camera', {}))
      .toMatch(/No pudimos acceder a la cámara/);
    expect(mediaCaptureErrorMessage('screen', {}))
      .toMatch(/No pudimos iniciar la captura de pantalla/);
  });
});
