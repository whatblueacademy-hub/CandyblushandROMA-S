# DESIGN.md — Sistema de Diseño Candy Blush & Roma's Beauty (Edición Editorial Pop)

## Paleta de Colores Oficial

```css
:root {
  /* Marca Candy Blush (editorial, sofisticado) */
  --candy-primary: #C02058;
  --candy-hover: #9E1747;

  /* Marca Roma's Beauty (comercial, vibrante) */
  --romas-primary: #C82078;
  --romas-hover: #A81663;
  --romas-glow: #E03A92;

  /* Superficies cálidas y acentos pastel rosa */
  --surface-base: #FFFFFF;
  --surface-cream: #FFF9F6;
  --surface-blush: #FFF2F7;
  --pink-pastel: #FFD1E3;
  --pink-pop: #FF85B3;
  --pink-soft-card: #FFE3EE;

  /* Tinta y bordes */
  --ink-primary: #1F161A;
  --ink-secondary: #5E4D55;
  --border-subtle: #F0DCE4;

  /* Estados */
  --success-bg: #ECFDF5;
  --success-ink: #15803D;
  --warning-bg: #FFFBEB;
  --warning-ink: #B45309;
}
```

## Tipografía y Composición
- **Titulares display en bloque:** `Plus Jakarta Sans` ExtraBold (800), mayúsculas con tracking ajustado (`-0.03em`).
- **Palabras acento editoriales y firma:** `Cormorant Garamond` Italic (600/700) contrastando con los bloques tipográficos principales.
- **UI, precios, botones y cuerpo:** `Plus Jakarta Sans` (400/500/600/700).
- **Lenguaje de bloques:** Contenedores bento redondeados (`32px`), escaparate protagónico en fucsia sólido con 4 tarjetas blancas y botón `↗`, sección 50/50 con íconos circulares fucsia + métricas 2×2 en rosa pastel, reseñas blush con comillas fucsia y banner CTA final con sello radial y tarjeta rosa redondeada.
- **Decoración sutil:** Estrellas de 4/8 puntas y flores minimalistas en rosa pastel sin afectar legibilidad ni provocar desbordamiento horizontal en `390px`, `768px` y `1280px`.
