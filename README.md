# Grabación USB — consola

PWA web para grabar en vivo la salida USB de una consola digital desde un iPhone
USB‑C, con medidor real de nivel, ganancia digital y limitador techo. Graba WAV
hasta 4 minutos por toma.

## Concepto clave

La app **no amplifica** en el sentido de mejorar la señal. En digital, subir
ganancia sube el pico y el ruido por igual: la relación señal/ruido no cambia.
La app:

- **Normaliza**: aplica ganancia digital para llevar el nivel a una zona útil.
- **Protege**: un limitador con techo en −1 dBFS evita que nada recorte.
- **Mide**: te dice si la consola está saliendo bien, para que ajustes el gain
  **en la consola**.

El lugar donde se gana señal de verdad es el gain/trim/fader de la consola.
Objetivo: picos entre −12 y −6 dBFS.

## Arquitectura

```
Consola (USB-B)
  └─ USB-C ─▶ iPhone (audio USB, sin AGC de micrófono)
        └─ getUserMedia (echoCancellation/noiseSuppression/autoGainControl = false)
              └─ AudioWorklet `pcm-capture` (bloques PCM crudos, 4096 frames)
                    └─ app.js: medidor de consola → ganancia → limitador → medidor de grabación → WavWriter
                          └─ Blob WAV 16/24-bit → compartir/guardar
```

Módulos puros (sin DOM, testeados en Node):

| Módulo | Responsabilidad |
| --- | --- |
| `src/meter.js` | dBFS: `dbToLinear`, `linearToDb`, `blockPeak`, `blockRms` |
| `src/level.js` | Rango de ganancia, ajuste automático, escala del medidor y avisos de nivel |
| `src/limiter.js` | Limitador peak estéreo‑linked con techo y clamp duro |
| `src/wav.js` | `WavWriter` con buffer preasignado (16/24‑bit), sin copias extra |
| `src/pcm-worklet.js` | AudioWorkletProcessor que junta frames y los envía al hilo principal |
| `src/app.js` | Cableado de UI, grafo de audio, grabación y exportación |

El cableado de `src/app.js` también está cubierto: `tests/app-graph.test.mjs`
importa la app real en Node con un DOM y un Web Audio falsos
(`tests/helpers/app-harness.mjs`) y fija los constraints de `getUserMedia`, el
grafo `source → worklet → gain (0) → destination`, la adaptación de canales y
frecuencia, y los fallbacks de error y de micrófono interno. Lo que sigue
requiriendo verificación manual en el iPhone es el ruteo real de iOS.

## Uso

```bash
npm run icons   # genera icons/icon-*.png (una vez)
npm test        # 46 tests: módulos puros + cableado de app.js
npm start       # servidor HTTPS local en :8443
```

`npm start` imprime la URL local y la de la red Wi‑Fi (`https://<IP-LAN>:8443`).
Abrí esa URL en el iPhone, aceptá el aviso de certificado autofirmado
("Mostrar detalles" → "Visitar") y seguí los pasos en pantalla.

### En el iPhone

1. Conectá el cable USB‑B de la consola al iPhone (USB‑C).
2. Tocá **Conectar entrada** y aceptá el permiso.
3. Subí el nivel **en la consola** sin que aparezca `Satura` en el medidor
   Consola.
4. Tocá **Ajustar nivel** mientras suena la parte más fuerte: mide 10 segundos y
   pone la ganancia (−12 a +36 dB) para que los picos queden cerca de −9 dBFS.
   También podés moverla a mano con − / + o el control deslizante.
5. **Grabar**. Máximo 4:00; el límite se corta solo.

## Limitaciones conocidas (iOS)

- **Fondo**: iOS suspende el audio cuando la app pasa a segundo plano o se
  bloquea la pantalla. Grabá en primer plano; la pantalla se mantiene despierta
  con Wake Lock mientras grabás.
- **DSP del sistema**: los constraints apagan el DSP del navegador, pero el
  procesamiento de hardware del teléfono puede no desactivarse. Hay que
  verificarlo en el modelo concreto.
- **Selección de dispositivo**: en iOS Safari la selección por `deviceId` puede
  ser ignorada; el sistema enruta a la interfaz USB conectada. La app muestra la
  etiqueta de la entrada activa y avisa si parece el micrófono interno.
- **Memoria**: el WAV se pre‑asigna al empezar (~46 MB a 16‑bit estéreo 48 kHz,
  ~69 MB a 24‑bit). Si la pestaña queda sin memoria, bajá a 16‑bit.
- **Exportar**: usa la hoja de compartir de iOS (Web Share API) cuando está
  disponible; si no, descarga directa.
- **Certificado**: el servidor de desarrollo usa certificado autofirmado. Para
  uso permanente conviene servir la app por HTTPS con un certificado válido.
