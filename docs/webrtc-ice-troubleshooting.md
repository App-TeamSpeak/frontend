# Diagnóstico de conexión WebRTC

La señalización entrega la configuración ICE a los navegadores; el audio y el video viajan entre ellos o mediante el servidor TURN.

## Comprobación rápida

1. Consulta `/health` en `backend-realtime`. `webrtc.turnConfigured` confirma si el servicio cargó una URL TURN completa. El resumen no incluye hosts ni credenciales.
2. En los diagnósticos del navegador, revisa `event: "config"`. `turnServerCount` indica cuántas URLs TURN recibió este cliente; `turnSchemes` muestra si son `turn` o `turns`.
3. Revisa `event: "ice-stats"` por `peerId`. Los candidatos `host` y `srflx` describen rutas locales y públicas; `relay` indica que el navegador reunió un candidato mediante TURN.

`turnConfigured: true` solo confirma que el backend cargó la configuración. Si el cliente recibió TURN pero no reunió candidatos `relay`, revisa la URL, las credenciales y la disponibilidad del servicio TURN desde la red del cliente. Si la señalización permanece en `have-local-offer` o faltan candidatos remotos, revisa también la entrega de oferta/respuesta ICE.

No compartas credenciales TURN ni registres sus valores en consola o capturas.
